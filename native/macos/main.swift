import AppKit
import CoreGraphics
import Network

final class BridgeApp: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var server: BridgeServer?
    private var monitor: PenMonitor?
    private var item: NSStatusItem?
    private let status = NSMenuItem()
    private let compatibility = NSMenuItem()
    private let versions = NSMenuItem()
    private let copyReport = NSMenuItem()
    private let probe = HostProbe()
    private var host: [String: Any] = [:]
    private var report: BridgeServer.HealthReport?
    private var probeTimer: Timer?
    private var connectedAt: Date?
    private var warning = false
    private let bridgeVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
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
        menu.addItem(compatibility)
        menu.addItem(versions)
        copyReport.title = "Copy Compatibility Report"
        copyReport.target = self
        copyReport.action = #selector(copyCompatibilityReport)
        menu.addItem(copyReport)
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
            server.prepareClient = { [weak self] in
                self?.refreshHost()
                self?.refreshPermission(wantsMonitoring: true)
            }
            server.onHealthChange = { [weak self] report in
                self?.report = report
                self?.refreshStatus()
            }
            server.onClientChange = { [weak self] count in
                guard let self else { return }
                if count > self.connections { self.connectedAt = Date() }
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
            refreshHost()
            // Also watch for a new running host when an update prevents
            // the extension from opening a drawing pane at all.
            probeTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
                self?.refreshHost()
            }
            server.start()
        } catch {
            networkState = error.localizedDescription
        }
        refreshStatus()
    }

    func menuWillOpen(_ menu: NSMenu) {
        refreshHost()
        refreshPermission(wantsMonitoring: connections > 0)
        refreshStatus()
    }

    // LaunchServices wakes the accessory app before delivering the URL. Its
    // existing authenticated listener handles the connection in either case.
    func application(_ application: NSApplication, open urls: [URL]) {}

    private func refreshHost() {
        probe.refresh { [weak self] result in
            guard let self else { return }
            self.host = result
            self.host["schema"] = 1
            self.host["bridge"] = self.bridgeVersion
            self.connectedAt = Date()
            self.server?.setHost(self.host)
            self.refreshStatus()
        }
    }

    @objc private func copyCompatibilityReport() {
        let text = [versions.title, status.title, compatibility.title,
                    "Paged PDF probe: " + (host["status"] as? String ?? "unknown"),
                    "If the warning persists, share this report to troubleshoot MN Ink."].joined(separator: "\n")
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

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
        let version = host["version"] as? String ?? ""
        let build = host["build"] as? String ?? ""
        let probeStatus = host["status"] as? String ?? "checking"
        let hostVersion = version.isEmpty ? "—" : version + (build.isEmpty ? "" : " (\(build))")
        versions.title = "MarginNote \(hostVersion) · Bridge \(bridgeVersion)" +
            (report.map { " · MN Ink \($0.addon)" } ?? "")
        let checked = server?.checkedPanes ?? 0
        let stalled = connections > checked && (connectedAt?.timeIntervalSinceNow ?? 0) < -8
        let problem: String?
        switch probeStatus {
        case "absent" where connections == 0: problem = nil
        case "verified", "checking": problem = nil
        case "changed": problem = "MarginNote changed on disk. Reopen MarginNote."
        case "ambiguous": problem = "Multiple MarginNote hosts. Keep one running."
        case "incompatible": problem = "Paged PDF interface changed. Check for an MN Ink update."
        default: problem = "Cannot verify the paged PDF interface. Check for an MN Ink update."
        }
        let health = report?.nativeHealth
        let paneFailure = health != nil && health != .healthy && health != .checking
        if paneFailure { compatibility.title = health!.reason }
        else if let problem { compatibility.title = problem }
        else if stalled { compatibility.title = "Missing self-test. Update both MN Ink components." }
        else if probeStatus == "absent" { compatibility.title = "Open MarginNote to check compatibility" }
        else if probeStatus == "checking" || health == .checking || connections > checked {
            compatibility.title = BridgeServer.Health.checking.reason
        } else if checked > 0 {
            compatibility.title = "Native handwriting checks passed (\(checked)/\(connections))"
        } else { compatibility.title = "Paged PDF interface verified" }
        let alert = paneFailure || problem != nil || stalled
        if warning != alert {
            warning = alert
            item?.button?.image = NSImage(systemSymbolName: alert ? "exclamationmark.triangle.fill" : "pencil.tip",
                                          accessibilityDescription: alert ? "MN Ink compatibility warning" : "MN Ink Tablet Bridge")
            item?.button?.contentTintColor = alert ? .systemOrange : nil
        }
        item?.button?.toolTip = "MN Ink Tablet Bridge — " + status.title + "\n" + compatibility.title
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
