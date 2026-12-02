import AppKit
import AVFoundation
import CoreMotion
import os
import Speech

/// Wires the pieces together:
/// headset in → listen (wake phrase or stem press) → open a conversation window →
/// stream audio to OpenAI Realtime → forward its tool calls to ion-core →
/// play its voice → close the window after a quiet spell.
final class AppController: NSObject, NSApplicationDelegate {
    private let headsetMonitor = HeadsetMonitor()
    private let mic = MicCapture()
    private let player = SpeechPlayer()
    private let realtime = VoiceSession()
    private let core = CoreLink()
    private let wake = WakeWordDetector()
    private let stem = StemControls()
    private let gestures = HeadGestures()

    private var statusItem: NSStatusItem!
    private var notch: NotchOverlay?
    private lazy var taskWindow = TaskOverviewWindow()
    private var hotkey: GlobalHotkey?
    private var headset: Headset?
    private var paused = false

    // Conversation window
    private var gateOpen = false { didSet { updateMicRoute() } }
    private var preRoll = PreRoll(seconds: 2.5)
    private var closeTimer: Timer?
    private var userSpeaking = false
    private var currentItemId = ""
    private var fetchingSession = false
    /// The user has finished a turn (or Ion was asked to speak) and no reply audio has arrived yet.
    private var awaitingReply = false

    // Tool calls in flight for the current response
    private var pendingCalls = Set<String>()
    private var finishedCalls: [(callId: String, output: String)] = []
    private var callStarted: [String: (name: String, at: Date)] = [:]
    private var lastVoiceState = ""
    private var workingTimer: Timer?

    // Requested by ion-core: act once the reply that follows has finished playing.
    private enum AfterReply { case none, endConversation, resetSession }
    private var afterReply = AfterReply.none
    private var afterReplyArmed = false // set once that reply's response.done has arrived
    private var retriedFailedResponse = false // one retry per failed reply, reset by any reply that didn't fail

    // Head gestures: armed only once a decision has been asked out loud, and held briefly so
    // that speaking right after a detected gesture overrides it.
    private var armGesturesAfterSpeech = false
    private var heldGesture: (gesture: HeadGestures.Gesture, timer: Timer)?

    // Timing for the session log
    private var speechStoppedAt: Date?
    private var announcedAt: Date?

    // Optional audio recording
    private var userTrack: WavWriter?
    private var ionTrack: WavWriter?

    // Dictation: what the user says after "dictate" is cleaned up and typed into the focused text field.
    private struct Recording {
        var audio: Data
        let startedAt = Date()
        /// Speech already in the recording (the words said with "dictate") counts as heard.
        var heard: Bool
        /// A head start before the first quiet spell counts, so there's time to begin talking.
        var lastSpeech = Date().addingTimeInterval(2)
    }
    private let dictationListener = DictationListener()
    private var dictation: Recording?
    /// True while dictation != nil.
    private var dictating = false { didSet { updateMicRoute() } }
    /// Which on-device recognizer gets the mic's native buffers. The audio thread reads it.
    private nonisolated enum MicRoute: Sendable { case wake, dictation, none }
    private let micRoute = OSAllocatedUnfairLock(initialState: MicRoute.wake)
    private var dictationTimer: Timer?
    private var dictationsInFlight = 0
    private var lastDictation = ""
    /// Notices that arrived while dictating; spoken once the text is in.
    private var heldAnnouncements: [[String: Any]] = []
    /// What the user has said since Ion last spoke, so "hey Ion, dictate: hi John…" keeps the words after "dictate".
    private var recentUserAudio = Data()

    // MARK: Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        setUpNotchAndHotkey()
        requestPermissions()
        wireCallbacks()
        core.connect()
        headsetMonitor.onChange = { [weak self] in self?.headsetChanged($0) }
        headsetMonitor.start()
        refreshMenu()
        Log.info("ion-ear started (mode: \(Config.listenMode.rawValue), core: \(Config.coreURL.absoluteString), recordAudio: \(Config.recordAudio))")
    }

    private func setUpNotchAndHotkey() {
        if Config.hotkey.lowercased() != "off" {
            if let key = GlobalHotkey(Config.hotkey) {
                key.onPress = { [weak self] in self?.talkKeyPressed(source: "hotkey") }
                if key.register() { hotkey = key }
            } else {
                Log.info("hotkey: could not read \"\(Config.hotkey)\"; use something like \"option+space\"")
            }
        }
        guard Config.notch else { return }
        let overlay = NotchOverlay()
        overlay.model.hotkeyHint = hotkey?.display ?? "Click"
        overlay.model.onClick = { [weak self] in self?.talkKeyPressed(source: "notch") }
        notch = overlay
        mic.onLevel = { [weak overlay] level in
            DispatchQueue.main.async { overlay?.model.micLevel = level }
        }
        player.onLevel = { [weak overlay] level in
            DispatchQueue.main.async { overlay?.model.outLevel = level }
        }
    }

    private func requestPermissions() {
        // These answer on any thread, hence @Sendable.
        AVCaptureDevice.requestAccess(for: .audio) { @Sendable granted in
            Log.info("permission: microphone \(granted ? "granted" : "denied")")
        }
        // Not asked for on a normal launch (that would pop System Settings every time); the first dictation asks.
        // `./ion permissions` launches with --ask-permissions to ask for everything up front instead.
        Log.info("permission: paste into other apps (Device Control / Accessibility) \(AXIsProcessTrusted() ? "granted" : "not granted")")
        if CommandLine.arguments.contains("--ask-permissions") {
            Paster.requestAccess()
            // Starting motion updates is what makes macOS ask for motion access (for nod / shake).
            let motion = CMHeadphoneMotionManager()
            motion.startDeviceMotionUpdates(to: .main) { _, _ in }
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { motion.stopDeviceMotionUpdates() }
        }
        // On-device recognition: the wake phrase, and telling when a dictation has ended.
        SFSpeechRecognizer.requestAuthorization { @Sendable status in
            Log.info("permission: speech recognition \(status == .authorized ? "granted" : "status \(status.rawValue)")")
        }
    }

    /// The wake recognizer listens while the conversation is closed; dictation takes over while dictating.
    private func updateMicRoute() {
        let route: MicRoute = dictating ? .dictation : gateOpen ? .none : .wake
        micRoute.withLock { $0 = route }
    }

    private func wireCallbacks() {
        mic.onPCM = { [weak self] pcm in
            DispatchQueue.main.async { self?.micAudio(pcm) }
        }
        mic.onBuffer = { [wake, dictationListener, micRoute] buffer in
            switch micRoute.withLock({ $0 }) {
            case .wake: wake.append(buffer)
            case .dictation: dictationListener.append(buffer)
            case .none: break
            }
        }
        wake.onWake = { [weak self] in self?.openGate(reason: "wake") }
        wake.onDictate = { [weak self] in self?.startDictation(source: "voice") }
        dictationListener.onWords = { [weak self] words in self?.dictationHeard(words) }
        stem.onPress = { [weak self] in self?.stemPressed() }
        gestures.onGesture = { [weak self] gesture in
            guard let self else { return }
            // Wait a moment: if the user starts talking, their words answer instead of the movement.
            self.heldGesture?.timer.invalidate()
            let timer = Timer.onMain(after: 1.5) { [weak self] _ in
                guard let self, let held = self.heldGesture else { return }
                self.heldGesture = nil
                Earcon.attention.play()
                self.core.send(["type": "gesture", "gesture": held.gesture.rawValue])
            }
            self.heldGesture = (gesture, timer)
        }
        player.onIdle = { [weak self] in
            self?.recentUserAudio.removeAll()
            if self?.armGesturesAfterSpeech == true {
                // The decision has been asked out loud; only now does a nod or shake mean an answer.
                self?.armGesturesAfterSpeech = false
                self?.gestures.arm(seconds: 25)
            }
            self?.reportVoiceState()
            self?.runAfterReplyIfDone()
            self?.scheduleClose()
        }

        realtime.onAudio = { [weak self] pcm, itemId in
            guard let self else { return }
            if itemId != self.currentItemId {
                self.currentItemId = itemId
                self.player.beginItem()
                self.recordFirstAudio()
            }
            self.awaitingReply = false
            self.player.enqueue(pcm)
            self.ionTrack?.write(pcm)
            self.closeTimer?.invalidate()
            self.reportVoiceState()
        }
        realtime.onSpeechStarted = { [weak self] in
            guard let self else { return }
            self.userSpeaking = true
            self.awaitingReply = false
            // Speaking is the clearer answer: drop a gesture that hasn't been sent yet, and stop watching.
            if let held = self.heldGesture {
                held.timer.invalidate()
                self.heldGesture = nil
                Log.info("gesture: \(held.gesture.rawValue) dropped, the user started speaking")
                self.core.event("gesture_dropped", ["gesture": held.gesture.rawValue])
            }
            self.gestures.disarm()
            self.speechStoppedAt = nil
            if self.player.isPlaying {
                // Barge-in: the server cancels its response; we stop the audio we already have.
                let played = self.player.playedMsOfItem()
                if !self.currentItemId.isEmpty {
                    self.realtime.truncate(itemId: self.currentItemId, audioEndMs: played)
                }
                self.player.flush()
                self.core.event("interrupted", ["playedMs": played])
            }
            self.closeTimer?.invalidate()
            self.reportVoiceState()
        }
        realtime.onSpeechStopped = { [weak self] in
            self?.userSpeaking = false
            self?.awaitingReply = true
            self?.speechStoppedAt = Date()
            self?.reportVoiceState()
        }
        realtime.onResponseDone = { [weak self] calls, status, reason in
            guard let self else { return }
            if status != "completed" {
                var data: [String: Any] = ["status": status]
                if !reason.isEmpty { data["error"] = reason }
                self.core.event("response_status", data)
            }
            // A failed reply leaves the user in silence (e.g. the answer after a tool call). Ask once more;
            // a second failure in a row is left alone so a lasting problem can't loop.
            if status == "failed" && calls.isEmpty && !self.retriedFailedResponse && !self.userSpeaking {
                self.retriedFailedResponse = true
                self.core.event("response_retry")
                self.realtime.retryResponse()
                return
            }
            if status != "failed" { self.retriedFailedResponse = false }
            for call in calls {
                self.pendingCalls.insert(call.callId)
                self.callStarted[call.callId] = (call.name, Date())
                self.core.send(["type": "tool_call", "callId": call.callId, "name": call.name, "arguments": call.arguments])
            }
            if !calls.isEmpty { self.startWorkingSound() }
            if calls.isEmpty {
                self.awaitingReply = false
                if self.afterReply != .none { self.afterReplyArmed = true }
                self.runAfterReplyIfDone()
                self.scheduleClose()
            }
            self.reportVoiceState()
        }
        realtime.onTranscript = { [weak self] role, text, status in
            self?.notch?.setTranscript(role: role, text: text)
            self?.core.send(["type": "transcript", "role": role, "text": text, "status": status])
        }
        realtime.onUsage = { [weak self] usage in
            self?.core.event("usage", usage)
        }
        realtime.onClosed = { [weak self] in
            guard let self else { return }
            self.pendingCalls.removeAll()
            self.finishedCalls.removeAll()
            self.callStarted.removeAll()
            self.stopWorkingSound()
            self.stopRecording()
            self.awaitingReply = false
            self.reportVoiceState()
            self.core.event("realtime_closed")
        }

        core.onConnectionChange = { [weak self] connected in
            guard let self else { return }
            if connected {
                self.refreshVoiceSessionAfterCoreRestart()
                self.core.send(["type": "hello", "version": "0.2.1", "listenMode": Config.listenMode.rawValue])
                self.core.send(["type": "headset", "connected": self.headset != nil && !self.paused, "name": self.headset?.name ?? ""])
                self.lastVoiceState = ""
                self.reportVoiceState()
            }
            self.refreshMenu()
        }
        core.onMessage = { [weak self] in self?.coreMessage($0) }
    }

    /// First audio of a new reply: how long the user waited.
    private func recordFirstAudio() {
        if let stopped = speechStoppedAt {
            core.event("turn_latency", ["ms": Int(Date().timeIntervalSince(stopped) * 1000)])
            speechStoppedAt = nil
        } else if let announced = announcedAt {
            core.event("notice_latency", ["ms": Int(Date().timeIntervalSince(announced) * 1000)])
        }
        announcedAt = nil
    }

    // MARK: Headset

    private func headsetChanged(_ headset: Headset?) {
        self.headset = headset
        refreshMenu()
        guard !paused else { return }
        if let headset {
            Log.info("headset: \(headset.name) connected")
            if Config.takeOverDefaults { headsetMonitor.makeDefault(headset) }
            Earcon.headset.play()
            startListening()
            core.send(["type": "headset", "connected": true, "name": headset.name])
        } else {
            Log.info("headset: disconnected")
            stopListening(reason: "headset")
            core.send(["type": "headset", "connected": false])
        }
    }

    private func startListening() {
        stem.activate()
        if Config.listenMode == .wake {
            mic.start()
            wake.start()
        }
    }

    private func stopListening(reason: String) {
        // Whatever was dictated so far still gets typed in.
        if dictation != nil { finishDictation(reason: reason) }
        closeGate(reason: reason, silent: true)
        wake.stop()
        mic.stop()
        stem.deactivate()
        gestures.disarm()
        player.flush()
        realtime.close()
    }

    // MARK: Conversation window

    private func openGate(reason: String) {
        guard !paused, dictation == nil, headset != nil || ["menu", "hotkey", "notch"].contains(reason) else { return }
        if !gateOpen {
            gateOpen = true
            wake.stop()
            if !mic.running { mic.start() }
            ensureRealtime()
            if reason == "wake" {
                // Send the words spoken right after the wake phrase.
                let pre = preRoll.drain()
                realtime.appendAudio(pre)
                userTrack?.write(pre)
                recentUserAudio = pre
            } else {
                _ = preRoll.drain()
                recentUserAudio.removeAll()
            }
            if reason != "announce" { Earcon.open.play() }
            Log.info("window: open (\(reason))")
            core.event("window_opened", ["reason": reason])
        }
        scheduleClose()
        reportVoiceState()
        refreshMenu()
    }

    private func closeGate(reason: String, silent: Bool = false) {
        closeTimer?.invalidate()
        guard gateOpen else { return }
        gateOpen = false
        userSpeaking = false
        awaitingReply = false
        afterReply = .none
        afterReplyArmed = false
        realtime.clearInputBuffer()
        if dictation != nil {
            // The conversation handed over to a dictation, which keeps the mic.
        } else if Config.listenMode == .press || headset == nil {
            // No AirPods (a hotkey conversation on the Mac's own mic): never leave the mic open.
            mic.stop()
        } else if !paused {
            wake.start()
        }
        if !silent { Earcon.close.play() }
        Log.info("window: closed (\(reason))")
        core.event("window_closed", ["reason": reason])
        reportVoiceState()
        refreshMenu()
    }

    /// Close after a quiet spell, but never mid-sentence, mid-playback or while tools run.
    private func scheduleClose() {
        closeTimer?.invalidate()
        guard gateOpen else { return }
        closeTimer = Timer.onMain(after: Config.windowSeconds) { [weak self] _ in
            guard let self else { return }
            if self.userSpeaking || self.player.isPlaying || !self.pendingCalls.isEmpty {
                self.scheduleClose()
            } else {
                self.closeGate(reason: "quiet")
            }
        }
    }

    /// end_conversation / reset_session take effect once the goodbye (or confirmation) has played.
    private func runAfterReplyIfDone() {
        guard afterReply != .none, afterReplyArmed, !player.isPlaying, pendingCalls.isEmpty else { return }
        let action = afterReply
        afterReply = .none
        afterReplyArmed = false
        switch action {
        case .endConversation:
            closeGate(reason: "end_conversation")
        case .resetSession:
            Log.info("realtime: starting a fresh session")
            realtime.close()
            if gateOpen { ensureRealtime() }
        case .none:
            break
        }
    }

    private func micAudio(_ pcm: Data) {
        if dictation != nil {
            dictation?.audio.append(pcm)
            // Without the on-device recognizer, loudness is the only sign the user is still talking.
            if !dictationListener.available && pcmLoudness(pcm) > 0.35 {
                dictation?.heard = true
                dictation?.lastSpeech = Date()
            }
            return
        }
        // Without AirPods Ion speaks through the Mac's speakers and the mic would hear it and
        // interrupt itself, so talk in turns: press the hotkey to cut Ion off instead.
        if gateOpen && headset == nil && player.isPlaying { return }
        if gateOpen {
            realtime.appendAudio(pcm)
            userTrack?.write(pcm)
            recentUserAudio.append(pcm)
            let cap = Int(realtimeSampleRate) * 2 * 60
            if recentUserAudio.count > cap { recentUserAudio.removeFirst(recentUserAudio.count - cap) }
        } else if Config.listenMode == .wake {
            preRoll.append(pcm)
        }
    }

    private func ensureRealtime() {
        guard realtime.state == .closed, !fetchingSession else { return }
        fetchingSession = true
        core.fetchRealtimeSession { [weak self] result in
            guard let self else { return }
            self.fetchingSession = false
            switch result {
            case .success(let s):
                self.startRecording(sessionId: s.sessionId)
                self.realtime.connect(backend: s.backend, url: s.url, token: s.token, sessionUpdate: s.sessionUpdate)
            case .failure(let error):
                Log.info("realtime: could not get a session: \(error.localizedDescription)")
                Earcon.error.play()
                self.closeGate(reason: "session_error", silent: true)
            }
        }
    }

    /// Quick tool calls stay silent; one that runs past 1.2 s gets a soft tick every 3 s.
    private func startWorkingSound() {
        workingTimer?.invalidate()
        workingTimer = Timer.onMain(after: 1.2) { [weak self] _ in
            guard let self, !self.pendingCalls.isEmpty else { return }
            Earcon.working.play()
            self.workingTimer = Timer.onMain(after: 3, repeats: true) { [weak self] timer in
                guard let self, !self.pendingCalls.isEmpty else { return timer.invalidate() }
                Earcon.working.play()
            }
        }
    }

    private func stopWorkingSound() {
        workingTimer?.invalidate()
        workingTimer = nil
    }

    /// After ion-core restarts (new code), the open OpenAI session still has the old instructions
    /// and tools. Start a fresh one: right away if nobody is talking, otherwise after this reply.
    private func refreshVoiceSessionAfterCoreRestart() {
        guard realtime.state != .closed else { return }
        if !player.isPlaying && pendingCalls.isEmpty && !userSpeaking {
            Log.info("realtime: ion-core reconnected, starting a fresh session")
            realtime.close()
            if gateOpen { ensureRealtime() }
        } else {
            afterReply = .resetSession
            afterReplyArmed = true
        }
    }

    private func startRecording(sessionId: String) {
        stopRecording()
        guard Config.recordAudio else { return }
        let base = Config.ionHome + "/sessions/" + sessionId
        userTrack = WavWriter(path: base + ".user.wav")
        ionTrack = WavWriter(path: base + ".ion.wav")
        core.event("recording", ["files": [base + ".user.wav", base + ".ion.wav"]])
    }

    private func stopRecording() {
        userTrack?.close()
        ionTrack?.close()
        userTrack = nil
        ionTrack = nil
    }

    private func stemPressed() {
        Log.info("stem: press")
        talkKeyPressed(source: "press")
    }

    /// Stem press, hotkey and a click on the notch all do the same: stop Ion if it's talking,
    /// otherwise open or close the conversation.
    private func talkKeyPressed(source: String) {
        if source != "press" { Log.info("\(source): press") }
        if dictation != nil {
            // Press while dictating = done, type it in.
            finishDictation(reason: source)
        } else if player.isPlaying {
            // Press while Ion talks = stop talking.
            realtime.cancelResponse()
            player.flush()
            core.event("stopped_by_press")
            reportVoiceState()
            scheduleClose()
        } else if gateOpen {
            closeGate(reason: source)
        } else {
            openGate(reason: source)
        }
    }

    // MARK: Dictation

    /// Starts recording a dictation. From a spoken "dictate" the words said with it are in the
    /// pre-roll; from Ion's dictate tool they're in what the user said since Ion last spoke.
    private func startDictation(source: String) {
        guard !paused, dictation == nil else { return }
        let lead = gateOpen ? recentUserAudio : preRoll.drain()
        recentUserAudio.removeAll()
        dictation = Recording(audio: lead, heard: lead.count > Int(realtimeSampleRate) * 2 / 2) // over 0.5 s
        dictating = true
        if gateOpen {
            // The conversation is done: stop Ion answering what gets dictated, and end the voice
            // session (which also drops the dictate call's pending reply). The next window starts fresh.
            player.flush()
            closeGate(reason: "dictate", silent: true)
            realtime.close()
        }
        wake.stop()
        if !mic.running { mic.start() }
        dictationListener.start()
        Earcon.dictateStart.play()
        notch?.model.lastLine = "Dictating…"
        Log.info("dictation: started (\(source))")
        core.event("dictation_started", ["source": source])
        dictationTimer?.invalidate()
        dictationTimer = Timer.onMain(after: 0.25, repeats: true) { [weak self] _ in self?.checkDictationEnd() }
        reportVoiceState()
        refreshMenu()
    }

    private func dictationHeard(_ words: String) {
        guard dictation != nil else { return }
        dictation?.heard = true
        dictation?.lastSpeech = Date()
        notch?.model.lastLine = "Dictating: " + words
    }

    /// Ends on a quiet spell after speech, gives up if nothing is said, and stops at 4 minutes
    /// (the transcription upload limit is about 4.5 minutes of audio).
    private func checkDictationEnd() {
        guard let d = dictation else { return }
        let now = Date()
        if d.heard && now.timeIntervalSince(d.lastSpeech) >= Config.dictateSilenceSeconds {
            finishDictation(reason: "quiet")
        } else if !d.heard && now.timeIntervalSince(d.startedAt) >= 8 {
            finishDictation(reason: "nothing heard", send: false)
        } else if Double(d.audio.count) / 2 / realtimeSampleRate >= 240 {
            finishDictation(reason: "time limit")
        }
    }

    private func finishDictation(reason: String, send: Bool = true) {
        guard let d = dictation else { return }
        dictation = nil
        dictating = false
        dictationTimer?.invalidate()
        dictationTimer = nil
        dictationListener.stop()
        if Config.listenMode == .wake && headset != nil && !paused { wake.start() } else { mic.stop() }
        let seconds = Double(d.audio.count) / 2 / realtimeSampleRate
        Log.info("dictation: ended (\(reason)), \(String(format: "%.1f", seconds)) s")
        core.event("dictation_ended", ["reason": reason, "seconds": (seconds * 10).rounded() / 10])
        guard send, seconds >= 0.6 else {
            Earcon.close.play()
            notch?.model.lastLine = ""
            reportVoiceState()
            refreshMenu()
            releaseHeldAnnouncements()
            return
        }
        Earcon.dictateEnd.play()
        dictationsInFlight += 1
        reportVoiceState()
        refreshMenu()
        let app = NSWorkspace.shared.frontmostApplication?.localizedName
        core.dictate(d.audio, app: app) { [weak self] result in
            guard let self else { return }
            self.dictationsInFlight -= 1
            switch result {
            case .success(let text):
                let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if clean.isEmpty {
                    Log.info("dictation: nothing to type")
                    self.notch?.model.lastLine = "Dictation: nothing to type"
                    Earcon.close.play()
                } else {
                    self.lastDictation = clean
                    switch Paster.paste(clean) {
                    case .pasted:
                        Log.info("dictation: typed \(clean.count) characters into \(app ?? "the focused app")")
                        self.notch?.model.lastLine = "Typed: " + clean
                    case .copiedOnly:
                        Log.info("dictation: copied to the clipboard; allow Ion under System Settings → Privacy & Security → Accessibility so it can paste")
                        self.notch?.model.lastLine = "Copied, press ⌘V. Allow Ion under Accessibility to paste."
                        Earcon.attention.play()
                    }
                    self.core.event("dictation_typed", ["chars": clean.count, "app": app ?? ""])
                }
            case .failure(let error):
                // Keep the audio: a dictation shouldn't be lost to a network hiccup.
                let path = Config.ionHome + "/dictation-failed.wav"
                if let file = WavWriter(path: path) {
                    file.write(d.audio)
                    file.close()
                }
                Log.info("dictation: failed: \(error.localizedDescription). Audio saved to \(path)")
                self.notch?.model.lastLine = "Dictation failed, see ear.log"
                Earcon.error.play()
            }
            self.reportVoiceState()
            self.refreshMenu()
            self.releaseHeldAnnouncements()
        }
    }

    private func releaseHeldAnnouncements() {
        guard dictation == nil, dictationsInFlight == 0, !heldAnnouncements.isEmpty else { return }
        let held = heldAnnouncements
        heldAnnouncements.removeAll()
        held.forEach(coreMessage)
    }

    // MARK: ion-core

    private func coreMessage(_ msg: [String: Any]) {
        switch msg["type"] as? String {
        case "tool_result":
            guard let callId = msg["callId"] as? String, pendingCalls.contains(callId) else { return }
            pendingCalls.remove(callId)
            if let started = callStarted.removeValue(forKey: callId) {
                core.event("tool_roundtrip", ["name": started.name, "ms": Int(Date().timeIntervalSince(started.at) * 1000)])
            }
            finishedCalls.append((callId, msg["output"] as? String ?? "{}"))
            if pendingCalls.isEmpty {
                stopWorkingSound()
                realtime.sendToolOutputs(finishedCalls)
                finishedCalls.removeAll()
            }
        case "announce":
            guard let text = msg["text"] as? String else { return }
            if dictation != nil || dictationsInFlight > 0 {
                // Don't talk over a dictation; say it once the text is in.
                heldAnnouncements.append(msg)
                return
            }
            Log.info("announce: \(text)")
            Earcon.attention.play()
            openGate(reason: "announce")
            announcedAt = Date()
            speechStoppedAt = nil
            awaitingReply = true
            realtime.inject(text)
            if msg["decisionId"] is String { armGesturesAfterSpeech = true }
        case "decision_closed":
            // Answered some other way; a head movement now would only be a false positive.
            gestures.disarm()
        case "end_conversation":
            afterReply = .endConversation
            afterReplyArmed = false
        case "reset_session":
            afterReply = .resetSession
            afterReplyArmed = false
        case "dictate":
            startDictation(source: "ion")
        case "earcon":
            switch msg["sound"] as? String {
            case "done": Earcon.done.play()
            case "error": Earcon.error.play()
            default: Earcon.attention.play()
            }
        default:
            break
        }
    }

    private func reportVoiceState() {
        updateNotch()
        let state: String
        // While dictating, ion-core holds its updates as if the user were talking.
        if userSpeaking || dictation != nil || dictationsInFlight > 0 { state = "user_speaking" }
        else if player.isPlaying || !pendingCalls.isEmpty { state = "agent_speaking" }
        else if gateOpen { state = "listening" }
        else { state = "idle" }
        guard state != lastVoiceState else { return }
        lastVoiceState = state
        core.send(["type": "voice_state", "state": state])
    }

    private func updateNotch() {
        guard let notch else { return }
        if dictation != nil { notch.setState(.dictating) }
        else if dictationsInFlight > 0 && !gateOpen { notch.setState(.thinking) }
        else if userSpeaking { notch.setState(.userSpeaking) }
        else if player.isPlaying { notch.setState(.ionSpeaking) }
        else if !pendingCalls.isEmpty || awaitingReply { notch.setState(.thinking) }
        else if gateOpen { notch.setState(.listening) }
        else { notch.setState(.idle) }
    }

    // MARK: Menu bar

    private func refreshMenu() {
        let symbol = paused ? "pause.circle" : gateOpen ? "waveform.circle.fill" : headset != nil ? "waveform" : "waveform.slash"
        statusItem.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Ion")
        notch?.model.detail = [
            paused ? "Paused" : nil,
            headset?.name ?? "Mac microphone",
            core.connected ? nil : "ion-core not running",
        ].compactMap { $0 }.joined(separator: " · ")

        let menu = NSMenu()
        menu.addItem(withTitle: "Headset: \(headset?.name ?? "not connected")", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Core: \(core.connected ? "connected" : "not running")", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Listening: \(Config.listenMode == .wake ? "wake phrase" : "stem press")", action: nil, keyEquivalent: "")
        if let hotkey { menu.addItem(withTitle: "Talk shortcut: \(hotkey.display)", action: nil, keyEquivalent: "") }
        if Config.recordAudio { menu.addItem(withTitle: "Recording audio", action: nil, keyEquivalent: "") }
        menu.addItem(.separator())
        menu.addItem(item(gateOpen ? "End conversation" : "Talk now", #selector(toggleTalk)))
        menu.addItem(item(dictation != nil ? "Finish dictation" : "Dictate", #selector(toggleDictation)))
        if !lastDictation.isEmpty { menu.addItem(item("Copy last dictation", #selector(copyLastDictation))) }
        menu.addItem(item(paused ? "Resume Ion" : "Pause Ion", #selector(togglePause)))
        menu.addItem(item("Show Tasks…", #selector(showTasks), key: "t"))
        menu.addItem(item("Open logs", #selector(openLogs)))
        menu.addItem(.separator())
        menu.addItem(item("Quit Ion", #selector(quit), key: "q"))
        statusItem.menu = menu
    }

    private func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    @objc private func toggleTalk() {
        gateOpen ? closeGate(reason: "menu") : openGate(reason: "menu")
    }

    @objc private func toggleDictation() {
        dictation != nil ? finishDictation(reason: "menu") : startDictation(source: "menu")
    }

    @objc private func copyLastDictation() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(lastDictation, forType: .string)
    }

    @objc private func togglePause() {
        paused.toggle()
        if paused {
            stopListening(reason: "paused")
            core.send(["type": "headset", "connected": false])
        } else if let headset {
            startListening()
            core.send(["type": "headset", "connected": true, "name": headset.name])
        }
        refreshMenu()
    }

    @objc private func showTasks() {
        taskWindow.show()
    }

    @objc private func openLogs() {
        NSWorkspace.shared.open(URL(fileURLWithPath: Config.ionHome))
    }

    @objc private func quit() {
        stopListening(reason: "quit")
        NSApp.terminate(nil)
    }
}
