import AppKit
import CoreGraphics
import Network

final class BridgeApp: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var server: BridgeServer?
    private var monitor: PenMonitor?
    private var item: NSStatusItem?
    private let status = NSMenuItem()
    private let allow = NSMenuItem()
    private var permissionTimer: Timer?
    private var connections = 0
    private var networkState = "Starting"
    private var inputMonitoringGranted = CGPreflightListenEventAccess()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let icon = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        icon.button?.image = NSImage(systemSymbolName: "pencil.tip", accessibilityDescription: "MN Ink Tablet Bridge")
        icon.button?.toolTip = "MN Ink Tablet Bridge"
        let menu = NSMenu()
        menu.delegate = self
        menu.addItem(status)
        menu.addItem(.separator())
        allow.title = "Enable Input Monitoring…"
        allow.target = self
        allow.action = #selector(requestMonitoring)
        menu.addItem(allow)
        menu.addItem(withTitle: "Quit MN Ink Tablet Bridge", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        icon.menu = menu
        item = icon
        do {
            let info = Bundle.main.infoDictionary ?? [:]
            let rawPort = info["MNInkBridgePort"] as? NSNumber
            guard let token = info["MNInkBridgeToken"] as? String,
                  let port = UInt16(exactly: rawPort?.intValue ?? 38965), port != 0 else {
                throw NSError(domain: "MNInkBridge", code: 2,
                              userInfo: [NSLocalizedDescriptionKey: "Missing bridge pairing settings."])
            }
            let server = try BridgeServer(port: port, token: token)
            self.server = server
            server.mayCopyNativeDrawing = {
                guard let id = NSWorkspace.shared.frontmostApplication?.bundleIdentifier else { return false }
                return PenMonitor.targetIdentifiers.contains(id)
            }
            server.writeNativeDrawing = { try NativeHandwriting.write($0, to: .general) }
            server.onReady = { [weak self] in self?.networkState = "Ready"; self?.refreshStatus() }
            server.onFailure = { [weak self] _ in self?.networkState = "Could not open local port"; self?.refreshStatus() }
            let monitor = PenMonitor { [weak server] update in server?.publish(update) }
            self.monitor = monitor
            server.prepareClient = { [weak self] in self?.refreshPermission(wantsMonitoring: true) }
            server.onClientChange = { [weak self] count in
                guard let self else { return }
                self.connections = count
                if count == 0 {
                    self.permissionTimer?.invalidate()
                    self.permissionTimer = nil
                    monitor.stop()
                } else if self.permissionTimer == nil {
                    self.permissionTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                        self?.refreshPermission(wantsMonitoring: true)
                        self?.refreshStatus()
                    }
                }
                self.refreshStatus()
            }
            server.start()
        } catch {
            networkState = error.localizedDescription
        }
        refreshStatus()
    }

    func menuWillOpen(_ menu: NSMenu) {
        refreshPermission(wantsMonitoring: connections > 0)
        refreshStatus()
    }

    // LaunchServices wakes the accessory app before delivering the URL. Its
    // existing authenticated listener handles the connection in either case.
    func application(_ application: NSApplication, open urls: [URL]) {}

    private func refreshPermission(wantsMonitoring: Bool) {
        guard let monitor else { return }
        inputMonitoringGranted = CGPreflightListenEventAccess()
        if inputMonitoringGranted && wantsMonitoring {
            monitor.start()
        } else {
            monitor.stop()
        }
        if wantsMonitoring {
            server?.setMonitoring(monitor.isListening, permissionGranted: inputMonitoringGranted)
        }
    }

    private func refreshStatus() {
        if networkState != "Ready" {
            status.title = networkState
        } else if !inputMonitoringGranted {
            status.title = "Input Monitoring required"
        } else if connections == 0 {
            status.title = "Waiting for MN Ink"
        } else if monitor?.isListening == true {
            status.title = "Connected to MN Ink"
        } else {
            status.title = "Input Monitoring granted · tablet event tap unavailable"
        }
        allow.isHidden = inputMonitoringGranted || monitor == nil
        item?.button?.toolTip = "MN Ink Tablet Bridge — " + status.title
    }

    @objc private func requestMonitoring() {
        _ = CGRequestListenEventAccess()
        refreshPermission(wantsMonitoring: connections > 0)
        if !CGPreflightListenEventAccess(),
           let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent") {
            NSWorkspace.shared.open(url)
        }
        refreshStatus()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let bridge = BridgeApp()
app.delegate = bridge
app.run()
