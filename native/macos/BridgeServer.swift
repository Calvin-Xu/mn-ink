import Foundation
import Network
import PencilKit

final class BridgeServer {
    // Only fixed codes cross back from WebKit. Never forward a document name,
    // drawing, raw error, path or any other free text to the status menu.
    enum Health: String, CaseIterable, Decodable {
        case uncertain, local, save, host, bridge, drawing, layer, page, layout, map, checking
        case healthy = ""

        var reason: String {
            switch self {
            case .uncertain: return "Native save unconfirmed. Check in MarginNote before rewriting."
            case .local: return "Local ink needs review. Check the original page or map."
            case .save: return "Native save failed. Check your last stroke."
            case .host: return "Paged PDF interface could not be verified."
            case .bridge: return "Check the paired bridge and extension."
            case .drawing: return "PencilKit drawing unavailable."
            case .layer: return "PDF handwriting layer did not load."
            case .page: return "PDF destination could not be verified."
            case .layout: return "PDF layout could not be verified."
            case .map: return "Mind map handwriting canvas unavailable."
            case .checking: return "Checking native handwriting…"
            case .healthy: return "Native handwriting checks passed"
            }
        }
    }

    struct HealthReport: Decodable, Equatable {
        let nativeHealth: Health
        let addon: String
        var valid: Bool { addon.range(of: #"\A[0-9]{1,6}(\.[0-9]{1,6}){1,3}\z"#, options: .regularExpression) != nil }
    }

    private final class Peer {
        let id = UUID()
        let connection: NWConnection
        var authenticated = false
        var health: HealthReport?
        var pendingWrites = 0
        var pendingPreview = false
        var markerBackdrop: NativePenPreview.Backdrop? // Owned by previewQueue.
        init(_ connection: NWConnection) { self.connection = connection }
    }
    private let listener: NWListener
    private let token: String
    private var peers: [ObjectIdentifier: Peer] = [:]
    private let encoder = JSONEncoder()
    private let drawingQueue = DispatchQueue(label: "io.github.calvin-xu.mnink.native-drawing", qos: .userInitiated)
    private let previewQueue = DispatchQueue(label: "io.github.calvin-xu.mnink.pen-preview", qos: .userInitiated)
    private var warmedPreview = false
    private var admittedPreviews = 0
    private let transfers = NativeMapTransfer()
    private var expiryTimer: DispatchSourceTimer?
    private var copyingDrawing = false
    var mayCopyNativeDrawing: () -> Bool = { false }
    var writeNativeDrawing: ((Data) throws -> Void)?
    var prepareClient: (() -> Void)?
    private var monitoringStatus: [String: Bool] = [:]
    var onReady: (() -> Void)?
    var boundPort: UInt16? { listener.port?.rawValue }
    var onClientChange: ((Int) -> Void)?
    var onHealthChange: ((HealthReport?) -> Void)?
    var checkedPanes: Int { peers.values.filter { $0.authenticated && $0.health != nil }.count }
    private var host: [String: Any]?

    func setHost(_ host: [String: Any]) {
        self.host = host
        guard let data = try? JSONSerialization.data(withJSONObject: ["host": host]) else { return }
        for peer in Array(peers.values) where peer.authenticated {
            peer.health = nil
            send(data, to: peer)
        }
        notifyHealth()
    }

    private func notifyHealth() {
        // A healthy map must never dismiss the other pane's failure.
        let reports = peers.values.compactMap(\.health)
        for code in Health.allCases {
            if let report = reports.first(where: { $0.nativeHealth == code }) {
                onHealthChange?(report)
                return
            }
        }
        onHealthChange?(nil)
    }
    var onFailure: ((NWError) -> Void)?

    init(port: UInt16, token: String) throws {
        guard let port = NWEndpoint.Port(rawValue: port), token.utf8.count >= 32 else {
            throw NSError(domain: "MNInkBridge", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "Invalid bridge port or pairing token."])
        }
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = NativeHandwriting.wireLimit
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        let params = NWParameters(tls: nil, tcp: tcp)
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port)
        self.listener = try NWListener(using: params)
        self.token = token
    }

    func start() {
        let timer = DispatchSource.makeTimerSource(queue: drawingQueue)
        timer.schedule(deadline: .now() + 30, repeating: 30)
        timer.setEventHandler { [weak self] in self?.transfers.expire() }
        timer.resume()
        expiryTimer = timer
        listener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready: self?.onReady?()
            case .failed(let error): self?.onFailure?(error)
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        listener.start(queue: .main)
    }

    private func accept(_ connection: NWConnection) {
        guard peers.count < 12 else { connection.cancel(); return }
        let peer = Peer(connection)
        peers[ObjectIdentifier(peer)] = peer
        connection.stateUpdateHandler = { [weak self, weak peer] state in
            guard let self, let peer else { return }
            switch state {
            case .ready: self.read(from: peer)
            case .failed, .cancelled: self.remove(peer)
            default: break
            }
        }
        connection.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak peer] in
            if let peer, !peer.authenticated { self?.remove(peer) }
        }
    }

    private func remove(_ peer: Peer) {
        guard peers.removeValue(forKey: ObjectIdentifier(peer)) != nil else { return }
        peer.connection.cancel()
        drawingQueue.async { self.transfers.disconnect(peer.id) }
        if peer.authenticated { notifyClientCount(); notifyHealth() }
    }

    private func notifyClientCount() {
        onClientChange?(peers.values.filter(\.authenticated).count)
    }

    private func read(from peer: Peer) {
        peer.connection.receiveMessage { [weak self, weak peer] data, context, _, error in
            guard let self, let peer else { return }
            let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            guard error == nil, let metadata, metadata.opcode != .close else {
                self.remove(peer)
                return
            }
            if metadata.opcode == .ping || metadata.opcode == .pong {
                self.read(from: peer)
                return
            }
            guard metadata.opcode == .text, let data else {
                self.remove(peer)
                return
            }
            if peer.authenticated {
                self.handleDrawingRequest(data, from: peer)
                return
            }
            guard data.count <= 1024,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String],
                  let supplied = obj["token"], supplied == self.token else {
                self.remove(peer)
                return
            }
            self.prepareClient?()
            peer.authenticated = true
            var ready = self.monitoringStatus
            ready["ready"] = true
            ready["nativeHandwriting"] = self.writeNativeDrawing != nil
            ready["mapTransfer"] = true
            ready["nativeDelta"] = true
            if #available(macOS 13.0, *) {
                ready["penPreview"] = true
                if !self.warmedPreview {
                    self.warmedPreview = true
                    self.previewQueue.async { autoreleasepool { NativePenPreview.warmUp() } }
                }
            }
            if #available(macOS 27.0, *) { ready["nativeErase"] = true }
            var capabilities: [String: Any] = ready
            capabilities["host"] = self.host
            // A local paired diagnostic client can verify that every other
            // connected view actually returned its check. No document details.
            capabilities["paneChecks"] = self.peers.values.compactMap { other -> [String:String]? in
                guard other !== peer, other.authenticated else { return nil }
                return ["addon":other.health?.addon ?? "", "code":other.health?.nativeHealth.rawValue ?? "pending"]
            }
            capabilities["nativePatch"] = true
            if #available(macOS 13.0, *) { capabilities["nativeCompare"] = true }
            capabilities["canonicalLimit"] = NativeMapTransfer.canonicalBudget
            let readyData = try! JSONSerialization.data(withJSONObject: capabilities)
            self.send(readyData, to: peer)
            self.notifyClientCount()
            self.read(from: peer)
        }
    }

    private func handleDrawingRequest(_ data: Data, from peer: Peer) {
        guard data.count <= NativeHandwriting.wireLimit else { remove(peer); return }
        if data.count <= 128, let report = try? JSONDecoder().decode(HealthReport.self, from: data), report.valid {
            peer.health = report
            notifyHealth()
            read(from: peer)
            return
        }
        // Input decoding, file IO and PencilKit serialization run off the event-tap queue.
        drawingQueue.async {
            let envelope = try? JSONDecoder().decode(NativeHandwriting.Envelope.self, from: data)
            let params = envelope?.penPreview?.parameters
            let markerBase = params?.stroke.ink == "marker" && params?.origin != nil ?
                self.transfers.markerPreviewBase(revision: params?.baseRevision, peer: peer.id) : nil
            DispatchQueue.main.async {
                guard self.peers[ObjectIdentifier(peer)] === peer, peer.authenticated else { return }
                switch (envelope?.copyNativeHandwriting, envelope?.mapTransfer, envelope?.penPreview) {
                case (let request?, nil, nil) where data.count <= NativeHandwriting.messageLimit && NativeHandwriting.validID(request.id):
                    self.copyNativeDrawing(request, for: peer)
                    self.read(from: peer)
                case (nil, let request?, nil) where NativeHandwriting.validID(request.id):
                    self.mapTransfer(request, for: peer)
                case (nil, nil, let request?) where NativeHandwriting.validID(request.id):
                    self.penPreview(request, size: data.count, base: markerBase, for: peer)
                    self.read(from: peer)
                default:
                    self.remove(peer)
                }
            }
        }
    }

    private func penPreview(_ request: NativePenPreview.Request, size: Int, base: PKDrawing?, for peer: Peer) {
        let reply = NativePenPreview.Reply(id: request.id, seq: request.seq)
        func reject(_ reason: String) {
            var failure = reply
            failure.error = reason
            if let data = try? encoder.encode(["penPreview": failure]) { send(data, to: peer) }
        }
        guard #available(macOS 13.0, *), size <= NativePenPreview.messageLimit else {
            reject("Preview unavailable")
            return
        }
        // Different document panes have separate paired sockets. Permit one
        // frame per pane and serialize the actual PencilKit renderer.
        guard !peer.pendingPreview, admittedPreviews < 4 else {
            reject("busy")
            return
        }
        peer.pendingPreview = true
        admittedPreviews += 1
        previewQueue.async {
            // The optional confirmed drawing is immutable on the render queue.
            let data = autoreleasepool { () -> Data? in
                var result = reply
                do {
                    let local = NativePenPreview.backdrop(for: request, cached: &peer.markerBackdrop)
                    result = try NativePenPreview.render(request, markerBase: local?.drawing ?? base, coverage: local?.region)
                }
                catch { result.error = error.localizedDescription }
                let encoder = JSONEncoder()
                encoder.outputFormatting = .withoutEscapingSlashes
                return try? encoder.encode(["penPreview": result])
            }
            DispatchQueue.main.async {
                self.admittedPreviews -= 1
                guard self.peers[ObjectIdentifier(peer)] === peer, peer.authenticated else { return }
                guard let data else { self.remove(peer); return }
                self.send(data, to: peer) { peer.pendingPreview = false }
            }
        }
    }

    private func mapTransfer(_ command: NativeMapTransfer.Command, for peer: Peer) {
        drawingQueue.async {
            let reply = self.transfers.handle(command, from: peer.id)
            let data = reply.flatMap { value -> Data? in
                let encoder = JSONEncoder()
                encoder.outputFormatting = .withoutEscapingSlashes
                return try? encoder.encode(["mapTransfer": value])
            }
            DispatchQueue.main.async {
                guard self.peers[ObjectIdentifier(peer)] === peer, peer.authenticated else { return }
                if let data { self.send(data, to: peer) { self.read(from: peer) } }
                else if reply == nil { self.read(from: peer) }
                else { self.remove(peer) }
            }
        }
    }

    private func copyNativeDrawing(_ request: NativeHandwriting.Request, for peer: Peer) {
        // Only the paired page can send commands. Do not expose a pasteboard
        // reader or write any clipboard type chosen by the client.
        func reply(_ count: Int? = nil, _ failure: Error? = nil) {
            let result = NativeHandwriting.ResultMessage.Result(id: request.id, ok: failure == nil,
                                                                 strokes: count, error: failure?.localizedDescription)
            if let encoded = try? encoder.encode(NativeHandwriting.ResultMessage(nativeHandwritingResult: result)) {
                send(encoded, to: peer)
            }
        }
        guard let write = writeNativeDrawing, mayCopyNativeDrawing() else {
            reply(nil, NativeHandwriting.Failure.inactive)
            return
        }
        guard !copyingDrawing else {
            reply(nil, NativeHandwriting.Failure.busy)
            return
        }
        copyingDrawing = true
        drawingQueue.async {
            let drawing = Result { try NativeHandwriting.encode(request.strokes) }
            DispatchQueue.main.async {
                self.copyingDrawing = false
                // A pane may have closed or lost focus while encoding its selection.
                guard self.peers[ObjectIdentifier(peer)] === peer, peer.authenticated else { return }
                guard self.mayCopyNativeDrawing() else {
                    reply(nil, NativeHandwriting.Failure.inactive)
                    return
                }
                do {
                    let encoded = try drawing.get()
                    try write(encoded.data)
                    reply(encoded.count)
                } catch {
                    reply(nil, error)
                }
            }
        }
    }

    func setMonitoring(_ listening: Bool, permissionGranted: Bool) {
        let status = ["monitoring": listening, "inputMonitoringGranted": permissionGranted]
        guard monitoringStatus != status else { return }
        monitoringStatus = status
        let data = try! encoder.encode(status)
        for peer in Array(peers.values) where peer.authenticated { send(data, to: peer) }
    }

    func publish(_ update: TabletUpdate) {
        guard peers.values.contains(where: \.authenticated) else { return }
        let data: Data
        switch update {
        case .reset: data = Data(#"{"reset":true}"#.utf8)
        case .mouseReset: data = Data(#"{"reset":true,"reason":"mouse"}"#.utf8)
        case .sample(let sample):
            guard let encoded = try? encoder.encode(sample) else { return }
            data = encoded
        }
        for peer in Array(peers.values) where peer.authenticated {
            send(data, to: peer)
        }
    }

    private func send(_ data: Data, to peer: Peer, completion: (() -> Void)? = nil) {
        // A stalled web view should reconnect instead of receiving a backlog of stale pressure.
        guard peer.pendingWrites < 64 else { remove(peer); return }
        peer.pendingWrites += 1
        let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
        let context = NWConnection.ContentContext(identifier: "ink", metadata: [metadata])
        peer.connection.send(content: data, contentContext: context, isComplete: true,
                             completion: .contentProcessed { [weak self, weak peer] error in
            guard let peer else { return }
            peer.pendingWrites -= 1
            if error != nil { self?.remove(peer) }
            else { completion?() }
        })
    }
}
