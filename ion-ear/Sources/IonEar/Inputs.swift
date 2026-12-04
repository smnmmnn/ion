import AppKit
import AVFAudio
import CoreMotion
import MediaPlayer
import os

final class WakeWordDetector {
    var onWake: (() -> Void)?

    private let engine: OnDeviceTranscriber
    private var session = 0
    private var finalWords: [HeardWord] = []
    private var volatileWords: [HeardWord] = []
    private var active = false
    private var announcedListening = false
    private var pauseTimer: Timer?
    private let phrases = WakePhrases()
    private var transcriptLog = WakeTranscriptLog()

    static let contextualStrings = ["Ion", "hey Ion", "hi Ion", "okay Ion"]

    init(onReady: (() -> Void)? = nil) {
        engine = OnDeviceTranscriber(
            locale: Locale(identifier: Config.wakeLocale), contextualStrings: Self.contextualStrings)
        engine.onResult = { [weak self] words, isFinal, session in self?.result(words, isFinal: isFinal, session: session) }
        Task { [engine] in
            if await engine.prepare() {
                Log.info("wake: SpeechAnalyzer ready (\(Config.wakeLocale))")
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

    func heardEverything() async {
        await engine.finishInput()
        if let pauseTimer, pauseTimer.isValid {
            try? await Task.sleep(for: .seconds(max(0, pauseTimer.fireDate.timeIntervalSinceNow) + 0.05))
        }
    }

    func stopped() async {
        await engine.stopped()
    }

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
            if finalWords.count > 40 { finalWords.removeFirst(finalWords.count - 40) }
        } else {
            volatileWords = words
        }
        heard(finalWords + volatileWords)
    }

    private func heard(_ words: [HeardWord]) {
        let text = words.map(\.text).joined(separator: " ")
        pauseTimer?.invalidate()
        switch phrases.judge(words) {
        case .phrase:
            Log.info("wake: heard \"\(text)\"")
            return fire()
        case .startOfUtterance:
            Log.info("wake: heard \"\(text)\" at the start of an utterance")
            return fire()
        case .ifQuietFor(let seconds):
            let current = session
            pauseTimer = Timer.onMain(after: seconds) { [weak self] _ in
                guard let self, self.active, current == self.session else { return }
                Log.info("wake: heard \"\(text)\" then a pause")
                self.fire()
            }
        case .none:
            break
        }
        if let tail = transcriptLog.line(for: text) { Log.info("wake: heard (no match) \"\(tail)\"") }
    }

    private func fire() {
        end()
        onWake?()
    }

    private func end() {
        pauseTimer?.invalidate()
        engine.stop()
    }
}

nonisolated struct WakePhrases {
    enum Verdict: Equatable { case phrase, startOfUtterance, ifQuietFor(TimeInterval), none }

    static let standard = ["hey ion", "hi ion", "okay ion", "hey ian", "hey eon", "hey aeon", "hey iron", "hey ayan", "hey i on", "hey eye on", "hey ions", "hey eyon", "hey aion", "hey ein", "hey ayn", "hey ione", "hey i an", "hey eye in", "hi eon", "okay eon"]
    static let standardAtPause = ["hey i", "hi i", "hey eye"]

    var phrases = Config.wakePhrases
    var atPause = Config.wakePhrasesAtPause
    var quietBeforeGreeting = 0.8
    var quietAfterPausePhrase: TimeInterval = 0.7

    func judge(_ words: [HeardWord]) -> Verdict {
        let text = words.map(\.text).joined(separator: " ")
        if matches(text) { return .phrase }
        if startsUtteranceWithHeyIon(words) { return .startOfUtterance }
        if endsAtPausePhrase(text) { return .ifQuietFor(quietAfterPausePhrase) }
        return .none
    }

    private func normalized(_ text: String) -> String {
        text.lowercased().replacingOccurrences(of: "[^a-z ]", with: " ", options: .regularExpression)
            .split(separator: " ").map { $0 == "ok" ? "okay" : String($0) }.joined(separator: " ")
    }

    private func matches(_ text: String) -> Bool {
        let words = " " + normalized(text) + " "
        return phrases.contains { words.contains(" " + $0 + " ") }
    }

    private func gapBefore(_ i: Int, in words: [HeardWord]) -> Double? {
        guard i > 0, words[i].start >= 0, words[i - 1].start >= 0, words.contains(where: { $0.start > 0 }) else { return nil }
        return words[i].start - (words[i - 1].start + words[i - 1].duration)
    }

    private func startsUtteranceWithHeyIon(_ words: [HeardWord]) -> Bool {
        let greetings: Set<String> = ["hey", "hi", "okay"]
        let names: Set<String> = ["eye", "ion", "ian", "eon", "aion"]
        let w = words.map { normalized($0.text) }
        for i in 0..<max(0, w.count - 1) where greetings.contains(w[i]) {
            let next = w[i + 1]
            guard names.contains(next) || (next == "i" && i + 2 < w.count && w[i + 2] == "am") else { continue }
            if i == 0 { return true }
            if let gap = gapBefore(i, in: words), gap >= quietBeforeGreeting { return true }
        }
        return false
    }

    private func endsAtPausePhrase(_ text: String) -> Bool {
        let words = " " + normalized(text)
        return atPause.contains { words.hasSuffix(" " + $0) }
    }
}

nonisolated struct WakeTranscriptLog {
    var enabled: Bool
    var lastWords = 6
    private var last = ""

    init(enabled: Bool = Config.logWakeTranscripts) {
        self.enabled = enabled
    }

    mutating func line(for text: String) -> String? {
        guard enabled else { return nil }
        let tail = text.split(separator: " ").suffix(lastWords).joined(separator: " ")
        guard tail != last else { return nil }
        last = tail
        return tail
    }
}

nonisolated struct StemPressFilter {
    enum Source: String, Sendable { case play, pause, playPause = "play/pause", mute, unmute }
    enum Verdict: Equatable { case press, connecting, duplicate }

    var connectGrace: TimeInterval = 10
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

nonisolated struct SilentPressWindows {
    var limit = 2
    var within: TimeInterval = 60
    private(set) var mediaKeysOff = false
    private var silent: [Date] = []

    mutating func closed(openedByPress: Bool, userSpoke: Bool, at now: Date = Date()) -> Bool {
        guard openedByPress, !userSpoke else {
            silent.removeAll()
            return false
        }
        silent = silent.filter { now.timeIntervalSince($0) < within } + [now]
        guard silent.count >= limit, !mediaKeysOff else { return false }
        mediaKeysOff = true
        return true
    }

    mutating func reset() {
        silent.removeAll()
        mediaKeysOff = false
    }
}

final class StemControls {
    var onPress: (() -> Void)?
    var ignoreMediaKeys = false
    private var targets: [(MPRemoteCommand, Any)] = []
    private var filter = StemPressFilter()
    private var muteHandlerOn = false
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
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [MPMediaItemPropertyTitle: "Ion", MPMediaItemPropertyArtist: "listening"]
        MPNowPlayingInfoCenter.default().playbackState = .paused
        registerMuteHandler()
    }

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
        if ignoreMediaKeys && [.play, .pause, .playPause].contains(source) {
            Log.info("stem: ignored \(source.rawValue) (media presses are off until the AirPods reconnect)")
            return
        }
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

nonisolated struct HeadSwings {
    enum Gesture: String, Sendable { case nod, shake }

    var threshold = 1.8
    var window: TimeInterval = 1.6
    private var samples: [(t: TimeInterval, pitch: Double, yaw: Double)] = []

    mutating func rotation(at t: TimeInterval, pitchRate: Double, yawRate: Double) -> Gesture? {
        samples.append((t, pitchRate, yawRate))
        samples.removeAll { t - $0.t > window }
        let pitch = samples.map(\.pitch), yaw = samples.map(\.yaw)
        if alternations(pitch) >= 2 && energy(pitch) > energy(yaw) * 2 { return .nod }
        if alternations(yaw) >= 3 && energy(yaw) > energy(pitch) * 2 { return .shake }
        return nil
    }

    mutating func reset() {
        samples.removeAll()
    }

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
}

nonisolated struct DecisionGestures {
    var listenFor: TimeInterval = 25
    var holdFor: TimeInterval = 1.5
    private var armAfterSpeech = false
    private var held: HeadSwings.Gesture?

    mutating func announced(decision: Bool) {
        if decision { armAfterSpeech = true }
    }

    mutating func playbackEnded() -> TimeInterval? {
        guard armAfterSpeech else { return nil }
        armAfterSpeech = false
        return listenFor
    }

    mutating func detected(_ gesture: HeadSwings.Gesture) {
        held = gesture
    }

    mutating func holdEnded() -> HeadSwings.Gesture? {
        defer { held = nil }
        return held
    }

    mutating func userStartedSpeaking() -> HeadSwings.Gesture? {
        defer { held = nil }
        return held
    }
}

final class HeadGestures {
    typealias Gesture = HeadSwings.Gesture
    var onGesture: ((Gesture) -> Void)?

    private let manager = CMHeadphoneMotionManager()
    private var armedUntil = Date.distantPast
    private var swings = HeadSwings()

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
        swings.reset()
    }

    private func handle(_ motion: CMDeviceMotion) {
        guard Date() < armedUntil else { return disarm() }
        if let gesture = swings.rotation(at: motion.timestamp, pitchRate: motion.rotationRate.x, yawRate: motion.rotationRate.z) {
            fire(gesture)
        }
    }

    private func fire(_ gesture: Gesture) {
        Log.info("gesture: \(gesture.rawValue)")
        disarm()
        onGesture?(gesture)
    }
}

enum Earcon: String {
    case open = "Tink", close = "Pop", done = "Glass", attention = "Ping", error = "Basso"
    case working = "Morse"

    func play() { NSSound(named: NSSound.Name(rawValue))?.play() }
}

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
