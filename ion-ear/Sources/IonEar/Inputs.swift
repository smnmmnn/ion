import AppKit
import AVFAudio
import CoreMotion
import MediaPlayer
import Speech

/// Listens for the wake phrase on this Mac (on-device speech recognition, nothing is sent anywhere).
/// On macOS 26 and later it uses SpeechAnalyzer, biased toward "Ion" (see WakeAnalyzer.swift); until
/// that is ready, or with `"wakeEngine": "legacy"`, it uses the older SFSpeechRecognizer.
final class WakeWordDetector {
    enum Engine: String { case auto, analyzer, legacy }

    var onWake: (() -> Void)?
    /// "Dictate" said as the first word after a pause (see Config.dictateWords).
    var onDictate: (() -> Void)?

    private let engineChoice: Engine
    /// AnalyzerWakeEngine on macOS 26+, once its model is ready.
    private var analyzerBox: AnyObject?
    private var analyzerSession = 0
    private var finalWords: [HeardWord] = []
    private var volatileWords: [HeardWord] = []
    private var usingAnalyzer = false

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: Config.wakeLocale))
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var active = false
    private var restartTimer: Timer?
    private var lastBegin = Date.distantPast
    private var lastError = ""
    private var announcedListening = false
    private var lastHeard = ""
    private var generation = 0
    private var buffersFed = 0
    private var results = 0
    private var statsTimer: Timer?
    private var pauseTimer: Timer?
    private let lock = NSLock()

    static let contextualStrings = ["Ion", "hey Ion", "hi Ion", "okay Ion"]

    init(engine: Engine = Engine(rawValue: Config.wakeEngine) ?? .auto, onReady: (() -> Void)? = nil) {
        engineChoice = engine
        guard engine != .legacy else { onReady?(); return }
        guard #available(macOS 26.0, *) else {
            if engine == .analyzer { Log.info("wake: SpeechAnalyzer needs macOS 26; using SFSpeechRecognizer") }
            onReady?()
            return
        }
        let analyzer = AnalyzerWakeEngine(
            locale: Locale(identifier: Config.wakeLocale),
            contextualStrings: Self.contextualStrings + Config.dictateWords)
        analyzer.onResult = { [weak self] words, isFinal, session in self?.analyzerResult(words, isFinal: isFinal, session: session) }
        Task { @MainActor [weak self] in
            let ok = await analyzer.prepare()
            guard let self else { return }
            if ok {
                self.analyzerBox = analyzer
                Log.info("wake: SpeechAnalyzer ready (\(Config.wakeLocale))")
                // Switch over if we were already listening with the old recognizer.
                if self.active && !self.usingAnalyzer {
                    self.announcedListening = false
                    self.lastBegin = .distantPast
                    self.begin()
                }
            }
            onReady?()
        }
    }

    @available(macOS 26.0, *)
    private var analyzer: AnalyzerWakeEngine? { analyzerBox as? AnalyzerWakeEngine }

    func start() {
        active = true
        announcedListening = false
        begin()
        if Config.logWakeTranscripts && statsTimer == nil {
            statsTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
                guard let self, self.active else { return }
                self.lock.lock()
                let fed = self.buffersFed
                self.buffersFed = 0
                self.lock.unlock()
                Log.info("wake: last 30 s: \(fed) audio buffers in, \(self.results) results out")
                self.results = 0
            }
        }
    }

    func stop() {
        active = false
        end()
        statsTimer?.invalidate()
        statsTimer = nil
    }

    /// Thread-safe; called from the audio thread.
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        let request = self.request
        let toAnalyzer = usingAnalyzer
        if request != nil || toAnalyzer { buffersFed += 1 }
        lock.unlock()
        if toAnalyzer {
            if #available(macOS 26.0, *) { analyzer?.append(buffer) }
        } else {
            request?.append(buffer)
        }
    }

    private func begin() {
        guard active else { return end() }
        if #available(macOS 26.0, *), let analyzer, analyzer.ready {
            end()
            generation += 1
            finalWords = []
            volatileWords = []
            analyzerSession = analyzer.start()
            lock.lock()
            usingAnalyzer = true
            lock.unlock()
            if !announcedListening {
                announcedListening = true
                Log.info("wake: listening for \"\(Config.wakePhrases.first ?? "")\" (SpeechAnalyzer, on device)")
            }
            return
        }
        beginLegacy()
    }

    private func analyzerResult(_ words: [HeardWord], isFinal: Bool, session: Int) {
        guard active, usingAnalyzer, session == analyzerSession else { return }
        results += 1
        if isFinal {
            finalWords += words
            volatileWords = []
            // Keep only the last stretch: matching looks at the start of an utterance and the last few words.
            if finalWords.count > 40 { finalWords.removeFirst(finalWords.count - 40) }
        } else {
            volatileWords = words
        }
        heard(finalWords + volatileWords, gen: generation)
    }

    private func beginLegacy() {
        guard let recognizer, recognizer.isAvailable else {
            Log.info("wake: speech recognizer unavailable for \(Config.wakeLocale)")
            return
        }
        // Back off if the recognizer keeps failing straight away.
        if Date().timeIntervalSince(lastBegin) < 1 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.begin() }
            return
        }
        end()
        lastBegin = Date()
        generation += 1
        let gen = generation
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        if !announcedListening {
            announcedListening = true
            Log.info("wake: listening for \"\(Config.wakePhrases.first ?? "")\" (SFSpeechRecognizer, on-device: \(recognizer.supportsOnDeviceRecognition), authorization: \(SFSpeechRecognizer.authorizationStatus().rawValue))")
        }
        request.contextualStrings = Self.contextualStrings + Config.dictateWords
        request.addsPunctuation = false
        lock.lock()
        self.request = request
        lock.unlock()
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                // Ignore late callbacks from a run we already cancelled; they used to trigger restarts.
                guard let self, self.active, gen == self.generation else { return }
                if result != nil { self.results += 1 }
                if let transcription = result?.bestTranscription {
                    let words = transcription.segments.map { HeardWord(text: $0.substring, start: $0.timestamp, duration: $0.duration) }
                    if self.heard(words, gen: gen) { return }
                }
                if let error {
                    let description = "\((error as NSError).domain) \((error as NSError).code): \(error.localizedDescription)"
                    if description != self.lastError {
                        self.lastError = description
                        Log.info("wake: recognizer error \(description)")
                    }
                }
                if error != nil || result?.isFinal == true { self.begin() }
            }
        }
        // Recognition tasks degrade on very long input; start fresh regularly.
        restartTimer = Timer.scheduledTimer(withTimeInterval: 40, repeats: false) { [weak self] _ in self?.begin() }
    }

    /// Checks what has been heard so far for the wake phrase or "dictate". Returns true when it fired.
    @discardableResult
    private func heard(_ words: [HeardWord], gen: Int) -> Bool {
        let text = words.map(\.text).joined(separator: " ")
        pauseTimer?.invalidate()
        if startsUtteranceWithDictate(words) {
            Log.info("wake: heard \"\(text)\", starting dictation")
            end()
            onDictate?()
            return true
        }
        if matches(text) {
            Log.info("wake: heard \"\(text)\"")
            fire()
            return true
        }
        // The old recognizer hears "Hey Ion, what's…" as "Hey I what's…", so it also accepts "Hey I" at the
        // start of an utterance. SpeechAnalyzer hears "Ion", and the rule would wake on "Hey, I think…".
        if !usingAnalyzer && startsUtteranceWithHeyI(words) {
            Log.info("wake: heard \"\(text)\" at the start of an utterance")
            fire()
            return true
        }
        if endsAtPausePhrase(text) {
            // "Hey I" counts only if no more words arrive in the next moment.
            pauseTimer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: false) { [weak self] _ in
                guard let self, self.active, gen == self.generation else { return }
                Log.info("wake: heard \"\(text)\" then a pause")
                self.fire()
            }
        }
        // Only the last few words, and only when asked for: this is everything said near you.
        if Config.logWakeTranscripts {
            let tail = text.split(separator: " ").suffix(6).joined(separator: " ")
            if tail != lastHeard { lastHeard = tail; Log.info("wake: heard (no match) \"\(tail)\"") }
        }
        return false
    }

    private func fire() {
        pauseTimer?.invalidate()
        end()
        onWake?()
    }

    private func end() {
        pauseTimer?.invalidate()
        restartTimer?.invalidate()
        restartTimer = nil
        task?.cancel()
        task = nil
        lock.lock()
        request?.endAudio()
        request = nil
        let wasAnalyzer = usingAnalyzer
        usingAnalyzer = false
        lock.unlock()
        if wasAnalyzer, #available(macOS 26.0, *) { analyzer?.stop() }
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

    /// "Hey I …" right after a moment of quiet: how the recognizer hears "Hey Ion, what's…" said in one breath.
    /// Mid-conversation "hey, I think…" doesn't count because it isn't preceded by silence.
    private func startsUtteranceWithHeyI(_ words: [HeardWord]) -> Bool {
        guard words.count >= 3 else { return false } // "Hey I" alone is left to the pause rule
        let greetings: Set<String> = ["hey", "hi", "okay"]
        let names: Set<String> = ["i", "eye", "ion", "ian", "eon", "aion"]
        for i in 0..<(words.count - 1) {
            guard greetings.contains(normalized(words[i].text)), names.contains(normalized(words[i + 1].text)) else { continue }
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
            let target = command.addTarget { [weak self] _ in
                DispatchQueue.main.async { self?.press() }
                return .success
            }
            targets.append((command, target))
        }
        // Claim "now playing" so the press comes to us rather than to a music app.
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [MPMediaItemPropertyTitle: "Ion", MPMediaItemPropertyArtist: "listening"]
        MPNowPlayingInfoCenter.default().playbackState = .paused

        try? AVAudioApplication.shared.setInputMuteStateChangeHandler { [weak self] muted in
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
        handle.seekToEndOfFile()
    }

    func write(_ pcm: Data) {
        handle.write(pcm)
        bytes += UInt32(pcm.count)
    }

    func close() {
        handle.seek(toFileOffset: 0)
        handle.write(WavWriter.header(dataBytes: bytes))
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
