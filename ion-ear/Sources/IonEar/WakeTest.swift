import AVFAudio
import Foundation
import Speech

/// `IonEar --wake-test <folder> [--engine analyzer|legacy|both] [--out file]`
/// Plays every .wav in the folder through the real wake detector (padded with silence, at 4x speed)
/// and reports for each engine whether it woke Ion, started dictation or did nothing.
/// Name clips `neg_*` when they should not trigger, `dictate_*` when they should start dictation.
final class WakeTest {
    private let clips: [URL]
    private var engines: [WakeWordDetector.Engine]
    private let outPath: String?
    private var lines: [String] = []
    private var detector: WakeWordDetector?

    init(arguments: [String]) {
        func arg(_ name: String) -> String? {
            guard let i = arguments.firstIndex(of: name), i + 1 < arguments.count else { return nil }
            return arguments[i + 1]
        }
        let folder = URL(fileURLWithPath: arg("--wake-test") ?? ".")
        clips = ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "wav" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
        switch arg("--engine") ?? "both" {
        case "analyzer": engines = [.analyzer]
        case "legacy": engines = [.legacy]
        default: engines = [.analyzer, .legacy]
        }
        outPath = arg("--out")
    }

    func run() {
        if engines.contains(.legacy) && SFSpeechRecognizer.authorizationStatus() != .authorized {
            say("legacy: skipped, speech recognition isn't authorized for this process")
            engines.removeAll { $0 == .legacy }
        }
        nextEngine()
    }

    private func nextEngine() {
        guard !engines.isEmpty else { return finish() }
        let engine = engines.removeFirst()
        var outcomes: [(clip: String, got: String, ok: Bool)] = []
        var queue = clips
        say("== \(engine.rawValue)")

        func runNext(_ detector: WakeWordDetector) {
            guard !queue.isEmpty else {
                let ok = outcomes.filter(\.ok).count
                say("\(engine.rawValue): \(ok)/\(outcomes.count) as expected")
                return nextEngine()
            }
            let clip = queue.removeFirst()
            playClip(clip, into: detector) { got in
                let name = clip.deletingPathExtension().lastPathComponent
                let want = name.hasPrefix("neg_") ? "none" : name.hasPrefix("dictate") ? "dictate" : "wake"
                outcomes.append((name, got, got == want))
                self.say("\(got == want ? "ok  " : "MISS") \(name): \(got) (want \(want))")
                runNext(detector)
            }
        }

        let detector = WakeWordDetector(engine: engine) {
            // Ready: the analyzer has its model (or the legacy recognizer needs nothing).
            DispatchQueue.main.async { runNext(self.detector!) }
        }
        self.detector = detector
    }

    /// Feeds 1 s of silence, the clip, then 2 s of silence at 4x speed; reports what fired.
    private func playClip(_ url: URL, into detector: WakeWordDetector, done: @escaping (String) -> Void) {
        guard let file = try? AVAudioFile(forReading: url) else { return done("unreadable") }
        let format = file.processingFormat
        let chunk = AVAudioFrameCount(format.sampleRate / 10) // 100 ms
        var buffers: [AVAudioPCMBuffer] = []
        func silence(_ seconds: Double) {
            for _ in 0..<Int(seconds * 10) {
                let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: chunk)!
                b.frameLength = chunk
                buffers.append(b)
            }
        }
        silence(1)
        while file.framePosition < file.length {
            let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: chunk)!
            try? file.read(into: b, frameCount: chunk)
            if b.frameLength == 0 { break }
            buffers.append(b)
        }
        silence(2)

        var result = "none"
        var finished = false
        let complete = {
            guard !finished else { return }
            finished = true
            detector.stop()
            // Let the engine wind down before the next clip.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { done(result) }
        }
        detector.onWake = { result = "wake"; complete() }
        detector.onDictate = { result = "dictate"; complete() }
        detector.start()
        var index = 0
        Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { timer in
            if finished { return timer.invalidate() }
            if index < buffers.count {
                detector.append(buffers[index])
                index += 1
            } else {
                timer.invalidate()
                // Give the recognizer a moment to report the end of the clip.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { complete() }
            }
        }
    }

    private func say(_ line: String) {
        print(line)
        lines.append(line)
    }

    private func finish() {
        if let outPath { try? lines.joined(separator: "\n").appending("\n").write(toFile: outPath, atomically: true, encoding: .utf8) }
        exit(0)
    }
}
