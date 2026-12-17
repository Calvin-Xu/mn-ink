import AppKit
import PencilKit
import zlib

// The paired drawing page supplies dimensions in mind-map points and projected
// tilt angles in degrees. Every input stroke remains individually editable.
enum NativeHandwriting {
    static let messageLimit = 3 * 1024 * 1024 // Explicit clipboard selections
    static let wireLimit = 9 * 1024 * 1024 // Up to 32,768 full-precision pen and tilt samples
    static let archiveLimit = Int(min(ProcessInfo.processInfo.physicalMemory / 128, 512 * 1024 * 1024))
    private static let expandedLimit = UInt(min(ProcessInfo.processInfo.physicalMemory / 16, 2_000_000_000))
    static let pointLimit = 32_768
    static let strokeLimit = 256

    enum Failure: String, LocalizedError {
        case invalid = "The selected handwriting contains unsupported stroke data."
        case large = "Select a smaller group of strokes and try again."
        case clipboard = "macOS could not put the handwriting on the clipboard."
        case inactive = "Return to MarginNote and choose Copy as Native Handwriting again."
        case busy = "Another handwriting transfer is in progress."
        case invalidDrawing = "MarginNote returned an unsupported handwriting drawing."
        case largeDrawing = "This native handwriting layer exceeds the available processing budget."
        var errorDescription: String? { rawValue }
    }
    struct Stroke: Decodable {
        let ink: String
        let color: String
        let opacity: Double
        let pts: [Double] // Repeating x, y, pressure, width, height.
        let tilt: [Double]? // Two axis angles per point when tilt is available.
        var seed: UInt32? = nil // Keep PencilKit's brush texture stable through pen-up.
    }
    struct Request: Decodable {
        let id: String
        let strokes: [Stroke]?
        enum CodingKeys: String, CodingKey { case id, strokes }
        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            id = try fields.decode(String.self, forKey: .id)
            // Preserve the request ID in the response even for a malformed stroke.
            strokes = try? fields.decode([Stroke].self, forKey: .strokes)
        }
    }
    struct Origin: Decodable { let x, y: Double }
    struct Eraser: Decodable {
        let pts: [Double]
        let radius: Double
        var mode: String? = nil
        var markerOnly: Bool? = nil
    }

    struct EraserPath {
        let path: PKStrokePath
        let bounds: CGRect
        let footprint: CGPath
        let partial, markerOnly: Bool
    }
    struct Envelope: Decodable {
        let copyNativeHandwriting: Request?
        let mapTransfer: NativeMapTransfer.Command?
        let penPreview: NativePenPreview.Request?
    }
    struct ResultMessage: Encodable {
        struct Result: Encodable { let id: String; let ok: Bool; let strokes: Int?; let error: String? }
        let nativeHandwritingResult: Result
    }
    static func validID(_ id: String) -> Bool {
        (1...64).contains(id.utf8.count) && id.utf8.allSatisfy { byte in
            (65...90).contains(byte) || (97...122).contains(byte) || (48...57).contains(byte) || byte == 95 || byte == 45
        }
    }

    static func encode(_ strokes: [Stroke]?) throws -> (data: Data, count: Int) {
        let drawing = try makeDrawing(strokes)
        return (drawing.dataRepresentation(), drawing.strokes.count)
    }

    static func makeDrawing(_ strokes: [Stroke]?) throws -> PKDrawing {
        guard let strokes, !strokes.isEmpty else { throw Failure.invalid }
        guard strokes.count <= strokeLimit else { throw Failure.large }
        var totalPoints = 0
        var native: [PKStroke] = []
        for stroke in strokes {
            let count = stroke.pts.count / 5
            guard count > 0, stroke.pts.count == count * 5, stroke.tilt == nil || stroke.tilt?.count == count * 2,
                  (0...1).contains(stroke.opacity) else { throw Failure.invalid }
            totalPoints += count
            guard totalPoints <= pointLimit else { throw Failure.large }
            let kind: PKInk.InkType
            switch stroke.ink {
            case "pen": kind = .pen
            case "pencil": kind = .pencil
            case "marker": kind = .marker
            default: throw Failure.invalid
            }
            let hex = stroke.color.utf8
            guard hex.count == 7, hex.first == 35,
                  hex.dropFirst().allSatisfy({ (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) }),
                  let rgb = UInt32(stroke.color.dropFirst(), radix: 16) else { throw Failure.invalid }
            let color = NSColor(srgbRed: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                                blue: CGFloat(rgb & 255) / 255, alpha: 1)
            var points: [PKStrokePoint] = []
            points.reserveCapacity(count)
            for i in 0..<count {
                let j = i * 5
                let x = stroke.pts[j], y = stroke.pts[j + 1], p = stroke.pts[j + 2]
                let w = stroke.pts[j + 3], h = stroke.pts[j + 4]
                guard (-1_000_000...1_000_000).contains(x), (-1_000_000...1_000_000).contains(y),
                      (0...1).contains(p), w > 0, h > 0, w <= 4096, h <= 4096 else { throw Failure.invalid }
                var azimuth = 0.0, altitude = Double.pi / 2
                if let tilt = stroke.tilt {
                    let tx = tilt[2 * i], ty = tilt[2 * i + 1]
                    guard (-90...90).contains(tx), (-90...90).contains(ty) else { throw Failure.invalid }
                    // A perfectly horizontal pen has infinite slope. Keep the
                    // limiting direction finite when the driver rounds to 90°.
                    let sx = tan(min(89.999, max(-89.999, tx)) * .pi / 180)
                    let sy = tan(min(89.999, max(-89.999, ty)) * .pi / 180)
                    altitude = atan2(1, hypot(sx, sy))
                    azimuth = atan2(sy, sx)
                    if azimuth < 0 { azimuth += 2 * .pi }
                }
                points.append(PKStrokePoint(location: CGPoint(x: x, y: y), timeOffset: Double(i) / 120,
                                            size: CGSize(width: w, height: h), opacity: stroke.opacity,
                                            force: p, azimuth: azimuth, altitude: altitude))
            }
            let ink = PKInk(kind, color: color)
            let path = PKStrokePath(controlPoints: points, creationDate: Date())
            if let seed = stroke.seed, #available(macOS 13.0, *) {
                native.append(PKStroke(ink: ink, path: path, randomSeed: seed))
            } else {
                native.append(PKStroke(ink: ink, path: path))
            }
        }
        // Pen, pencil and marker are compatible with the original PencilKit
        // format. Keep this as an editable drawing, with no image fallback.
        return PKDrawing(strokes: native)
    }

    static func write(_ data: Data, to board: NSPasteboard) throws {
        let drawingType = NSPasteboard.PasteboardType(PKAppleDrawingTypeIdentifier as String)
        let item = NSPasteboardItem()
        guard item.setData(data, forType: drawingType) else { throw Failure.clipboard }
        board.clearContents()
        guard board.writeObjects([item]) else { throw Failure.clipboard }
    }

    // Foundation represents keyed object references as opaque property-list
    // UIDs. Compare their public binary-plist encoding with a local empty
    // drawing's root and class references, without private UID APIs.
    private static func references(_ root: Any?, _ type: Any?) throws -> Data {
        guard let root, let type else { throw Failure.invalidDrawing }
        return try PropertyListSerialization.data(fromPropertyList: [root, type], format: .binary, options: 0)
    }

    private static let drawingReferences: Data? = {
        guard let archive = try? NSKeyedArchiver.archivedData(withRootObject: PKDrawing() as PKDrawingReference,
                                                               requiringSecureCoding: true),
              let plist = try? PropertyListSerialization.propertyList(from: archive, format: nil) as? [String: Any],
              let top = plist["$top"] as? [String: Any], let list = plist["$objects"] as? [Any], list.count == 3,
              let root = list[1] as? [String: Any] else { return nil }
        return try? references(top[NSKeyedArchiveRootObjectKey], root["$class"])
    }()

    private static func archiveBody(_ archive: Data) throws -> Data {
        guard archive.starts(with: "bplist00".utf8),
              let plist = try PropertyListSerialization.propertyList(from: archive, format: nil) as? [String: Any],
              Set(plist.keys) == ["$archiver", "$version", "$top", "$objects"], plist["$archiver"] as? String == "NSKeyedArchiver",
              plist["$version"] as? Int == 100000, let top = plist["$top"] as? [String: Any], top.count == 1,
              let list = plist["$objects"] as? [Any], list.count == 3, list[0] as? String == "$null",
              let root = list[1] as? [String: Any], root.count == 2, let body = root["$0"] as? Data, !body.isEmpty,
              let type = list[2] as? [String: Any], type.count == 2, type["$classname"] as? String == "PKDrawing",
              type["$classes"] as? [String] == ["PKDrawing", "NSObject"], let drawingReferences,
              try references(top[NSKeyedArchiveRootObjectKey], root["$class"]) == drawingReferences else {
            throw Failure.invalidDrawing
        }
        return body
    }

    // Older ink commonly arrives in a gzip member. Bound its actual expansion
    // before passing a peer-provided snapshot to PencilKit and reject trailing members.
    private static func checkCompressedBody(_ body: Data, limit: UInt) throws {
        var stream = z_stream()
        guard inflateInit2_(&stream, 15 + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw Failure.invalidDrawing
        }
        defer { inflateEnd(&stream) }
        var scratch = [UInt8](repeating: 0, count: 32 * 1024)
        try body.withUnsafeBytes { input in
            var supplied = 0
            try scratch.withUnsafeMutableBufferPointer { output in
                while true {
                    if stream.avail_in == 0 && supplied < input.count {
                        let chunk = min(input.count - supplied, 1 << 30)
                        stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: UInt8.self).baseAddress! + supplied)
                        stream.avail_in = UInt32(chunk)
                        supplied += chunk
                    }
                    stream.next_out = output.baseAddress
                    stream.avail_out = UInt32(output.count)
                    let status = inflate(&stream, Z_NO_FLUSH)
                    guard stream.total_out <= limit else { throw Failure.largeDrawing }
                    if status == Z_STREAM_END && stream.avail_in == 0 && supplied == input.count { return }
                    guard status == Z_OK else { throw Failure.invalidDrawing }
                }
            }
        }
    }

    // The same keyed archive can also contain PencilKit's uncompressed,
    // versioned drawing representation, e.g. after partially erasing a stroke.
    // Its size is bounded by the enclosing archive. Read both kinds with
    // PencilKit's throwing importer, which also checks the content version.
    private static func decodeDrawing(_ body: Data, limit: UInt) throws -> PKDrawing {
        guard UInt(body.count) <= limit else { throw Failure.largeDrawing }
        if !body.starts(with: [0x77, 0x72, 0x64, 0xf0]) { try checkCompressedBody(body, limit: limit) }
        do { return try PKDrawing(data: body) }
        catch { throw Failure.invalidDrawing }
    }

    // Keyed-archiving ordinary pens can repeatedly round nib size and altitude
    // after a native edit or relaunch. PencilKit's public data representation
    // retains those samples exactly. Its native decoder accepts the same bytes
    // in a gzip member, so large maps can still be transferred compressed.
    private static func mapBody(_ drawing: PKDrawing, canonicalLimit: Int? = nil) throws -> Data {
        let data = drawing.dataRepresentation()
        if let limit = canonicalLimit {
            guard data.count <= limit else { throw Failure.largeDrawing }
            return data
        }
        guard UInt(data.count) <= expandedLimit else { throw Failure.largeDrawing }
        if data.count <= NativeMapTransfer.chunkSize { return data }
        var stream = z_stream()
        guard deflateInit2_(&stream, Z_BEST_SPEED, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY,
                            ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { throw Failure.invalidDrawing }
        defer { deflateEnd(&stream) }
        var output = Data()
        var scratch = [UInt8](repeating: 0, count: 64 * 1024)
        try data.withUnsafeBytes { input in
            stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: UInt8.self).baseAddress)
            stream.avail_in = UInt32(input.count)
            try scratch.withUnsafeMutableBufferPointer { buffer in
                while true {
                    stream.next_out = buffer.baseAddress
                    stream.avail_out = UInt32(buffer.count)
                    let status = deflate(&stream, Z_FINISH)
                    guard status == Z_OK || status == Z_STREAM_END else { throw Failure.invalidDrawing }
                    let written = buffer.count - Int(stream.avail_out)
                    guard output.count <= archiveLimit - written else { throw Failure.largeDrawing }
                    output.append(buffer.baseAddress!, count: written)
                    if status == Z_STREAM_END { return }
                }
            }
        }
        return output
    }

    private static func retainsPath(_ before: PKStroke, _ after: PKStroke) -> Bool {
        if #available(macOS 27.0, *), before.id != after.id { return false }
        return before.ink.inkType == after.ink.inkType && sameCenterline(before, after)
    }

    private static func sameCenterline(_ before: PKStroke, _ after: PKStroke) -> Bool {
        let source = before.path, stored = after.path
        guard source.count == stored.count else { return false }
        // PencilKit may recompute integer renderBounds. Validate the actual
        // centerline at drawing coordinates, allowing single-precision positions.
        let sourceTransform = before.transform, storedTransform = after.transform
        return zip(source, stored).allSatisfy { p, q in
            let a = p.location.applying(sourceTransform), b = q.location.applying(storedTransform)
            let tolerance = max(0.125, CGFloat(Float(max(abs(a.x), abs(a.y))).ulp))
            return abs(a.x - b.x) <= tolerance && abs(a.y - b.y) <= tolerance
        }
    }

    enum RecoveryMatch: String, Encodable { case absent, present, ambiguous }

    // A rebuilt path has a fresh PencilKit ID. The recorded texture seed
    // survives ordinary native saves, but a keyed archive may replace it.
    // Neither seed nor geometry alone proves the stroke is safe to retire.
    @available(macOS 13.0, *)
    static func recoveryMatch(_ expected: PKStroke, in drawing: PKDrawing) -> RecoveryMatch {
        var match = RecoveryMatch.absent
        for stroke in drawing.strokes {
            let sameSeed = stroke.randomSeed == expected.randomSeed
            guard sameCenterline(expected, stroke) else {
                // A lasso move or a split fragment can retain its old seed.
                if sameSeed { return .ambiguous }
                continue
            }
            // Partial erasure can leave a complete centerline under a mask.
            // Never reinsert its erased pixels or silently retire a conflict.
            guard match == .absent, sameSeed, stroke.mask == nil,
                  stroke.ink.inkType == expected.ink.inkType,
                  let actual = stroke.ink.color.usingColorSpace(.sRGB),
                  let wanted = expected.ink.color.usingColorSpace(.sRGB),
                  abs(actual.redComponent - wanted.redComponent) <= 0.001,
                  abs(actual.greenComponent - wanted.greenComponent) <= 0.001,
                  abs(actual.blueComponent - wanted.blueComponent) <= 0.001,
                  abs(actual.alphaComponent - wanted.alphaComponent) <= 0.001,
                  stroke.transform.a == 1, stroke.transform.d == 1,
                  stroke.transform.b == 0, stroke.transform.c == 0 else { return .ambiguous }
            for (p, q) in zip(expected.path, stroke.path) {
                guard abs(p.size.width - q.size.width) <= 0.001, abs(p.size.height - q.size.height) <= 0.001,
                      abs(p.force - q.force) <= 0.001, abs(p.opacity - q.opacity) <= 0.001,
                      abs(p.altitude - q.altitude) <= 0.001,
                      abs((p.azimuth - q.azimuth).remainder(dividingBy: 2 * .pi)) <= 0.001 else { return .ambiguous }
            }
            match = .present
        }
        return match
    }

    static func loadMap(_ archive: Data, raw: Bool = false, expansionBudget: UInt? = nil, canonicalLimit: Int? = nil) throws -> PKDrawing {
        guard archive.count <= canonicalLimit ?? archiveLimit else { throw Failure.largeDrawing }
        // Both paths use PencilKit's checked importer. Only the explicitly
        // negotiated format may omit the keyed archive and its class checks.
        let limit = canonicalLimit.map(UInt.init) ?? min(expansionBudget ?? expandedLimit, expandedLimit)
        return try decodeDrawing(raw ? archive : archiveBody(archive), limit: limit)
    }

    static func positionedStroke(_ strokes: [Stroke]?, at origin: Origin?) throws -> PKDrawing {
        guard let origin, strokes?.count == 1, (-10_000_000...10_000_000).contains(origin.x),
              (-10_000_000...10_000_000).contains(origin.y) else { throw Failure.invalid }
        return try makeDrawing(strokes).transformed(using: CGAffineTransform(translationX: origin.x, y: origin.y))
    }

    @available(macOS 27.0, *)
    static func eraserPath(_ eraser: Eraser) throws -> EraserPath {
        let count = eraser.pts.count / 2
        guard (1...pointLimit).contains(count), eraser.pts.count == count * 2,
              eraser.radius > 0, eraser.radius <= 2048,
              eraser.mode == nil || eraser.mode == "whole" || eraser.mode == "partial" else { throw Failure.invalid }
        let diameter = CGSize(width: eraser.radius * 2, height: eraser.radius * 2)
        var bounds = CGRect.null, samples: [PKStrokePoint] = []
        let centerline = CGMutablePath()
        samples.reserveCapacity(count)
        for index in 0..<count {
            let x = eraser.pts[2 * index], y = eraser.pts[2 * index + 1]
            guard (-10_000_000...10_000_000).contains(x), (-10_000_000...10_000_000).contains(y) else { throw Failure.invalid }
            let point = CGPoint(x: x, y: y)
            if index == 0 { centerline.move(to: point) }
            else { centerline.addLine(to: point) }
            bounds = bounds.union(CGRect(origin: point, size: .zero))
            samples.append(PKStrokePoint(location: point, timeOffset: Double(index) / 120,
                                         size: diameter, opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2))
        }
        // PencilKit stores erased boundaries as polygons. Ignore subpixel rims
        // from tessellation when the tip retraces an existing mask boundary.
        let r = eraser.radius - min(0.25, eraser.radius * 0.04)
        let footprint = bounds.size == .zero
            ? CGPath(ellipseIn: bounds.insetBy(dx: -r, dy: -r), transform: nil)
            : centerline.copy(strokingWithWidth: r * 2, lineCap: .round, lineJoin: .round, miterLimit: 1)
        return EraserPath(path: PKStrokePath(controlPoints: samples, creationDate: Date()),
                          bounds: bounds.insetBy(dx: -eraser.radius, dy: -eraser.radius), footprint: footprint,
                          partial: eraser.mode == "partial", markerOnly: eraser.markerOnly == true)
    }

    // PencilKit computes the intersection with the visible brush footprint,
    // including any existing mask and the stroke's native transform. Use the
    // changed isolated drawing to distinguish a hit from crossing a masked gap.
    @available(macOS 27.0, *)
    private static func replacements(for stroke: PKStroke, under eraser: EraserPath) -> [PKStroke]? {
        guard (!eraser.markerOnly || stroke.ink.inkType == .marker),
              eraser.bounds.intersects(stroke.renderBounds) else { return nil }
        if let mask = stroke.mask {
            // Applying erasingPath to a multi-island mask can split it into
            // new IDs even when the pen only crossed the already-erased gap.
            var toStroke = stroke.transform.inverted()
            guard let local = eraser.footprint.copy(using: &toStroke) else { return nil }
            let clip = mask.cgPath.intersection(local, using: mask.windingRule == .evenOdd ? .evenOdd : .winding)
            // The retained mask can extend beyond the painted brush (e.g.
            // a rectangular lasso clip). Let PencilKit test the ink itself.
            var unmasked = stroke
            unmasked.mask = nil
            let visibleBrush = PKDrawing(strokes: [unmasked])
            var toDrawing = stroke.transform
            let touches = clip.componentsSeparated().contains { island in
                guard let region = island.copy(using: &toDrawing) else { return false }
                return visibleBrush.erasingPath(eraser.path, mask: NSBezierPath(cgPath: region)) != visibleBrush
            }
            guard touches else { return nil }
        }
        let single = PKDrawing(strokes: [stroke])
        let edited = single.erasingPath(eraser.path)
        if edited == single { return nil }
        return eraser.partial ? edited.strokes : []
    }

    private static func verifiedSerialization(_ drawing: PKDrawing, canonicalLimit: Int?) throws -> (PKDrawing, Data) {
        let body = try mapBody(drawing, canonicalLimit: canonicalLimit), reopened = try PKDrawing(data: body)
        let before = drawing.strokes, after = reopened.strokes
        guard before.count == after.count, zip(before, after).allSatisfy(retainsPath) else {
            throw Failure.invalidDrawing
        }
        return (canonicalLimit == nil ? drawing : reopened, body)
    }

    static func verifiedBody(_ drawing: PKDrawing) throws -> Data {
        try verifiedSerialization(drawing, canonicalLimit: nil).1
    }

    @available(macOS 27.0, *)
    static func erase(_ eraser: EraserPath, from original: PKDrawing, canonicalLimit: Int? = nil,
                      candidatePositions: [Int]? = nil, record: ((Int, [PKStroke]) -> Void)? = nil) throws -> (PKDrawing, Data)? {
        var kept: [PKStroke] = [], changed = false
        let strokes = original.strokes
        var cursor = 0
        func visit(_ i: Int) {
            guard let replacements = replacements(for: strokes[i], under: eraser) else { return }
            if !changed { kept.reserveCapacity(strokes.count) }
            changed = true
            record?(i, replacements)
            kept.append(contentsOf: strokes[cursor..<i])
            kept.append(contentsOf: replacements)
            cursor = i + 1
        }
        if let positions = candidatePositions { positions.forEach(visit) }
        else { strokes.indices.forEach(visit) }
        guard changed else { return nil }
        kept.append(contentsOf: strokes[cursor...])
        var updated = original
        updated.strokes = kept
        return try verifiedSerialization(updated, canonicalLimit: canonicalLimit)
    }

    // The extension retains all untouched strokes in MarginNote. Each changed
    // slot consumes its ordered group of replacement strokes from the body.
    @available(macOS 27.0, *)
    static func eraseDelta(_ eraser: EraserPath, candidates: PKDrawing) throws -> (counts: [Int], body: Data)? {
        let strokes = candidates.strokes
        guard strokes.count <= 4096 else { throw Failure.large }
        var counts: [Int] = [], fragments: [PKStroke] = []
        for stroke in strokes {
            guard let replacement = replacements(for: stroke, under: eraser) else {
                counts.append(-1)
                continue
            }
            counts.append(replacement.count)
            fragments.append(contentsOf: replacement)
        }
        guard counts.contains(where: { $0 >= 0 }) else { return nil }
        return (counts, try verifiedBody(PKDrawing(strokes: fragments)))
    }

    static func append(_ addition: PKDrawing, to original: PKDrawing, canonicalLimit: Int? = nil) throws -> (PKDrawing, Data) {
        let combined = original.appending(addition)
        let body = try mapBody(combined, canonicalLimit: canonicalLimit)
        let verified = try PKDrawing(data: body)
        let prior = original.strokes, after = verified.strokes
        guard after.count == prior.count + 1, let last = after.last,
              retainsPath(addition.strokes[0], last), zip(prior, after).allSatisfy(retainsPath) else { throw Failure.invalidDrawing }
        return (canonicalLimit == nil ? combined : verified, body)
    }
}
