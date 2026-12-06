import Darwin
import Foundation
import PencilKit

// Owned by BridgeServer's serial drawing queue. Only numbered chunks and
// opaque revisions cross the socket. No caller has access to a filesystem path.
final class NativeMapTransfer {
    static let chunkSize = 192 * 1024

    struct Command: Decodable {
        let id, op: String
        let index, size: Int?
        let data, baseRevision, encoding: String?
        let origin: NativeHandwriting.Origin?
        let strokes: [NativeHandwriting.Stroke]?
        let eraser: NativeHandwriting.Eraser?
    }
    struct Reply: Encodable {
        let id, op: String
        var index, size, rawDrawingLimit: Int?
        var data, revision, error: String?
    }
    enum Failure: String, LocalizedError {
        case invalid = "Invalid native handwriting transfer."
        case interrupted = "The native handwriting transfer expired or was interrupted."
        case busy = "Another native handwriting transfer is still in progress."
        var errorDescription: String? { rawValue }
    }
    private enum Operation {
        case append(PKDrawing)
        case erase(NativeHandwriting.EraserPath)
    }
    private final class Job {
        let id: String
        let operation: Operation
        let file: FileHandle
        var size: Int
        var offset = 0, index = 0
        var rawBase = false
        var revision: String?
        var lastActivity = Date()

        init(id: String, operation: Operation, size: Int) throws {
            self.id = id
            self.operation = operation
            self.size = size
            // Unlink immediately: termination releases even an incomplete map.
            let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent("mnink-" + UUID().uuidString)
            let fd = Darwin.open(fileURL.path, O_RDWR | O_CREAT | O_EXCL, S_IRUSR | S_IWUSR)
            guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            guard Darwin.unlink(fileURL.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        }
    }
    private var jobs: [UUID: Job] = [:]
    // The last confirmed drawing can skip the next full upload. A request from
    // another pane or a stale revision always starts from that pane's own map.
    private typealias Snapshot = (owner: UUID, revision: String, drawing: PKDrawing, bytes: Int, stamp: Date)
    private var candidate: Snapshot?
    private var cache: Snapshot?

    // The host supplies a revision only after comparing its current canvas
    // with the last confirmed write. Never initiate an upload just to preview.
    func markerPreviewBase(revision: String?, peer: UUID, now: Date = Date()) -> PKDrawing? {
        guard let revision, let entry = cache, entry.owner == peer, entry.revision == revision,
              now.timeIntervalSince(entry.stamp) < 120, entry.bytes <= 2 * 1024 * 1024 else { return nil }
        return entry.drawing
    }

    func disconnect(_ peer: UUID) {
        jobs.removeValue(forKey: peer)
        if candidate?.owner == peer { candidate = nil }
        if cache?.owner == peer { cache = nil }
    }
    func expire(at now: Date = Date()) {
        jobs = jobs.filter { now.timeIntervalSince($0.value.lastActivity) < 120 }
        if let entry = candidate, now.timeIntervalSince(entry.stamp) >= 120 { candidate = nil }
        if let entry = cache, now.timeIntervalSince(entry.stamp) >= 120 { cache = nil }
    }

    func handle(_ request: Command, from peer: UUID) -> Reply? {
        do { return try process(request, from: peer) }
        catch {
            if jobs[peer]?.id == request.id { jobs.removeValue(forKey: peer) }
            return Reply(id: request.id, op: "error", error: error.localizedDescription)
        }
    }

    private func checkSize(_ size: Int, for peer: UUID) throws {
        guard size >= 0 else { throw Failure.invalid }
        let limit = NativeHandwriting.archiveLimit
        guard size <= limit else { throw NativeHandwriting.Failure.largeDrawing }
        let reserved = jobs.reduce(0) { $0 + ($1.key == peer ? 0 : $1.value.size) }
        guard reserved + size <= limit * 2 else { throw Failure.busy }
    }

    private func process(_ request: Command, from peer: UUID) throws -> Reply? {
        let id = request.id
        if request.op == "start" {
            guard jobs[peer] == nil else { throw Failure.busy }
            guard let size = request.size else { throw Failure.invalid }
            try checkSize(size, for: peer)
            let operation: Operation
            if let erase = request.eraser {
                guard #available(macOS 27.0, *), request.strokes == nil, request.origin == nil else { throw Failure.invalid }
                operation = .erase(try NativeHandwriting.eraserPath(erase))
            } else {
                operation = .append(try NativeHandwriting.positionedStroke(request.strokes, at: request.origin))
            }
            let job = try Job(id: id, operation: operation, size: size)
            jobs[peer] = job
            if let entry = cache, entry.owner == peer, entry.revision == request.baseRevision {
                return try merge(job, into: entry.drawing, peer: peer, cachedBase: entry)
            }
            return Reply(id: id, op: "needBase", index: 0, rawDrawingLimit: NativeHandwriting.archiveLimit)
        }
        guard let job = jobs[peer], job.id == id else {
            if request.op == "cancel" { return nil }
            throw Failure.interrupted
        }
        job.lastActivity = Date()
        switch request.op {
        case "cancel":
            if candidate?.owner == peer { candidate = nil }
            jobs.removeValue(forKey: peer)
            return nil
        case "finish":
            guard job.offset == job.size, let revision = job.revision else { throw Failure.invalid }
            if let entry = candidate, entry.owner == peer, entry.revision == revision {
                cache = (peer, revision, entry.drawing, entry.bytes, Date())
                candidate = nil
            }
            jobs.removeValue(forKey: peer)
            return nil
        case "base":
            guard job.revision == nil, request.index == job.index, let size = request.size, size > 0,
                  job.size == 0 || job.size == size, let base64 = request.data else { throw Failure.invalid }
            guard request.encoding == nil || request.encoding == "pencilKit" else { throw Failure.invalid }
            let raw = request.encoding == "pencilKit"
            if job.index == 0 { job.rawBase = raw }
            guard raw == job.rawBase else { throw Failure.invalid }
            if job.size == 0 { try checkSize(size, for: peer); job.size = size }
            let length = min(Self.chunkSize, size - job.offset)
            guard length > 0, base64.utf8.count == (length + 2) / 3 * 4,
                  let bytes = Data(base64Encoded: base64), bytes.count == length else { throw Failure.invalid }
            try job.file.write(contentsOf: bytes)
            job.offset += length
            job.index += 1
            if job.offset < size { return Reply(id: id, op: "needBase", index: job.index) }
            try job.file.seek(toOffset: 0)
            guard let archive = try job.file.readToEnd(), archive.count == size else { throw Failure.interrupted }
            return try merge(job, into: NativeHandwriting.loadMap(archive, raw: job.rawBase), peer: peer)
        case "read":
            guard job.revision != nil, request.index == job.index, job.offset < job.size else { throw Failure.invalid }
            let length = min(Self.chunkSize, job.size - job.offset)
            guard let bytes = try job.file.read(upToCount: length), bytes.count == length else { throw Failure.interrupted }
            let index = job.index
            job.offset += length
            job.index += 1
            return Reply(id: id, op: "chunk", index: index, data: bytes.base64EncodedString())
        default:
            throw Failure.invalid
        }
    }

    private func merge(_ job: Job, into drawing: PKDrawing, peer: UUID, cachedBase: Snapshot? = nil) throws -> Reply {
        let next: PKDrawing, body: Data
        switch job.operation {
        case .append(let stroke):
            (next, body) = try NativeHandwriting.append(stroke, to: drawing)
        case .erase(let eraser):
            guard #available(macOS 27.0, *) else { throw Failure.invalid }
            guard let result = try NativeHandwriting.erase(eraser, from: drawing) else {
                // A drag can cross a lot of blank space before hitting ink.
                // Reuse the exact base this pane supplied for the next segment.
                let revision = cachedBase?.revision ?? UUID().uuidString
                let bytes = cachedBase?.bytes ?? job.size
                cache = (peer, revision, drawing, bytes, Date())
                jobs.removeValue(forKey: peer)
                return Reply(id: job.id, op: "unchanged", size: bytes, revision: revision)
            }
            (next, body) = result
        }
        try checkSize(body.count, for: peer)
        try job.file.truncate(atOffset: 0)
        try job.file.seek(toOffset: 0)
        try job.file.write(contentsOf: body)
        try job.file.seek(toOffset: 0)
        let revision = UUID().uuidString
        job.revision = revision
        candidate = (peer, revision, next, body.count, Date())
        job.offset = 0
        job.index = 0
        job.size = body.count
        job.lastActivity = Date()
        return Reply(id: job.id, op: "result", size: body.count, revision: job.revision)
    }
}
