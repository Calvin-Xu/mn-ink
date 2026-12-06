// Run from the repository root. No global input events, notebooks or installed helpers are used.
// swiftc -O native/macos/{TabletInput,BridgeServer}.swift native/macos/tests/WebKitStrokeTest.swift -o /tmp/mn-ink-webkit-test && /tmp/mn-ink-webkit-test
import AppKit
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
    var messages: [[String: Any]] = []
    var error: Error?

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
                    commands.append("ink.init({surface:'doc',storage:'notebook',view:{ox:0,oy:0,z:1}})")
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
    return String(decoding: html, as: UTF8.self)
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
            window.domPointerTypes = [];
            addEventListener('pointerdown', e => domPointerTypes.push(e.pointerType), true);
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
        var input = TabletInput()
        var serial = 0
        func send(_ type: NSEvent.EventType, x: Int, pressure: Double) throws {
            serial += 1
            FixtureMouse.mask = type == .leftMouseUp ? 0 : 1
            let position = NSPoint(x: x, y: 300 + (serial % 3) * 4)
            guard let base = NSEvent.mouseEvent(with: type, location: position, modifierFlags: [],
                                                timestamp: ProcessInfo.processInfo.systemUptime,
                                                windowNumber: window.windowNumber, context: nil, eventNumber: serial,
                                                clickCount: 1, pressure: Float(pressure)),
                  let cg = base.cgEvent?.copy() else { throw Failure("Could not make native event") }
            cg.setIntegerValueField(.mouseEventSubtype, value: Int64(NSEvent.EventSubtype.tabletPoint.rawValue))
            cg.setIntegerValueField(.tabletEventDeviceID, value: 11)
            cg.setIntegerValueField(.tabletEventPointButtons, value: type == .leftMouseUp ? 0 : 1)
            cg.setDoubleValueField(.tabletEventPointPressure, value: pressure)
            guard let event = NSEvent(cgEvent: cg), let update = input.read(event),
                  let hit = web.hitTest(position) else { throw Failure("Could not read native event") }
            server.publish(update)
            switch type {
            case .leftMouseDown: hit.mouseDown(with: event)
            case .leftMouseDragged: hit.mouseDragged(with: event)
            case .leftMouseUp: hit.mouseUp(with: event)
            default: throw Failure("Unexpected native event type")
            }
            RunLoop.main.run(until: Date().addingTimeInterval(0.022))
        }
        func proximity(_ device: NSEvent.PointingDeviceType, entering: Bool) throws {
            guard let cg = CGEvent(source: nil) else { throw Failure("Could not create proximity event") }
            cg.type = .tabletProximity
            cg.setIntegerValueField(.tabletProximityEventDeviceID, value: 11)
            cg.setIntegerValueField(.tabletProximityEventPointerType, value: Int64(device.rawValue))
            cg.setIntegerValueField(.tabletProximityEventEnterProximity, value: entering ? 1 : 0)
            guard let event = NSEvent(cgEvent: cg) else { throw Failure("Could not read proximity event") }
            if let update = input.read(event) { server.publish(update) }
        }
        func stroke() throws {
            try send(.leftMouseDown, x: 240, pressure: 0.12)
            try send(.leftMouseDragged, x: 260, pressure: 0.56)
            try send(.leftMouseDragged, x: 280, pressure: 0.90)
            try send(.leftMouseUp, x: 280, pressure: 0)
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
        let sequence = host.messages.compactMap { $0["t"] as? String }.filter { $0 == "stroke" || $0 == "eraseEnd" }
        guard sequence == ["stroke", "eraseEnd", "stroke"],
              host.messages.contains(where: { $0["t"] as? String == "erase" }) else {
            throw Failure("Unexpected drawing operations: \(sequence)")
        }
        for item in ink() {
            guard item["sim"] as? Bool == false, let points = item["pts"] as? [Double] else {
                throw Failure("Stroke used simulated pressure: \(item)")
            }
            let pressures = stride(from: 2, to: points.count, by: 3).map { points[$0] }
            guard let first = pressures.first, let last = pressures.last, first < 0.35, last > 0.90,
                  pressures.contains(where: { (0.6...0.87).contains($0) }) else {
                throw Failure("Pressure ramp was lost: \(pressures)")
            }
            print("Native pressure preserved in stroke:", pressures)
        }
        print("PASS: real WKWebView, paired WebSocket, pen → temporary eraser → pen")
    }
}
