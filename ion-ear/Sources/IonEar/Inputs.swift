import AppKit
import AVFAudio
import CoreMotion
import MediaPlayer
import os

/// Listens for the wake phrase with on-device speech
/// recognition (SpeechAnalyzer, biased toward "Ion"; see OnDeviceSpeech.swift).
final class WakeWordDetector {
    var onWake: (() -> Void)?

    private let engine: OnDeviceTranscriber
    private var session = 0
    private var finalWords: [HeardWord] = []
    private var volatileWords: [HeardWord] = []
    private var active = false
    private var announcedListening = false
    private var lastHeard = ""
    private var pauseTimer: Timer?

    static let contextualStrings = ["Ion", "hey Ion", "hi Ion", "okay Ion"]

    /// `onReady` runs once the speech model is ready (it downloads on first use), or failed to be.
    init(onReady: (() -> Void)? = nil) {
        engine = OnDeviceTranscriber(
            locale: Locale(identifier: Config.wakeLocale), contextualStrings: Self.contextualStrings)
        engine.onResult = { [weak self] words, isFinal, session in self?.result(words, isFinal: isFinal, session: session) }
        Task { [engine] in
            if await engine.prepare() {
                Log.info("wake: SpeechAnalyzer ready (\(Config.wakeLocale))")
                // Start now if listening was asked for while the model was still loading.
                if self.active { self.begin() }
            } else {
                Log.info("wake: on-device speech recognition is unavailable; use the stem, the talk shortcut or press mode")
            }
            onReady?()
        }
    }

    func start() {
        active = true
        begin()
    }

    func stop() {
        active = false
        end()
    }

    /// Called on the audio thread.
    nonisolated func append(_ buffer: AVAudioPCMBuffer) {
        engine.append(buffer)
    }

    private func begin() {
        guard active, engine.ready else { return }
        end()
        finalWords = []
        volatileWords = []
        session = engine.start()
        if !announcedListening {
            announcedListening = true
            Log.info("wake: listening for \"\(Config.wakePhrases.first ?? "")\" (SpeechAnalyzer, on device)")
        }
    }

    private func result(_ words: [HeardWord], isFinal: Bool, session: Int) {
        guard active, session == self.session else { return }
        if isFinal {
            finalWords += words
            volatileWords = []
            // Keep only the last stretch: matching looks at the start of an utterance and the last few words.
            if finalWords.count > 40 { finalWords.removeFirst(finalWords.count - 40) }
        } else {
            volatileWords = words
        }
        heard(finalWords + volatileWords)
    }

    /// Checks what has been heard so far for the wake phrase.
    private func heard(_ words: [HeardWord]) {
        let text = words.map(\.text).joined(separator: " ")
        pauseTimer?.invalidate()
        if matches(text) {
            Log.info("wake: heard \"\(text)\"")
            return fire()
        }
        // SpeechAnalyzer often hears "Hey Ion, what's…" as "Hey I am what's…". Accept that, but only at
        // the start of an utterance, so "…and then hey, I am…" mid-sentence doesn't wake Ion.
        if startsUtteranceWithHeyIon(words) {
            Log.info("wake: heard \"\(text)\" at the start of an utterance")
            return fire()
        }
        if endsAtPausePhrase(text) {
            // "Hey I" counts only if no more words arrive in the next moment.
            let current = session
            pauseTimer = Timer.onMain(after: 0.7) { [weak self] _ in
                guard let self, self.active, current == self.session else { return }
                Log.info("wake: heard \"\(text)\" then a pause")
                self.fire()
            }
        }
        // Only the last few words, and only when asked for: this is everything said near you.
        if Config.logWakeTranscripts {
            let tail = text.split(separator: " ").suffix(6).joined(separator: " ")
            if tail != lastHeard { lastHeard = tail; Log.info("wake: heard (no match) \"\(tail)\"") }
        }
    }

    private func fire() {
        end()
        onWake?()
    }

    private func end() {
        pauseTimer?.invalidate()
        engine.stop()
    }

    private func normalized(_ text: String) -> String {
        text.lowercased().replacingOccurrences(of: "[^a-z ]", with: " ", options: .regularExpression)
            .split(separator: " ").map { $0 == "ok" ? "okay" : String($0) }.joined(separator: " ")
    }

    private func matches(_ text: String) -> Bool {
        let words = " " + normalized(text) + " "
        return Config.wakePhrases.contains { words.contains(" " + $0 + " ") }
    }

    /// Gap in seconds between a word and the one before it, when both are timed.
    private func gapBefore(_ i: Int, in words: [HeardWord]) -> Double? {
        guard i > 0, words[i].start >= 0, words[i - 1].start >= 0, words.contains(where: { $0.start > 0 }) else { return nil }
        return words[i].start - (words[i - 1].start + words[i - 1].duration)
    }

    /// A greeting and a mishearing of "Ion" at the start of an utterance (first word heard, or after
    /// 0.8 s of quiet): "hey I am", "hi eye", "okay Ian"… Plain "hey I" followed by anything else
    /// ("hey, I think…") doesn't count; "hey I" alone is left to the pause rule.
    private func startsUtteranceWithHeyIon(_ words: [HeardWord]) -> Bool {
        let greetings: Set<String> = ["hey", "hi", "okay"]
        let names: Set<String> = ["eye", "ion", "ian", "eon", "aion"]
        let w = words.map { normalized($0.text) }
        for i in 0..<max(0, w.count - 1) where greetings.contains(w[i]) {
            let next = w[i + 1]
            guard names.contains(next) || (next == "i" && i + 2 < w.count && w[i + 2] == "am") else { continue }
            if i == 0 { return true }
            if let gap = gapBefore(i, in: words), gap >= 0.8 { return true }
        }
        return false
    }

    private func endsAtPausePhrase(_ text: String) -> Bool {
        let words = " " + normalized(text)
        return Config.wakePhrasesAtPause.contains { words.hasSuffix(" " + $0) }
    }
}

/// Decides which raw stem events count as a press. Kept free of MediaPlayer and AVFAudio so it
/// can be tested without AirPods.
nonisolated struct StemPressFilter {
    /// Where a raw event came from. `mute` / `unmute` are the AirPods mute gesture (the mic is in
    /// call mode); the others are media keys (the AirPods are in their music mode).
    enum Source: String, Sendable { case play, pause, playPause = "play/pause", mute, unmute }
    enum Verdict: Equatable { case press, connecting, duplicate }

    /// macOS sends "play" (or a mute change) a few seconds after a headset connects; that isn't a press.
    var connectGrace: TimeInterval = 6
    /// One press can arrive through more than one path.
    var duplicateWindow: TimeInterval = 0.5
    private var activatedAt = Date.distantPast
    private var lastPress = Date.distantPast

    mutating func activated(at now: Date = Date()) {
        activatedAt = now
        lastPress = .distantPast
    }

    mutating func judge(_ source: Source, at now: Date = Date()) -> Verdict {
        guard now.timeIntervalSince(activatedAt) > connectGrace else { return .connecting }
        guard now.timeIntervalSince(lastPress) > duplicateWindow else { return .duplicate }
        lastPress = now
        return .press
    }
}

/// AirPods stem presses. They reach the Mac in one of two ways, depending on the AirPods' mode:
/// - music mode (the mic is off, or recording in high quality): as play/pause media keys;
/// - call mode (the mic is open in the low-latency headset mode, 16 or 24 kHz): as the mute
///   gesture, delivered to `AVAudioApplication`'s input-mute handler.
/// Both are caught. Every raw event is logged with its path, so a press that goes missing
/// shows which path it should have come through.
final class StemControls {
    var onPress: (() -> Void)?
    private var targets: [(MPRemoteCommand, Any)] = []
    private var filter = StemPressFilter()
    private var muteHandlerOn = false
    /// Set while Ion itself unmutes: AVAudioApplication calls the handler again for that, and
    /// it isn't a press. Read from whatever thread the handler runs on.
    private let unmuting = OSAllocatedUnfairLock(initialState: false)

    func activate() {
        guard targets.isEmpty else { return }
        filter.activated()
        let center = MPRemoteCommandCenter.shared()
        let commands: [(MPRemoteCommand, StemPressFilter.Source)] = [
            (center.togglePlayPauseCommand, .playPause), (center.playCommand, .play), (center.pauseCommand, .pause),
        ]
        for (command, source) in commands {
            command.isEnabled = true
            let target = command.addTarget { @Sendable [weak self] _ in
                DispatchQueue.main.async { self?.event(source) }
                return .success
            }
            targets.append((command, target))
        }
        // Claim "now playing" so the press comes to us rather than to a music app.
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [MPMediaItemPropertyTitle: "Ion", MPMediaItemPropertyArtist: "listening"]
        MPNowPlayingInfoCenter.default().playbackState = .paused
        registerMuteHandler()
    }

    /// Call when the mic has (re)started. The mute gesture belongs to an open input, so the
    /// handler is registered again once there is one.
    func inputStarted() {
        guard !targets.isEmpty else { return }
        registerMuteHandler()
    }

    func deactivate() {
        for (command, target) in targets { command.removeTarget(target) }
        targets.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
        if muteHandlerOn {
            do { try AVAudioApplication.shared.setInputMuteStateChangeHandler(nil) } catch {
                Log.info("stem: could not remove the mute handler: \(error.localizedDescription)")
            }
            muteHandlerOn = false
        }
    }

    private func registerMuteHandler() {
        let unmuting = self.unmuting
        do {
            try AVAudioApplication.shared.setInputMuteStateChangeHandler { @Sendable [weak self] muted in
                // Ion's own unmute below calls back here, on the same thread; that isn't a press.
                if unmuting.withLock({ $0 }) { return true }
                DispatchQueue.main.async { self?.muteGesture(muted) }
                return true
            }
            if !muteHandlerOn { Log.info("stem: listening for presses (media keys and the mute gesture)") }
            muteHandlerOn = true
        } catch {
            muteHandlerOn = false
            Log.info("stem: could not register for the AirPods mute gesture (\(error.localizedDescription)); while the mic is open in call mode the stem won't work, use \(Config.hotkey) instead")
        }
    }

    private func muteGesture(_ muted: Bool) {
        // Ion never mutes: the press is the signal. Undo the mute so the mic keeps sending sound.
        if muted || AVAudioApplication.shared.isInputMuted {
            unmuting.withLock { $0 = true }
            defer { unmuting.withLock { $0 = false } }
            do { try AVAudioApplication.shared.setInputMuted(false) } catch {
                Log.info("stem: could not unmute the mic after a press: \(error.localizedDescription)")
            }
        }
        event(muted ? .mute : .unmute)
    }

    private func event(_ source: StemPressFilter.Source) {
        switch filter.judge(source) {
        case .connecting:
            Log.info("stem: ignored \(source.rawValue) right after connecting")
        case .duplicate:
            break
        case .press:
            Log.info("stem: \(source.rawValue)")
            onPress?()
        }
    }
}

/// Nod = yes, head shake = no, using the AirPods' motion sensors.
/// Only armed for a short time after a decision is asked, to avoid false positives.
final class HeadGestures {
    enum Gesture: String { case nod, shake }
    var onGesture: ((Gesture) -> Void)?

    private let manager = CMHeadphoneMotionManager()
    private var armedUntil = Date.distantPast
    private var samples: [(t: TimeInterval, pitch: Double, yaw: Double)] = []
    private let threshold = 1.8 // rad/s; 1.3 fired on ordinary head turns while walking

    func arm(seconds: TimeInterval) {
        armedUntil = Date().addingTimeInterval(seconds)
        guard manager.isDeviceMotionAvailable, !manager.isDeviceMotionActive else { return }
        manager.startDeviceMotionUpdates(to: .main) { [weak self] motion, _ in
            guard let self, let motion else { return }
            self.handle(motion)
        }
    }

    func disarm() {
        armedUntil = .distantPast
        if manager.isDeviceMotionActive { manager.stopDeviceMotionUpdates() }
        samples.removeAll()
    }

    private func handle(_ motion: CMDeviceMotion) {
        guard Date() < armedUntil else { return disarm() }
        let t = motion.timestamp
        samples.append((t, motion.rotationRate.x, motion.rotationRate.z))
        samples.removeAll { t - $0.t > 1.6 } // room for a back-and-forth shake
        let pitch = samples.map(\.pitch), yaw = samples.map(\.yaw)
        // A nod is down-up (two swings); a shake must go back and forth at least twice (three
        // swings), because one sideways turn is just looking around.
        if alternations(pitch) >= 2 && energy(pitch) > energy(yaw) * 2 {
            fire(.nod)
        } else if alternations(yaw) >= 3 && energy(yaw) > energy(pitch) * 2 {
            fire(.shake)
        }
    }

    /// How many times the movement crosses the threshold in alternating directions.
    private func alternations(_ v: [Double]) -> Int {
        var count = 0
        var last = 0
        for x in v {
            let dir = x > threshold ? 1 : x < -threshold ? -1 : 0
            if dir != 0 && dir != last {
                count += 1
                last = dir
            }
        }
        return count
    }
    private func energy(_ v: [Double]) -> Double { v.reduce(0) { $0 + $1 * $1 } }

    private func fire(_ gesture: Gesture) {
        Log.info("gesture: \(gesture.rawValue)")
        disarm()
        onGesture?(gesture)
    }
}

/// Short sounds instead of speech for low-stakes signals.
enum Earcon: String {
    case open = "Tink", close = "Pop", done = "Glass", attention = "Ping", error = "Basso", headset = "Purr"
    /// Soft tick while a slow tool (like lookup) runs, so the silence doesn't feel like a dropout.
    case working = "Morse"

    func play() { NSSound(named: NSSound.Name(rawValue))?.play() }
}

/// Writes 24 kHz mono PCM16 to a WAV file. Used only when recordAudio is on.
final class WavWriter {
    let path: String
    private let handle: FileHandle
    private var bytes: UInt32 = 0

    init?(path: String) {
        self.path = path
        FileManager.default.createFile(atPath: path, contents: WavWriter.header(dataBytes: 0))
        guard let handle = FileHandle(forWritingAtPath: path) else { return nil }
        self.handle = handle
        _ = try? handle.seekToEnd()
    }

    func write(_ pcm: Data) {
        guard (try? handle.write(contentsOf: pcm)) != nil else { return }
        bytes += UInt32(pcm.count)
    }

    func close() {
        try? handle.seek(toOffset: 0)
        try? handle.write(contentsOf: WavWriter.header(dataBytes: bytes))
        try? handle.close()
    }

    private static func header(dataBytes: UInt32) -> Data {
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        let rate = UInt32(realtimeSampleRate)
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + dataBytes); d.append(contentsOf: Array("WAVE".utf8))
        d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(dataBytes)
        return d
    }
}
