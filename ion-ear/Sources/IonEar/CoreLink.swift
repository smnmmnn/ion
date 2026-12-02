import Foundation

/// A Realtime voice session from ion-core: where to connect, a short-lived token and the first event to send.
nonisolated struct VoiceSessionInfo: Sendable {
    /// "realtime" (OpenAI) or "gemini" (Gemini Live spike); an ion-core too old to say is Realtime.
    let backend: String
    let url: URL
    let token: String
    let sessionUpdate: String
    let sessionId: String
}

/// Connection to ion-core on this Mac: tool calls go out, results and
/// announcements come back. Reconnects on its own.
@MainActor
final class CoreLink: NSObject, URLSessionWebSocketDelegate {
    var onMessage: (([String: Any]) -> Void)?
    var onConnectionChange: ((Bool) -> Void)?
    private(set) var connected = false

    private var session: URLSession!
    private var task: URLSessionWebSocketTask?
    private var reconnectScheduled = false

    override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    }

    func connect() {
        var comps = URLComponents(url: Config.coreURL, resolvingAgainstBaseURL: false)!
        comps.scheme = comps.scheme == "https" ? "wss" : "ws"
        comps.path = "/ear"
        var request = URLRequest(url: comps.url!)
        request.setValue("Bearer \(Config.token)", forHTTPHeaderField: "Authorization")
        let task = session.webSocketTask(with: request)
        self.task = task
        task.resume()
        receive(task)
    }

    /// A timing or lifecycle event for the session log.
    func event(_ name: String, _ data: [String: Any] = [:]) {
        send(["type": "event", "name": name, "data": data])
    }

    func send(_ message: [String: Any]) {
        guard connected, let data = try? JSONSerialization.data(withJSONObject: message),
              let text = String(data: data, encoding: .utf8) else { return }
        task?.send(.string(text)) { _ in }
    }

    /// Send dictated audio (24 kHz PCM16) to ion-core; get back the cleaned-up text to paste.
    func dictate(_ audio: Data, app: String?, _ completion: @escaping @MainActor (Result<String, Error>) -> Void) {
        var request = URLRequest(url: Config.coreURL.appendingPathComponent("dictate"))
        request.httpMethod = "POST"
        request.timeoutInterval = 90
        request.setValue("Bearer \(Config.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue(String(Int(realtimeSampleRate)), forHTTPHeaderField: "X-Sample-Rate")
        // Only ASCII is safe in a header; the name is a style hint (chat vs email), nothing more.
        if let app, let ascii = app.applyingTransform(.toLatin, reverse: false)?.applyingTransform(.stripDiacritics, reverse: false) {
            request.setValue(String(ascii.unicodeScalars.filter { $0.isASCII && $0.value >= 32 }), forHTTPHeaderField: "X-Ion-App")
        }
        session.uploadTask(with: request, from: audio) { data, response, error in
            let result: Result<String, Error>
            let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            if let error {
                result = .failure(error)
            } else if (response as? HTTPURLResponse)?.statusCode == 200, let text = obj?["text"] as? String {
                result = .success(text)
            } else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                let message = obj?["error"] as? String ?? data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                result = .failure(NSError(domain: "ion", code: code, userInfo: [NSLocalizedDescriptionKey: "ion-core /dictate \(code): \(message)"]))
            }
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }

    /// Ask ion-core for a fresh voice session.
    func fetchRealtimeSession(_ completion: @escaping @MainActor (Result<VoiceSessionInfo, Error>) -> Void) {
        var request = URLRequest(url: Config.coreURL.appendingPathComponent("realtime/session"))
        request.setValue("Bearer \(Config.token)", forHTTPHeaderField: "Authorization")
        session.dataTask(with: request) { data, response, error in
            let result: Result<VoiceSessionInfo, Error>
            if let error {
                result = .failure(error)
            } else if let data,
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let urlString = obj["url"] as? String, let url = URL(string: urlString),
                      let token = obj["token"] as? String,
                      let update = obj["sessionUpdate"],
                      let updateData = try? JSONSerialization.data(withJSONObject: update),
                      let updateText = String(data: updateData, encoding: .utf8) {
                result = .success(VoiceSessionInfo(backend: obj["backend"] as? String ?? "realtime", url: url, token: token, sessionUpdate: updateText, sessionId: obj["sessionId"] as? String ?? "unknown"))
            } else {
                let body = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                result = .failure(NSError(domain: "ion", code: code, userInfo: [NSLocalizedDescriptionKey: "ion-core /realtime/session \(code): \(body)"]))
            }
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            MainActor.assumeIsolated {
                guard let self, task === self.task else { return }
                switch result {
                case .success(.string(let text)):
                    if let data = text.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                        self.onMessage?(obj)
                    }
                    self.receive(task)
                case .success:
                    self.receive(task)
                case .failure:
                    self.dropped()
                }
            }
        }
    }

    private func dropped() {
        if connected {
            connected = false
            Log.info("core: disconnected")
            onConnectionChange?(false)
        }
        task = nil
        guard !reconnectScheduled else { return }
        reconnectScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            self?.reconnectScheduled = false
            self?.connect()
        }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        // The session delivers on .main.
        MainActor.assumeIsolated {
            guard webSocketTask === task else { return }
            connected = true
            Log.info("core: connected")
            onConnectionChange?(true)
        }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        // The session delivers on .main.
        MainActor.assumeIsolated {
            guard webSocketTask === task else { return }
            dropped()
        }
    }
}
