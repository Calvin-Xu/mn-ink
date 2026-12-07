import AppKit
import ImageIO
import PencilKit
import UniformTypeIdentifiers

// Each request renders just the current pen stroke into a transparent crop.
// The native drawing and PNG exist only for the duration of the request.
enum NativePenPreview {
    static let messageLimit = 1024 * 1024
    static let pointLimit = 4096
    static let edgeLimit = 4096
    static let pixelLimit = 1024 * 1024

    struct Rect: Decodable { let x, y, width, height: Double }
    struct Parameters: Decodable {
        let stroke: NativeHandwriting.Stroke
        let rect: Rect
        let scale: Double
        let seed: UInt32?
        let appearance: String?
        var baseRevision: String?
        var origin: NativeHandwriting.Origin?
        var backdrop: BackdropInput? = nil
    }
    struct Request: Decodable {
        let id: String
        let seq: UInt32
        let parameters: Parameters?
        enum CodingKeys: String, CodingKey { case id, seq }
        init(id: String, seq: UInt32, parameters: Parameters) {
            self.id = id
            self.seq = seq
            self.parameters = parameters
        }
        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            id = try fields.decode(String.self, forKey: .id)
            seq = try fields.decode(UInt32.self, forKey: .seq)
            // A malformed preview should release its frame and leave the
            // same paired connection usable for the subsequent native save.
            parameters = try? Parameters(from: decoder)
        }
    }
    // The extension supplies this bounded neighborhood once on marker contact.
    // Later frames refer to it by the same contact ID on the same paired socket.
    struct BackdropInput: Decodable {
        let region: Rect?
        let data: Data?
        let encoding: String?
    }
    struct Backdrop {
        let id: String, drawing: PKDrawing, region: CGRect
    }
    static func backdrop(for request: Request, cached: inout Backdrop?) -> Backdrop? {
        guard let p = request.parameters, p.stroke.ink == "marker", let input = p.backdrop else {
            cached = nil
            return nil
        }
        if input.region == nil && input.data == nil && input.encoding == nil {
            return cached?.id == request.id ? cached : nil
        }
        cached = nil
        guard let region = input.region, let data = input.data, (1...65536).contains(data.count),
              (1...4096).contains(region.width), (1...4096).contains(region.height),
              abs(region.x) <= 11_000_000, abs(region.y) <= 11_000_000,
              input.encoding == nil || input.encoding == "pencilKit",
              let drawing = try? NativeHandwriting.loadMap(data, raw: input.encoding == "pencilKit", expansionBudget: 512 * 1024),
              drawing.strokes.count <= 32 else { return nil }
        let area = CGRect(x: region.x, y: region.y, width: region.width, height: region.height)
        cached = Backdrop(id: request.id, drawing: drawing, region: area)
        return cached
    }

    struct Reply: Encodable {
        let id: String
        let seq: UInt32
        var image: Data? = nil // JSONEncoder writes plain base64.
        var error: String? = nil
        var composited: Bool? = nil
    }

    @available(macOS 13.0, *)
    static func render(_ request: Request, markerBase: PKDrawing? = nil, coverage: CGRect? = nil) throws -> Reply {
        guard let parameters = request.parameters else { throw NativeHandwriting.Failure.invalid }
        var stroke = parameters.stroke
        let rect = parameters.rect, scale = parameters.scale
        guard stroke.pts.count <= pointLimit * 5,
              let seed = stroke.seed ?? parameters.seed, parameters.seed == nil || parameters.seed == seed,
              scale > 0, scale <= 64,
              (-1_000_000...1_000_000).contains(rect.x), (-1_000_000...1_000_000).contains(rect.y),
              rect.width > 0, rect.width <= 2_000_000, rect.height > 0, rect.height <= 2_000_000,
              parameters.appearance == nil || parameters.appearance == "light" || parameters.appearance == "dark"
        else { throw NativeHandwriting.Failure.invalid }
        let width = ceil(rect.width * scale), height = ceil(rect.height * scale)
        guard (1...Double(edgeLimit)).contains(width), (1...Double(edgeLimit)).contains(height),
              width * height <= Double(pixelLimit) else { throw NativeHandwriting.Failure.large }

        stroke.seed = seed
        let drawing = try NativeHandwriting.makeDrawing([stroke])
        // PencilKit uses the current appearance when resolving editable ink
        // colors. The helper and the document window can have different themes.
        let theme: NSAppearance.Name = parameters.appearance == "dark" ? .darkAqua : .aqua
        guard let appearance = NSAppearance(named: theme) else { throw NativeHandwriting.Failure.invalid }
        var raster: CGImage?
        var composited: Bool?
        appearance.performAsCurrentDrawingAppearance {
            let crop = CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height)
            if stroke.ink == "marker", let base = markerBase, let origin = parameters.origin,
               abs(origin.x) <= 10_000_000, abs(origin.y) <= 10_000_000, width * height <= 256 * 1024,
               coverage?.contains(crop.offsetBy(dx: origin.x, dy: origin.y).insetBy(dx: -2 / scale, dy: -2 / scale)) != false {
                raster = markerOverlay(drawing, over: base, origin: origin, crop: crop, scale: scale)
                if raster != nil { composited = true }
            }
            if raster == nil { raster = image(drawing, crop, scale) }
        }
        guard let raster, raster.width <= edgeLimit, raster.height <= edgeLimit,
              raster.width * raster.height <= pixelLimit else { throw NativeHandwriting.Failure.invalid }
        let png = NSMutableData()
        guard let writer = CGImageDestinationCreateWithData(png, UTType.png.identifier as CFString, 1, nil)
        else { throw NativeHandwriting.Failure.invalid }
        CGImageDestinationAddImage(writer, raster, nil)
        guard CGImageDestinationFinalize(writer) else { throw NativeHandwriting.Failure.invalid }
        return Reply(id: request.id, seq: request.seq, image: png as Data, composited: composited)
    }

    private static func image(_ drawing: PKDrawing, _ crop: CGRect, _ scale: Double) -> CGImage? {
        drawing.image(from: crop, scale: scale).cgImage(forProposedRect: nil, context: nil, hints: nil)
    }

    private static func markerOverlay(_ marker: PKDrawing, over base: PKDrawing,
                                      origin: NativeHandwriting.Origin, crop: CGRect, scale: Double) -> CGImage? {
        let strokes = base.strokes
        guard strokes.count <= 512 else { return nil }
        let rect = crop.offsetBy(dx: origin.x, dy: origin.y)
        let area = rect.insetBy(dx: -2 / scale, dy: -2 / scale)
        var nearby: [PKStroke] = []
        var points = 0
        for stroke in strokes where stroke.renderBounds.intersects(area) {
            points += stroke.path.count
            guard nearby.count < 16, points <= 8192 else { return nil }
            nearby.append(stroke)
        }
        guard !nearby.isEmpty else { return nil }
        let baseCrop = PKDrawing(strokes: nearby)
        let addition = marker.transformed(using: CGAffineTransform(translationX: origin.x, y: origin.y))
        guard let before = image(baseCrop, rect, scale), let after = image(baseCrop.appending(addition), rect, scale),
              before.width == after.width, before.height == after.height, before.width * before.height <= 256 * 1024,
              let old = bitmap(before), let new = bitmap(after), let src = old.data, let dst = new.data else { return nil }
        defer { withExtendedLifetime(old) {} } // Its CGContext owns src.
        let b = src.assumingMemoryBound(to: UInt8.self), t = dst.assumingMemoryBound(to: UInt8.self)
        // WebKit places this image over visible native ink. Solve premultiplied
        // source-over for the change only, including partially covered edges.
        for i in stride(from: 0, to: new.bytesPerRow * new.height, by: 4) {
            if b[i] == t[i], b[i+1] == t[i+1], b[i+2] == t[i+2], b[i+3] == t[i+3] {
                t[i] = 0; t[i+1] = 0; t[i+2] = 0; t[i+3] = 0
                continue
            }
            let uncovered = 255 - Int(b[i+3])
            let alpha = uncovered == 0 ? 255 : max(0, ((Int(t[i+3]) - Int(b[i+3])) * 255 + uncovered / 2) / uncovered)
            for c in 0..<3 {
                let residual = Int(t[i+c]) - ((255-alpha) * Int(b[i+c]) + 127) / 255
                t[i+c] = UInt8(clamping: min(alpha, residual))
            }
            t[i+3] = UInt8(alpha)
        }
        return new.makeImage()
    }

    private static func bitmap(_ image: CGImage) -> CGContext? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                                      bytesPerRow: 4 * image.width, space: space,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
        else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return context
    }

    @available(macOS 13.0, *)
    static func warmUp() {
        // The first image initializes PencilKit's renderer on this process.
        // Pay that cost once on pairing before the nib touches the document.
        let dot = NativeHandwriting.Stroke(ink: "pen", color: "#000000", opacity: 1,
                                           pts: [2, 2, 0.5, 2, 2], tilt: nil, seed: 0)
        let params = Parameters(stroke: dot, rect: Rect(x: 0, y: 0, width: 4, height: 4), scale: 1, seed: nil, appearance: nil)
        _ = try? render(Request(id: "warmup", seq: 0, parameters: params))
    }
}
