import AppKit
import Foundation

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
        func flip(_ id: Int64, _ entering: Bool) -> TabletUpdate? {
            let cg = event(.tabletProximity)
            cg.setIntegerValueField(.tabletProximityEventDeviceID, value: id)
            cg.setIntegerValueField(.tabletProximityEventEnterProximity, value: entering ? 1 : 0)
            cg.setIntegerValueField(.tabletProximityEventPointerType, value: Int64(NSEvent.PointingDeviceType.eraser.rawValue))
            return input.read(NSEvent(cgEvent: cg)!)
        }
        func point(_ id: Int64, _ p: Double) -> TabletUpdate? {
            let cg = event(.tabletPointer)
            cg.setIntegerValueField(.tabletEventDeviceID, value: id)
            cg.setDoubleValueField(.tabletEventPointPressure, value: p)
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
        server.setMonitoring(false)
        let unauthorized = client()
        let paired = client()
        try await paired.send(.string("{\"token\":\"\(token)\"}"))
        let ready = try await json(paired)
        check(ready["ready"] as? Bool == true && ready["monitoring"] as? Bool == false, "Failed pairing or permission status")
        server.setMonitoring(true)
        let status = try await json(paired)
        check(status["monitoring"] as? Bool == true, "Missing permission change")
        let sample = PenSample(t: 1234, pressure: 0.3125, eraser: true, contact: true, phase: "down")
        server.publish(.sample(sample))
        let obj = try await json(paired)
        check(Set(obj.keys) == ["t", "pressure", "eraser", "contact", "phase"], "Unexpected exposed fields")
        check(obj["pressure"] as? Double == 0.3125 && obj["eraser"] as? Bool == true, "Sample mismatch")
        server.publish(.reset)
        let reset = try await json(paired)
        check(reset["reset"] as? Bool == true, "Failed reset")
        try await unauthorized.send(.string(#"{"token":"wrong"}"#))
        do {
            _ = try await unauthorized.receive()
            fatalError("Unpaired socket received data")
        } catch { /* Expected close, without telemetry. */ }
        paired.cancel(with: .normalClosure, reason: nil)
        print("PASS: native pressure, eraser identity, mouse reset, WebSocket pairing and isolation")
    }

    static func main() throws {
        checkInput()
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
