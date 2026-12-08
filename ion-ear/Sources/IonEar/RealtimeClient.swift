import Foundation

struct FunctionCall {
    let callId: String
    let name: String
    let arguments: String
}

@MainActor
final class RealtimeClient: NSObject, URLSessionWebSocketDelegate {
    enum State { case closed, connecting, open }
    private(set) var state: State = .closed

    var onAudio: ((Data, String) -> Void)?
    var onSpeechStarted: (() -> Void)?
    var onSpeechStopped: (() -> Void)?
    var onResponseDone: (([FunctionCall], String, [String: String]) -> Void)?
    var onTranscript: ((String, String, String) -> Void)?
    var onClosed: ((Bool, Bool) -> Void)?
    var onActiveResponseConflict: (() -> Void)?

    private var session: URLSession!
    private var task: URLSessionWebSocketTask?
    private var outbox: [String] = []
    private var pendingTranscripts: [(id: String, text: String)] = []
    private var sessionUpdate = ""

    override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    }

    func connect(url: URL, token: String, sessionUpdate: String) {
        guard state == .closed else { return }
        state = .connecting
        self.sessionUpdate = sessionUpdate
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = 16 << 20
        self.task = task
        task.resume()
        receive(task)
        Log.info("realtime: connecting")
    }

    func close() {
        task?.cancel(with: .goingAway, reason: nil)
        markClosed(unexpected: false)
    }

    func appendAudio(_ pcm: Data) {
        guard !pcm.isEmpty else { return }
        send(["type": "input_audio_buffer.append", "audio": pcm.base64EncodedString()], droppable: true)
    }

    func clearInputBuffer() {
        if state == .open { send(["type": "input_audio_buffer.clear"]) }
    }

    func inject(_ text: String) {
        send([
            "type": "conversation.item.create",
            "item": ["type": "message", "role": "user", "content": [["type": "input_text", "text": "[ion-core] " + text]]],
        ])
        send(["type": "response.create"])
    }

    func sendToolOutputs(_ outputs: [(callId: String, output: String)]) {
        for o in outputs {
            send(["type": "conversation.item.create", "item": ["type": "function_call_output", "call_id": o.callId, "output": o.output]])
        }
        send(["type": "response.create"])
    }

    func retryResponse() {
        send(["type": "response.create"])
    }

    func cancelResponse() {
        if state == .open { send(["type": "response.cancel"]) }
    }

    func truncate(itemId: String, audioEndMs: Int) {
        send(["type": "conversation.item.truncate", "item_id": itemId, "content_index": 0, "audio_end_ms": audioEndMs])
    }

    private func send(_ event: [String: Any], droppable: Bool = false) {
        guard let data = try? JSONSerialization.data(withJSONObject: event), let text = String(data: data, encoding: .utf8) else { return }
        if state == .open {
            task?.send(.string(text)) { error in if let error { Log.info("realtime: send failed: \(error.localizedDescription)") } }
        } else {
            if droppable && outbox.count > 400 { return }
            outbox.append(text)
        }
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            MainActor.assumeIsolated {
                guard let self, task === self.task else { return }
                switch result {
                case .success(.string(let text)):
                    self.handle(text)
                    self.receive(task)
                case .success:
                    self.receive(task)
                case .failure(let error):
                    Log.info("realtime: receive ended: \(error.localizedDescription)")
                    self.markClosed(unexpected: true)
                }
            }
        }
    }

    func handle(_ text: String) {
        guard let data = text.data(using: .utf8),
              let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = event["type"] as? String else { return }
        switch type {
        case "response.output_audio.delta", "response.audio.delta":
            if let b64 = event["delta"] as? String, let pcm = Data(base64Encoded: b64) {
                onAudio?(pcm, event["item_id"] as? String ?? "")
            }
        case "input_audio_buffer.speech_started":
            onSpeechStarted?()
        case "input_audio_buffer.speech_stopped":
            onSpeechStopped?()
        case "response.done":
            let response = event["response"] as? [String: Any]
            let status = response?["status"] as? String ?? "completed"
            let output = response?["output"] as? [[String: Any]] ?? []
            var seen = Set<String>()
            for item in output where item["type"] as? String == "message" {
                let id = item["id"] as? String ?? ""
                let parts = (item["content"] as? [[String: Any]] ?? []).compactMap { $0["transcript"] as? String ?? $0["text"] as? String }
                var text = parts.joined(separator: " ")
                if text.isEmpty && !id.isEmpty {
                    text = pendingTranscripts.filter { $0.id == id }.map(\.text).joined(separator: " ")
                }
                if !id.isEmpty { seen.insert(id) }
                let rawItemStatus = item["status"] as? String
                let itemStatus = status != "completed" ? status : (rawItemStatus?.isEmpty == false ? rawItemStatus! : status)
                if !text.isEmpty { onTranscript?("assistant", text, itemStatus) }
            }
            for entry in pendingTranscripts where entry.id.isEmpty || !seen.contains(entry.id) {
                if !entry.text.isEmpty { onTranscript?("assistant", entry.text, status) }
            }
            pendingTranscripts.removeAll()
            let calls = output.compactMap { item -> FunctionCall? in
                guard item["type"] as? String == "function_call",
                      let callId = item["call_id"] as? String,
                      let name = item["name"] as? String else { return nil }
                return FunctionCall(callId: callId, name: name, arguments: item["arguments"] as? String ?? "{}")
            }
            var reason: [String: String] = [:]
            if status == "failed" {
                let details = response?["status_details"] as? [String: Any]
                let error = details?["error"] as? [String: Any] ?? [:]
                for key in ["type", "code", "message"] {
                    if let v = error[key] as? String { reason[key] = v }
                }
                if reason.isEmpty, let r = details?["reason"] as? String { reason["message"] = r }
                Log.info("realtime: response failed: \(reason["message"] ?? reason["code"] ?? reason["type"] ?? "no reason given")")
            }
            onResponseDone?(calls, status, reason)
        case "response.output_audio_transcript.done", "response.audio_transcript.done":
            if let t = event["transcript"] as? String, !t.isEmpty {
                pendingTranscripts.append((event["item_id"] as? String ?? "", t))
            }
        case "conversation.item.input_audio_transcription.completed":
            if let t = event["transcript"] as? String { onTranscript?("user", t, "completed") }
        case "session.created", "session.updated":
            Log.info("realtime: \(type)")
        case "error":
            let err = event["error"] as? [String: Any]
            Log.info("realtime error: \(err?["message"] as? String ?? text)")
            let conflict = err?["code"] as? String == "conversation_already_has_active_response"
                || (err?["message"] as? String)?.contains("already has an active response") == true
            if conflict { onActiveResponseConflict?() }
        default:
            break
        }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        MainActor.assumeIsolated {
            guard webSocketTask === task else { return }
            state = .open
            Log.info("realtime: open")
            task?.send(.string(sessionUpdate)) { _ in }
            let queued = outbox
            outbox.removeAll()
            for text in queued { task?.send(.string(text)) { _ in } }
        }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        MainActor.assumeIsolated {
            guard webSocketTask === task else { return }
            Log.info("realtime: closed (\(closeCode.rawValue)) \(reason.flatMap { String(data: $0, encoding: .utf8) } ?? "")")
            markClosed(unexpected: true)
        }
    }

    private func markClosed(unexpected: Bool) {
        guard state != .closed else { return }
        let wasOpen = state == .open
        state = .closed
        task = nil
        outbox.removeAll()
        pendingTranscripts.removeAll()
        onClosed?(wasOpen, unexpected)
    }
}
