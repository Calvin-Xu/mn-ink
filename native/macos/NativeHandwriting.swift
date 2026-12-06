import AppKit
import PencilKit

// The paired drawing page supplies dimensions in mind-map points and projected
// tilt angles in degrees. Every input stroke remains individually editable.
enum NativeHandwriting {
    static let messageLimit = 3 * 1024 * 1024
    static let pointLimit = 32_768
    static let strokeLimit = 256

    enum Failure: String, LocalizedError {
        case invalid = "The selected handwriting contains unsupported stroke data."
        case large = "Select a smaller group of strokes and try again."
        case clipboard = "macOS could not put the handwriting on the clipboard."
        case inactive = "Return to MarginNote and choose Copy as Native Handwriting again."
        case busy = "Another handwriting selection is being copied. Try again in a moment."
        var errorDescription: String? { rawValue }
    }
    struct Stroke: Decodable {
        let ink: String
        let color: String
        let opacity: Double
        let pts: [Double] // Repeating x, y, pressure, width, height.
        let tilt: [Double]? // Two axis angles per point when tilt is available.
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
    struct Envelope: Decodable { let copyNativeHandwriting: Request }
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
            native.append(PKStroke(ink: PKInk(kind, color: color),
                                   path: PKStrokePath(controlPoints: points, creationDate: Date())))
        }
        // Pen, pencil and marker are compatible with the original PencilKit
        // format. Keep this as an editable drawing, with no image fallback.
        return (PKDrawing(strokes: native).dataRepresentation(), native.count)
    }

    static func write(_ data: Data, to board: NSPasteboard) throws {
        let drawingType = NSPasteboard.PasteboardType(PKAppleDrawingTypeIdentifier as String)
        let item = NSPasteboardItem()
        guard item.setData(data, forType: drawingType) else { throw Failure.clipboard }
        board.clearContents()
        guard board.writeObjects([item]) else { throw Failure.clipboard }
    }
}
