import AppKit
import CoreGraphics
import IOKit.hidsystem

// Global coordinates, device and window IDs never leave the helper.
struct PenWindowPosition: Encodable {
    let u: Double
    let v: Double
    let w: Double
    let h: Double
}

struct PenSample: Encodable {
    var t: Double
    var pressure: Double
    var eraser: Bool
    var contact: Bool
    var phase: String
    var pos: PenWindowPosition? = nil
    var tiltX: Double? = nil
    var tiltY: Double? = nil
}

struct TargetPenWindow: Equatable {
    let id: CGWindowID
    let bounds: CGRect  // WindowServer coordinates, in points, origin at main display's top-left.
    var coveringWindows: [CGRect] = []

    static func frontmost(for pid: pid_t) -> TargetPenWindow? {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                        kCGNullWindowID) as? [[String: Any]] else { return nil }
        let normal = Int(CGWindowLevelForKey(.normalWindow))
        for (index, win) in windows.enumerated() {
            guard win[kCGWindowOwnerPID as String] as? Int == Int(pid),
                  win[kCGWindowLayer as String] as? Int == normal,
                  let alpha = win[kCGWindowAlpha as String] as? Double, alpha > 0 else { continue }
            guard let id = win[kCGWindowNumber as String] as? CGWindowID,
                  let dict = win[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: dict),
                  bounds.width > 0, bounds.height > 0 else { return nil }
            // On some external displays AppKit cannot provide a hit window.
            // Retain only the overlap with visible windows ordered ABOVE this
            // one. Discard the list and metadata after building the rectangles.
            var covers: [CGRect] = []
            for above in windows[..<index] {
                guard let opacity = above[kCGWindowAlpha as String] as? Double, opacity > 0,
                      let position = above[kCGWindowBounds as String] as? NSDictionary,
                      let frame = CGRect(dictionaryRepresentation: position) else { continue }
                let isCursor = above[kCGWindowLayer as String] as? Int == Int(CGWindowLevelForKey(.cursorWindow)) &&
                               above[kCGWindowOwnerName as String] as? String == "Window Server"
                let overlap = frame.intersection(bounds)
                if !isCursor && !overlap.isEmpty { covers.append(overlap) }
            }
            return TargetPenWindow(id: id, bounds: bounds, coveringWindows: covers)
        }
        return nil
    }

    static func hit(at point: CGPoint, event: CGEvent? = nil) -> CGWindowID? {
        if let event, [.leftMouseDown, .leftMouseDragged, .mouseMoved].contains(event.type) {
            let target = event.getIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent)
            if target > 0 { return CGWindowID(exactly: target) }
        }
        // AppKit's click hit-test ignores noninteractive cursor / HUD windows
        // and includes other apps, menus and popovers that actually receive clicks.
        let appKitPoint = NSPoint(x: point.x, y: CGDisplayBounds(CGMainDisplayID()).height - point.y)
        let number = NSWindow.windowNumber(at: appKitPoint, belowWindowWithWindowNumber: 0)
        return number > 0 ? CGWindowID(exactly: number) : nil
    }

    func receives(_ point: CGPoint, hit: CGWindowID?) -> Bool {
        guard bounds.contains(point) else { return false }
        if let hit, hit != 0 { return hit == id }
        return !coveringWindows.contains(where: { $0.contains(point) })
    }
}

struct PenContactRoute {
    private(set) var window: TargetPenWindow?
    private var lastCheck = 0.0

    mutating func reset() { window = nil }

    static func permits(type: NSEvent.EventType, flags: CGEventFlags, buttons: Int64) -> Bool {
        let shortcuts: CGEventFlags = [.maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn]
        guard flags.intersection(shortcuts).isEmpty, buttons & ~Int64(NSEvent.ButtonMask.penTip.rawValue) == 0 else {
            return false
        }
        return type == .tabletPoint || type == .leftMouseDown || type == .leftMouseDragged || type == .mouseMoved
    }

    mutating func position(for sample: PenSample, at point: CGPoint, allowed: Bool, now: Double,
                           hit: () -> CGWindowID?, front: () -> TargetPenWindow?) -> PenWindowPosition? {
        guard allowed, sample.contact, point.x.isFinite, point.y.isFinite else { reset(); return nil }
        if sample.phase == "down" {
            window = front()
            lastCheck = now
        }
        guard var active = window else { return nil }
        // Check the actual hit on each sample. Re-read window order and bounds
        // at most ten times a second during this contact; stop if it moved.
        if now - lastCheck >= 0.1 {
            lastCheck = now
            guard let fresh = front(), fresh.id == active.id, fresh.bounds == active.bounds else { reset(); return nil }
            active = fresh
            window = fresh
        }
        guard active.receives(point, hit: hit()) else { reset(); return nil }
        let r = active.bounds
        return PenWindowPosition(u: (point.x - r.minX) / r.width, v: (point.y - r.minY) / r.height,
                                 w: r.width, h: r.height)
    }
}

enum TabletUpdate {
    case sample(PenSample)
    case reset
    case mouseReset
}

struct TabletInput {
    private var erasers: [Int: Bool] = [:]
    private var tiltDevices: Set<Int> = []
    private var activeID: Int?
    private var tipDown = false
    private var downTime: Double?

    mutating func clear() {
        erasers.removeAll()
        tiltDevices.removeAll()
        activeID = nil
        tipDown = false
        downTime = nil
    }

    mutating func proximity(id: Int, entering: Bool, eraser: Bool, capabilities: Int = 0) -> TabletUpdate? {
        let tiltMask = NX_TABLET_CAPABILITY_TILTXMASK | NX_TABLET_CAPABILITY_TILTYMASK
        if entering && capabilities & Int(tiltMask) == Int(tiltMask) {
            tiltDevices.insert(id)
        } else {
            tiltDevices.remove(id)
        }
        if entering {
            erasers[id] = eraser
        } else {
            erasers.removeValue(forKey: id)
        }
        guard activeID == id else { return nil }
        activeID = nil
        tipDown = false
        return .reset
    }

    mutating func regularMouse(type: NSEvent.EventType, time: Double) -> TabletUpdate? {
        guard let id = activeID else { return nil }
        // Some drivers interleave ordinary mouse events with standalone tablet points.
        // The final mouse-up still belongs to the pen. A second down can announce
        // the same contact after the first tablet sample.
        if tipDown {
            if type == .leftMouseDragged { return nil }
            if type == .leftMouseDown, let downTime, (0...30).contains(time - downTime) { return nil }
        }
        let wasDown = tipDown
        activeID = nil
        tipDown = false
        downTime = nil
        if type == .leftMouseUp {
            return wasDown ? .sample(PenSample(t: time, pressure: 0, eraser: erasers[id] ?? false,
                                               contact: false, phase: "up")) : nil
        }
        return .mouseReset
    }

    mutating func point(id: Int, pressure: Double, onTip: Bool, type: NSEvent.EventType,
                        time: Double, tilt: NSPoint? = nil) -> TabletUpdate {
        let value = pressure.isFinite ? max(0, min(1, pressure)) : 0
        let wasDown = id == activeID && tipDown
        let hoverOnly = type == .mouseMoved && !wasDown
        let contact = type != .leftMouseUp && !hoverOnly && (onTip || value > 0 || type == .leftMouseDown)
        let phase: String
        if contact {
            phase = wasDown ? "move" : "down"
        } else {
            phase = wasDown || type == .leftMouseUp ? "up" : "hover"
        }
        if phase == "down" { downTime = time } else if !contact { downTime = nil }
        activeID = id
        tipDown = contact
        var sample = PenSample(t: time, pressure: contact ? value : 0, eraser: erasers[id] ?? false,
                               contact: contact, phase: phase)
        // A helper launched with the pen already in proximity can miss the
        // capability mask. An actual tilted sample establishes support even
        // for drivers that leave the capability bits unset. Keep reporting a
        // supported upright pen, while a pressure-only device omits both axes.
        if let tilt, tilt.x.isFinite, tilt.y.isFinite {
            if tilt != .zero { tiltDevices.insert(id) }
            if contact && tiltDevices.contains(id) {
                // NSEvent.tilt is normalized, with positive X right and Y
                // toward the bottom of the tablet. PointerEvent uses degrees.
                sample.tiltX = Double(min(1, max(-1, tilt.x))) * 90
                sample.tiltY = Double(min(1, max(-1, tilt.y))) * 90
            }
        }
        return .sample(sample)
    }

    mutating func read(_ event: NSEvent) -> TabletUpdate? {
        let time = (Date().timeIntervalSince1970 - (ProcessInfo.processInfo.systemUptime - event.timestamp)) * 1000
        switch event.type {
        case .tabletProximity: break
        case .tabletPoint: break
        case .mouseMoved, .leftMouseDown, .leftMouseDragged, .leftMouseUp,
             .rightMouseDown, .rightMouseUp, .rightMouseDragged,
             .otherMouseDown, .otherMouseUp, .otherMouseDragged:
            if event.subtype != .tabletProximity && event.subtype != .tabletPoint { return regularMouse(type: event.type, time: time) }
        default: return nil
        }
        if event.type == .tabletProximity || (event.type != .tabletPoint && event.subtype == .tabletProximity) {
            return proximity(id: event.deviceID, entering: event.isEnteringProximity, eraser: event.pointingDeviceType == .eraser,
                             capabilities: event.capabilityMask)
        }
        // The mouse pressure field can be quantized. The embedded tablet field has full precision.
        let full = event.cgEvent?.getDoubleValueField(.tabletEventPointPressure) ?? 0
        let fallback: Double = event.type == .mouseMoved ? 0 : Double(event.pressure)
        return point(id: event.deviceID, pressure: full > 0 ? full : fallback,
                     onTip: event.buttonMask.contains(.penTip), type: event.type, time: time, tilt: event.tilt)
    }
}

// A session event tap receives the original mouse/tablet payload without changing delivery.
// A disabled tap resets contact, including after sleep or an event-tap timeout.
final class PenMonitor {
    private let onUpdate: (TabletUpdate) -> Void
    private var input = TabletInput()
    private var route = PenContactRoute()
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var observers: [NSObjectProtocol] = []
    private var focusedPID: pid_t?
    private var sessionActive = true
    private let workspace = NSWorkspace.shared
    static let targetIdentifiers = ["QReader.MarginStudy.easy", "com.QReader.MarginStudyMac-setapp"]

    init(onUpdate: @escaping (TabletUpdate) -> Void) {
        self.onUpdate = onUpdate
    }

    var isListening: Bool {
        guard let tap else { return false }
        return CFMachPortIsValid(tap) && CGEvent.tapIsEnabled(tap: tap)
    }

    func start() {
        guard !isListening, CGPreflightListenEventAccess() else { return }
        // Recreate a port that WindowServer disabled or invalidated.
        if tap != nil { stop() }
        if observers.isEmpty {
            let session = CGSessionCopyCurrentDictionary() as? [String: Any]
            sessionActive = session?[kCGSessionOnConsoleKey as String] as? Bool ?? true
            let center = workspace.notificationCenter
            for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.sessionDidResignActiveNotification,
                         NSWorkspace.sessionDidBecomeActiveNotification, NSWorkspace.willSleepNotification,
                         NSWorkspace.didWakeNotification] {
                observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                    guard let self else { return }
                    switch note.name {
                    case NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification:
                        self.sessionActive = false
                    case NSWorkspace.sessionDidBecomeActiveNotification, NSWorkspace.didWakeNotification:
                        self.sessionActive = true
                    default: break
                    }
                    self.refreshFocus()
                })
            }
        }
        refreshFocus()
        let types: [CGEventType] = [.tabletPointer, .tabletProximity, .mouseMoved, .leftMouseDown, .leftMouseUp,
                                    .leftMouseDragged, .rightMouseDown, .rightMouseUp, .rightMouseDragged,
                                    .otherMouseDown, .otherMouseUp, .otherMouseDragged]
        let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
        let callback: CGEventTapCallBack = { _, type, event, context in
            if let context {
                let monitor = Unmanaged<PenMonitor>.fromOpaque(context).takeUnretainedValue()
                if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                    monitor.input.clear()
                    monitor.route.reset()
                    monitor.onUpdate(.reset)
                    if let tap = monitor.tap { CGEvent.tapEnable(tap: tap, enable: true) }
                } else {
                    monitor.receive(event)
                }
            }
            return Unmanaged.passUnretained(event)
        }
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap,
                    options: .listenOnly, eventsOfInterest: mask, callback: callback,
                    userInfo: Unmanaged.passUnretained(self).toOpaque()) else { return }
        self.tap = tap
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        self.source = source
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
    }

    func stop() {
        if let tap {
            CGEvent.tapEnable(tap: tap, enable: false)
            if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
            CFMachPortInvalidate(tap)
        }
        source = nil
        tap = nil
        for observer in observers { workspace.notificationCenter.removeObserver(observer) }
        observers.removeAll()
        focusedPID = nil
        input.clear()
        route.reset()
    }

    private func refreshFocus() {
        let app = workspace.frontmostApplication
        let id = app?.bundleIdentifier ?? ""
        let current = sessionActive && Self.targetIdentifiers.contains(id) ? app?.processIdentifier : nil
        if current != focusedPID {
            input.clear()
            route.reset()
            onUpdate(.reset)
            focusedPID = current
        }
    }

    private func receive(_ event: CGEvent) {
        guard let focusedPID, workspace.frontmostApplication?.processIdentifier == focusedPID else { return }
        let destination = event.getIntegerValueField(.eventTargetUnixProcessID)
        guard destination <= 0 || destination == Int64(focusedPID) else {
            if route.window != nil {
                route.reset()
                onUpdate(.reset)
            }
            return
        }
        guard let ev = NSEvent(cgEvent: event) else { return }
        let allowed = PenContactRoute.permits(type: ev.type, flags: event.flags,
                                               buttons: event.getIntegerValueField(.tabletEventPointButtons))
        // Some drivers interleave ordinary mouse / auxiliary button events
        // while the pen is down. An auxiliary click must end positional input
        // even if TabletInput itself has no pressure update for that event.
        if route.window != nil && !allowed && ev.type != .leftMouseUp {
            route.reset()
        }
        guard let update = input.read(ev) else { return }
        switch update {
        case .sample(var sample):
            let point = event.location
            sample.pos = route.position(for: sample, at: point, allowed: allowed, now: ProcessInfo.processInfo.systemUptime,
                                        hit: { TargetPenWindow.hit(at: point, event: event) }, front: { TargetPenWindow.frontmost(for: focusedPID) })
            onUpdate(.sample(sample))
        case .reset, .mouseReset:
            route.reset()
            onUpdate(update)
        }
    }
}
