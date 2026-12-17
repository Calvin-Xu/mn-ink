import Darwin
import Foundation
import PencilKit

// Owned by BridgeServer's serial drawing queue. Only numbered chunks and
// opaque revisions cross the socket. No caller has access to a filesystem path.
final class NativeMapTransfer {
    static let chunkSize = 192 * 1024
    // Decoding, retaining the confirmed revision, and verifying the next one
    // require several live representations. Scale the cold import allowance
    // with the Mac's memory. The old compressed protocol keeps its own limit.
    static let canonicalBudget = Int(ProcessInfo.processInfo.physicalMemory / 24)
    private let transferLimit, canonicalLimit: Int

    init(transferLimit: Int = NativeHandwriting.archiveLimit, canonicalLimit: Int = canonicalBudget) {
        self.transferLimit = min(transferLimit, NativeHandwriting.archiveLimit)
        self.canonicalLimit = min(canonicalLimit, Self.canonicalBudget)
    }

    struct Command: Decodable {
        let id, op: String
        let index, size: Int?
        let delta, patch, hasCanonicalBase, canonicalBase: Bool?
        let data, baseRevision, encoding: String?
        let origin: NativeHandwriting.Origin?
        let strokes: [NativeHandwriting.Stroke]?
        let eraser: NativeHandwriting.Eraser?
    }
    struct Reply: Encodable {
        let id, op: String
        var index, size, rawDrawingLimit: Int?
        var data, revision, error: String?
        var delta: Bool?
        var counts: [Int]?
        var patch, canonical: Bool?
        var baseRevision: String?
        var prefix, suffix, fullSize: Int?
        var copies: [[Int]]?
        var match: NativeHandwriting.RecoveryMatch?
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
        case compare(PKStroke)
    }
    private final class Job {
        let id: String
        let operation: Operation
        let delta, patch: Bool
        let baseRevision: String?
        let hostHasBytes: Bool
        var canonicalUpload = false
        var output: Data?
        var candidate: Snapshot?
        let file: FileHandle
        var size: Int
        var offset = 0, index = 0
        var rawBase = false
        var revision: String?
        var lastActivity = Date()

        init(id: String, operation: Operation, size: Int, delta: Bool, patch: Bool,
             baseRevision: String?, hostHasBytes: Bool) throws {
            self.id = id
            self.operation = operation
            self.delta = delta
            self.patch = patch
            self.baseRevision = baseRevision
            self.hostHasBytes = hostHasBytes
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
    private struct Snapshot {
        let revision: String, drawing: PKDrawing, bytes: Int
        var stamp = Date()
        var canonicalMode = false
        var canonical: Data?
        var index: NativeStrokeIndex?
    }
    private var cache: [UUID: Snapshot] = [:]

    private func remember(_ snapshot: Snapshot, for peer: UUID) {
        cache[peer] = snapshot
        var bytes = cache.values.reduce(0) { $0 + $1.bytes }
        // Bound total retained canonical bytes even when panes/documents change.
        while cache.count > 4 || bytes > canonicalLimit {
            guard let oldest = cache.filter({ $0.key != peer }).min(by: { $0.value.stamp < $1.value.stamp }) else { break }
            cache.removeValue(forKey: oldest.key)
            bytes -= oldest.value.bytes
        }
    }

    func markerPreviewBase(revision: String?, peer: UUID, now: Date = Date()) -> PKDrawing? {
        guard let revision, let entry = cache[peer], entry.revision == revision,
              now.timeIntervalSince(entry.stamp) < 120, entry.bytes <= 2 * 1024 * 1024 else { return nil }
        return entry.drawing
    }

    func disconnect(_ peer: UUID) {
        jobs.removeValue(forKey: peer)
        cache.removeValue(forKey: peer)
    }
    func expire(at now: Date = Date()) {
        jobs = jobs.filter { now.timeIntervalSince($0.value.lastActivity) < 120 }
        cache = cache.filter { now.timeIntervalSince($0.value.stamp) < 120 }
    }

    func handle(_ request: Command, from peer: UUID) -> Reply? {
        do { return try process(request, from: peer) }
        catch {
            if jobs[peer]?.id == request.id { jobs.removeValue(forKey: peer) }
            return Reply(id: request.id, op: "error", error: error.localizedDescription)
        }
    }

    private func checkSize(_ size: Int, for peer: UUID, patch: Bool) throws {
        guard size >= 0 else { throw Failure.invalid }
        guard size <= (patch ? canonicalLimit : transferLimit) else { throw NativeHandwriting.Failure.largeDrawing }
        var reserved = 0, legacyReserved = 0
        for (owner, job) in jobs where owner != peer {
            reserved += max(job.size, job.candidate?.bytes ?? 0)
            if !job.patch { legacyReserved += job.size }
        }
        guard reserved + size <= 2 * max(transferLimit, canonicalLimit),
              patch || legacyReserved + size <= 2 * transferLimit else { throw Failure.busy }
    }

    private func process(_ request: Command, from peer: UUID) throws -> Reply? {
        let id = request.id
        if request.op == "start" || request.op == "compare" {
            guard jobs[peer] == nil else { throw Failure.busy }
            guard let size = request.size else { throw Failure.invalid }
            let delta = request.delta == true, patch = request.patch == true
            guard !delta || (!patch && size == 0 && request.baseRevision == nil) else { throw Failure.invalid }
            try checkSize(size, for: peer, patch: patch)
            let operation: Operation
            if request.op == "compare" {
                // A distinct operation makes older helpers reject a recovery
                // query instead of treating it as an unconditional append.
                guard #available(macOS 13.0, *), patch, !delta, size == 0, request.eraser == nil,
                      request.strokes?.first?.seed != nil else { throw Failure.invalid }
                let drawing = try NativeHandwriting.positionedStroke(request.strokes, at: request.origin)
                operation = .compare(drawing.strokes[0])
            } else if let erase = request.eraser {
                guard #available(macOS 27.0, *), request.strokes == nil, request.origin == nil else { throw Failure.invalid }
                operation = .erase(try NativeHandwriting.eraserPath(erase))
            } else {
                operation = .append(try NativeHandwriting.positionedStroke(request.strokes, at: request.origin))
            }
            let job = try Job(id: id, operation: operation, size: size, delta: delta, patch: patch,
                              baseRevision: request.baseRevision, hostHasBytes: request.hasCanonicalBase != false)
            jobs[peer] = job
            if delta, case .append(let stroke) = operation {
                return try result(job, body: NativeHandwriting.verifiedBody(stroke), peer: peer)
            }
            if !delta, let entry = cache[peer], entry.revision == request.baseRevision, entry.canonicalMode == patch {
                return try merge(job, into: entry.drawing, peer: peer, cachedBase: entry)
            }
            return Reply(id: id, op: "needBase", index: 0, rawDrawingLimit: patch ? canonicalLimit : transferLimit)
        }
        guard let job = jobs[peer], job.id == id else {
            if request.op == "cancel" { return nil }
            throw Failure.interrupted
        }
        job.lastActivity = Date()
        switch request.op {
        case "cancel":
            jobs.removeValue(forKey: peer)
            return nil
        case "finish":
            guard job.offset == job.size, let revision = job.revision else { throw Failure.invalid }
            if job.delta {
                cache.removeValue(forKey: peer)
            } else if var entry = job.candidate, entry.revision == revision {
                entry.stamp = Date()
                remember(entry, for: peer)
            }
            jobs.removeValue(forKey: peer)
            return nil
        case "base":
            guard job.revision == nil, request.index == job.index, let size = request.size, size > 0,
                  job.size == 0 || job.size == size, let base64 = request.data else { throw Failure.invalid }
            guard request.encoding == nil || request.encoding == "pencilKit" else { throw Failure.invalid }
            let raw = request.encoding == "pencilKit"
            if job.index == 0 {
                job.rawBase = raw
                job.canonicalUpload = request.canonicalBase == true
                if job.canonicalUpload {
                    guard raw, job.patch, job.hostHasBytes, let revision = job.baseRevision,
                          NativeHandwriting.validID(revision) else { throw Failure.invalid }
                }
            }
            guard request.canonicalBase == nil || request.canonicalBase == job.canonicalUpload, raw == job.rawBase else { throw Failure.invalid }
            if job.index == 0 {
                try checkSize(size, for: peer, patch: job.patch)
                if job.patch {
                    var disk = statfs()
                    guard fstatfs(job.file.fileDescriptor, &disk) == 0,
                          UInt64(disk.f_bavail) * UInt64(disk.f_bsize) >= UInt64(size) + 16 * 1024 * 1024
                    else { throw POSIXError(.ENOSPC) }
                }
                job.size = size
            }
            let length = min(Self.chunkSize, size - job.offset)
            guard length > 0, base64.utf8.count == (length + 2) / 3 * 4,
                  let bytes = Data(base64Encoded: base64), bytes.count == length else { throw Failure.invalid }
            try job.file.write(contentsOf: bytes)
            job.offset += length
            job.index += 1
            if job.offset < size { return Reply(id: id, op: "needBase", index: job.index) }
            let archive: Data
            if job.patch {
                // Map the sealed input spool read-only. This file is never
                // truncated under PencilKit; patch results use separate bytes.
                guard let ptr = mmap(nil, size, PROT_READ, MAP_PRIVATE, job.file.fileDescriptor, 0),
                      ptr != MAP_FAILED else { throw POSIXError(.ENOMEM) }
                archive = Data(bytesNoCopy: ptr, count: size, deallocator: .unmap)
            } else {
                try job.file.seek(toOffset: 0)
                guard let data = try job.file.readToEnd(), data.count == size else { throw Failure.interrupted }
                archive = data
            }
            let drawing = try NativeHandwriting.loadMap(archive, raw: job.rawBase, canonicalLimit: job.patch ? canonicalLimit : nil)
            let supplied = job.canonicalUpload ? Snapshot(revision: job.baseRevision!, drawing: drawing, bytes: size,
                canonicalMode: true, canonical: archive) : nil
            return try merge(job, into: drawing, peer: peer, cachedBase: supplied)
        case "read":
            guard job.revision != nil, request.index == job.index, job.offset < job.size else { throw Failure.invalid }
            let length = min(Self.chunkSize, job.size - job.offset)
            let bytes: Data
            if let output = job.output { bytes = output[job.offset..<(job.offset + length)] }
            else {
                guard let part = try job.file.read(upToCount: length), part.count == length else { throw Failure.interrupted }
                bytes = part
            }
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
        var index = cachedBase?.index
        let limit = job.patch ? canonicalLimit : nil
        switch job.operation {
        case .compare(let stroke):
            guard #available(macOS 13.0, *) else { throw Failure.invalid }
            let match = NativeHandwriting.recoveryMatch(stroke, in: drawing)
            // The queried revision contains exactly the supplied drawing.
            // No output drawing, candidate edit, or finish command is needed.
            jobs.removeValue(forKey: peer)
            var snapshot = cachedBase ?? Snapshot(revision: UUID().uuidString, drawing: drawing,
                                                   bytes: job.size, canonicalMode: true)
            snapshot.stamp = Date()
            remember(snapshot, for: peer)
            return Reply(id: job.id, op: "compared", size: snapshot.bytes, revision: snapshot.revision,
                         canonical: true, match: match)
        case .append(let stroke):
            (next, body) = try NativeHandwriting.append(stroke, to: drawing, canonicalLimit: limit)
            if index != nil { index?.append(next.strokes.last!) }
        case .erase(let eraser):
            guard #available(macOS 27.0, *) else { throw Failure.invalid }
            if job.delta {
                guard let edit = try NativeHandwriting.eraseDelta(eraser, candidates: drawing) else {
                    jobs.removeValue(forKey: peer)
                    return Reply(id: job.id, op: "unchanged", size: 0, revision: UUID().uuidString, delta: true)
                }
                return try result(job, body: edit.body, peer: peer, counts: edit.counts)
            }
            if job.patch && index == nil { index = NativeStrokeIndex(drawing) }
            var changes: [(Int, Int)] = []
            guard let result = try NativeHandwriting.erase(eraser, from: drawing, canonicalLimit: limit,
                candidatePositions: index?.positions(in: eraser.bounds), record: { slot, replacements in
                    if job.patch { changes.append((slot, replacements.count)) }
                }) else {
                // A drag can cross a lot of blank space before hitting ink.
                // Reuse the exact base this pane supplied for the next segment.
                jobs.removeValue(forKey: peer)
                let revision = cachedBase?.revision ?? UUID().uuidString
                let bytes = cachedBase?.bytes ?? job.size
                remember(Snapshot(revision: revision, drawing: drawing, bytes: bytes,
                                  canonicalMode: job.patch, canonical: cachedBase?.canonical, index: index), for: peer)
                return Reply(id: job.id, op: "unchanged", size: bytes, revision: revision, canonical: job.patch ? true : nil)
            }
            (next, body) = result
            if index != nil {
                // Derive bounds from the actual reopened canonical fragments:
                // PencilKit can recompute their integer render bounds on load.
                var shift = 0
                let strokes = next.strokes
                let updates = changes.map { (slot, count) -> (Int, [CGRect]) in
                    let at = slot + shift
                    shift += count - 1
                    return (slot, strokes[at..<(at + count)].map(\.renderBounds))
                }
                index?.replace(updates)
            }
        }

        try checkSize(body.count, for: peer, patch: job.patch)
        var payload = body, diff: NativeDrawingPatch?
        if let old = cachedBase?.canonical, job.patch && job.hostHasBytes {
            let edits = NativeDrawingPatch.between(old, body)
            if edits.literals.count < body.count {
                diff = edits
                payload = edits.literals
            }
        }
        var reply = try result(job, body: payload, peer: peer)
        if let revision = reply.revision {
            job.candidate = Snapshot(revision: revision, drawing: next, bytes: body.count, canonicalMode: job.patch,
                                     canonical: job.patch ? body : nil, index: index)
        }
        if job.patch { reply.canonical = true; reply.fullSize = body.count }
        if let diff {
            reply.patch = true
            reply.baseRevision = cachedBase?.revision
            reply.prefix = diff.prefix
            reply.suffix = diff.suffix
            if !diff.copies.isEmpty { reply.copies = diff.copies }
        }
        return reply
    }

    private func result(_ job: Job, body: Data, peer: UUID, counts: [Int]? = nil) throws -> Reply {
        try checkSize(body.count, for: peer, patch: job.patch)
        if job.patch {
            job.output = body
        } else {
            try job.file.truncate(atOffset: 0)
            try job.file.seek(toOffset: 0)
            try job.file.write(contentsOf: body)
            try job.file.seek(toOffset: 0)
        }
        let revision = UUID().uuidString
        job.revision = revision
        job.offset = 0
        job.index = 0
        job.size = body.count
        job.lastActivity = Date()
        return Reply(id: job.id, op: "result", size: body.count, revision: revision,
                     delta: job.delta ? true : nil, counts: counts)
    }
}
