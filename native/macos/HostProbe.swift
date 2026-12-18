import AppKit
import MachO
import Security

// The add-on can't inspect KVC-only ivars. Verify their declarations in the
// running app's signed executable without loading it or accessing any study.
final class HostProbe {
    private struct FileStamp: Equatable {
        let device: dev_t, inode: ino_t, size: off_t, changed: Int, nanos: Int

        init?(_ url: URL) {
            var s = stat()
            guard stat(url.path, &s) == 0 else { return nil }
            device = s.st_dev
            inode = s.st_ino
            size = s.st_size
            changed = s.st_ctimespec.tv_sec
            nanos = s.st_ctimespec.tv_nsec
        }
    }

    private struct Host: Equatable {
        let pid: pid_t, start: Date, cpu: Int, identifier: String, url: URL
        let binary: FileStamp, plist: FileStamp
    }

    private enum Selection: Equatable {
        case absent, ambiguous, unavailable, running(Host)

        static func current() -> Selection {
            let apps = PenMonitor.targetIdentifiers.flatMap {
                NSRunningApplication.runningApplications(withBundleIdentifier: $0)
            }.filter { !$0.isTerminated }
            guard !apps.isEmpty else { return .absent }
            guard apps.count == 1 else { return .ambiguous }
            let app = apps[0]
            guard let url = app.executableURL, let bundle = app.bundleURL, let start = app.launchDate,
                  let id = app.bundleIdentifier, let binary = FileStamp(url),
                  let plist = FileStamp(bundle.appendingPathComponent("Contents/Info.plist")) else { return .unavailable }
            return .running(Host(pid: app.processIdentifier, start: start, cpu: app.executableArchitecture,
                                 identifier: id, url: url, binary: binary, plist: plist))
        }
    }

    private var selection: Selection?
    private var generation = 0
    private let queue = DispatchQueue(label: "io.github.calvin-xu.mnink.host-probe", qos: .userInitiated)

    // On the main queue, publish only transitions. Revoke a previous result
    // immediately when the process changes or an update replaces its files.
    func refresh(_ completion: @escaping ([String: Any]) -> Void) {
        let current = Selection.current()
        guard selection != current else { return }
        selection = current
        generation += 1
        switch current {
        case .absent: completion(Self.result("absent"))
        case .ambiguous: completion(Self.result("ambiguous"))
        case .unavailable: completion(Self.result("unavailable"))
        case .running(let host):
            let ticket = generation
            completion(Self.result("checking"))
            queue.async { [weak self] in
                let result = Self.inspect(host)
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.generation == ticket else { return }
                    guard current == Selection.current() else { self.refresh(completion); return }
                    completion(result)
                }
            }
        }
    }

    private static func result(_ status: String, _ version: String = "", _ build: String = "",
                               reload: Bool = false) -> [String: Any] {
        ["status": status, "version": version, "build": build, "reload": reload]
    }

    private static func inspect(_ host: Host) -> [String: Any] {
        let attrs = [kSecGuestAttributePid as String: host.pid] as CFDictionary
        var running: SecCode?, file: SecStaticCode?, raw: CFDictionary?
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &running) == errSecSuccess, let running else {
            return result("unavailable")
        }
        // The dynamic check couples the process to the on-disk signature,
        // including when an updater replaced the app at the same path.
        let executableOnly = SecCSFlags(rawValue: kSecCSDoNotValidateResources)
        guard SecCodeCheckValidity(running, [], nil) == errSecSuccess,
              SecCodeCopyStaticCode(running, [], &file) == errSecSuccess, let file,
              SecStaticCodeCheckValidity(file, executableOnly, nil) == errSecSuccess,
              SecCodeCopySigningInformation(file, [], &raw) == errSecSuccess, let info = raw as? [String: Any],
              info[kSecCodeInfoIdentifier as String] as? String == host.identifier,
              info[kSecCodeInfoMainExecutable as String] as? URL == host.url,
              let plist = info[kSecCodeInfoPList as String] as? [String: Any],
              plist["CFBundleIdentifier"] as? String == host.identifier else { return result("changed") }
        func number(_ key: String) -> String? {
            guard let value = plist[key] as? String, value.utf8.count <= 32,
                  value.range(of: #"\A[0-9]+(?:\.[0-9]+)*\z"#, options: .regularExpression) != nil else { return nil }
            return value
        }
        guard let version = number("CFBundleShortVersionString"), let build = number("CFBundleVersion") else {
            return result("unavailable")
        }
        do {
            let data = try Data(contentsOf: host.url, options: .mappedIfSafe)
            let reload = try PDFPageMetadata.verify(data, cpu: host.cpu)
            return result("verified", version, build, reload: reload)
        } catch PDFPageMetadata.Failure.incompatible {
            return result("incompatible", version, build)
        } catch {
            return result("unavailable", version, build)
        }
    }
}

// A deliberately small reader for modern 64-bit Mach-O executables. Follow
// class list -> class_ro_t -> instance methods and ivars. Searching strings
// alone would accept unrelated classes, stale selectors and wrong signatures.
// Neither Xcode nor command-line tools are needed on the end user's Mac.
struct PDFPageMetadata {
    enum Failure: Error { case unavailable, incompatible }
    private let bytes: UnsafeRawBufferPointer

    static func verify(_ data: Data, cpu: Int) throws -> Bool {
        try data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let file = PDFPageMetadata(bytes: raw)
            let slice = try file.slice(cpu)
            return try PDFPageMetadata(bytes: slice).check(cpu)
        }
    }

    private func read<T>(_ offset: Int, _ type: T.Type) throws -> T {
        guard offset >= 0, offset <= bytes.count - MemoryLayout<T>.size else { throw Failure.unavailable }
        return bytes.loadUnaligned(fromByteOffset: offset, as: type)
    }

    private func word(_ offset: Int) throws -> Int { Int(try read(offset, UInt32.self)) }

    private func slice(_ cpu: Int) throws -> UnsafeRawBufferPointer {
        guard cpu == CPU_TYPE_ARM64 || cpu == CPU_TYPE_X86_64 else { throw Failure.unavailable }
        guard try word(0) == FAT_CIGAM else { return bytes }
        let count = Int(try read(4, UInt32.self).bigEndian)
        guard count <= 32 else { throw Failure.unavailable }
        var found: Range<Int>?
        for i in 0..<count {
            let arch = try read(8 + i * 20, fat_arch.self)
            guard arch.cputype.bigEndian == cpu else { continue }
            let start = Int(arch.offset.bigEndian), end = start + Int(arch.size.bigEndian)
            guard found == nil, end <= bytes.count else { throw Failure.unavailable }
            found = start..<end
        }
        guard let found else { throw Failure.unavailable }
        return UnsafeRawBufferPointer(rebasing: bytes[found])
    }

    // In a DYLD_CHAINED_PTR_64_OFFSET image a local pointer's low 36 bits
    // are its offset from the image base. Never interpret an external bind.
    private func pointer(_ offset: Int) throws -> Int {
        let raw = try read(offset, UInt64.self)
        guard raw >> 63 == 0 else { throw Failure.unavailable }
        let target = Int(raw & 0xf_ffff_ffff)
        guard target > 0, target < bytes.count else { throw Failure.unavailable }
        return target
    }

    private func string(_ start: Int) throws -> String {
        guard start >= 0, start < bytes.count,
              let end = bytes[start...].prefix(2048).firstIndex(of: 0),
              let value = String(bytes: bytes[start..<end], encoding: .utf8) else { throw Failure.unavailable }
        return value
    }

    private func classList(_ cpu: Int) throws -> Range<Int> {
        let header = try read(0, mach_header_64.self)
        guard header.magic == MH_MAGIC_64, header.filetype == MH_EXECUTE, header.cputype == cpu,
              header.ncmds < 4096 else { throw Failure.unavailable }
        var offset = 32, list: Range<Int>?, fixups = false, base: UInt64?
        for _ in 0..<header.ncmds {
            let command = try read(offset, load_command.self)
            let next = offset + Int(command.cmdsize)
            guard command.cmdsize >= 8, next <= bytes.count else { throw Failure.unavailable }
            if command.cmd == LC_SEGMENT_64 {
                let segment = try read(offset, segment_command_64.self)
                guard 72 + Int(segment.nsects) * 80 == command.cmdsize,
                      segment.fileoff <= bytes.count, segment.filesize <= UInt64(bytes.count) - segment.fileoff else {
                    throw Failure.unavailable
                }
                if segment.filesize != 0 && segment.nsects != 0 {
                    // Require linear file offsets for segments with sections.
                    if segment.fileoff == 0 { base = segment.vmaddr }
                    guard segment.vmaddr >= segment.fileoff, segment.vmaddr - segment.fileoff == base else {
                        throw Failure.unavailable
                    }
                }
                for i in 0..<Int(segment.nsects) {
                    let s = offset + 72 + i * 80
                    guard bytes[s..<(s + 16)].elementsEqual("__objc_classlist".utf8) else { continue }
                    let section = try read(s, section_64.self)
                    let start = Int(section.offset)
                    guard list == nil, section.size <= 8 * 65536, section.size % 8 == 0,
                          start + Int(section.size) <= bytes.count else { throw Failure.unavailable }
                    list = start..<(start + Int(section.size))
                }
            } else if command.cmd == LC_DYLD_CHAINED_FIXUPS {
                let table = try word(offset + 8)
                let starts = try table + word(table + 4)
                let count = try word(starts)
                guard try word(table) == 0, count < 256 else { throw Failure.unavailable }
                for i in 0..<count {
                    let pos = try word(starts + 4 + i * 4)
                    guard pos != 0 else { continue }
                    guard try read(starts + pos + 6, UInt16.self) == 6 else { throw Failure.unavailable }
                    fixups = true
                }
            }
            offset = next
        }
        guard fixups, offset == 32 + Int(header.sizeofcmds), let list else { throw Failure.unavailable }
        return list
    }

    private func methodList(_ ro: Int) throws -> [String: String] {
        if try read(ro + 32, UInt64.self) == 0 { return [:] }
        let methods = try pointer(ro + 32)
        let format = try word(methods), count = try word(methods + 4)
        guard count < 65536, format == 0x8000000c || format == 24 else { throw Failure.unavailable }
        var selectors = [String: String]()
        for i in 0..<count {
            let entry = methods + 8 + i * (format & 0xffff)
            let name: String, signature: String
            if format == 24 {
                name = try string(pointer(entry))
                signature = try string(pointer(entry + 8))
            } else {
                // Relative method entries point to an indirect selector
                // reference, but the type string is directly relative.
                name = try string(pointer(entry + Int(read(entry, Int32.self))))
                signature = try string(entry + 4 + Int(read(entry + 4, Int32.self)))
            }
            guard selectors.updateValue(signature, forKey: name) == nil else { throw Failure.incompatible }
        }
        return selectors
    }

    private func check(_ cpu: Int) throws -> Bool {
        let list = try classList(cpu)
        var page: Int?, meta: Int?
        for slot in stride(from: list.lowerBound, to: list.upperBound, by: 8) {
            // class_t.data includes low Swift flags, followed by class_ro_t.
            let cls = try pointer(slot)
            let ro = try pointer(cls + 32) & ~7
            guard try string(pointer(ro + 24)) == "PDFPageScrollView" else { continue }
            guard page == nil, try word(ro) & 1 == 0 else { throw Failure.incompatible }
            page = ro
            meta = try pointer(pointer(cls) + 32) & ~7
        }
        guard let page, let meta, try word(meta) & 1 != 0 else { throw Failure.incompatible }
        let selectors = try methodList(page)
        // Reject new overrides that could disable or redirect the KVC reads.
        guard try methodList(meta)["accessInstanceVariablesDirectly"] == nil,
              selectors["valueForKey:"] == nil, selectors["index"] == "Q16@0:8",
              selectors["mn_writingStateSnapshot"] == "@16@0:8",
              selectors["mn_writingTargetSnapshot"] == "@16@0:8" else { throw Failure.incompatible }
        let fields = try pointer(page + 48), fieldCount = try word(fields + 4)
        guard try word(fields) == 32, fieldCount < 65536 else { throw Failure.unavailable }
        var ivars = [String: (String, Int)]()
        for i in 0..<fieldCount {
            let field = fields + 8 + i * 32
            let name = try string(pointer(field + 8))
            let type = try string(pointer(field + 16))
            let size = try word(field + 28)
            guard ivars.updateValue((type, size), forKey: name) == nil else { throw Failure.incompatible }
        }
        guard ivars["_bookSketchLoaded"] == nil, ivars["_isBookSketchLoaded"] == nil,
              ivars["_mn_writingLoadedTarget"] == nil, ivars["_isMn_writingLoadedTarget"] == nil,
              let index = ivars["index"], index == ("Q", 8),
              let loaded = ivars["bookSketchLoaded"], loaded == (cpu == CPU_TYPE_X86_64 ? "c" : "B", 1),
              let target = ivars["mn_writingLoadedTarget"], target == ("@\"NSDictionary\"", 8) else {
            throw Failure.incompatible
        }
        return selectors["loadBookSketch"] == "v16@0:8"
    }
}
