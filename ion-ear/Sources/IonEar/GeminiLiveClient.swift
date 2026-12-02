import Foundation

/// Picks the voice client for each session: OpenAI Realtime (default) or Gemini Live (spike).
/// AppController talks only to this, so both backends share one code path above the wire format.
@MainActor
final class VoiceSession {
    private let realtimeClient = RealtimeClient()
    private let geminiClient = GeminiLiveClient()
    private var usingGemini = false

    var state: RealtimeClient.State { usingGemini ? geminiClient.state : realtimeClient.state }

    var onAudio: ((Data, String) -> Void)? { didSet { realtimeClient.onAudio = onAudio; geminiClient.onAudio = onAudio } }
    var onSpeechStarted: (() -> Void)? { didSet { realtimeClient.onSpeechStarted = onSpeechStarted; geminiClient.onSpeechStarted = onSpeechStarted } }
    var onSpeechStopped: (() -> Void)? { didSet { realtimeClient.onSpeechStopped = onSpeechStopped; geminiClient.onSpeechStopped = onSpeechStopped } }
    var onResponseDone: (([FunctionCall], String, [String: String]) -> Void)? { didSet { realtimeClient.onResponseDone = onResponseDone; geminiClient.onResponseDone = onResponseDone } }
    var onTranscript: ((String, String, String) -> Void)? { didSet { realtimeClient.onTranscript = onTranscript; geminiClient.onTranscript = onTranscript } }
    var onUsage: (([String: Any]) -> Void)? { didSet { realtimeClient.onUsage = onUsage; geminiClient.onUsage = onUsage } }
    var onClosed: (() -> Void)? { didSet { realtimeClient.onClosed = onClosed; geminiClient.onClosed = onClosed } }

    func connect(backend: String, url: URL, token: String, sessionUpdate: String) {
        guard state == .closed else { return }
        usingGemini = backend == "gemini"
        Log.info("voice: backend \(usingGemini ? "gemini" : "realtime")")
        if usingGemini {
            geminiClient.connect(url: url, token: token, setup: sessionUpdate)
        } else {
            realtimeClient.connect(url: url, token: token, sessionUpdate: sessionUpdate)
        }
    }

    func close() { usingGemini ? geminiClient.close() : realtimeClient.close() }
    func appendAudio(_ pcm: Data) { usingGemini ? geminiClient.appendAudio(pcm) : realtimeClient.appendAudio(pcm) }
    func clearInputBuffer() { usingGemini ? geminiClient.clearInputBuffer() : realtimeClient.clearInputBuffer() }
    func inject(_ text: String) { usingGemini ? geminiClient.inject(text) : realtimeClient.inject(text) }
    func sendToolOutputs(_ outputs: [(callId: String, output: String)]) {
        usingGemini ? geminiClient.sendToolOutputs(outputs) : realtimeClient.sendToolOutputs(outputs)
    }
    func retryResponse() { usingGemini ? geminiClient.retryResponse() : realtimeClient.retryResponse() }
    func cancelResponse() { usingGemini ? geminiClient.cancelResponse() : realtimeClient.cancelResponse() }
    func truncate(itemId: String, audioEndMs: Int) {
        usingGemini ? geminiClient.truncate(itemId: itemId, audioEndMs: audioEndMs) : realtimeClient.truncate(itemId: itemId, audioEndMs: audioEndMs)
    }
}

/// WebSocket client for the Gemini Live API (speech to speech), with the same callbacks as
/// RealtimeClient. Audio goes straight to Google with a single-use token from ion-core.
///
/// Where Gemini differs from Realtime:
/// - Input is sent at the ear's 24 kHz (Gemini resamples); output is 24 kHz, as before.
/// - Speech start/stop come from `voiceActivity`; if the server doesn't send it, a barge-in
///   (`interrupted`) or the user's transcript stands in, and turn latency is then not reliable.
/// - Replies have no item ids, so each model turn gets its own.
/// - There is no truncate or response.cancel: the server stops on barge-in by itself, and
///   it can't be told how much of an interrupted reply was actually heard.
/// - Tool calls arrive as `toolCall`; the model goes on by itself after `toolResponse`.
/// - Connections last about 10 minutes (`goAway`); session resumption isn't used yet, so the
///   ear just starts a fresh session next time, as after any close.
@MainActor
final class GeminiLiveClient: NSObject, URLSessionWebSocketDelegate {
    private(set) var state: RealtimeClient.State = .closed

    var onAudio: ((Data, String) -> Void)?
    var onSpeechStarted: (() -> Void)?
    var onSpeechStopped: (() -> Void)?
    var onResponseDone: (([FunctionCall], String, [String: String]) -> Void)?
    var onTranscript: ((String, String, String) -> Void)?
    var onUsage: (([String: Any]) -> Void)?
    var onClosed: (() -> Void)?

    private var session: URLSession!
    private var task: URLSessionWebSocketTask?
    private var outbox: [String] = []
    private var setup = ""

    private var turn = 0
    private var userSpeaking = false
    private var sawVoiceActivity = false
    private var warnedNoVoiceActivity = false
    private var userText = ""
    private var assistantText = ""
    private var turnHadAudio = false
    private var turnHadCalls = false
    private var interrupted = false
    private var callNames: [String: String] = [:]

    override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    }

    func connect(url: URL, token: String, setup: String) {
        guard state == .closed else { return }
        state = .connecting
        self.setup = setup
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        parts.queryItems = (parts.queryItems ?? []) + [URLQueryItem(name: "access_token", value: token)]
        let task = session.webSocketTask(with: parts.url!)
        task.maximumMessageSize = 16 << 20
        self.task = task
        task.resume()
        receive(task)
        Log.info("gemini: connecting")
    }

    func close() {
        task?.cancel(with: .goingAway, reason: nil)
        markClosed()
    }

    // MARK: Client events

    func appendAudio(_ pcm: Data) {
        guard !pcm.isEmpty else { return }
        send(["realtimeInput": ["audio": ["data": pcm.base64EncodedString(), "mimeType": "audio/pcm;rate=24000"]]], droppable: true)
    }

    /// No input buffer to clear; tell the server the mic paused so it closes the user's turn.
    func clearInputBuffer() {
        if state == .open { send(["realtimeInput": ["audioStreamEnd": true]]) }
    }

    func inject(_ text: String) {
        send(["clientContent": ["turns": [["role": "user", "parts": [["text": "[ion-core] " + text]]]], "turnComplete": true]])
    }

    func sendToolOutputs(_ outputs: [(callId: String, output: String)]) {
        let responses: [[String: Any]] = outputs.map { o in
            // Gemini wants an object; ion-core's outputs are JSON strings, usually objects.
            let parsed = o.output.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) }
            let response = parsed as? [String: Any] ?? ["result": parsed ?? o.output]
            return ["id": o.callId, "name": callNames.removeValue(forKey: o.callId) ?? "", "response": response]
        }
        send(["toolResponse": ["functionResponses": responses]])
    }

    /// Realtime's "reply again" has no Gemini equivalent; a failed turn there shows up as a closed socket.
    func retryResponse() { Log.info("gemini: retry not supported") }

    /// No cancel event. The ear already stops playback; the server's reply is dropped as it arrives.
    func cancelResponse() {}

    /// No truncate: Gemini assumes the whole reply was heard.
    func truncate(itemId: String, audioEndMs: Int) {}

    private func send(_ event: [String: Any], droppable: Bool = false) {
        guard let data = try? JSONSerialization.data(withJSONObject: event), let text = String(data: data, encoding: .utf8) else { return }
        if state == .open {
            task?.send(.string(text)) { error in if let error { Log.info("gemini: send failed: \(error.localizedDescription)") } }
        } else {
            if droppable && outbox.count > 400 { return }
            outbox.append(text)
        }
    }

    // MARK: Server events

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            MainActor.assumeIsolated {
                guard let self, task === self.task else { return }
                switch result {
                case .success(.string(let text)):
                    self.handle(Data(text.utf8))
                    self.receive(task)
                case .success(.data(let data)):
                    self.handle(data) // Gemini often sends its JSON as binary frames.
                    self.receive(task)
                case .success:
                    self.receive(task)
                case .failure(let error):
                    Log.info("gemini: receive ended: \(error.localizedDescription)")
                    self.markClosed()
                }
            }
        }
    }

    private func handle(_ data: Data) {
        guard let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }

        if msg["setupComplete"] != nil {
            state = .open
            Log.info("gemini: open")
            let queued = outbox
            outbox.removeAll()
            for text in queued { task?.send(.string(text)) { _ in } }
        }
        if let activity = msg["voiceActivity"] as? [String: Any], let type = activity["type"] as? String {
            sawVoiceActivity = true
            if type == "ACTIVITY_START" { userStarted() }
            if type == "ACTIVITY_END" { userStopped() }
        }
        if let usage = msg["usageMetadata"] as? [String: Any] {
            onUsage?(usage)
        }
        if let content = msg["serverContent"] as? [String: Any] {
            handleContent(content)
        }
        if let toolCall = msg["toolCall"] as? [String: Any] {
            flushUserText()
            let calls = (toolCall["functionCalls"] as? [[String: Any]] ?? []).compactMap { c -> FunctionCall? in
                guard let id = c["id"] as? String, let name = c["name"] as? String else { return nil }
                callNames[id] = name
                let args = (c["args"]).flatMap { try? JSONSerialization.data(withJSONObject: $0) }.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
                return FunctionCall(callId: id, name: name, arguments: args)
            }
            if !calls.isEmpty {
                turnHadCalls = true
                flushAssistantText(status: "completed")
                onResponseDone?(calls, "completed", [:])
            }
        }
        if let cancel = msg["toolCallCancellation"] as? [String: Any] {
            Log.info("gemini: tool calls cancelled: \(cancel["ids"] ?? [])")
        }
        if let goAway = msg["goAway"] as? [String: Any] {
            Log.info("gemini: server closing the connection in \(goAway["timeLeft"] ?? "?")")
        }
    }

    private func handleContent(_ content: [String: Any]) {
        if let t = (content["inputTranscription"] as? [String: Any])?["text"] as? String, !t.isEmpty {
            if !userSpeaking && !sawVoiceActivity { userStarted() }
            userText += t
        }
        if content["interrupted"] as? Bool == true {
            interrupted = true
            if !userSpeaking { userStarted() } // the user cut in; the ear flushes playback
        }
        if let parts = (content["modelTurn"] as? [String: Any])?["parts"] as? [[String: Any]] {
            for part in parts {
                guard let inline = part["inlineData"] as? [String: Any],
                      (inline["mimeType"] as? String ?? "audio/pcm").hasPrefix("audio/pcm"),
                      let b64 = inline["data"] as? String, let pcm = Data(base64Encoded: b64) else { continue }
                if !turnHadAudio {
                    if userSpeaking { userStopped(estimated: true) }
                    flushUserText()
                    turnHadAudio = true
                }
                onAudio?(pcm, "g\(turn)")
            }
        }
        if let t = (content["outputTranscription"] as? [String: Any])?["text"] as? String {
            assistantText += t
        }
        if content["turnComplete"] as? Bool == true {
            flushUserText()
            let status = interrupted ? "cancelled" : "completed"
            flushAssistantText(status: status)
            // A turn that only called tools was already reported when the calls arrived.
            if turnHadAudio || !turnHadCalls { onResponseDone?([], status, [:]) }
            turn += 1
            turnHadAudio = false
            turnHadCalls = false
            interrupted = false
        }
    }

    private func userStarted() {
        guard !userSpeaking else { return }
        userSpeaking = true
        onSpeechStarted?()
    }

    private func userStopped(estimated: Bool = false) {
        guard userSpeaking else { return }
        userSpeaking = false
        if estimated && !warnedNoVoiceActivity {
            warnedNoVoiceActivity = true
            Log.info("gemini: no voiceActivity events; end of speech is estimated, so turn_latency is not reliable")
        }
        onSpeechStopped?()
    }

    private func flushUserText() {
        let t = userText.trimmingCharacters(in: .whitespacesAndNewlines)
        userText = ""
        if !t.isEmpty { onTranscript?("user", t, "completed") }
    }

    private func flushAssistantText(status: String) {
        let t = assistantText.trimmingCharacters(in: .whitespacesAndNewlines)
        assistantText = ""
        if !t.isEmpty { onTranscript?("assistant", t, status) }
    }

    // MARK: URLSessionWebSocketDelegate

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        MainActor.assumeIsolated {
            guard webSocketTask === task else { return }
            // Setup goes first; everything else waits for setupComplete.
            task?.send(.string(setup)) { error in if let error { Log.info("gemini: setup failed: \(error.localizedDescription)") } }
        }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        MainActor.assumeIsolated {
            guard webSocketTask === task else { return }
            Log.info("gemini: closed (\(closeCode.rawValue)) \(reason.flatMap { String(data: $0, encoding: .utf8) } ?? "")")
            markClosed()
        }
    }

    private func markClosed() {
        guard state != .closed else { return }
        state = .closed
        task = nil
        outbox.removeAll()
        callNames.removeAll()
        userSpeaking = false
        userText = ""
        assistantText = ""
        turnHadAudio = false
        turnHadCalls = false
        interrupted = false
        onClosed?()
    }
}
