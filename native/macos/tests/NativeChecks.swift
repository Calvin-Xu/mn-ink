import AppKit
import Foundation
import ImageIO
import IOKit.hidsystem
import MachO
import PencilKit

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

    static func checkNativeDrawing(_ data: Data) throws {
        let d = try PKDrawing(data: data)
        check(d.strokes.count == 2, "The lines must remain two independently editable PencilKit strokes")
        if #available(macOS 14.0, *) {
            check(d.requiredContentVersion == .version1, "Simple ink should work with the oldest PencilKit content format")
        }
        let line = d.strokes[0], dot = d.strokes[1]
        check(line.ink.inkType == .pen && dot.ink.inkType == .marker && line.path.count == 2, "Incorrect tool or geometry")
        guard let color = line.ink.color.usingColorSpace(.sRGB) else { fatalError("Expected sRGB color") }
        check(color.redComponent > 0.99 && abs(color.greenComponent - 136.0/255) < 0.01, "Lost stroke color")
        check(abs(line.path[0].force - 0.2) < 0.01 && abs(line.path[1].force - 0.88) < 0.01, "Lost pressure")
        check(abs(line.path[1].size.width - 7) < 0.02 && abs(line.path[1].size.height - 3) < 0.02, "Lost nib width")
        check(abs(line.path[1].altitude - Double.pi/4) < 0.01 &&
              abs(sin(line.path[1].azimuth) + 1) < 0.001 && abs(cos(line.path[1].azimuth)) < 0.01, "Lost projected tilt")
        check(dot.path.count == 1 && dot.path[0].location.x == 44 && dot.path[0].location.y == 9,
              "Lost a dot or changed the selection's relative geometry")
        check(abs(dot.path[0].opacity - 0.7) < 0.01 && abs(dot.path[0].altitude - Double.pi/2) < 0.01,
              "Lost opacity or synthesized non-upright tilt")
    }

    @available(macOS 13.0, *)
    static func checkPreview() throws {
        func pixels(_ image: CGImage, over base: CGImage? = nil) -> [UInt8] {
            let width = image.width, height = image.height
            var bytes = [UInt8](repeating: 0, count: width * height * 4)
            bytes.withUnsafeMutableBytes { buffer in
                let ctx = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                    bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                let rect = CGRect(x: 0, y: 0, width: width, height: height)
                if let base { ctx.draw(base, in: rect) }
                ctx.draw(image, in: rect)
            }
            return bytes
        }
        let crop = NativePenPreview.Rect(x: -8, y: 84, width: 70, height: 42), scale = 2.0
        for kind in ["pen", "pencil", "marker"] {
            let stroke = NativeHandwriting.Stroke(ink: kind, color: "#000000", opacity: 0.75,
                pts: [0, 94, 0.25, 3, 3, 12, 96, 0.75, 8, 8, 26, 98, 0.5, 5, 5, 40, 96, 0.25, 3, 3],
                tilt: [0, 0, 20, -8, 12, -14, 0, 0], seed: 0)
            let addition = try NativeHandwriting.positionedStroke([stroke], at: .init(x: 320, y: -130))
            let (_, saved) = try NativeHandwriting.append(addition, to: PKDrawing())
            let reopened = try PKDrawing(data: saved)
            check(reopened.strokes[0].randomSeed == 0, "Native save changed the preview's zero texture seed")
            for mode in ["light", "dark"] {
                let params = NativePenPreview.Parameters(stroke: stroke, rect: crop, scale: scale, seed: nil, appearance: mode)
                let request = NativePenPreview.Request(id: "test", seq: 7, parameters: params)
                let png = try NativePenPreview.render(request).image!
                let source = CGImageSourceCreateWithData(png as CFData, nil)!
                let raster = CGImageSourceCreateImageAtIndex(source, 0, nil)!
                check(raster.width == 140 && raster.height == 84, "Preview scale mismatch")
                let actual = pixels(raster)
                let appearance = NSAppearance(named: mode == "dark" ? .darkAqua : .aqua)!
                var expected = [UInt8]()
                appearance.performAsCurrentDrawingAppearance {
                    let rect = CGRect(x: crop.x + 320, y: crop.y - 130, width: crop.width, height: crop.height)
                    expected = pixels(reopened.image(from: rect, scale: scale).cgImage(forProposedRect: nil, context: nil, hints: nil)!)
                }
                let painted = stride(from: 3, to: actual.count, by: 4).filter { actual[$0] > 8 }
                check(!painted.isEmpty && actual[3] == 0 && actual.last == 0, "Preview must contain ink over transparent paper")
                let colored = painted.contains { actual[$0 - 3] > 8 }
                check(colored == (mode == "dark"), "PencilKit preview used the wrong document appearance")
                let diff = zip(actual, expected).map { abs(Int($0) - Int($1)) }
                // PencilKit rounds some coordinates on native serialization.
                // Compare coverage and texture of the same persisted native stroke.
                let totalInk = painted.reduce(0) { $0 + Int(actual[$1]) }
                check(diff.reduce(0, +) <= max(30, totalInk / 10),
                      "Preview diverged from reopened native \(kind) in \(mode): delta \(diff.reduce(0,+)) for \(totalInk) alpha")
            }
        }
        print("PASS: native pen, pencil and marker preview match reopened translated strokes in light and dark appearance")
        let basePen = NativeHandwriting.Stroke(ink: "pen", color: "#b01070", opacity: 1,
            pts: [0,10,0.5,6,6, 10,10,0.5,6,6, 20,10,0.5,6,6], tilt: nil, seed: 2)
        let marker = NativeHandwriting.Stroke(ink: "marker", color: "#ffbc12", opacity: 0.45,
            pts: [10,0,0.5,6,6, 10,10,0.5,6,6, 10,20,0.5,6,6], tilt: nil, seed: 8)
        let origin = NativeHandwriting.Origin(x: 42.5, y: 80)
        let base = try NativeHandwriting.positionedStroke([basePen], at: origin)
        let addition = try NativeHandwriting.positionedStroke([marker], at: origin)
        let params = NativePenPreview.Parameters(stroke: marker, rect: .init(x: -3, y: -3, width: 26, height: 26),
            scale: 2, seed: nil, appearance: "light", baseRevision: "test", origin: origin)
        let request = NativePenPreview.Request(id: "marker", seq: 1, parameters: params)
        let composite = try NativePenPreview.render(request, markerBase: base)
        let alone = try NativePenPreview.render(request)
        check(composite.composited == true && alone.composited == nil, "Missing marker preview compositing signal")
        func decode(_ frame: NativePenPreview.Reply) -> CGImage {
            CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithData(frame.image! as CFData, nil)!, 0, nil)!
        }
        NSAppearance(named: .aqua)!.performAsCurrentDrawingAppearance {
            let r = CGRect(x: origin.x-3, y: origin.y-3, width: 26, height: 26)
            func crop(_ drawing: PKDrawing) -> CGImage {
                drawing.image(from: r, scale: 2).cgImage(forProposedRect: nil, context: nil, hints: nil)!
            }
            let backdrop = crop(base), truth = pixels(crop(base.appending(addition)))
            let corrected = pixels(decode(composite), over: backdrop), ordinary = pixels(decode(alone), over: backdrop)
            let maxDiff = zip(truth, corrected).map { abs(Int($0)-Int($1)) }.max()!
            check(maxDiff <= 3 && zip(truth,ordinary).contains { abs(Int($0)-Int($1)) > 18 },
                  "Overlapping translucent marker did not reproduce native ink (delta \(maxDiff))")
        }
        var local = params
        local.baseRevision = nil
        var cache: NativePenPreview.Backdrop?
        local.backdrop = .init(region: .init(x: 32, y: 70, width: 48, height: 48),
                               data: base.dataRepresentation(), encoding: "pencilKit")
        let bootstrap = NativePenPreview.Request(id:"local", seq:1, parameters:local)
        guard let tile = NativePenPreview.backdrop(for: bootstrap, cached: &cache) else { fatalError("Missing marker tile") }
        let blended = try NativePenPreview.render(bootstrap, markerBase: tile.drawing, coverage: tile.region)
        check(blended.composited == true && pixels(decode(blended)) == pixels(decode(composite)),
              "Contact-local marker pixels differ from the complete native backdrop")
        local.backdrop = .init(region:nil, data:nil, encoding:nil)
        let follow = NativePenPreview.Request(id:"local", seq:2, parameters:local)
        check(NativePenPreview.backdrop(for: follow, cached: &cache) != nil, "Second frame re-requested marker data")
        let foreign = NativePenPreview.Request(id:"another-contact", seq:3, parameters:local)
        check(NativePenPreview.backdrop(for: foreign, cached: &cache) == nil, "A different marker used stale underlay")
        let outside = try NativePenPreview.render(follow, markerBase: tile.drawing,
            coverage:CGRect(x:origin.x, y:origin.y, width:16, height:16))
        check(outside.composited == nil && pixels(decode(outside)) == pixels(decode(alone)),
              "A preview extending outside its known region included unverified marker blending")
        let dense = PKDrawing(strokes: Array(repeating: base.strokes[0], count: 17))
        let densePreview = try NativePenPreview.render(request, markerBase: dense)
        check(densePreview.composited == nil && densePreview.image != nil, "Crowded marker crop should use standalone ink")
        print("PASS: marker preview reproduces native overlap and falls back within its rendering budget")
    }

    static func archiveForBody(_ body: Data) throws -> Data {
        let template = try NSKeyedArchiver.archivedData(withRootObject: PKDrawing() as PKDrawingReference, requiringSecureCoding: true)
        var plist = try PropertyListSerialization.propertyList(from: template, format: nil) as! [String: Any]
        var list = plist["$objects"] as! [Any], root = list[1] as! [String: Any]
        root["$0"] = body
        list[1] = root
        plist["$objects"] = list
        return try PropertyListSerialization.data(fromPropertyList: plist, format: .binary, options: 0)
    }

    static func drawingFromBody(_ body: Data) throws -> PKDrawing {
        try NSKeyedUnarchiver.unarchivedObject(ofClass: PKDrawingReference.self, from: archiveForBody(body))! as PKDrawing
    }

    @available(macOS 14.0, *)
    static func checkMixedNativeEdits() throws {
        // Create native fountain-pen ink independently of the tablet encoder.
        // Two islands of a single mask represent the remaining parts of a stroke.
        let points = (0..<8).map { i in
            PKStrokePoint(location: CGPoint(x: i * 8, y: 5), timeOffset: Double(i) / 90,
                          size: CGSize(width: 3 + i, height: 2), opacity: 0.8,
                          force: 0.1 + CGFloat(i) / 10, azimuth: 1.2, altitude: 0.8,
                          secondaryScale: 0.7)
        }
        let mask = NSBezierPath(rect: CGRect(x: -2, y: -4, width: 22, height: 20))
        mask.appendRect(CGRect(x: 36, y: -4, width: 24, height: 20))
        let transform = CGAffineTransform(translationX: 625120, y: 626000).rotated(by: 0.3)
        let ink = PKInk(.fountainPen, color: NSColor(srgbRed: 0.2, green: 0.7, blue: 0.4, alpha: 1))
        let authored = PKStroke(ink: ink, path: PKStrokePath(controlPoints: points, creationDate: Date()),
                                transform: transform, mask: mask, randomSeed: 323)
        let tablet = NativeHandwriting.Stroke(ink: "pencil", color: "#ca2636", opacity: 1,
                                              pts: [0, 0, 0.2, 2, 1, 10, 8, 0.9, 8, 3], tilt: [0, 0, 0, -45])
        func desktopAppend(to drawing: PKDrawing) throws -> PKDrawing {
            let archive = try NSKeyedArchiver.archivedData(withRootObject: drawing as PKDrawingReference, requiringSecureCoding: true)
            let addition = try NativeHandwriting.positionedStroke([tablet], at: .init(x: 625130, y: 626040))
            let (_, body) = try NativeHandwriting.append(addition, to: NativeHandwriting.loadMap(archive))
            return try drawingFromBody(body)
        }
        func checkAuthoredInk(_ stroke: PKStroke) {
            if #available(macOS 27.0, *) { check(stroke.id == authored.id, "Changed existing native stroke identity") }
            check(stroke.ink.inkType == .fountainPen && stroke.randomSeed == 323, "Lost native ink type or texture seed")
            let color = stroke.ink.color.usingColorSpace(.sRGB)!
            check(abs(color.redComponent - 0.2) < 0.01 && abs(color.greenComponent - 0.7) < 0.01 &&
                  abs(color.blueComponent - 0.4) < 0.01, "Changed existing native ink color")
            check(stroke.mask?.contains(CGPoint(x: 8, y: 5)) == true && stroke.mask?.contains(CGPoint(x: 28, y: 5)) == false &&
                  stroke.mask?.contains(CGPoint(x: 48, y: 5)) == true, "Lost a partially erased native stroke")
            check(stroke.path.count == points.count, "Lost native control points")
            for (source, stored) in zip(points, stroke.path) {
                let a = source.location.applying(transform), b = stored.location.applying(stroke.transform)
                check(hypot(a.x - b.x, a.y - b.y) < 0.125, "Moved transformed native ink")
                check(abs(stored.force - source.force) < 0.01 && abs(stored.altitude - source.altitude) < 0.025 &&
                      abs(stored.azimuth - source.azimuth) < 0.025 && abs(stored.secondaryScale - source.secondaryScale) < 0.02,
                      "Changed native stylus samples")
            }
        }
        let first = try desktopAppend(to: PKDrawing(strokes: [authored]))
        check(first.strokes.count == 2, "Mixed drawing did not reopen with two editable strokes")
        check(first.requiredContentVersion == authored.requiredContentVersion, "Changed the native ink content version")
        checkAuthoredInk(first.strokes[0])
        if #available(macOS 27.0, *) {
            func erase(_ drawing: PKDrawing, x: CGFloat, y: CGFloat = 5,
                       mode: String = "whole", markerOnly: Bool = false) throws -> PKDrawing? {
                let p = CGPoint(x: x, y: y).applying(transform)
                let eraser = NativeHandwriting.Eraser(pts: [p.x, p.y], radius: 2, mode: mode, markerOnly: markerOnly)
                let result = try NativeHandwriting.erase(NativeHandwriting.eraserPath(eraser), from: drawing)
                return try result.map { try drawingFromBody($0.1) }
            }
            let gap = try erase(first, x: 28)
            check(gap == nil, "Erasing a previously removed gap deleted visible ink")
            // One gesture touches the underlying brush in its gap and crosses
            // the oversized clipping mask elsewhere, without touching any ink.
            let aroundGap = [CGPoint(x: 28, y: 5), CGPoint(x: 28, y: 14), CGPoint(x: 10, y: 14)]
                .map { $0.applying(transform) }.flatMap { [Double($0.x), Double($0.y)] }
            let throughWhitespace = try NativeHandwriting.eraserPath(.init(pts: aroundGap, radius: 1))
            let missed = try NativeHandwriting.erase(throughWhitespace, from: first)
            check(missed == nil, "Crossing whitespace and a masked gap removed native ink")
            let filtered = try erase(first, x: 12, markerOnly: true)
            check(filtered == nil, "Marker-only eraser removed ordinary handwriting")
            guard let removed = try erase(first, x: 12) else { fatalError("Missed a transformed native stroke") }
            check(removed.strokes.map(\.id) == [first.strokes[1].id], "Whole erasure lost an unrelated stroke")
            guard let trimmed = try erase(first, x: 12, mode: "partial") else { fatalError("Failed partial erase") }
            check(trimmed.strokes.contains { $0.id == first.strokes[1].id }, "Partial erasure removed untouched native ink")
            let repeated = try erase(trimmed, x: 12, mode: "partial")
            check(repeated == nil, "A second pass over erased ink changed the drawing")
            guard let remaining = try erase(trimmed, x: 48) else { fatalError("Lost another visible island after partial erase") }
            check(remaining.strokes.count < trimmed.strokes.count && remaining.strokes.contains { $0.id == first.strokes[1].id },
                  "Failed whole removal after partial erase")
            check(remaining.strokes.allSatisfy { survivor in trimmed.strokes.contains { $0.id == survivor.id } },
                  "Renamed an untouched native island")
            let tabletHit = CGPoint(x: 625135, y: 626044).applying(transform.inverted())
            guard let onlyAuthored = try erase(first, x: tabletHit.x, y: tabletHit.y) else {
                fatalError("Missed tablet ink beside a native stroke")
            }
            check(onlyAuthored.strokes.count == 1, "Erasing tablet ink also removed an unrelated native brush")
            checkAuthoredInk(onlyAuthored.strokes[0])
            print("PASS: whole/partial rear-eraser edits respect transformed PencilKit masks, holes and untouched IDs")
        }

        // A recognized versioned header alone must never open as a blank map.
        let incomplete = try archiveForBody(Data([0x77, 0x72, 0x64, 0xf0]))
        do {
            _ = try NativeHandwriting.loadMap(incomplete)
            fatalError("Accepted truncated native drawing")
        } catch NativeHandwriting.Failure.invalidDrawing {}

        // Simulate a native lasso move of the XPPen stroke, followed by a fresh
        // snapshot on the Mac. Future desktop writes must preserve that edit.
        var moved = first.strokes[1]
        moved.transform = moved.transform.concatenating(CGAffineTransform(translationX: 12, y: -45))
        let second = try desktopAppend(to: PKDrawing(strokes: [first.strokes[0], moved]))
        check(second.strokes.count == 3, "Lost an edit after alternating native and desktop input")
        checkAuthoredInk(second.strokes[0])
        let retained = second.strokes[1]
        if #available(macOS 27.0, *) { check(moved.id == retained.id, "Replaced a natively edited XPPen stroke") }
        let p = retained.path[0].location.applying(retained.transform)
        check(p == CGPoint(x: 625142, y: 625995), "Reverted a native lasso move")
        check(abs(retained.path[1].force - 0.9) < 0.01 && abs(retained.path[1].altitude - .pi / 4) < 0.025 &&
              abs(sin(retained.path[1].azimuth) + 1) < 0.001, "Lost XPPen pressure or tilt after native editing")
        print("PASS: mixed native and tablet edits preserve partial erasure, transformed geometry, ink, pressure and tilt")
    }

    @MainActor static func testNetwork(port: UInt16, token: String, server: BridgeServer, largeMap: Data) async throws {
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
        // Only a unique test pasteboard is touched, even when the network path succeeds.
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        server.writeNativeDrawing = { try NativeHandwriting.write($0, to: board) }
        server.setMonitoring(false, permissionGranted: false)
        let unauthorized = client()
        let paired = client()
        try await paired.send(.string("{\"token\":\"\(token)\"}"))
        let ready = try await json(paired)
        check(ready["ready"] as? Bool == true && ready["monitoring"] as? Bool == false
              && ready["inputMonitoringGranted"] as? Bool == false, "Failed pairing or permission status")
        check(ready["nativeHandwriting"] as? Bool == true, "Missing explicit copy capability")
        check((ready["paneChecks"] as? [[String:String]])?.isEmpty == true, "Unpaired or own status exposed")
        var health: BridgeServer.HealthReport?
        server.onHealthChange = { health = $0 }
        try await paired.send(.string(#"{"nativeHealth":"layer","addon":"0.5.33"}"#))
        for _ in 0..<100 where health == nil { try await Task.sleep(nanoseconds: 10_000_000) }
        check(health?.nativeHealth == .layer, "Layer warning missing")
        let otherPane = client()
        try await otherPane.send(.string("{\"token\":\"\(token)\"}"))
        let otherReady = try await json(otherPane)
        check(otherReady["paneChecks"] as? [[String:String]] == [["code":"layer","addon":"0.5.33"]], "Missing peer check")
        try await otherPane.send(.string(#"{"nativeHealth":"","addon":"0.5.33"}"#))
        for _ in 0..<100 where server.checkedPanes != 2 { try await Task.sleep(nanoseconds: 10_000_000) }
        check(server.checkedPanes == 2 && health?.nativeHealth == .layer, "A healthy pane hid another pane's warning")
        otherPane.cancel(with: .normalClosure, reason: nil)
        try await paired.send(.string(#"{"nativeHealth":"","addon":"0.5.33"}"#))
        for _ in 0..<100 where health?.nativeHealth != .healthy { try await Task.sleep(nanoseconds: 10_000_000) }
        check(health?.nativeHealth == .healthy, "Warning did not clear on successful recheck")
        print("PASS: bridge reports both pane checks without masking a failure or sharing study details")
        check(ready["mapTransfer"] as? Bool == true, "Missing native stroke encoder capability")
        check(ready["nativeDelta"] as? Bool == true && ready["nativePatch"] as? Bool == true &&
              ready["canonicalLimit"] as? Int == NativeMapTransfer.canonicalBudget, "Missing handwriting transfer capabilities")
        if #available(macOS 13.0, *) {
            check(ready["penPreview"] as? Bool == true, "Missing native preview capability")
            check(ready["nativeCompare"] as? Bool == true, "Missing read-only recovery capability")
            let previewStroke: [String: Any] = ["ink": "pencil", "color": "#112233", "opacity": 1,
                                                 "pts": [13, 14, 0.5, 4, 4, 27, 18, 0.8, 7, 7], "seed": 19]
            for (seq, width) in [40, 4097, 40, 40].enumerated() {
                var command: [String: Any] = ["id": "frame", "seq": seq, "stroke": previewStroke,
                    "rect": ["x": 0, "y": 0, "width": width, "height": 40], "scale": 1]
                if seq == 2 { command["seed"] = -1 }
                let bytes = try JSONSerialization.data(withJSONObject: ["penPreview": command])
                try await paired.send(.string(String(decoding: bytes, as: UTF8.self)))
                let frame = try await json(paired)["penPreview"] as? [String: Any]
                check(frame?["id"] as? String == "frame" && frame?["seq"] as? Int == seq, "Missing correlated preview")
                if width > 4096 || seq == 2 {
                    check(frame?["error"] is String && frame?["image"] == nil, "Oversize or malformed preview accepted")
                } else {
                    let png = (frame?["image"] as? String).flatMap { Data(base64Encoded: $0) }
                    check(png?.starts(with: [0x89, 0x50, 0x4E, 0x47]) == true, "Expected inline native preview PNG")
                }
            }
            // The previous pane can still be rendering its final frame when
            // the first contact lands in the other pane.
            let otherPane = client()
            try await otherPane.send(.string("{\"token\":\"\(token)\"}"))
            _ = try await json(otherPane)
            let command: [String: Any] = ["id": "panes", "seq": 4, "stroke": previewStroke,
                "rect": ["x": 0, "y": 0, "width": 800, "height": 600], "scale": 1]
            let bytes = try JSONSerialization.data(withJSONObject: ["penPreview": command])
            let frame = URLSessionWebSocketTask.Message.string(String(decoding: bytes, as: UTF8.self))
            async let first: Void = paired.send(frame)
            async let second: Void = otherPane.send(frame)
            _ = try await (first, second)
            for pane in [paired, otherPane] {
                let result = try await json(pane)["penPreview"] as? [String: Any]
                check(result?["image"] is String, "A concurrent pane lost its first preview")
            }
            otherPane.cancel(with: .normalClosure, reason: nil)
        }
        if #available(macOS 27.0, *) { check(ready["nativeErase"] as? Bool == true, "Missing rear eraser capability") }
        let strokes = ##"[{"ink":"pen","color":"#FF8822","opacity":1,"pts":[0,0,0.2,2,1,16,2,0.88,7,3],"tilt":[0,0,0,-45]},{"ink":"marker","color":"#119977","opacity":0.7,"pts":[44,9,0.5,3,3]}]"##
        func copy(_ strokeList: String) async throws -> [String: Any] {
            let message = #"{"copyNativeHandwriting":{"id":"fixture-1","strokes":"# + strokeList + "}}"
            try await paired.send(.string(message))
            let response = try await json(paired)
            guard let result = response["nativeHandwritingResult"] as? [String: Any],
                  result["id"] as? String == "fixture-1" else { fatalError("Missing correlated copy reply") }
            return result
        }
        let before = board.changeCount
        let background = try await copy(strokes)
        check(background["ok"] as? Bool == false && board.changeCount == before, "Clipboard changed in another app")
        var focusChecks = 0
        server.mayCopyNativeDrawing = { focusChecks += 1; return focusChecks == 1 }
        let changedFocus = try await copy(strokes)
        check(changedFocus["ok"] as? Bool == false && board.changeCount == before, "Lost focus during copy")
        server.mayCopyNativeDrawing = { true }
        for invalid in ["[]", strokes.replacingOccurrences(of: "#FF8822", with: "purple"),
                        strokes.replacingOccurrences(of: "0.88,7", with: "1.88,7"),
                        strokes.replacingOccurrences(of: "0,-45", with: "0,-91"),
                        strokes.replacingOccurrences(of: "0.2,2,1", with: "0.2,-1,1"),
                        strokes.replacingOccurrences(of: "0.2,2,1", with: "0.2,2")] {
            let result = try await copy(invalid)
            check(result["ok"] as? Bool == false && board.changeCount == before, "Invalid samples replaced the clipboard")
        }
        let sibling = client()
        try await sibling.send(.string("{\"token\":\"\(token)\"}"))
        _ = try await json(sibling)
        let single = ##"[{"ink":"pen","color":"#FF8822","opacity":1,"pts":[0.125,0.5,0.2,2,1,16.75,2,0.88,7,3],"tilt":[0,0,0,-45]}]"##
        func send(_ command: [String: Any], to client: URLSessionWebSocketTask) async throws {
            let data = try JSONSerialization.data(withJSONObject: ["mapTransfer": command], options: [.withoutEscapingSlashes])
            try await client.send(.string(String(decoding: data, as: UTF8.self)))
        }
        func reply(_ client: URLSessionWebSocketTask, _ id: String) async throws -> [String: Any] {
            guard let result = try await json(client)["mapTransfer"] as? [String: Any], result["id"] as? String == id
            else { fatalError("Missing correlated map transfer reply") }
            return result
        }
        func start(_ id: String, _ strokeJSON: String = single, _ revision: String? = nil) throws -> [String: Any] {
            var command: [String: Any] = ["id": id, "op": "start", "size": 0,
                                          "origin": ["x": 625120.25, "y": 626000.125],
                                          "strokes": try JSONSerialization.jsonObject(with: Data(strokeJSON.utf8))]
            if let revision { command["baseRevision"] = revision }
            return command
        }
        func transfer(_ id: String, _ archive: Data?, revision: String? = nil,
                      command: [String: Any]? = nil, client: URLSessionWebSocketTask? = nil,
                      raw: Bool = false) async throws -> (PKDrawing, String) {
            let peer = client ?? paired
            try await send(command ?? start(id, single, revision), to: peer)
            var current = try await reply(peer, id)
            if let archive {
                for (index, offset) in stride(from: 0, to: archive.count, by: NativeMapTransfer.chunkSize).enumerated() {
                    check(current["op"] as? String == "needBase" && current["index"] as? Int == index, "Missed base request")
                    let end = min(offset + NativeMapTransfer.chunkSize, archive.count)
                    var slice: [String: Any] = ["op": "base", "id": id, "size": archive.count, "index": index,
                                                "data": archive[offset..<end].base64EncodedString()]
                    if raw {
                        if index == 0 { check(current["rawDrawingLimit"] as? Int == NativeHandwriting.archiveLimit,
                                              "Raw upload offered without a matching byte budget") }
                        slice["encoding"] = "pencilKit"
                    }
                    try await send(slice, to: peer)
                    current = try await reply(peer, id)
                }
            }
            guard current["op"] as? String == "result", let count = current["size"] as? Int,
                  let newRevision = current["revision"] as? String, current["data"] == nil else {
                fatalError("Expected native map metadata: " + String(describing: current["error"] ?? current["op"]))
            }
            var output = Data()
            for (index, offset) in stride(from: 0, to: count, by: NativeMapTransfer.chunkSize).enumerated() {
                try await send(["op":"read", "id":id, "index":index], to: peer)
                let chunk = try await reply(peer, id)
                guard chunk["op"] as? String == "chunk", chunk["index"] as? Int == index,
                      let text = chunk["data"] as? String, let bytes = Data(base64Encoded: text),
                      bytes.count == min(count - offset, NativeMapTransfer.chunkSize) else {
                    fatalError("Truncated native map chunk")
                }
                output.append(bytes)
            }
            let map = try drawingFromBody(output)
            try await send(["op":"finish", "id":id], to: peer)
            return (map, newRevision)
        }
        let manualWriter = server.writeNativeDrawing
        server.writeNativeDrawing = nil
        server.mayCopyNativeDrawing = { fatalError("Pure map streaming must not require foreground clipboard access") }
        let empty = try NSKeyedArchiver.archivedData(withRootObject: PKDrawing() as PKDrawingReference, requiringSecureCoding: true)
        if #available(macOS 13.0, *) {
            var query = try start("recover", ##"[{"ink":"pen","seed":9,"color":"#107080","opacity":1,"pts":[0,0,0.6,1,1]}]"##)
            query["op"] = "compare"
            query["patch"] = true
            try await send(query, to: paired)
            let need = try await reply(paired, "recover")
            check(need["op"] as? String == "needBase", "Recovery skipped the current drawing")
            try await send(["op":"base", "id":"recover", "index":0, "size":empty.count,
                            "data":empty.base64EncodedString()], to: paired)
            let compared = try await reply(paired, "recover")
            check(compared["op"] as? String == "compared" && compared["match"] as? String == "absent" &&
                  compared["canonical"] as? Bool == true && compared["revision"] is String && compared["data"] == nil,
                  "Missing read-only recovery response on the paired socket")
        }
        // MarginNote's keyed archiver can round this original 91.1-point nib
        // down to 91.0 before the helper even sees it. Exercise a cache miss.
        let pressurePen = NativeHandwriting.Stroke(ink: "pen", color: "#077f8e", opacity: 1,
            pts: [0,0,0.15,8,4, 10,10,0.95,91.1,41.0860993, 20,12,0.5,9,5], tilt: [0,4,36,40,23,11])
        let authored = try NativeHandwriting.positionedStroke([pressurePen], at: .init(x: 625000, y: 626000))
        let canonical = authored.dataRepresentation(), originalNib = try PKDrawing(data: canonical).strokes[0].path[1]
        let (preserved, authoredRevision) = try await transfer("uncached-full-precision", canonical, raw: true)
        let mergedNib = preserved.strokes[0].path[1]
        check(abs(originalNib.size.width - 91.1) < 0.001 && mergedNib.size == originalNib.size &&
              mergedNib.force == originalNib.force && mergedNib.altitude == originalNib.altitude &&
              mergedNib.azimuth == originalNib.azimuth, "Uncached transfer rounded an existing native nib")
        print("PASS: uncached raw native upload preserves a 91.1-point nib, pressure and tilt exactly")
        if #available(macOS 13.0, *) {
            for (peer, revision, expected) in [(paired, authoredRevision, true), (sibling, authoredRevision, false),
                                                (paired, "stale", false)] {
                let command: [String: Any] = ["id":"highlight", "seq":1, "baseRevision":revision,
                    "origin":["x":625000, "y":626000], "rect":["x":-4, "y":-4, "width":32, "height":32], "scale":2,
                    "stroke":["ink":"marker", "color":"#ddbb00", "opacity":0.4, "seed":5,
                              "pts":[2,8,0.4,5,5, 12,8,0.4,5,5]] as [String:Any]]
                let bytes = try JSONSerialization.data(withJSONObject: ["penPreview":command])
                try await peer.send(.string(String(decoding: bytes, as: UTF8.self)))
                let frame = try await json(peer)["penPreview"] as? [String:Any]
                check(frame?["image"] is String && (frame?["composited"] as? Bool == true) == expected,
                      "Only the confirmed revision owned by this drawing pane can blend its marker")
            }
        }
        func invalidBase(_ id: String, _ bytes: Data, _ encoding: String?) async throws {
            try await send(start(id), to: paired)
            _ = try await reply(paired, id)
            var cmd: [String: Any] = ["op":"base","id":id,"size":bytes.count,"index":0,"data":bytes.base64EncodedString()]
            if let encoding { cmd["encoding"] = encoding }
            try await send(cmd, to: paired)
            let result = try await reply(paired, id)
            check(result["op"] as? String == "error", "Accepted invalid or mislabeled handwriting")
        }
        try await invalidBase("raw-as-keyed", canonical, nil)
        try await invalidBase("keyed-as-raw", empty, "pencilKit")
        try await invalidBase("unknown-format", canonical, "other")
        try await invalidBase("truncated-raw", Data([0x77,0x72,0x64,0xf0]), "pencilKit")
        try await send(start("mixed-encoding"), to: paired)
        _ = try await reply(paired, "mixed-encoding")
        let part = Data(repeating: 1, count: NativeMapTransfer.chunkSize)
        try await send(["op":"base","id":"mixed-encoding","index":0,"encoding":"pencilKit",
                        "size":part.count + 1,"data":part.base64EncodedString()], to: paired)
        let more = try await reply(paired, "mixed-encoding")
        check(more["op"] as? String == "needBase" && more["index"] as? Int == 1, "Second raw chunk was not requested")
        try await send(["op":"base","id":"mixed-encoding","index":1,"size":part.count + 1,"data":"AA=="], to: paired)
        let mixed = try await reply(paired, "mixed-encoding")
        check(mixed["op"] as? String == "error", "Accepted two encodings within a single upload")
        let (first, firstRevision) = try await transfer("dot", empty)
        let (second, secondRevision) = try await transfer("dot-two", nil, revision: firstRevision)
        check(first.strokes.count == 1 && second.strokes.count == 2, "Lost or duplicated a stroke using cached map")
        if #available(macOS 27.0, *) {
            check(second.strokes[0].id == first.strokes[0].id && second.strokes[1].id != first.strokes[0].id,
                  "Identical-looking pen-ups need distinct native IDs")
            func erase(_ id: String, at points: [Double], revision: String) -> [String: Any] {
                ["id": id, "op": "start", "size": 0, "baseRevision": revision,
                 "eraser": ["pts": points, "radius": 3] as [String: Any]]
            }
            let crossing = [625125.0, 625990, 625125, 626015]
            try await send(erase("miss-map", at: [1, 1], revision: secondRevision), to: paired)
            let miss = try await reply(paired, "miss-map")
            check(miss["op"] as? String == "unchanged" && miss["revision"] as? String == secondRevision,
                  "A miss on a cached drawing must retain its revision without requesting a setter")
            let base = second.dataRepresentation()
            let coldID = "cold-erase-miss"
            try await send(erase(coldID, at: [1, 1], revision: "expired"), to: paired)
            let need = try await reply(paired, coldID)
            check(need["op"] as? String == "needBase" && base.count < NativeMapTransfer.chunkSize,
                  "A cold drag must start from the current canvas")
            try await send(["id":coldID, "op":"base", "size":base.count, "encoding":"pencilKit", "index":0,
                            "data":base.base64EncodedString()], to: paired)
            let unchanged = try await reply(paired, coldID)
            guard unchanged["op"] as? String == "unchanged", unchanged["size"] as? Int == base.count,
                  let dragRevision = unchanged["revision"] as? String else { fatalError("Miss dropped the uploaded base") }
            let (cleared, mapRevision) = try await transfer("hit-map", nil,
                command: erase("hit-map", at: crossing, revision: dragRevision))
            check(cleared.strokes.isEmpty, "Whole eraser did not remove both crossing native strokes")

            // The PDF peer must send its own base even when it presents a live
            // revision from the map. Erase only the overlapping marker in it.
            let pen = first.strokes[0]
            let marker = PKStroke(ink: PKInk(.marker, color: .orange), path: pen.path, transform: pen.transform)
            let pdf = PKDrawing(strokes: [marker, pen])
            var erasePDF = erase("marker-on-pdf", at: crossing, revision: mapRevision)
            erasePDF["eraser"] = ["pts": crossing, "radius": 3, "mode": "whole", "markerOnly": true] as [String: Any]
            let (result, _) = try await transfer("marker-on-pdf", try archiveForBody(pdf.dataRepresentation()),
                                                 command: erasePDF, client: sibling)
            check(result.strokes.map(\.id) == [pen.id] && result.strokes[0].ink.inkType == .pen,
                  "PDF marker-only erasure changed the overlapping pen or reused map ink")
            for (index, invalid) in [
                ["pts": [0], "radius": 1], ["pts": [0, 0], "radius": 0], ["pts": [10_000_001, 0], "radius": 1],
                ["pts": [0, 0], "radius": 1, "mode": "unsupported"]
            ].enumerated() {
                let id = "bad-erase-" + String(index)
                try await send(["id": id, "op": "start", "size": 0, "eraser": invalid], to: paired)
                let response = try await reply(paired, id)
                check(response["op"] as? String == "error", "Invalid erase request accepted")
            }
            var ambiguous = try start("mixed-operation")
            ambiguous["eraser"] = ["pts": [1, 1], "radius": 2] as [String: Any]
            try await send(ambiguous, to: paired)
            let invalid = try await reply(paired, "mixed-operation")
            check(invalid["op"] as? String == "error", "A single request accepted conflicting native operations")
            print("PASS: authenticated whole and marker-only erasing, unchanged misses, PDF/map revision isolation")
        }
        let (received, revision) = try await transfer("large", largeMap, revision: "stale")
        let (cached, latestRevision) = try await transfer("large-cached", nil, revision: revision)
        check(cached.strokes.count == received.strokes.count + 1, "Large cached map failed to append")
        try checkLargeMap(archive: largeMap, first: received, reopened: cached, added: 2)
        print("PASS: streamed " + String(largeMap.count) + "-byte native archive, appended two pen-ups and reopened, with no upload for the second")
        try await send(start("private", single, latestRevision), to: sibling)
        let miss = try await reply(sibling, "private")
        check(miss["op"] as? String == "needBase", "Exposed another peer's cached map")
        try await send(["op":"cancel", "id":"private"], to: sibling)
        for (idx, data) in [(1, "AAAA"), (0, "AQID")] {
            try await send(start("bad-chunk"), to: paired)
            _ = try await reply(paired, "bad-chunk")
            try await send(["op":"base","id":"bad-chunk","index":idx,"size":5,"data":data], to: paired)
            let rejected = try await reply(paired, "bad-chunk")
            check(rejected["op"] as? String == "error", "Invalid or out-of-order chunks produced a drawing")
        }
        try await send(start("early-finish"), to: paired)
        _ = try await reply(paired, "early-finish")
        try await send(["op":"finish", "id":"early-finish"], to: paired)
        let incomplete = try await reply(paired, "early-finish")
        check(incomplete["op"] as? String == "error", "Acknowledged an incomplete transfer")
        let foreign = try NSKeyedArchiver.archivedData(withRootObject: "a string" as NSString, requiringSecureCoding: true)
        try await send(start("wrong-type"), to: paired)
        _ = try await reply(paired, "wrong-type")
        try await send(["op":"base", "id":"wrong-type","index":0,"size":foreign.count,"data":foreign.base64EncodedString()], to: paired)
        let wrongType = try await reply(paired, "wrong-type")
        check(wrongType["op"] as? String == "error", "Accepted a foreign archive class")
        var enormous = try start("oversize")
        enormous["size"] = NativeHandwriting.archiveLimit + 1
        try await send(enormous, to: paired)
        let over = try await reply(paired, "oversize")
        check(over["op"] as? String == "error", "Accepted an archive beyond the memory budget")
        for invalid in ["[]", strokes, single.replacingOccurrences(of: "0,-45", with: "0,100")] {
            try await send(start("invalid", invalid), to: paired)
            let rejected = try await reply(paired, "invalid")
            check(rejected["op"] as? String == "error", "Invalid stroke yielded a native drawing")
        }
        server.mayCopyNativeDrawing = { true }
        server.writeNativeDrawing = manualWriter
        check(board.changeCount == before, "Direct handwriting transfer used the clipboard")
        let ok = try await copy(strokes)
        let drawingType = NSPasteboard.PasteboardType(PKAppleDrawingTypeIdentifier as String)
        check(ok["ok"] as? Bool == true && ok["strokes"] as? Int == 2 &&
              board.pasteboardItems?.first?.types == [drawingType], "Failed native clipboard transfer")
        guard let data = board.data(forType: drawingType) else { fatalError("Missing native drawing") }
        try checkNativeDrawing(data)
        server.publish(.reset)
        let siblingNext = try await json(sibling)
        check(siblingNext["reset"] as? Bool == true, "Private stroke or copy result leaked to a sibling")
        _ = try await json(paired)
        sibling.cancel(with: .normalClosure, reason: nil)
        print("PASS: native PencilKit copy, pressure/tilt, dots, stroke geometry, oldest ink format, foreground guard and isolated replies")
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

    // Use genuine, independently seeded handwriting samples. Repeated copies of
    // one stroke compress well and would never exercise the old archive limit.
    static func largeMapArchive() throws -> Data {
        var state: UInt64 = 37
        func sample() -> CGFloat {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return CGFloat(state >> 32) / CGFloat(UInt32.max)
        }
        let ink = PKInk(.pen, color: .black)
        let original = PKDrawing(strokes: (0..<64).map { row in
            let points = (0..<8192).map { index in
                PKStrokePoint(location: CGPoint(x: CGFloat(index) + sample(), y: CGFloat(row) * 20 + sample() * 16),
                              timeOffset: Double(index) / 120, size: CGSize(width: 1 + sample() * 8, height: 1 + sample() * 8),
                              opacity: 1, force: sample(), azimuth: sample() * 2 * .pi, altitude: sample() * .pi / 2)
            }
            return PKStroke(ink: ink, path: PKStrokePath(controlPoints: points, creationDate: Date()))
        })
        let archive = try NSKeyedArchiver.archivedData(withRootObject: original as PKDrawingReference, requiringSecureCoding: true)
        check(archive.count > 6 * 1024 * 1024, "Handwriting fixture is below the former archive limit (" + String(archive.count) + ")")
        return archive
    }

    static func checkLargeMap(archive: Data, first: PKDrawing, reopened: PKDrawing, added: Int) throws {
        let loaded = try NSKeyedUnarchiver.unarchivedObject(ofClass: PKDrawingReference.self, from: archive)! as PKDrawing
        let old = loaded.strokes, updated = reopened.strokes
        check(updated.count == old.count + added, "Large map did not retain all strokes after reopening")
        let firstSave = first.strokes
        for (n, before) in old.enumerated() {
            let after = updated[n]
            if #available(macOS 27.0, *) { check(before.id == after.id, "Changed a large map's preexisting stroke ID") }
            check(before.path.count == after.path.count && before.transform == after.transform, "Moved existing handwriting")
            for index in [0, before.path.count / 2, before.path.count - 1] {
                let p = before.path[index], q = after.path[index]
                let previous = firstSave[n].path[index]
                check(q.location == previous.location && q.size == previous.size && q.force == previous.force &&
                      q.altitude == previous.altitude && q.azimuth == previous.azimuth,
                      "A cached save rounded a previously stored pen sample a second time")
                check(p.location == q.location && p.force == q.force && p.azimuth == q.azimuth &&
                      p.size == q.size && p.altitude == q.altitude && p.opacity == q.opacity,
                      "Desktop save rounded an existing native pen sample")
            }
        }
        let inserted = updated[old.count], first = inserted.path[0].location.applying(inserted.transform)
        check(abs(first.x - 625120.375) < 0.01 && abs(first.y - 626000.625) < 0.01, "Misplaced stroke on a large map")
        check(abs(inserted.path[1].force - 0.88) < 0.01 && abs(inserted.path[1].altitude - .pi / 4) < 0.01,
              "Lost the tablet's measured pressure or tilt after reopening the large map")

    }

    @available(macOS 27.0, *)
    static func checkEditTransfers(largeMap: Data) throws {
        // Constrain the real transport so our existing dense layer exceeds its
        // byte budget without allocating a 512 MiB test drawing on every run.
        let limit = 8192, peer = UUID()
        let transfers = NativeMapTransfer(transferLimit: limit)
        let large = try NativeHandwriting.loadMap(largeMap)
        check(largeMap.count > limit, "A full transfer would fit the test budget")
        func command(_ fields: [String: Any]) throws -> NativeMapTransfer.Reply? {
            let data = try JSONSerialization.data(withJSONObject: fields)
            return transfers.handle(try JSONDecoder().decode(NativeMapTransfer.Command.self, from: data), from: peer)
        }
        func readEdit(_ result: NativeMapTransfer.Reply?) throws -> PKDrawing {
            guard let result, result.op == "result", result.delta == true, let size = result.size, size <= limit else {
                fatalError("Expected an edit-sized native response")
            }
            var body = Data()
            for index in 0...((size - 1) / NativeMapTransfer.chunkSize) {
                let reply = try command(["id": result.id, "op": "read", "index": index])
                guard reply?.op == "chunk", let chunk = reply?.data.flatMap({ Data(base64Encoded: $0) }) else {
                    fatalError("Missing edit chunk")
                }
                body.append(chunk)
            }
            check(body.count == size, "Edit payload truncated")
            let finish = try command(["id": result.id, "op": "finish"])
            check(finish == nil, "Bridge rejected the edit acknowledgement")
            return try drawingFromBody(body)
        }

        let pen: [String: Any] = ["ink":"pen", "color":"#168434", "opacity":1,
                                  "pts":[0,0,0.2,2,1, 50,0,0.75,5,3, 100,0,0.8,8,4], "tilt":[0,8,32,16,22,0]]
        let add: [String: Any] = ["id":"delta-add", "op":"start", "size":0, "delta":true,
                                  "strokes":[pen], "origin":["x":200, "y":300]]
        let reply = try command(add)
        let addition = try readEdit(reply)
        check(addition.strokes.count == 1, "Append delta contains prior native ink")
        let nib = addition.strokes[0].path[1]
        check(abs(nib.force - 0.75) < 0.001 && nib.altitude < .pi / 2 && nib.size == CGSize(width: 5, height: 3),
              "Delta lost pressure, nib size or tilt")
        let point = nib.location.applying(addition.strokes[0].transform)
        check(abs(point.x - 250) < 0.01 && abs(point.y - 300) < 0.01, "Delta misplaced the new native stroke")
        let appended = large.appending(addition)
        check(appended.strokes.map(\.id) == large.strokes.map(\.id) + addition.strokes.map(\.id),
              "In-process append to an oversized drawing changed previous IDs or order")

        let penStroke = addition.strokes[0]
        let marker = PKStroke(ink: PKInk(.marker, color: .orange), path: penStroke.path, transform: penStroke.transform)
        let candidates = PKDrawing(strokes: [penStroke, marker])
        let candidateData = candidates.dataRepresentation()
        func erase(_ mode: String, x: Int) throws -> NativeMapTransfer.Reply? {
            let need = try command(["id":"delta-erase", "op":"start", "size":0, "delta":true,
                                    "eraser":["pts":[x,290,x,310], "radius":4, "mode":mode, "markerOnly":true] as [String:Any]])
            check(need?.op == "needBase" && need?.rawDrawingLimit == limit, "Did not negotiate candidate upload")
            return try command(["id":"delta-erase", "op":"base", "index":0, "size":candidateData.count,
                                "data":candidateData.base64EncodedString(), "encoding":"pencilKit"])
        }
        let whole = try erase("whole", x: 250)
        let deleted = try readEdit(whole)
        check(whole?.counts == [-1, 0] && deleted.strokes.isEmpty, "Whole eraser returned untouched or deleted strokes")
        let partial = try erase("partial", x: 250)
        let fragments = try readEdit(partial).strokes
        check(!fragments.isEmpty && partial?.counts == [-1, fragments.count] &&
              fragments.allSatisfy { $0.ink.inkType == .marker }, "Partial fragments were assigned to the wrong candidate")
        let miss = try erase("whole", x: 900)
        check(miss?.op == "unchanged" && miss?.delta == true && miss?.size == 0, "Eraser miss requested a native write")
        for revision in [reply?.revision, partial?.revision, miss?.revision] {
            check(revision != nil && transfers.markerPreviewBase(revision: revision, peer: peer) == nil,
                  "Edit-sized payload was exposed as a full drawing revision")
        }
        var legacy = add
        legacy["id"] = "legacy"
        legacy.removeValue(forKey: "delta")
        legacy["size"] = largeMap.count
        let rejected = try command(legacy)
        check(rejected?.op == "error", "Legacy path accepted a full layer beyond the test byte budget")
        print("PASS: edit-sized append and sparse whole/partial erase with a dense native layer larger than the transfer budget")
    }

    @available(macOS 27.0, *)
    static func checkRecoveryComparison() throws {
        let helper = NativeMapTransfer(), peer = UUID()
        let ink: [String: Any] = ["ink": "pen", "color": "#1f4fd1", "opacity": 0.827, "seed": 0,
            "pts": [0,0,0.14,1.23,0.5, 15,1,0.87,6.4,3.11, 30,0,0.35,4,1], "tilt": [0,4,36,40,23,11]]
        let query: [String: Any] = ["op":"compare", "id":"inspect", "size":0, "patch":true, "strokes":[ink],
            "origin":["x":625120.1234, "y":626000.8888]]
        func decode(_ fields: [String: Any]) throws -> NativeMapTransfer.Command {
            try JSONDecoder().decode(NativeMapTransfer.Command.self, from: JSONSerialization.data(withJSONObject: fields))
        }
        func send(_ fields: [String: Any]) throws -> NativeMapTransfer.Reply {
            guard let reply = helper.handle(try decode(fields), from:peer) else { fatalError("Missing comparison reply") }
            return reply
        }
        let cmd = try decode(query)
        let original = try NativeHandwriting.positionedStroke(cmd.strokes, at:cmd.origin)
        func compare(_ drawing: PKDrawing, _ expected: NativeHandwriting.RecoveryMatch, _ reason: String) throws {
            let bytes = drawing.dataRepresentation()
            let start = try send(query)
            check(start.op == "needBase", "Recovery query did not request its base")
            let result = try send(["id":"inspect", "op":"base", "index":0, "encoding":"pencilKit",
                                   "size":bytes.count, "data":bytes.base64EncodedString()])
            check(result.op == "compared" && result.match == expected && result.canonical == true &&
                  result.size == bytes.count && result.data == nil, reason)
            let snapshot = helper.markerPreviewBase(revision:result.revision, peer:peer)
            check(snapshot?.strokes.map(\.id) == drawing.strokes.map(\.id), "Comparison edited its supplied drawing")
            var again = query
            again["baseRevision"] = result.revision
            let cached = try send(again)
            check(cached.op == "compared" && cached.match == expected && cached.revision == result.revision,
                  "Reading the same revision changed the comparison")
        }
        try compare(PKDrawing(), .absent, "Blank drawing reported a match")
        try compare(original, .present, "Missed a saved seeded stroke after rounding its positioned path")
        try compare(original.transformed(using:CGAffineTransform(translationX:100, y:0)), .ambiguous,
                    "Restoring a moved stroke would duplicate the user's handwriting")
        let s = original.strokes[0]
        let other = PKStroke(ink:s.ink, path:s.path, transform:s.transform, randomSeed:5)
        let elsewhere = PKDrawing(strokes:[other]).transformed(using:CGAffineTransform(translationX:100, y:0))
        try compare(elsewhere, .absent, "The same motion at a different location with a different seed is unrelated")
        try compare(elsewhere.appending(original), .present, "Missed the unique match among unrelated strokes")
        try compare(PKDrawing(strokes:[other]), .ambiguous, "Keyed archives can lose the original seed")
        try compare(PKDrawing(strokes:[s,other]), .ambiguous, "Multiple coincident paths are not a unique match")
        let recolored = PKStroke(ink:PKInk(.pen, color:.orange), path:s.path, transform:s.transform, randomSeed:0)
        try compare(PKDrawing(strokes:[recolored]), .ambiguous, "Wrong ink accepted as the original")
        let eraser = try NativeHandwriting.eraserPath(.init(pts:[625135,625995,625135,626010], radius:2, mode:"partial"))
        let erased = original.erasingPath(eraser.path)
        check(!erased.strokes.isEmpty && erased.strokes[0].mask != nil, "Partial erase fixture did not retain a mask")
        try compare(PKDrawing(strokes:[erased.strokes[0]]), .ambiguous, "Restoring a masked stroke would undo an erase")
        for invalid in ["seed", "delta", "eraser", "patch"] {
            var fields = query
            switch invalid {
            case "seed": fields["strokes"] = [ink.filter { $0.key != "seed" }]
            case "eraser": fields["eraser"] = ["pts":[0,0], "radius":2] as [String:Any]
            default: fields[invalid] = invalid == "delta"
            }
            let reply = try send(fields)
            check(reply.op == "error", "Accepted invalid recovery request: " + invalid)
        }
        print("PASS: read-only recovery distinguishes absent, unique, moved, ambiguous and partially erased handwriting")
    }

    static func checkDrawingPatches() {
        var seed: UInt32 = 19
        let original = Data((0..<131_072).map { _ -> UInt8 in
            seed = seed &* 1_664_525 &+ 1_013_904_223
            return UInt8(truncatingIfNeeded: seed >> 18)
        })
        func verify(_ new: Data) -> NativeDrawingPatch {
            let patch = NativeDrawingPatch.between(original, new)
            var data = Data(original.prefix(patch.prefix)), i = 0
            for (position, from, length) in patch.copies.map({ ($0[0],$0[1],$0[2]) }) {
                let gap = position - data.count
                data.append(patch.literals[i..<i+gap]); i += gap
                data.append(original[from..<(from+length)])
            }
            data.append(patch.literals[i...]); data.append(original.suffix(patch.suffix))
            check(data == new && patch.copies.count <= 256, "Drawing patch did not reproduce the exact bytes")
            return patch
        }
        var changed = Data(original[0..<40]); changed.append(contentsOf:[0,1,2])
        changed.append(original[40..<74008]); changed.append(contentsOf:[3,2,1]); changed.append(original[74012...])
        let sparse = verify(changed)
        check(!sparse.copies.isEmpty && sparse.literals.count == 6, "Shifted canonical sections were copied over the wire")
        let deleted = verify(Data(original.prefix(10000)))
        check(deleted.literals.isEmpty, "Pure suffix deletion sent unnecessary bytes")
        _ = verify(Data()); _ = verify(Data(repeating:0,count:131072))
        print("PASS: bounded canonical copy ranges, checked literal gaps, exact reconstruction and zero-literal deletions")
    }

    @available(macOS 27.0, *)
    static func checkCanonicalTransfers() throws {
        // Exercise both the actual mappable native input and keyed Foundation
        // fallback, with a resource policy far below the size of desktop RAM.
        let bridge = NativeMapTransfer(transferLimit:8192, canonicalLimit:64 * 1024 * 1024)
        let map = UUID(), pdf = UUID()
        let ink = PKInk(.pen, color:.blue)
        let line = (0..<8).map { i in PKStrokePoint(location: CGPoint(x:i, y:i), timeOffset: Double(i)/120,
            size:CGSize(width:3, height:2), opacity:1, force:0.7, azimuth:0.8, altitude:1.1) }
        // Make each native path distinct. Sharing a single path would not
        // exercise PencilKit's growing tables of path data and stroke IDs.
        let dense = PKDrawing(strokes:(0..<50_000).map { i in
            PKStroke(ink:ink, path:PKStrokePath(controlPoints:line, creationDate:Date()),
                     transform:CGAffineTransform(translationX:CGFloat(i % 500)*16, y:CGFloat(i / 500)*12), randomSeed:UInt32(i))
        })
        let pen: [String:Any] = ["ink":"pencil","color":"#177b33","opacity":1,
            "pts":[0,0,0.2,2,1, 8,3,0.78,7,2], "tilt":[8,4,36,42]]
        func cmd(_ peer: UUID, _ fields:[String:Any]) throws -> NativeMapTransfer.Reply? {
            let data = try JSONSerialization.data(withJSONObject:fields)
            return bridge.handle(try JSONDecoder().decode(NativeMapTransfer.Command.self, from:data), from:peer)
        }
        func start(_ peer: UUID, _ id:String, revision:String? = nil, erase:Bool = false) throws -> NativeMapTransfer.Reply {
            var fields:[String:Any] = ["id":id, "op":"start", "patch":true, "size":0]
            if let revision { fields["baseRevision"] = revision }
            if erase { fields["eraser"] = ["pts":[9001,-5,9001,15], "radius":2, "mode":"partial"] as [String:Any] }
            else { fields["strokes"] = [pen]; fields["origin"] = ["x":9000,"y":0] }
            return try cmd(peer, fields)!
        }
        func base(_ peer:UUID, _ id:String, _ bytes:Data, raw:Bool, exact:Bool = false) throws -> NativeMapTransfer.Reply {
            var answer:NativeMapTransfer.Reply?
            for (index, offset) in stride(from:0, to:bytes.count, by:NativeMapTransfer.chunkSize).enumerated() {
                let end = min(offset + NativeMapTransfer.chunkSize, bytes.count)
                var fields:[String:Any] = ["id":id, "op":"base", "index":index, "size":bytes.count,
                                           "data":bytes[offset..<end].base64EncodedString()]
                if raw { fields["encoding"] = "pencilKit" }
                if exact && index == 0 { fields["canonicalBase"] = true }
                answer = try cmd(peer, fields)
                if end < bytes.count { check(answer?.op == "needBase", "Canonical upload stopped mid-drawing") }
            }
            return answer!
        }
        func body(_ peer:UUID, _ answer:NativeMapTransfer.Reply, previous:Data? = nil) throws -> Data {
            guard answer.op == "result", answer.canonical == true, let size = answer.size, let full = answer.fullSize else {
                fatalError("Invalid canonical response: " + (answer.error ?? answer.op))
            }
            var payload = Data()
            for (index, _) in stride(from:0, to:size, by:NativeMapTransfer.chunkSize).enumerated() {
                let chunk = try cmd(peer, ["id":answer.id, "op":"read", "index":index])!
                check(chunk.op == "chunk", "Missing canonical bytes")
                payload.append(Data(base64Encoded:chunk.data!)!)
            }
            check(payload.count == size, "Literal byte count mismatch")
            if answer.patch != true { check(size == full, "Truncated canonical baseline"); return payload }
            let old = previous!, prefix = answer.prefix!, suffix = answer.suffix!
            var rebuilt = Data(old.prefix(prefix)), cursor = 0
            for run in answer.copies ?? [] {
                let gap = run[0] - rebuilt.count
                rebuilt.append(payload[cursor..<(cursor+gap)])
                cursor += gap
                rebuilt.append(old[run[1]..<(run[1]+run[2])])
            }
            rebuilt.append(payload[cursor...]); rebuilt.append(old.suffix(suffix))
            check(rebuilt.count == full, "Canonical patch did not describe the advertised drawing")
            return rebuilt
        }
        let cold = try start(map,"cold")
        check(cold.op == "needBase", "Cold canonical edit reused an unrelated snapshot")
        let first = try base(map,"cold", NSKeyedArchiver.archivedData(withRootObject: dense as PKDrawingReference, requiringSecureCoding:true), raw:false)
        let initial = try body(map, first), firstIDs = try PKDrawing(data:initial).strokes.map(\.id)
        check(first.patch == nil && firstIDs.count == 50_001 && Array(firstIDs.dropLast()) == dense.strokes.map(\.id),
              "Cold native import lost previous handwriting")
        _ = try cmd(map, ["id":"cold", "op":"finish"])
        let pdfCold = try start(pdf,"pdf",revision:first.revision)
        check(pdfCold.op == "needBase", "Leaked map bytes to another pane")
        let sibling = try base(pdf,"pdf",PKDrawing().dataRepresentation(),raw:true)
        _ = try body(pdf,sibling)
        _ = try cmd(pdf,["id":"pdf", "op":"finish"])

        let beganAppend = Date()
        let append = try start(map,"append",revision:first.revision)
        let appendMS = Int(Date().timeIntervalSince(beganAppend)*1000)
        let second = try body(map,append,previous:initial), secondDrawing = try PKDrawing(data:second)
        check((append.patch != true || append.baseRevision == first.revision) &&
              secondDrawing.strokes.dropLast().map(\.id) == firstIDs, "Warm native append moved an existing stroke")
        _ = try cmd(map,["id":"append", "op":"finish"])
        let beganErase = Date()
        let erasure = try start(map,"erase",revision:append.revision,erase:true)
        let eraseMS = Int(Date().timeIntervalSince(beganErase)*1000)
        let edited = try body(map,erasure,previous:second), editedDrawing = try PKDrawing(data:edited)
        check(editedDrawing != secondDrawing && editedDrawing.strokes.prefix(50_000).map(\.id) == dense.strokes.map(\.id),
              "Sparse erase changed unrelated handwriting")
        _ = try cmd(map,["id":"erase", "op":"cancel"])
        let discarded = try start(map,"discarded",revision:erasure.revision)
        check(discarded.op == "needBase", "Cancelled native write became the patch baseline")
        _ = try cmd(map,["id":"discarded", "op":"cancel"])
        let retry = try start(map,"retry",revision:append.revision,erase:true)
        _ = try body(map,retry,previous:second)
        _ = try cmd(map,["id":"retry", "op":"finish"])
        let retained = try start(pdf,"retained",revision:sibling.revision)
        check(retained.op == "result", "Switching panes invalidated the PDF cache")
        _ = try cmd(pdf,["id":"retained","op":"cancel"])
        let historyPeer = UUID()
        let historyCold = try start(historyPeer,"undo-reentry",revision:"history-token")
        check(historyCold.op == "needBase", "Unknown history revision did not request its own bytes")
        let historical = try base(historyPeer,"undo-reentry",initial,raw:true,exact:true)
        check(historical.patch != true || historical.baseRevision == "history-token", "Patched against an unverified history revision")
        let historicalBytes = try body(historyPeer,historical,previous:initial)
        let historicalIDs = try PKDrawing(data:historicalBytes).strokes.dropLast().map(\.id)
        check(historicalIDs == firstIDs, "Re-entering a history revision lost prior ink")
        _ = try cmd(historyPeer,["id":"undo-reentry","op":"finish"])
        let fresh = UUID()
        func noHit(_ id:String, revision:String? = nil) throws -> NativeMapTransfer.Reply {
            var fields:[String:Any] = ["id":id, "op":"start", "size":0, "patch":true, "hasCanonicalBase":false,
                                       "eraser":["pts":[-10000,-10000], "radius":2] as [String:Any]]
            if let revision { fields["baseRevision"] = revision }
            return try cmd(fresh,fields)!
        }
        let need = try noHit("blank")
        check(need.op == "needBase", "Cold blank drag skipped its first base")
        let blank = try base(fresh,"blank",initial,raw:true)
        check(blank.op == "unchanged" && blank.canonical == true && blank.revision != nil, "No-hit sweep dropped its native index")
        let blankAgain = try noHit("blank-again",revision:blank.revision)
        check(blankAgain.op == "unchanged" && blankAgain.revision == blank.revision,
              "Pure blank sweep requested repeated full uploads")
        let real = try cmd(fresh,["id":"real-edit","op":"start","patch":true,"size":0,"baseRevision":blank.revision!,
            "hasCanonicalBase":false, "strokes":[pen], "origin":["x":9000,"y":0]])!
        check(real.op == "result" && real.patch != true && real.canonical == true,
              "Patch referenced canonical bytes the host did not have")
        _ = try cmd(fresh,["id":"real-edit","op":"cancel"])
        print("PASS: 50,000 native strokes, full canonical bytes " + String(second.count) + ", append literal bytes " +
              String(append.size!) + " in " + String(appendMS) + " ms, partial erase literal bytes " +
              String(erasure.size!) + " in " + String(eraseMS) + " ms; includes PencilKit encode/decode, indexing and verification")
    }

    static func checkHostProbe() throws {
        let fixture = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        #if arch(arm64)
        let cpu = Int(CPU_TYPE_ARM64)
        #else
        let cpu = Int(CPU_TYPE_X86_64)
        #endif
        let loader = try PDFPageMetadata.verify(fixture, cpu: cpu)
        check(loader, "Valid page class rejected")
        func changed(_ symbol: String, first: UInt8 = 0x58) -> Data {
            var copy = fixture
            guard let range = copy.range(of: Data((symbol + "\0").utf8)) else { fatalError(symbol) }
            copy[range.lowerBound] = first
            return copy
        }
        for name in ["PDFPageScrollView", "mn_writingStateSnapshot", "mn_writingTargetSnapshot",
                     "bookSketchLoaded", "mn_writingLoadedTarget", "@\"NSDictionary\"", "@16@0:8", "Q16@0:8"] {
            var altered = changed(name)
            altered.append(Data((name + "\0").utf8)) // An unrelated symbol is insufficient.
            check((try? PDFPageMetadata.verify(altered, cpu: cpu)) == nil, "Accepted missing or altered \(name)")
        }
        for name in ["loadBookSketch", "v16@0:8"] {
            let reload = try PDFPageMetadata.verify(changed(name), cpu: cpu)
            check(!reload, "Enabled an unverified optional loader")
        }
        for name in ["accessInstanceVariablesDirectly", "valueForKey:"] {
            let override = changed("X" + name.dropFirst(), first: name.utf8.first!)
            check((try? PDFPageMetadata.verify(override, cpu: cpu)) == nil, "Accepted KVC override \(name)")
        }
        for length in [0, 3, 25, 32, fixture.count / 2, fixture.count - 1] {
            check((try? PDFPageMetadata.verify(fixture.prefix(length), cpu: cpu)) == nil, "Truncated binary accepted")
        }
        var fat = Data([0xca, 0xfe, 0xba, 0xbe])
        func appendWord(_ value: Int) {
            withUnsafeBytes(of: UInt32(value).bigEndian) { fat.append(contentsOf: $0) }
        }
        [1, cpu, 0, 28, fixture.count, 0].forEach(appendWord)
        fat.append(fixture)
        check((try? PDFPageMetadata.verify(fat, cpu: cpu)) == true, "Valid universal binary rejected")
        let other = cpu == CPU_TYPE_ARM64 ? CPU_TYPE_X86_64 : CPU_TYPE_ARM64
        check((try? PDFPageMetadata.verify(fat, cpu: Int(other))) == nil, "Accepted mismatched CPU")
        fat.replaceSubrange(16..<20, with: [255, 255, 255, 255])
        check((try? PDFPageMetadata.verify(fat, cpu: cpu)) == nil, "Accepted invalid slice offset")
        print("PASS: page class, KVC fields and method signatures, optional loader, universal and malformed images")
    }

    static func main() throws {
        try checkHostProbe()
        checkInput()
        checkContactPositions()
        if #available(macOS 13.0, *) { try checkPreview() }
        if #available(macOS 14.0, *) { try checkMixedNativeEdits() }
        let token = UUID().uuidString
        checkDrawingPatches()
        let largeMap = try largeMapArchive()
        if #available(macOS 27.0, *) {
            try checkRecoveryComparison()
            try checkEditTransfers(largeMap: largeMap)
            try checkCanonicalTransfers()
        }
        let server = try BridgeServer(port: 0, token: token)
        let timeout = DispatchWorkItem { fatalError("Native checks timed out") }
        DispatchQueue.main.asyncAfter(deadline: .now() + 90, execute: timeout)
        server.onFailure = { error in fatalError(error.localizedDescription) }
        server.onReady = {
            guard let port = server.boundPort else { fatalError("Missing bound port") }
            Task { @MainActor in
                do {
                    try await testNetwork(port: port, token: token, server: server, largeMap: largeMap)
                    timeout.cancel()
                    exit(0)
                } catch { fatalError(error.localizedDescription) }
            }
        }
        server.start()
        RunLoop.main.run()
    }
}
