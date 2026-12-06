import AppKit
import Foundation
import IOKit.hidsystem

// Build with TabletInput.swift and BridgeServer.swift. Runs without a physical tablet or Input Monitoring.
@main struct NativeChecks {
    static func check(_ condition: @autoclosure () -> Bool, _ reason: String) {
        if !condition() {
            FileHandle.standardError.write(Data(("FAIL: " + reason + "\n").utf8))
            exit(1)
        }
    }

    static func expect(_ update: TabletUpdate?, eraser: Bool, phase: String, pressure: Double) {
        guard case .sample(let point) = update else { fatalError("Missing point") }
        check(point.eraser == eraser && point.phase == phase, "Wrong tool or phase")
        check(abs(point.pressure - pressure) < 0.001, "Pressure changed")
        check(point.contact == (phase == "move" || phase == "down"), "Wrong contact")
    }

    static func checkInput() {
        var input = TabletInput()
        func event(_ type: CGEventType) -> CGEvent {
            let event = CGEvent(source: nil)!
            event.type = type
            return event
        }
        func flip(_ id: Int64, _ entering: Bool, capabilities: Int64 = 0) -> TabletUpdate? {
            let cg = event(.tabletProximity)
            cg.setIntegerValueField(.tabletProximityEventDeviceID, value: id)
            cg.setIntegerValueField(.tabletProximityEventEnterProximity, value: entering ? 1 : 0)
            cg.setIntegerValueField(.tabletProximityEventPointerType, value: Int64(NSEvent.PointingDeviceType.eraser.rawValue))
            cg.setIntegerValueField(.tabletProximityEventCapabilityMask, value: capabilities)
            return input.read(NSEvent(cgEvent: cg)!)
        }
        func point(_ id: Int64, _ p: Double, tiltX: Double = 0, tiltY: Double = 0) -> TabletUpdate? {
            let cg = event(.tabletPointer)
            cg.setIntegerValueField(.tabletEventDeviceID, value: id)
            cg.setDoubleValueField(.tabletEventPointPressure, value: p)
            cg.setDoubleValueField(.tabletEventTiltX, value: tiltX)
            cg.setDoubleValueField(.tabletEventTiltY, value: tiltY)
            cg.setIntegerValueField(.tabletEventPointButtons, value: p > 0 ? 1 : 0)
            return input.read(NSEvent(cgEvent: cg)!)
        }
        _ = flip(42, true)
        expect(point(42, 0.15), eraser: true, phase: "down", pressure: 0.15)
        expect(point(42, 0.8), eraser: true, phase: "move", pressure: 0.8)
        expect(point(42, 0), eraser: true, phase: "up", pressure: 0)
        expect(point(9, 0.4), eraser: false, phase: "down", pressure: 0.4)
        _ = flip(42, false)
        expect(point(9, 0.2), eraser: false, phase: "move", pressure: 0.2)
        guard case .mouseReset = input.read(NSEvent(cgEvent: event(.mouseMoved))!) else { fatalError("Mouse did not clear contact") }
        expect(point(42, 0.1), eraser: false, phase: "down", pressure: 0.1)
        expect(input.regularMouse(type: .leftMouseUp, time: 10), eraser: false, phase: "up", pressure: 0)
        expect(input.point(id: 42, pressure: 0.08, onTip: false, type: .mouseMoved, time: 15),
               eraser: false, phase: "hover", pressure: 0)
        expect(input.point(id: 42, pressure: 0.1, onTip: true, type: .tabletPoint, time: 20),
               eraser: false, phase: "down", pressure: 0.1)
        if case .some = input.regularMouse(type: .leftMouseDown, time: 23) { fatalError("Duplicate driver down") }
        _ = flip(42, true)
        input.clear()
        expect(point(42, 0.3), eraser: false, phase: "down", pressure: 0.3)

        func expectAngle(_ update: TabletUpdate?, _ x: Double?, _ y: Double?) {
            guard case .sample(let point) = update else { fatalError("Missing tilt sample") }
            if let x, let y, let ax = point.tiltX, let ay = point.tiltY {
                check(abs(ax - x) < 0.01 && abs(ay - y) < 0.01, "Projected axes changed sign or units")
            } else {
                check(point.tiltX == nil && point.tiltY == nil && x == nil && y == nil, "Tilt availability mismatch")
            }
        }
        expectAngle(point(9, 0.3), nil, nil)
        _ = flip(42, true, capabilities: Int64(NX_TABLET_CAPABILITY_TILTXMASK | NX_TABLET_CAPABILITY_TILTYMASK))
        expectAngle(point(42, 0.5), 0, 0)
        expectAngle(point(42, 0.9, tiltX: 0.5, tiltY: -0.25), 45, -22.5)
        expectAngle(point(42, 0), nil, nil)
        _ = flip(42, false)
        expectAngle(point(42, 0.1), nil, nil)
        // Focus changed while this pen was already in proximity.
        expectAngle(point(9, 0.3, tiltX: -0.25, tiltY: 0.5), -22.5, 45)
        expectAngle(point(9, 0.3), 0, 0)
        input.clear()
        expectAngle(point(9, 0.3), nil, nil)
    }

    static func checkContactPositions() {
        var routing = PenContactRoute()
        let window = TargetPenWindow(id: 41, bounds: CGRect(x: -1900, y: -64, width: 1800, height: 1000))
        var front: TargetPenWindow? = window, hit: CGWindowID? = window.id, inspections = 0
        let center = CGPoint(x: -1000, y: 436)
        func send(_ phase: String, at point: CGPoint, time: Double, allowed: Bool = true) -> PenWindowPosition? {
            let contact = phase == "down" || phase == "move"
            let sample = PenSample(t: time, pressure: contact ? 0.6 : 0, eraser: false, contact: contact, phase: phase)
            return routing.position(for: sample, at: point, allowed: allowed, now: time,
                                    hit: { hit }, front: { inspections += 1; return front })
        }
        check(send("hover", at: center, time: 0) == nil && inspections == 0, "Hover inspected windows")
        let down = send("down", at: center, time: 1)
        check(down?.u == 0.5 && down?.v == 0.5 && down?.w == 1800 && down?.h == 1000, "Wrong window coordinates")
        for i in 1...10 {
            check(send("move", at: center, time: 1 + Double(i) / 200) != nil, "Valid stroke was interrupted")
        }
        check(inspections == 1, "Inspected window list at tablet sample rate")
        hit = 62 // Another app, a menu, popover or a second MarginNote window.
        check(send("move", at: center, time: 1.06) == nil, "Covered window accepted input")
        hit = window.id
        check(send("move", at: center, time: 1.07) == nil, "Re-entered after losing window")
        check(send("down", at: center, time: 2) != nil, "Failed to start next stroke")
        front = TargetPenWindow(id: window.id, bounds: window.bounds.offsetBy(dx: 12, dy: 0))
        check(send("move", at: center, time: 2.12) == nil, "Continued across window move")
        front = window
        let outside = CGPoint(x: window.bounds.minX - 1, y: center.y)
        check(send("down", at: outside, time: 3) == nil, "Outside contact was routed")
        check(send("move", at: center, time: 3.1) == nil, "Stroke started after entering mid-contact")
        check(send("down", at: center, time: 4, allowed: false) == nil, "Modified down was routed")
        _ = send("down", at: center, time: 5)
        check(send("up", at: center, time: 5.1) == nil && routing.window == nil, "Up exposed location")
        check(!PenContactRoute.permits(type: .rightMouseDown, flags: [], buttons: 1), "Barrel click routed")
        check(!PenContactRoute.permits(type: .tabletPoint, flags: .maskControl, buttons: 1), "Modifier routed")
        check(!PenContactRoute.permits(type: .tabletPoint, flags: [], buttons: 3), "Auxiliary tablet button routed")
        check(PenContactRoute.permits(type: .tabletPoint, flags: [], buttons: 1), "Ordinary tip was blocked")
        // AppKit on a secondary screen may report window number zero at a
        // clear point. In that case only unobstructed parts of the CG window pass.
        hit = nil
        front = TargetPenWindow(id: window.id, bounds: window.bounds, coveringWindows: [
            CGRect(x: center.x - 10, y: center.y - 20, width: 20, height: 40)
        ])
        check(send("down", at: center, time: 6) == nil, "Unknown hit over a popover was routed")
        let clearPoint = CGPoint(x: center.x + 100, y: center.y)
        check(send("down", at: clearPoint, time: 7)?.v == 0.5, "Uncovered external-screen contact was blocked")
        front = TargetPenWindow(id: window.id, bounds: window.bounds, coveringWindows: [window.bounds])
        check(send("move", at: clearPoint, time: 7.12) == nil, "New foreground overlay was ignored")
        let cg = CGEvent(source: nil)!
        cg.type = .leftMouseDragged
        cg.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: 53)
        check(TargetPenWindow.hit(at: center, event: cg) == 53, "Ignored explicit event window")
    }

    @MainActor static func testNetwork(port: UInt16, token: String, server: BridgeServer) async throws {
        let endpoint = URL(string: "ws://127.0.0.1:\(port)")!
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        func client() -> URLSessionWebSocketTask {
            let task = session.webSocketTask(with: endpoint)
            task.resume()
            return task
        }
        func json(_ task: URLSessionWebSocketTask) async throws -> [String: Any] {
            guard case .string(let text) = try await task.receive(),
                  let obj = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
            else { fatalError("Expected JSON text frame") }
            return obj
        }
        server.setMonitoring(false, permissionGranted: false)
        let unauthorized = client()
        let paired = client()
        try await paired.send(.string("{\"token\":\"\(token)\"}"))
        let ready = try await json(paired)
        check(ready["ready"] as? Bool == true && ready["monitoring"] as? Bool == false
              && ready["inputMonitoringGranted"] as? Bool == false, "Failed pairing or permission status")
        server.setMonitoring(false, permissionGranted: true)
        let unavailable = try await json(paired)
        check(unavailable["monitoring"] as? Bool == false && unavailable["inputMonitoringGranted"] as? Bool == true,
              "Missed granted permission with an unavailable tap")
        server.setMonitoring(true, permissionGranted: true)
        let status = try await json(paired)
        check(status["monitoring"] as? Bool == true && status["inputMonitoringGranted"] as? Bool == true,
              "Missing event tap recovery")
        let sample = PenSample(t: 1234, pressure: 0.3125, eraser: true, contact: true, phase: "down")
        server.publish(.sample(sample))
        let obj = try await json(paired)
        check(Set(obj.keys) == ["t", "pressure", "eraser", "contact", "phase"], "Unexpected exposed fields")
        check(obj["pressure"] as? Double == 0.3125 && obj["eraser"] as? Bool == true, "Sample mismatch")
        var located = sample
        located.pos = PenWindowPosition(u: 0.2, v: 0.8, w: 900, h: 600)
        located.tiltX = 0
        located.tiltY = -37.5
        server.publish(.sample(located))
        let positioned = try await json(paired)
        let position = positioned["pos"] as? [String: Double]
        check(position == ["u": 0.2, "v": 0.8, "w": 900, "h": 600], "Unexpected positional payload")
        check(positioned["tiltX"] as? Double == 0 && positioned["tiltY"] as? Double == -37.5, "Tilt lost in transport")
        server.publish(.reset)
        let reset = try await json(paired)
        check(reset["reset"] as? Bool == true, "Failed reset")
        try await unauthorized.send(.string(#"{"token":"wrong"}"#))
        do {
            _ = try await unauthorized.receive()
            fatalError("Unpaired socket received data")
        } catch { /* Expected close, without telemetry. */ }
        paired.cancel(with: .normalClosure, reason: nil)
        print("PASS: native pressure, tilt axes, eraser identity, mouse reset, WebSocket pairing and isolation")
    }

    static func main() throws {
        checkInput()
        checkContactPositions()
        let token = UUID().uuidString
        let server = try BridgeServer(port: 0, token: token)
        let timeout = DispatchWorkItem { fatalError("Native checks timed out") }
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
        server.onFailure = { error in fatalError(error.localizedDescription) }
        server.onReady = {
            guard let port = server.boundPort else { fatalError("Missing bound port") }
            Task { @MainActor in
                do {
                    try await testNetwork(port: port, token: token, server: server)
                    timeout.cancel()
                    exit(0)
                } catch { fatalError(error.localizedDescription) }
            }
        }
        server.start()
        RunLoop.main.run()
    }
}
