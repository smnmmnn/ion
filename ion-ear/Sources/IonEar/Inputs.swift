import AppKit
import AVFAudio
import CoreMotion
import MediaPlayer
import Speech

/// Listens for the wake phrase on this Mac (on-device speech recognition, nothing is sent anywhere).
final class WakeWordDetector {
    var onWake: (() -> Void)?

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: Config.wakeLocale))
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var active = false
    private var restartTimer: Timer?
    private var lastBegin = Date.distantPast
    private let lock = NSLock()

    func start() {
        active = true
        begin()
    }

    func stop() {
        active = false
        end()
    }

    /// Thread-safe; called from the audio thread.
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        let request = self.request
        lock.unlock()
        request?.append(buffer)
    }

    private func begin() {
        end()
        guard active else { return }
        guard let recognizer, recognizer.isAvailable else {
            Log.info("wake: speech recognizer unavailable for \(Config.wakeLocale)")
            return
        }
        // Back off if the recognizer keeps failing straight away.
        if Date().timeIntervalSince(lastBegin) < 1 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.begin() }
            return
        }
        lastBegin = Date()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        request.contextualStrings = ["Ion", "hey Ion"]
        request.addsPunctuation = false
        lock.lock()
        self.request = request
        lock.unlock()
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self, self.active else { return }
                if let text = result?.bestTranscription.formattedString, self.matches(text) {
                    Log.info("wake: heard \"\(text)\"")
                    self.end()
                    self.onWake?()
                    return
                }
                if error != nil || result?.isFinal == true { self.begin() }
            }
        }
        // Recognition tasks degrade on very long input; start fresh regularly.
        restartTimer = Timer.scheduledTimer(withTimeInterval: 40, repeats: false) { [weak self] _ in self?.begin() }
    }

    private func end() {
        restartTimer?.invalidate()
        restartTimer = nil
        task?.cancel()
        task = nil
        lock.lock()
        request?.endAudio()
        request = nil
        lock.unlock()
    }

    private func matches(_ text: String) -> Bool {
        let words = text.lowercased().replacingOccurrences(of: "[^a-z ]", with: " ", options: .regularExpression)
            .split(separator: " ").joined(separator: " ")
        return Config.wakePhrases.contains { words.contains($0) }
    }
}

/// AirPods stem presses. When the mic is idle a press arrives as play/pause;
/// while the mic is open macOS treats it as mute, which we also catch.
final class StemControls {
    var onPress: (() -> Void)?
    private var targets: [(MPRemoteCommand, Any)] = []
    private var lastPress = Date.distantPast

    func activate() {
        guard targets.isEmpty else { return }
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
    private let threshold = 1.3 // rad/s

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
        samples.removeAll { t - $0.t > 1.2 }
        let pitch = samples.map(\.pitch), yaw = samples.map(\.yaw)
        if swings(pitch) && energy(pitch) > energy(yaw) * 1.5 {
            fire(.nod)
        } else if swings(yaw) && energy(yaw) > energy(pitch) * 1.5 {
            fire(.shake)
        }
    }

    private func swings(_ v: [Double]) -> Bool { (v.max() ?? 0) > threshold && (v.min() ?? 0) < -threshold }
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

    func play() { NSSound(named: NSSound.Name(rawValue))?.play() }
}
