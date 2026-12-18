// Run sh scripts/test-tablet.sh from the repository root.
// No global input events, notebooks or installed helpers are used.
import AppKit
import IOKit.hidsystem
import PencilKit
import WebKit
import ObjectiveC

// WebKit queries the system-wide pressed button mask when creating its mouse events.
// Supply this process's synthetic button state without sending any global input.
private final class FixtureMouse: NSObject {
    static var mask = 0
    @objc class func testPressedMouseButtons() -> Int { mask }
}

private struct Failure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private func wait(until condition: () -> Bool, for description: String) throws {
    let deadline = Date().addingTimeInterval(6)
    while !condition() {
        guard Date() < deadline else { throw Failure("Timed out awaiting " + description) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.01))
    }
}

// The real add-on receives mnink:// batches and acknowledges each sequence number.
private final class TestHost: NSObject, WKNavigationDelegate {
    let surface: String
    var messages: [[String: Any]] = []
    var error: Error?
    let windowSize = CGSize(width: 1240, height: 830)
    var viewport = CGRect(x: 32, y: 74, width: 800, height: 600)
    let nativeControl = CGRect(x: 87, y: 140, width: 68, height: 68) // in viewport coordinates
    var deniedNativeHits = 0
    var nativePreviewScale = 0.0

    init(surface: String = "doc") { self.surface = surface }

    var viewportJS: String {
        "{x:\(viewport.minX),y:\(viewport.minY),width:\(viewport.width),height:\(viewport.height),winWidth:\(windowSize.width),winHeight:\(windowSize.height)}"
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, url.scheme == "mnink" else {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        do {
            guard let encoded = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery,
                  let json = encoded.removingPercentEncoding,
                  let batch = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
                  let items = batch["msgs"] as? [[String: Any]], let sequence = batch["seq"] as? Int else {
                throw Failure("Invalid add-on transport batch")
            }
            messages += items
            var commands = ["ink.ack(\(sequence))"]
            for item in items {
                if item["t"] as? String == "ready" {
                    commands.append("ink.init({surface:'\(surface)',surfaces:{map:true,doc:true},pairedPanes:true,showToolbar:\(surface == "doc"),macHost:true,storage:'notebook',nativeViewport:\(viewportJS),view:{ox:0,oy:0,z:1}})")
                } else if item["t"] as? String == "nativeHit" {
                    guard let id = item["id"], let u = item["u"] as? Double, let v = item["v"] as? Double,
                          let w = item["w"] as? Double, let h = item["h"] as? Double else {
                        throw Failure("Malformed native hit request")
                    }
                    let windowPoint = CGPoint(x: u * w, y: v * h)
                    let local = CGPoint(x: windowPoint.x - viewport.minX, y: windowPoint.y - viewport.minY)
                    let allowed = w == windowSize.width && h == windowSize.height && viewport.contains(windowPoint) && !nativeControl.contains(local)
                    if !allowed { deniedNativeHits += 1 }
                    let json = try JSONSerialization.data(withJSONObject: ["id": id, "ok": allowed])
                    commands.append("ink.nativeHit(" + String(decoding: json, as: UTF8.self) + ")")
                } else if item["t"] as? String == "nativePreviewContact", let id = item["lid"] as? Int {
                    commands.append("ink.nativePreviewContact({lid:\(id),scale:\(nativePreviewScale),appearance:'light'})")
                } else if item["t"] as? String == "stroke", let id = item["lid"] as? Int {
                    commands.append("ink.committed({lid:\(id),ok:true})")
                }
            }
            webView.evaluateJavaScript(commands.joined(separator: ";")) { _, error in
                if let error { self.error = error }
            }
        } catch {
            self.error = error
        }
    }
}

private func builtPage(port: UInt16, token: String) throws -> String {
    let node = Process()
    node.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    node.arguments = ["node", "--input-type=module", "-e", """
        import { page } from './scripts/assemble.mjs';
        process.stdout.write(page({ bridgePort:Number(process.argv[1]), bridgeToken:process.argv[2] }));
        """, String(port), token]
    let output = Pipe()
    node.standardOutput = output
    try node.run()
    let html = output.fileHandleForReading.readDataToEndOfFile()
    node.waitUntilExit()
    guard node.terminationStatus == 0 else { throw Failure("Could not assemble the paired test page") }
    return String(decoding: html, as: UTF8.self).replacingOccurrences(of: "__INK_VERSION__", with: "0.5.33")
}

private func evaluate(_ expression: String, in web: WKWebView) throws -> Any? {
    var result: Result<Any?, Error>?
    web.evaluateJavaScript(expression) { value, error in
        if let error { result = .failure(error) } else { result = .success(value) }
    }
    try wait(until: { result != nil }, for: "page response")
    return try result?.get()
}

@main
private enum WebKitStrokeTest {
    @available(macOS 13.0, *)
    static func checkRecovery(in web: WKWebView, host: TestHost) throws {
        try wait(until: { host.messages.contains { $0["t"] as? String == "nativeStrokeCapability" &&
            $0["nativeCompare"] as? Bool == true } }, for: "native recovery handshake")
        let query = ##"{"id":"recover","op":"compare","size":0,"patch":true,"origin":{"x":6,"y":7},"strokes":[{"ink":"pen","color":"#998833","seed":0,"opacity":1,"pts":[0,0,0.1,1,1,5,8,0.7,4,3]}]}"##
        let command = try JSONDecoder().decode(NativeMapTransfer.Command.self, from:Data(query.utf8))
        let bytes = try NativeHandwriting.positionedStroke(command.strokes, at:command.origin).dataRepresentation()
        func replies() -> [[String: Any]] {
            host.messages.filter { $0["t"] as? String == "mapTransfer" && $0["id"] as? String == "recover" }
        }
        _ = try evaluate("ink.mapTransfer(\(query))", in:web)
        try wait(until: { !replies().isEmpty }, for:"comparison base request")
        guard replies()[0]["op"] as? String == "needBase" else { throw Failure("Missing comparison base request") }
        _ = try evaluate("""
            ink.mapTransfer({id:'recover',op:'base',index:0,size:\(bytes.count),encoding:'pencilKit',data:'\(bytes.base64EncodedString())'})
            """, in:web)
        try wait(until: { replies().count > 1 }, for:"comparison result")
        let response = replies()[1]
        guard response["op"] as? String == "compared", response["match"] as? String == "present",
              response["size"] as? Int == bytes.count, response["revision"] is String, response["canonical"] as? Bool == true,
              try evaluate("window.mnTabletIsTransferringMap()", in:web) as? Bool == false else {
            throw Failure("Recovery did not return the verified original drawing")
        }
        print("PASS: paired WebKit comparison recognizes an existing stroke without requesting a write")
    }

    static func main() {
        do { try run() } catch {
            FileHandle.standardError.write(Data(("FAIL: " + error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }

    static func run() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.finishLaunching()
        let target = class_getClassMethod(NSEvent.self, #selector(getter: NSEvent.pressedMouseButtons))!
        let fake = class_getClassMethod(FixtureMouse.self, #selector(FixtureMouse.testPressedMouseButtons))!
        let original = method_setImplementation(target, method_getImplementation(fake))
        defer { method_setImplementation(target, original) }
        let token = String(repeating: "a", count: 64)
        let server = try BridgeServer(port: 0, token: token)
        var health: BridgeServer.HealthReport?
        server.onHealthChange = { health = $0 }
        server.setHost(["schema":1, "status":"checking"])
        var listening = false
        server.onReady = { listening = true }
        server.start()
        try wait(until: { listening }, for: "loopback listener")
        let html = try builtPage(port: server.boundPort!, token: token)
        let host = TestHost()
        let window = NSPanel(contentRect: NSRect(x: -4000, y: -4000, width: 800, height: 600),
                             styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.addUserScript(WKUserScript(source: """
            // The test window stays offscreen; exercise the visible document behavior.
            Object.defineProperty(document, 'hidden', {get: () => false});
            // WebKit suspends its display link in these offscreen panels.
            window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
            window.cancelAnimationFrame = clearTimeout;
            window.domPointerTypes = [];
            addEventListener('pointerdown', e => { if (e.isTrusted) domPointerTypes.push(e.pointerType); }, true);
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
        web.navigationDelegate = host
        window.contentView = web
        web.loadHTMLString(html, baseURL: nil)
        window.orderBack(nil)
        defer { window.orderOut(nil) }
        try wait(until: { host.messages.contains { $0["t"] as? String == "ready" } }, for: "MN Ink page")
        try wait(until: { (try? evaluate("window.mnTabletBridgeState?.()", in: web)) as? String == "connected" },
                 for: "authenticated drawing page")
        func reported(_ status: String) -> Bool {
            host.messages.contains { ($0["host"] as? [String:Any])?["status"] as? String == status &&
                $0["t"] as? String == "nativeStrokeCapability" && $0["enabled"] as? Bool == true }
        }
        try wait(until: { reported("checking") }, for: "host verification handshake")
        server.setHost(["schema":1, "status":"incompatible"])
        try wait(until: { reported("incompatible") }, for: "rejected updated host")
        _ = try evaluate("ink.nativeHealth({code:'host'})", in:web)
        try wait(until: { health?.nativeHealth == .host && health?.addon == "0.5.33" }, for: "bridge menu warning")
        server.setHost(["schema":1, "status":"verified", "version":"5.1.7", "build":"51701", "reload":true])
        try wait(until: { reported("verified") }, for: "verified updated host")
        _ = try evaluate("ink.nativeHealth({code:''})", in:web)
        try wait(until: { health?.nativeHealth == .healthy && server.checkedPanes == 1 }, for: "healthy pane")
        print("PASS: paired WebKit host changes, rejection, warning and successful recheck")
        if #available(macOS 13.0, *) { try checkRecovery(in:web, host:host) }
        var input = TabletInput()
        var serial = 0
        func send(_ type: NSEvent.EventType, x: Int, y: Int, pressure: Double, deliverDOM: Bool) throws {
            serial += 1
            FixtureMouse.mask = type == .leftMouseUp ? 0 : 1
            let position = NSPoint(x: x, y: 600 - y)
            guard let base = NSEvent.mouseEvent(with: type, location: position, modifierFlags: [],
                                                timestamp: ProcessInfo.processInfo.systemUptime,
                                                windowNumber: window.windowNumber, context: nil, eventNumber: serial,
                                                clickCount: 1, pressure: Float(pressure)),
                  let cg = base.cgEvent?.copy() else { throw Failure("Could not make native event") }
            cg.setIntegerValueField(.mouseEventSubtype, value: Int64(NSEvent.EventSubtype.tabletPoint.rawValue))
            cg.setIntegerValueField(.tabletEventDeviceID, value: 11)
            cg.setIntegerValueField(.tabletEventPointButtons, value: type == .leftMouseUp ? 0 : 1)
            cg.setDoubleValueField(.tabletEventPointPressure, value: pressure)
            cg.setDoubleValueField(.tabletEventTiltX, value: 0.5)
            cg.setDoubleValueField(.tabletEventTiltY, value: -0.25)
            guard let event = NSEvent(cgEvent: cg), case .sample(var sample) = input.read(event) else {
                throw Failure("Could not read native event")
            }
            if sample.contact {
                sample.pos = .init(u: (CGFloat(x) + host.viewport.minX) / host.windowSize.width,
                                   v: (CGFloat(y) + host.viewport.minY) / host.windowSize.height,
                                   w: host.windowSize.width, h: host.windowSize.height)
            }
            server.publish(.sample(sample))
            if deliverDOM {
                guard let hit = web.hitTest(position) else { throw Failure("Could not hit drawing view") }
                switch type {
                case .leftMouseDown: hit.mouseDown(with: event)
                case .leftMouseDragged: hit.mouseDragged(with: event)
                case .leftMouseUp: hit.mouseUp(with: event)
                default: throw Failure("Unexpected native event type")
                }
            }
            RunLoop.main.run(until: Date().addingTimeInterval(0.022))
        }
        func proximity(_ device: NSEvent.PointingDeviceType, entering: Bool) throws {
            guard let cg = CGEvent(source: nil) else { throw Failure("Could not create proximity event") }
            cg.type = .tabletProximity
            cg.setIntegerValueField(.tabletProximityEventDeviceID, value: 11)
            cg.setIntegerValueField(.tabletProximityEventPointerType, value: Int64(device.rawValue))
            cg.setIntegerValueField(.tabletProximityEventCapabilityMask,
                                    value: Int64(NX_TABLET_CAPABILITY_TILTXMASK | NX_TABLET_CAPABILITY_TILTYMASK))
            cg.setIntegerValueField(.tabletProximityEventEnterProximity, value: entering ? 1 : 0)
            guard let event = NSEvent(cgEvent: cg) else { throw Failure("Could not read proximity event") }
            if let update = input.read(event) { server.publish(update) }
        }
        func stroke(x: Int = 240, y: Int = 300, deliverDOM: Bool = true) throws {
            try send(.leftMouseDown, x: x, y: y, pressure: 0.12, deliverDOM: deliverDOM)
            try send(.leftMouseDragged, x: x + 20, y: y + 4, pressure: 0.56, deliverDOM: deliverDOM)
            try send(.leftMouseDragged, x: x + 40, y: y + 8, pressure: 0.90, deliverDOM: deliverDOM)
            try send(.leftMouseUp, x: x + 40, y: y + 8, pressure: 0, deliverDOM: deliverDOM)
        }
        try proximity(.pen, entering: true)
        try stroke()
        try wait(until: { host.messages.contains { $0["t"] as? String == "stroke" } }, for: "pressure stroke")
        try proximity(.pen, entering: false)
        try proximity(.eraser, entering: true)
        try stroke()
        try wait(until: { host.messages.contains { $0["t"] as? String == "eraseEnd" } }, for: "eraser lift")
        try proximity(.eraser, entering: false)
        try proximity(.pen, entering: true)
        try stroke()
        let ink = { host.messages.filter { $0["t"] as? String == "stroke" } }
        try wait(until: { ink().count >= 2 }, for: "pen stroke after inversion")
        if let error = host.error { throw error }
        // The no-input global test path delivers all three contacts as mouse events in AppKit WebKit.
        guard (try evaluate("domPointerTypes", in: web) as? [String]) == ["mouse", "mouse", "mouse"] else {
            throw Failure("Test did not exercise the mouse-classified tablet compatibility path")
        }
        // Only publish tablet packets, withholding every WebKit contact. Prove
        // the packet-only path respects both the host hit test and DOM controls.
        try stroke(x: 100, y: 154, deliverDOM: false)
        try wait(until: { host.deniedNativeHits > 0 }, for: "native control hit rejection")
        guard let button = try evaluate("""
            (() => { const b = document.querySelector('.grip').getBoundingClientRect();
                     return [Math.floor(b.x + b.width / 2), Math.floor(b.y + b.height / 2)]; })()
            """, in: web) as? [Int], button.count == 2 else { throw Failure("Could not locate the toolbar grip") }
        try stroke(x: button[0], y: button[1], deliverDOM: false)
        func packetTap(_ point: [Int]) throws {
            try send(.leftMouseDown, x: point[0], y: point[1], pressure: 0.3, deliverDOM: false)
            try send(.leftMouseUp, x: point[0], y: point[1], pressure: 0, deliverDOM: false)
        }
        try packetTap(button)
        try wait(until: { (try? evaluate("popover?.key", in: web)) as? String == "placement" },
                 for: "packet-only tap to open toolbar placement")
        guard let leftDock = try evaluate("""
            (() => { const r = popover.node.querySelector('button').getBoundingClientRect();
                     return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]; })()
            """, in: web) as? [Int], leftDock.count == 2 else { throw Failure("Could not locate placement choice") }
        try packetTap(leftDock)
        try wait(until: { (try? evaluate("!popover && prefs.barX === 0", in: web)) as? Bool == true },
                 for: "packet-only tap on the popover choice")
        guard let track = try evaluate("""
            (() => { const tool = bar.querySelector('[data-key="' + prefs.tool + '"]');
                togglePopover('slot', tool);
                const slider = popover.node.querySelector('[aria-label="Pressure sensitivity"]');
                slider.scrollIntoView({block:'center'});
                const r = slider.getBoundingClientRect(), y = Math.round(r.y + r.height / 2);
                return [Math.ceil(r.left + r.width * .3), Math.floor(r.right - 2), y]; })()
            """, in: web) as? [Int], track.count == 3 else { throw Failure("Could not locate pressure slider") }
        try send(.leftMouseDown, x: track[0], y: track[2], pressure: 0.18, deliverDOM: false)
        try send(.leftMouseDragged, x: track[1], y: track[2], pressure: 0.5, deliverDOM: false)
        try send(.leftMouseUp, x: track[1], y: track[2], pressure: 0, deliverDOM: false)
        try wait(until: { host.messages.contains { message in
            message["t"] as? String == "prefs" && (message["prefs"] as? [String: Any])?["pressureSens"] as? Int == 100
        } }, for: "packet-only slider drag to save pressure sensitivity")
        _ = try evaluate("closePopover(); true", in: web)

        // The parent window is wider and taller than the WebKit drawing view.
        // Move the active pane, then verify local pixel coordinates on the wire.
        host.viewport.origin = CGPoint(x: 300, y: 115)
        _ = try evaluate("ink.nativeViewport(\(host.viewportJS)); true", in: web)
        try stroke(x: 410, y: 238, deliverDOM: false)
        try wait(until: { ink().count >= 3 }, for: "native-only pen stroke")
        guard let points = ink().last?["pts"] as? [Double], points.count >= 6,
              abs(points[0] - 410) < 1, abs(points[1] - 238) < 1,
              abs(points[points.count - 3] - 450) < 1 else {
            throw Failure("Native-only stroke did not land on the expected pane coordinates")
        }
        try proximity(.pen, entering: false)
        try proximity(.eraser, entering: true)
        let beforeErase = host.messages.count
        try send(.leftMouseDown, x: 410, y: 238, pressure: 0.12, deliverDOM: false)
        try send(.leftMouseDragged, x: 450, y: 246, pressure: 0.56, deliverDOM: false)
        try wait(until: { host.messages.dropFirst(beforeErase).contains { msg in
            guard msg["t"] as? String == "erase", msg["rear"] as? Bool == true,
                  msg["first"] as? Bool == false, let path = msg["pts"] as? [Double] else { return false }
            return path.suffix(2).elementsEqual([450, 246])
        } }, for: "rear eraser drag reaching the host while still in contact")
        guard !host.messages.dropFirst(beforeErase).contains(where: { $0["t"] as? String == "eraseEnd" }) else {
            throw Failure("The held eraser gesture ended before stylus lift")
        }
        try send(.leftMouseUp, x: 450, y: 246, pressure: 0, deliverDOM: false)
        try wait(until: { host.messages.dropFirst(beforeErase).contains { $0["t"] as? String == "eraseEnd" } },
                 for: "native-only eraser lift")
        let replay = host.messages.dropFirst(beforeErase)
        guard let erase = replay.first(where: { $0["t"] as? String == "erase" })?["pts"] as? [Double],
              erase.count >= 2, abs(erase[0] - 410) < 1, abs(erase[1] - 238) < 1 else {
            throw Failure("Native-only eraser did not hit the pen stroke")
        }
        // Wait past the DOM preference window so a late duplicate can surface.
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        let sequence = host.messages.compactMap { $0["t"] as? String }.filter { $0 == "stroke" || $0 == "eraseEnd" }
        guard sequence == ["stroke", "eraseEnd", "stroke", "stroke", "eraseEnd"],
              (try evaluate("domPointerTypes.length", in: web) as? Int) == 3 else {
            throw Failure("Unexpected drawing operations or extra DOM input: \(sequence)")
        }
        for item in ink() {
            guard item["sim"] as? Bool == false, item["linearPressure"] as? Bool == true, let points = item["pts"] as? [Double] else {
                throw Failure("Stroke used simulated pressure: \(item)")
            }
            let pressures = stride(from: 2, to: points.count, by: 3).map { points[$0] }
            guard let first = pressures.first, let last = pressures.last, abs(first - 0.12) < 0.01, abs(last - 0.90) < 0.01,
                  pressures.contains(where: { abs($0 - 0.56) < 0.01 }) else {
                throw Failure("Pressure ramp was lost: \(pressures)")
            }
            print("Native pressure preserved in stroke:", pressures)
            guard let angles = item["tilt"] as? [Double], angles.count == 2 * pressures.count,
                  let strength = item["tiltStrength"] as? Double, strength > 0,
                  stride(from: 0, to: angles.count, by: 2).allSatisfy({ abs(angles[$0] - 45) < 1 && abs(angles[$0 + 1] + 22.5) < 1 }) else {
                throw Failure("Tablet angles were lost between AppKit and the saved Fountain Pen stroke")
            }
        }
        if let error = host.error { throw error }
        // Both pages receive every authenticated tablet packet. Switching panes
        // must take zero preliminary taps and each tip-down has exactly one owner.
        try proximity(.eraser, entering: false)
        try proximity(.pen, entering: true)
        host.viewport.origin = CGPoint(x: 0, y: 115)
        _ = try evaluate("ink.nativeViewport(\(host.viewportJS)); true", in: web)
        let mapHost = TestHost(surface: "map")
        mapHost.viewport = CGRect(x: host.viewport.maxX, y: host.viewport.minY, width: 440, height: 600)
        let mapWindow = NSPanel(contentRect: NSRect(x: -4800, y: -4000, width: 440, height: 600),
                                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        let mapWeb = WKWebView(frame: NSRect(origin: .zero, size: mapHost.viewport.size), configuration: configuration)
        mapWeb.navigationDelegate = mapHost
        mapWindow.contentView = mapWeb
        mapWeb.loadHTMLString(html, baseURL: nil)
        mapWindow.orderBack(nil)
        defer { mapWindow.orderOut(nil) }
        try wait(until: { (try? evaluate("window.mnTabletBridgeState?.() === 'connected' && surface === 'map' && nativeViewport?.width === 440", in: mapWeb)) as? Bool == true },
                 for: "paired mind map alongside the paired PDF")
        _ = try evaluate("ink.toolbarVisible(false); true", in: web)
        _ = try evaluate("ink.toolbarVisible(true); true", in: mapWeb)
        let mapInk = { mapHost.messages.filter { $0["t"] as? String == "stroke" } }
        let pdfCount = ink().count
        try stroke(x: 1000, y: 320, deliverDOM: false)
        try wait(until: { mapInk().count == 1 }, for: "first stroke on the mind map")
        try stroke(x: 250, y: 320, deliverDOM: false)
        try wait(until: { ink().count == pdfCount + 1 }, for: "next stroke on the PDF")
        try send(.leftMouseDown, x: 705, y: 425, pressure: 0.3, deliverDOM: false)
        try send(.leftMouseDragged, x: 740, y: 420, pressure: 0.6, deliverDOM: false)
        try send(.leftMouseDragged, x: 830, y: 415, pressure: 0.6, deliverDOM: false)
        try send(.leftMouseUp, x: 835, y: 415, pressure: 0, deliverDOM: false)
        try wait(until: { ink().count == pdfCount + 2 }, for: "stroke ending at the pane boundary")
        RunLoop.main.run(until: Date().addingTimeInterval(0.18))
        guard mapInk().count == 1, ink().count == pdfCount + 2,
              let mapPoints = mapInk().first?["pts"] as? [Double], mapPoints.count >= 9,
              abs(mapPoints[0] - 200) < 1, abs(mapPoints[1] - 320) < 1,
              let pdfPoints = ink().last?["pts"] as? [Double], pdfPoints.count >= 6,
              abs(pdfPoints[0] - 705) < 1, pdfPoints[pdfPoints.count - 3] <= 800 else {
            throw Failure("First contact or local coordinates changed across the PDF/map boundary")
        }
        if let error = mapHost.error ?? host.error { throw error }
        guard try evaluate("bar.hidden", in: web) as? Bool == true,
              try evaluate("bar.hidden", in: mapWeb) as? Bool == false else {
            throw Failure("Writing changed the shared toolbar's pane")
        }
        if #available(macOS 13.0, *) {
            host.nativePreviewScale = 1.75
            // Observe real production frames. Delay only one completed reply
            // so a late PNG is guaranteed to arrive after commit/cancellation.
            _ = try evaluate("""
                window.previewFixture = {hold:false, delayed:null, painted:0};
                const requestFrame = window.mnTabletRequestPenPreview, drawImage = g.drawImage;
                window.mnTabletRequestPenPreview = (req, reply) => requestFrame(req, (png, error) => {
                    if (png && previewFixture.hold) {
                        previewFixture.delayed = () => reply(png, error);
                    } else reply(png, error);
                    if (png) previewFixture.seed = req.stroke.seed;
                });
                g.drawImage = function(image, ...args) {
                    const result = drawImage.call(this, image, ...args);
                    if (image instanceof HTMLImageElement && image.naturalWidth > 0 &&
                        image.src.startsWith('data:image/png;base64,iVBOR') && active?.preview?.frame?.image === image)
                        previewFixture.painted++;
                    return result;
                };
                true
                """, in: web)
            func pageIs(_ js: String) -> Bool { (try? evaluate(js, in: web)) as? Bool == true }
            for cancelled in [false, true] {
                let before = ink().count
                _ = try evaluate("Object.assign(previewFixture,{hold:false,delayed:null,painted:0}); true", in: web)
                try send(.leftMouseDown, x: 200, y: 300, pressure: 0.2, deliverDOM: false)
                try send(.leftMouseDragged, x: 230, y: 320, pressure: 0.6, deliverDOM: false)
                try wait(until: { pageIs("previewFixture.painted > 0 && !previewBusy") }, for: "PencilKit PNG painted under the held tip")
                guard let seed = try evaluate("previewFixture.seed", in: web) as? NSNumber,
                      let lid = try evaluate("active.lid", in: web) as? Int else { throw Failure("Missing native frame seed or ID") }
                _ = try evaluate("previewFixture.hold = true", in: web)
                try send(.leftMouseDragged, x: 255, y: 305, pressure: 0.9, deliverDOM: false)
                try wait(until: { pageIs("!!previewFixture.delayed") }, for: "late native frame")
                if cancelled { server.publish(.reset) }
                try send(.leftMouseUp, x: 255, y: 305, pressure: 0, deliverDOM: false)
                try wait(until: { pageIs("!active && !pending.has(\(lid))") && (cancelled || ink().count > before) },
                         for: "preview retirement after pen-up or cancellation")
                if cancelled {
                    guard ink().count == before else { throw Failure("Cancelled preview became a saved stroke") }
                } else {
                    guard ink().count == before + 1, ink().last?["lid"] as? Int == lid,
                          ink().last?["nativePreview"] as? Bool == true, ink().last?["seed"] as? NSNumber == seed
                    else { throw Failure("Pen-up did not commit the painted native seed exactly once") }
                }
                _ = try evaluate("previewFixture.delayed(); true", in: web)
                try wait(until: { pageIs("!previewBusy && !drawQueued && !active && !pending.has(\(lid))") }, for: "late frame discarded")
                guard pageIs("!g.getImageData(0,0,cv.width,cv.height).data.some((v,i) => i % 4 === 3 && v)") else {
                    throw Failure("Late PencilKit frame left pixels on the live overlay")
                }
            }
            print("PASS: paired WebKit painted a real PencilKit PNG during contact, committed its seed and discarded late frames after commit and cancellation")
        }
        print("PASS: both paired drawing pages preserve the first contact, stroke ownership and fixed toolbar")
        print("PASS: paired WKWebView with DOM + native input, native-only pen and eraser, and protected toolbar and host controls")
    }
}
