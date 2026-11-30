import Foundation

/// The voice connection AppController drives. RealtimeClient and LiveClient both implement it,
/// so the rest of the app doesn't care which backend ion-core picked.
protocol VoiceClient: AnyObject {
    var state: RealtimeClient.State { get }
    var onAudio: ((Data, String) -> Void)? { get set }
    var onSpeechStarted: (() -> Void)? { get set }
    var onSpeechStopped: (() -> Void)? { get set }
    var onResponseDone: (([FunctionCall], String) -> Void)? { get set }
    var onTranscript: ((String, String, String) -> Void)? { get set }
    var onClosed: (() -> Void)? { get set }
    func connect(url: URL, token: String, sessionUpdate: String)
    func close()
    func appendAudio(_ pcm: Data)
    func clearInputBuffer()
    func inject(_ text: String)
    func sendToolOutputs(_ outputs: [(callId: String, output: String)])
    func cancelResponse()
    func truncate(itemId: String, audioEndMs: Int)
}

extension RealtimeClient: VoiceClient {}

/// Holds one client per backend and forwards to whichever ion-core chose for the current
/// session ("realtime" by default, "live" when ion-core runs with ION_VOICE_BACKEND=live).
final class VoiceSession {
    private let realtimeClient = RealtimeClient()
    private let liveClient = LiveClient()
    private var active: VoiceClient
    private var clients: [VoiceClient] { [realtimeClient, liveClient] }

    init() { active = realtimeClient }

    var state: RealtimeClient.State { active.state }
    var isLive: Bool { active === liveClient }
    var onAudio: ((Data, String) -> Void)? { didSet { clients.forEach { $0.onAudio = onAudio } } }
    var onSpeechStarted: (() -> Void)? { didSet { clients.forEach { $0.onSpeechStarted = onSpeechStarted } } }
    var onSpeechStopped: (() -> Void)? { didSet { clients.forEach { $0.onSpeechStopped = onSpeechStopped } } }
    var onResponseDone: (([FunctionCall], String) -> Void)? { didSet { clients.forEach { $0.onResponseDone = onResponseDone } } }
    var onTranscript: ((String, String, String) -> Void)? { didSet { clients.forEach { $0.onTranscript = onTranscript } } }
    var onClosed: (() -> Void)? { didSet { clients.forEach { $0.onClosed = onClosed } } }

    func connect(backend: String, url: URL, token: String, sessionUpdate: String) {
        guard active.state == .closed else { return }
        active = backend == "realtime" ? realtimeClient : liveClient
        Log.info("voice: backend \(backend == "realtime" ? "realtime" : "live")")
        active.connect(url: url, token: token, sessionUpdate: sessionUpdate)
    }

    func close() { active.close() }
    func appendAudio(_ pcm: Data) { active.appendAudio(pcm) }
    func clearInputBuffer() { active.clearInputBuffer() }
    func inject(_ text: String) { active.inject(text) }
    func sendToolOutputs(_ outputs: [(callId: String, output: String)]) { active.sendToolOutputs(outputs) }
    func cancelResponse() { active.cancelResponse() }
    func truncate(itemId: String, audioEndMs: Int) { active.truncate(itemId: itemId, audioEndMs: audioEndMs) }
}

/// WebSocket client for GPT-Live, through ion-core's local relay (ion-core holds the OpenAI key).
///
/// GPT-Live does its own turn-taking and has fewer events than Realtime, so some are derived:
/// - Speech started/stopped: from the user's live transcript (no VAD events in GPT-Live).
/// - Reply ids: a new id per reply turn (GPT-Live audio has no item ids).
/// - Response done: Ion's tools run on the Responses backend; its function calls arrive in
///   response.event and are answered with response.item.create + response.create. A delegated
///   response with no calls reports done only once its spoken answer has gone quiet.
/// - Cancel and truncate: GPT-Live has no such commands; cancel drops the rest of the reply locally.
final class LiveClient: NSObject, URLSessionWebSocketDelegate, VoiceClient {
    private(set) var state: RealtimeClient.State = .closed

    var onAudio: ((Data, String) -> Void)?
    var onSpeechStarted: (() -> Void)?
    var onSpeechStopped: (() -> Void)?
    var onResponseDone: (([FunctionCall], String) -> Void)?
    var onTranscript: ((String, String, String) -> Void)?
    var onClosed: (() -> Void)?

    private var session: URLSession!
    private var task: URLSessionWebSocketTask?
    private var outbox: [String] = []
    private var sessionStart = ""

    // Derived turn state
    private var userSpeaking = false
    private var userText = ""
    private var speechStopTimer: Timer?
    private var botText = ""
    private var botTextTimer: Timer?
    private var turn = 0
    private var newTurnPending = true
    private var turnAudioStartedAt: Date?
    private var dropOutput = false
    /// Ion is mid-utterance (voiced audio recently), so short silences are part of its speech.
    private var speakingSpan = false
    private var silentMsInSpan = 0.0
    private var muted = false

    /// Silence longer than this ends Ion's utterance; shorter pauses are played as they are.
    static let pauseKeptMs = 600.0
    /// RMS (16-bit) above which a chunk is speech. GPT-Live's filler audio is digital silence (0); quiet speech onsets measured about 280.
    static let voicedRMS = 200.0

    static func isVoiced(_ pcm16: Data) -> Bool {
        let n = pcm16.count / 2
        guard n > 0 else { return false }
        var sum = 0.0
        pcm16.withUnsafeBytes { raw in
            for s in raw.bindMemory(to: Int16.self) { sum += Double(s) * Double(s) }
        }
        return (sum / Double(n)).squareRoot() > voicedRMS
    }
    private var calls: [FunctionCall] = []
    private var quietDone: (status: String, timer: Timer)?

    override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    }

    func connect(url: URL, token: String, sessionUpdate: String) {
        guard state == .closed else { return }
        state = .connecting
        sessionStart = sessionUpdate
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = 16 << 20
        self.task = task
        task.resume()
        receive(task)
        Log.info("live: connecting")
    }

    func close() {
        if state != .closed, let task {
            task.send(.string(#"{"type":"session.close"}"#)) { _ in }
        }
        task?.cancel(with: .goingAway, reason: nil)
        markClosed()
    }

    // MARK: Client events

    func appendAudio(_ pcm: Data) {
        guard !pcm.isEmpty else { return }
        if muted {
            muted = false
            send(["type": "session.input_audio.unmute"])
        }
        send(["type": "session.input_audio.append", "audio": pcm.base64EncodedString()], droppable: true)
    }

    /// The window closed: stop GPT-Live from treating silence as more of the user's turn.
    func clearInputBuffer() {
        guard state == .open, !muted else { return }
        muted = true
        send(["type": "session.input_audio.mute"])
    }

    /// Speak something on behalf of ion-core. GPT-Live speaks appended instructions right away.
    func inject(_ text: String) {
        dropOutput = false
        newTurnPending = true
        send(["type": "session.instructions.append", "delegation_id": NSNull(), "content": "[ion-core] " + text])
    }

    func sendToolOutputs(_ outputs: [(callId: String, output: String)]) {
        dropOutput = false
        newTurnPending = true
        for o in outputs {
            send(["type": "response.item.create", "item": ["type": "function_call_output", "call_id": o.callId, "output": o.output]])
        }
        send(["type": "response.create"])
    }

    /// No cancel command in GPT-Live: ignore the rest of this reply until the user speaks again.
    func cancelResponse() {
        guard state == .open else { return }
        dropOutput = true
        flushBotText(status: "cancelled")
        speakingSpan = false
    }

    /// No truncate in GPT-Live; it tracks what was heard itself.
    func truncate(itemId: String, audioEndMs: Int) {}

    private func send(_ event: [String: Any], droppable: Bool = false) {
        guard let data = try? JSONSerialization.data(withJSONObject: event), let text = String(data: data, encoding: .utf8) else { return }
        if state == .open {
            task?.send(.string(text)) { error in if let error { Log.info("live: send failed: \(error.localizedDescription)") } }
        } else if state == .connecting {
            if droppable && outbox.count > 400 { return }
            outbox.append(text)
        }
    }

    // MARK: Server events

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self, task === self.task else { return }
            switch result {
            case .success(.string(let text)):
                self.handle(text)
                self.receive(task)
            case .success:
                self.receive(task)
            case .failure(let error):
                Log.info("live: receive ended: \(error.localizedDescription)")
                self.markClosed()
            }
        }
    }

    private func handle(_ text: String) {
        guard let data = text.data(using: .utf8),
              let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = event["type"] as? String else { return }
        switch type {
        case "session.output_audio.delta":
            guard !dropOutput, let b64 = (event["delta"] ?? event["audio"]) as? String, let pcm = Data(base64Encoded: b64) else { return }
            // GPT-Live streams output audio nonstop, mostly digital silence. Only voiced audio
            // (plus short pauses inside it) counts as Ion speaking; the rest is dropped so it
            // doesn't end the user's turn, keep the player busy or hold off "response done".
            let voiced = Self.isVoiced(pcm)
            if voiced {
                silentMsInSpan = 0
                speakingSpan = true
            } else {
                guard speakingSpan else { return }
                silentMsInSpan += Double(pcm.count / 2) / realtimeSampleRate * 1000
                if silentMsInSpan > Self.pauseKeptMs {
                    speakingSpan = false
                    return
                }
                // A pause inside Ion's speech: play it so the timing stays natural.
                onAudio?(pcm, "live-\(turn)")
                return
            }
            if userSpeaking { userStopped() }
            if newTurnPending {
                newTurnPending = false
                turn += 1
                turnAudioStartedAt = Date()
            }
            quietDone?.timer.invalidate()
            if let pending = quietDone { armQuietDone(pending.status) }
            onAudio?(pcm, "live-\(turn)")
        case "session.input_transcript.delta":
            guard let delta = event["delta"] as? String, !delta.isEmpty else { return }
            userText += delta
            if !userSpeaking {
                userSpeaking = true
                // A transcript tail arriving just after the reply started belongs to the turn it answers.
                let lateTail = turnAudioStartedAt.map { Date().timeIntervalSince($0) < 1.0 } ?? false
                if !lateTail {
                    dropOutput = false
                    newTurnPending = true
                    speakingSpan = false
                    flushBotText(status: "completed")
                    onSpeechStarted?()
                }
            }
            speechStopTimer?.invalidate()
            speechStopTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: false) { [weak self] _ in self?.userStopped() }
        case "session.output_transcript.delta":
            guard !dropOutput, let delta = event["delta"] as? String else { return }
            botText += delta
            botTextTimer?.invalidate()
            botTextTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self] _ in self?.flushBotText(status: "completed") }
        case "session.delegation.created":
            flushBotText(status: "completed")
        case "response.event":
            handleResponseEvent(event["event"] as? [String: Any] ?? [:])
        case "session.started":
            let session = event["session"] as? [String: Any]
            Log.info("live: session.started (expires_at \(session?["expires_at"] ?? "?"))")
            state = .open
            let queued = outbox
            outbox.removeAll()
            for text in queued { task?.send(.string(text)) { _ in } }
        case "session.closed":
            Log.info("live: session.closed (\(event["reason"] as? String ?? "?"))")
            task?.cancel(with: .normalClosure, reason: nil)
            markClosed()
        case "error":
            let err = event["error"] as? [String: Any]
            Log.info("live error: \(err?["code"] as? String ?? "") \(err?["message"] as? String ?? text)")
        case "info":
            Log.info("live info: \(event["code"] as? String ?? "") \(event["message"] as? String ?? "")")
        default:
            break
        }
    }

    /// Events of the delegated Responses backend, where Ion's tools are called.
    private func handleResponseEvent(_ inner: [String: Any]) {
        switch inner["type"] as? String {
        case "response.output_item.done":
            guard let item = inner["item"] as? [String: Any], item["type"] as? String == "function_call",
                  let callId = item["call_id"] as? String, let name = item["name"] as? String else { return }
            calls.append(FunctionCall(callId: callId, name: name, arguments: item["arguments"] as? String ?? "{}"))
        case "response.completed", "response.failed", "response.incomplete", "response.cancelled":
            let raw = (inner["response"] as? [String: Any])?["status"] as? String
            let status = raw ?? ((inner["type"] as? String) == "response.completed" ? "completed" : "incomplete")
            if !calls.isEmpty {
                let done = calls
                calls.removeAll()
                quietDone?.timer.invalidate()
                quietDone = nil
                onResponseDone?(done, status)
            } else {
                // GPT-Live speaks the answer after this; report done once it has gone quiet.
                armQuietDone(status)
            }
        default:
            break
        }
    }

    private func armQuietDone(_ status: String) {
        quietDone?.timer.invalidate()
        let timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self] _ in
            guard let self, let pending = self.quietDone else { return }
            self.quietDone = nil
            self.onResponseDone?([], pending.status)
        }
        quietDone = (status, timer)
    }

    private func userStopped() {
        speechStopTimer?.invalidate()
        speechStopTimer = nil
        guard userSpeaking else { return }
        userSpeaking = false
        let text = userText.trimmingCharacters(in: .whitespaces)
        userText = ""
        if !text.isEmpty { onTranscript?("user", text, "completed") }
        onSpeechStopped?()
    }

    private func flushBotText(status: String) {
        botTextTimer?.invalidate()
        botTextTimer = nil
        let text = botText.trimmingCharacters(in: .whitespaces)
        botText = ""
        if !text.isEmpty { onTranscript?("assistant", text, status) }
    }

    // MARK: URLSessionWebSocketDelegate

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard webSocketTask === task else { return }
        // Audio and other events wait in the outbox until GPT-Live confirms session.started.
        Log.info("live: relay open")
        task?.send(.string(sessionStart)) { _ in }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard webSocketTask === task else { return }
        Log.info("live: closed (\(closeCode.rawValue)) \(reason.flatMap { String(data: $0, encoding: .utf8) } ?? "")")
        markClosed()
    }

    private func markClosed() {
        guard state != .closed else { return }
        state = .closed
        task = nil
        outbox.removeAll()
        speechStopTimer?.invalidate()
        botTextTimer?.invalidate()
        quietDone?.timer.invalidate()
        quietDone = nil
        if !userText.isEmpty { onTranscript?("user", userText, "incomplete") }
        flushBotText(status: "incomplete")
        userSpeaking = false
        userText = ""
        speakingSpan = false
        calls.removeAll()
        turnAudioStartedAt = nil
        newTurnPending = true
        dropOutput = false
        muted = false
        onClosed?()
    }
}
