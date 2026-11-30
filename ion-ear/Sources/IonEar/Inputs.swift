import AppKit
import AVFAudio
import CoreMotion
import MediaPlayer

/// Listens for the wake phrase, and for "Dictate" said first after a pause, with on-device speech
/// recognition (SpeechAnalyzer, biased toward "Ion"; see OnDeviceSpeech.swift).
final class WakeWordDetector {
    var onWake: (() -> Void)?
    /// "Dictate" said as the first word after a pause (see Config.dictateWords).
    var onDictate: (() -> Void)?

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
            purpose: .wake, locale: Locale(identifier: Config.wakeLocale),
            contextualStrings: Self.contextualStrings + Config.dictateWords)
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

    /// Checks what has been heard so far for the wake phrase or "dictate".
    private func heard(_ words: [HeardWord]) {
        let text = words.map(\.text).joined(separator: " ")
        pauseTimer?.invalidate()
        if startsUtteranceWithDictate(words) {
            Log.info("wake: heard \"\(text)\", starting dictation")
            end()
            onDictate?()
            return
        }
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

    /// "Dictate …" at the start of an utterance (first word heard, or after 0.8 s of quiet).
    /// Mid-sentence ("we shouldn't let them dictate the terms") it doesn't count.
    private func startsUtteranceWithDictate(_ words: [HeardWord]) -> Bool {
        guard onDictate != nil, !Config.dictateWords.isEmpty else { return false }
        for (i, word) in words.enumerated() where Config.dictateWords.contains(normalized(word.text)) {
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

/// AirPods stem presses. When the mic is idle a press arrives as play/pause;
/// while the mic is open macOS treats it as mute, which we also catch.
final class StemControls {
    var onPress: (() -> Void)?
    private var targets: [(MPRemoteCommand, Any)] = []
    private var lastPress = Date.distantPast
    private var activatedAt = Date.distantPast

    func activate() {
        guard targets.isEmpty else { return }
        activatedAt = Date()
        let center = MPRemoteCommandCenter.shared()
        for command in [center.togglePlayPauseCommand, center.playCommand, center.pauseCommand] {
            command.isEnabled = true
            let target = command.addTarget { @Sendable [weak self] _ in
                DispatchQueue.main.async { self?.press() }
                return .success
            }
            targets.append((command, target))
        }
        // Claim "now playing" so the press comes to us rather than to a music app.
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [MPMediaItemPropertyTitle: "Ion", MPMediaItemPropertyArtist: "listening"]
        MPNowPlayingInfoCenter.default().playbackState = .paused

        try? AVAudioApplication.shared.setInputMuteStateChangeHandler { @Sendable [weak self] muted in
            DispatchQueue.main.async {
                if muted { try? AVAudioApplication.shared.setInputMuted(false) }
                self?.press()
            }
            return true
        }
    }

    func deactivate() {
        for (command, target) in targets { command.removeTarget(target) }
        targets.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
        try? AVAudioApplication.shared.setInputMuteStateChangeHandler(nil)
    }

    private func press() {
        // macOS sends "play" a few seconds after a headset connects; that isn't a press.
        guard Date().timeIntervalSince(activatedAt) > 6 else {
            Log.info("stem: ignored event right after connecting")
            return
        }
        // A single press can arrive through both paths.
        guard Date().timeIntervalSince(lastPress) > 0.5 else { return }
        lastPress = Date()
        onPress?()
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
    /// Dictation: go ahead and talk / got it, typing it in.
    case dictateStart = "Bottle", dictateEnd = "Frog"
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
