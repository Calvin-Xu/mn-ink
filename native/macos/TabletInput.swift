import AppKit
import CoreGraphics

// Only fields needed for inking leave the helper. Coordinates and device IDs stay off the wire.
struct PenSample: Encodable {
    var t: Double
    var pressure: Double
    var eraser: Bool
    var contact: Bool
    var phase: String
}

enum TabletUpdate {
    case sample(PenSample)
    case reset
    case mouseReset
}

struct TabletInput {
    private var erasers: [Int: Bool] = [:]
    private var activeID: Int?
    private var tipDown = false
    private var downTime: Double?

    mutating func clear() {
        erasers.removeAll()
        activeID = nil
        tipDown = false
        downTime = nil
    }

    mutating func proximity(id: Int, entering: Bool, eraser: Bool) -> TabletUpdate? {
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
                        time: Double) -> TabletUpdate {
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
        return .sample(PenSample(t: time, pressure: contact ? value : 0, eraser: erasers[id] ?? false,
                                 contact: contact, phase: phase))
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
            return proximity(id: event.deviceID, entering: event.isEnteringProximity, eraser: event.pointingDeviceType == .eraser)
        }
        // The mouse pressure field can be quantized. The embedded tablet field has full precision.
        let full = event.cgEvent?.getDoubleValueField(.tabletEventPointPressure) ?? 0
        let fallback: Double = event.type == .mouseMoved ? 0 : Double(event.pressure)
        return point(id: event.deviceID, pressure: full > 0 ? full : fallback,
                     onTip: event.buttonMask.contains(.penTip), type: event.type, time: time)
    }
}

// A session event tap receives the original mouse/tablet payload without changing delivery.
// A disabled tap resets contact, including after sleep or an event-tap timeout.
final class PenMonitor {
    private let onUpdate: (TabletUpdate) -> Void
    private var input = TabletInput()
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var observers: [NSObjectProtocol] = []
    private var focusedPID: pid_t?
    private var sessionActive = true
    private let workspace = NSWorkspace.shared
    private let targets = ["QReader.MarginStudy.easy", "com.QReader.MarginStudyMac-setapp"]

    init(onUpdate: @escaping (TabletUpdate) -> Void) {
        self.onUpdate = onUpdate
    }

    var isListening: Bool { tap != nil }

    func start() {
        guard tap == nil, CGPreflightListenEventAccess() else { return }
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
    }

    private func refreshFocus() {
        let app = workspace.frontmostApplication
        let id = app?.bundleIdentifier ?? ""
        let current = sessionActive && targets.contains(id) ? app?.processIdentifier : nil
        if current != focusedPID {
            input.clear()
            onUpdate(.reset)
            focusedPID = current
        }
    }

    private func receive(_ event: CGEvent) {
        guard let focusedPID, workspace.frontmostApplication?.processIdentifier == focusedPID else { return }
        let destination = event.getIntegerValueField(.eventTargetUnixProcessID)
        guard destination <= 0 || destination == Int64(focusedPID) else { return }
        if let ev = NSEvent(cgEvent: event), let update = input.read(ev) { onUpdate(update) }
    }
}
