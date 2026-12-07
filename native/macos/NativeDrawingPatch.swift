import Foundation

// Canonical PencilKit bytes can shift as its header grows. Describe unchanged
// ranges using offsets into the exact previously confirmed bytes. Every range
// is compared byte-for-byte; the fingerprints only find potential matches.
struct NativeDrawingPatch {
    let prefix, suffix: Int
    let copies: [[Int]] // Destination offset, source offset, length.
    let literals: Data

    static func between(_ original: Data, _ updated: Data) -> Self {
        original.withUnsafeBytes { old in
            updated.withUnsafeBytes { new in
                let common = min(old.count, new.count)
                let prefix = equalRun(old, 0, new, 0, limit: common, reverse: false)
                let suffix = equalRun(old, old.count, new, new.count, limit: common - prefix, reverse: true)
                let oldEnd = old.count - suffix, newEnd = new.count - suffix
                let span = min(oldEnd - prefix, newEnd - prefix)
                var copies: [[Int]] = []
                if span >= 128 {
                    // Bound index RAM and search work even for unrelated
                    // drawings or adversarial runs of repeated byte patterns.
                    let step = max(256, (oldEnd - prefix) / 65536)
                    var anchors: [UInt64: Int] = [:]
                    for from in stride(from: prefix, through: oldEnd - 64, by: step) {
                        anchors[fingerprint(old, from)] = from
                    }
                    var at = prefix, covered = prefix, probes = 0
                    while at <= newEnd - 64 && copies.count < 256 && probes < 262144 {
                        probes += 1
                        guard let from = anchors[fingerprint(new, at)],
                              memcmp(old.baseAddress! + from, new.baseAddress! + at, 64) == 0 else {
                            at += 1
                            continue
                        }
                        let before = equalRun(old, from, new, at, limit: min(from-prefix, at-covered), reverse: true)
                        let after = equalRun(old, from+64, new, at+64, limit: min(oldEnd-from, newEnd-at)-64, reverse: false)
                        let count = before + 64 + after
                        copies.append([at-before, from-before, count])
                        at += 64 + after
                        covered = at
                    }
                }
                let literalCount = newEnd - prefix - copies.reduce(0) { $0 + $1[2] }
                // PencilKit sometimes renumbers references throughout a layer.
                // Reuse its canonical Data directly if the patch saves little.
                if literalCount + copies.count * 40 + 96 >= new.count - new.count / 20 {
                    return Self(prefix: 0, suffix: 0, copies: [], literals: updated)
                }
                var literal = Data(), cursor = prefix
                literal.reserveCapacity(literalCount)
                for copy in copies {
                    if cursor < copy[0] { literal.append(contentsOf: new[cursor..<copy[0]]) }
                    cursor = copy[0] + copy[2]
                }
                if cursor < newEnd { literal.append(contentsOf: new[cursor..<newEnd]) }
                return Self(prefix: prefix, suffix: suffix, copies: copies, literals: literal)
            }
        }
    }

    private static func fingerprint(_ bytes: UnsafeRawBufferPointer, _ i: Int) -> UInt64 {
        let a = bytes.loadUnaligned(fromByteOffset: i, as: UInt64.self)
        let b = bytes.loadUnaligned(fromByteOffset: i + 24, as: UInt64.self)
        let c = bytes.loadUnaligned(fromByteOffset: i + 56, as: UInt64.self)
        return (a &* 0x517cc1b727220a95) ^ (b &* 0x9e3779b97f4a7c15) ^ c
    }

    // In reverse mode the supplied offsets are one past the last byte.
    private static func equalRun(_ a: UnsafeRawBufferPointer, _ ai: Int, _ b: UnsafeRawBufferPointer, _ bi: Int,
                                 limit: Int, reverse: Bool) -> Int {
        var n = 0
        for block in [4096, 64, 1] {
            while n <= limit - block {
                let offset = reverse ? -n-block : n
                guard memcmp(a.baseAddress! + ai + offset, b.baseAddress! + bi + offset, block) == 0 else { break }
                n += block
            }
        }
        return n
    }
}
