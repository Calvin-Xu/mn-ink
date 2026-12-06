import Foundation
import Network

final class BridgeServer {
    private final class Peer {
        let connection: NWConnection
        var authenticated = false
        var pendingWrites = 0
        init(_ connection: NWConnection) { self.connection = connection }
    }
    private let listener: NWListener
    private let token: String
    private var peers: [ObjectIdentifier: Peer] = [:]
    private let encoder = JSONEncoder()
    var prepareClient: (() -> Void)?
    private var monitoringStatus: [String: Bool] = [:]
    var onReady: (() -> Void)?
    var boundPort: UInt16? { listener.port?.rawValue }
    var onClientChange: ((Int) -> Void)?
    var onFailure: ((NWError) -> Void)?

    init(port: UInt16, token: String) throws {
        guard let port = NWEndpoint.Port(rawValue: port), token.utf8.count >= 32 else {
            throw NSError(domain: "MNInkBridge", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "Invalid bridge port or pairing token."])
        }
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = 1024
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        let params = NWParameters(tls: nil, tcp: tcp)
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port)
        self.listener = try NWListener(using: params)
        self.token = token
    }

    func start() {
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
        if peer.authenticated { notifyClientCount() }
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
            guard !peer.authenticated, metadata.opcode == .text, let data, data.count <= 1024,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String],
                  let supplied = obj["token"], supplied == self.token else {
                self.remove(peer)
                return
            }
            self.prepareClient?()
            peer.authenticated = true
            var ready = self.monitoringStatus
            ready["ready"] = true
            let readyData = try! self.encoder.encode(ready) // A dictionary of Booleans always encodes.
            self.send(readyData, to: peer)
            self.notifyClientCount()
            self.read(from: peer)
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

    private func send(_ data: Data, to peer: Peer) {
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
        })
    }
}
