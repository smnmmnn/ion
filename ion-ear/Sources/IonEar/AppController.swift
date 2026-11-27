import AppKit
import AVFoundation
import Speech

/// Wires the pieces together:
/// headset in → listen (wake phrase or stem press) → open a conversation window →
/// stream audio to the realtime model → forward its tool calls to ion-core →
/// play its voice → close the window after a quiet spell.
final class AppController: NSObject, NSApplicationDelegate {
    private let headsetMonitor = HeadsetMonitor()
    private let mic = MicCapture()
    private let player = SpeechPlayer()
    private let realtime = RealtimeClient()
    private let core = CoreLink()
    private let wake = WakeWordDetector()
    private let stem = StemControls()
    private let gestures = HeadGestures()

    private var statusItem: NSStatusItem!
    private var headset: Headset?
    private var paused = false

    // Conversation window
    private var gateOpen = false
    private var preRoll = PreRoll(seconds: 2.5)
    private var closeTimer: Timer?
    private var userSpeaking = false
    private var currentItemId = ""
    private var fetchingSession = false

    // Tool calls in flight for the current response
    private var pendingCalls = Set<String>()
    private var finishedCalls: [(callId: String, output: String)] = []
    private var lastVoiceState = ""

    // MARK: Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        requestPermissions()
        wireCallbacks()
        core.connect()
        headsetMonitor.onChange = { [weak self] in self?.headsetChanged($0) }
        headsetMonitor.start()
        refreshMenu()
        Log.info("ion-ear started (mode: \(Config.listenMode.rawValue), core: \(Config.coreURL.absoluteString))")
    }

    private func requestPermissions() {
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            Log.info("permission: microphone \(granted ? "granted" : "denied")")
        }
        if Config.listenMode == .wake {
            SFSpeechRecognizer.requestAuthorization { status in
                Log.info("permission: speech recognition \(status.rawValue == 3 ? "granted" : "status \(status.rawValue)")")
            }
        }
    }

    private func wireCallbacks() {
        mic.onPCM = { [weak self] pcm in
            DispatchQueue.main.async { self?.micAudio(pcm) }
        }
        mic.onBuffer = { [weak self] buffer in
            // Feed the wake recognizer only while the window is closed. Reading gateOpen
            // from the audio thread is a benign race; worst case one buffer goes to both.
            if self?.gateOpen == false { self?.wake.append(buffer) }
        }
        wake.onWake = { [weak self] in self?.openGate(reason: .wake) }
        stem.onPress = { [weak self] in self?.stemPressed() }
        gestures.onGesture = { [weak self] gesture in
            Earcon.attention.play()
            self?.core.send(["type": "gesture", "gesture": gesture.rawValue])
        }
        player.onIdle = { [weak self] in
            self?.reportVoiceState()
            self?.scheduleClose()
        }

        realtime.onAudio = { [weak self] pcm, itemId in
            guard let self else { return }
            if itemId != self.currentItemId {
                self.currentItemId = itemId
                self.player.beginItem()
            }
            self.player.enqueue(pcm)
            self.closeTimer?.invalidate()
            self.reportVoiceState()
        }
        realtime.onSpeechStarted = { [weak self] in
            guard let self else { return }
            self.userSpeaking = true
            if self.player.isPlaying {
                // Barge-in: the server cancels its response; we stop the audio we already have.
                if !self.currentItemId.isEmpty {
                    self.realtime.truncate(itemId: self.currentItemId, audioEndMs: self.player.playedMsOfItem())
                }
                self.player.flush()
            }
            self.closeTimer?.invalidate()
            self.reportVoiceState()
        }
        realtime.onSpeechStopped = { [weak self] in
            self?.userSpeaking = false
            self?.reportVoiceState()
        }
        realtime.onResponseDone = { [weak self] calls in
            guard let self else { return }
            for call in calls {
                self.pendingCalls.insert(call.callId)
                self.core.send(["type": "tool_call", "callId": call.callId, "name": call.name, "arguments": call.arguments])
            }
            if calls.isEmpty { self.scheduleClose() }
            self.reportVoiceState()
        }
        realtime.onTranscript = { [weak self] role, text in
            self?.core.send(["type": "transcript", "role": role, "text": text])
        }
        realtime.onClosed = { [weak self] in
            self?.pendingCalls.removeAll()
            self?.finishedCalls.removeAll()
        }

        core.onConnectionChange = { [weak self] connected in
            guard let self else { return }
            if connected {
                self.core.send(["type": "hello", "version": "0.1.0", "listenMode": Config.listenMode.rawValue])
                self.core.send(["type": "headset", "connected": self.headset != nil && !self.paused, "name": self.headset?.name ?? ""])
                self.lastVoiceState = ""
                self.reportVoiceState()
            }
            self.refreshMenu()
        }
        core.onMessage = { [weak self] in self?.coreMessage($0) }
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
            stopListening()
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

    private func stopListening() {
        closeGate(silent: true)
        wake.stop()
        mic.stop()
        stem.deactivate()
        gestures.disarm()
        player.flush()
        realtime.close()
    }

    // MARK: Conversation window

    private enum OpenReason { case wake, press, announce, menu }

    private func openGate(reason: OpenReason) {
        guard !paused, headset != nil || reason == .menu else { return }
        if !gateOpen {
            gateOpen = true
            wake.stop()
            if !mic.running { mic.start() }
            ensureRealtime()
            if reason == .wake {
                // Send the words spoken right after the wake phrase.
                realtime.appendAudio(preRoll.drain())
            } else {
                _ = preRoll.drain()
            }
            if reason != .announce { Earcon.open.play() }
            Log.info("window: open (\(reason))")
        }
        scheduleClose()
        reportVoiceState()
        refreshMenu()
    }

    private func closeGate(silent: Bool = false) {
        closeTimer?.invalidate()
        guard gateOpen else { return }
        gateOpen = false
        userSpeaking = false
        realtime.clearInputBuffer()
        if Config.listenMode == .press {
            mic.stop()
        } else if headset != nil && !paused {
            wake.start()
        }
        if !silent { Earcon.close.play() }
        Log.info("window: closed")
        reportVoiceState()
        refreshMenu()
    }

    /// Close after a quiet spell, but never mid-sentence, mid-playback or while tools run.
    private func scheduleClose() {
        closeTimer?.invalidate()
        guard gateOpen else { return }
        closeTimer = Timer.scheduledTimer(withTimeInterval: Config.windowSeconds, repeats: false) { [weak self] _ in
            guard let self else { return }
            if self.userSpeaking || self.player.isPlaying || !self.pendingCalls.isEmpty {
                self.scheduleClose()
            } else {
                self.closeGate()
            }
        }
    }

    private func micAudio(_ pcm: Data) {
        if gateOpen {
            realtime.appendAudio(pcm)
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
                self.realtime.connect(url: s.url, token: s.token, sessionUpdate: s.sessionUpdate)
            case .failure(let error):
                Log.info("realtime: could not get a session: \(error.localizedDescription)")
                Earcon.error.play()
                self.closeGate(silent: true)
            }
        }
    }

    private func stemPressed() {
        Log.info("stem: press")
        if player.isPlaying {
            // Press while Ion talks = stop talking.
            realtime.cancelResponse()
            player.flush()
            reportVoiceState()
            scheduleClose()
        } else if gateOpen {
            closeGate()
        } else {
            openGate(reason: .press)
        }
    }

    // MARK: ion-core

    private func coreMessage(_ msg: [String: Any]) {
        switch msg["type"] as? String {
        case "tool_result":
            guard let callId = msg["callId"] as? String, pendingCalls.contains(callId) else { return }
            pendingCalls.remove(callId)
            finishedCalls.append((callId, msg["output"] as? String ?? "{}"))
            if pendingCalls.isEmpty {
                realtime.sendToolOutputs(finishedCalls)
                finishedCalls.removeAll()
            }
        case "announce":
            guard let text = msg["text"] as? String else { return }
            Log.info("announce: \(text)")
            Earcon.attention.play()
            openGate(reason: .announce)
            realtime.inject(text)
            if msg["decisionId"] is String { gestures.arm(seconds: 30) }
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
        let state: String
        if userSpeaking { state = "user_speaking" }
        else if player.isPlaying || !pendingCalls.isEmpty { state = "agent_speaking" }
        else if gateOpen { state = "listening" }
        else { state = "idle" }
        guard state != lastVoiceState else { return }
        lastVoiceState = state
        core.send(["type": "voice_state", "state": state])
    }

    // MARK: Menu bar

    private func refreshMenu() {
        let symbol = paused ? "pause.circle" : gateOpen ? "waveform.circle.fill" : headset != nil ? "waveform" : "waveform.slash"
        statusItem.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Ion")

        let menu = NSMenu()
        menu.addItem(withTitle: "Headset: \(headset?.name ?? "not connected")", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Core: \(core.connected ? "connected" : "not running")", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Listening: \(Config.listenMode == .wake ? "wake phrase" : "stem press")", action: nil, keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(item(gateOpen ? "End conversation" : "Talk now", #selector(toggleTalk)))
        menu.addItem(item(paused ? "Resume Ion" : "Pause Ion", #selector(togglePause)))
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
        gateOpen ? closeGate() : openGate(reason: .menu)
    }

    @objc private func togglePause() {
        paused.toggle()
        if paused {
            stopListening()
            core.send(["type": "headset", "connected": false])
        } else if let headset {
            startListening()
            core.send(["type": "headset", "connected": true, "name": headset.name])
        }
        refreshMenu()
    }

    @objc private func openLogs() {
        NSWorkspace.shared.open(URL(fileURLWithPath: Config.ionHome))
    }

    @objc private func quit() {
        stopListening()
        NSApp.terminate(nil)
    }
}
