import AVFAudio
import Foundation

final class WakeTest {
    private let clips: [URL]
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
        outPath = arg("--out")
    }

    func run() {
        var outcomes: [(clip: String, got: String, ok: Bool)] = []
        var queue = clips

        func runNext(_ detector: WakeWordDetector) {
            guard !queue.isEmpty else {
                let ok = outcomes.filter(\.ok).count
                say("\(ok)/\(outcomes.count) as expected")
                return finish()
            }
            let clip = queue.removeFirst()
            playClip(clip, into: detector) { got in
                let name = clip.deletingPathExtension().lastPathComponent
                let want = name.hasPrefix("neg_") ? "none" : "wake"
                outcomes.append((name, got, got == want))
                self.say("\(got == want ? "ok  " : "MISS") \(name): \(got) (want \(want))")
                runNext(detector)
            }
        }

        let detector = WakeWordDetector {
            DispatchQueue.main.async { runNext(self.detector!) }
        }
        self.detector = detector
    }

    private func playClip(_ url: URL, into detector: WakeWordDetector, done: @escaping (String) -> Void) {
        guard let file = try? AVAudioFile(forReading: url) else { return done("unreadable") }
        let format = file.processingFormat
        let chunk = AVAudioFrameCount(format.sampleRate / 10)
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
            self.waitFor("stopping the recognizer", timeout: 5, { await detector.stopped() }) { done(result) }
        }
        detector.onWake = { result = "wake"; complete() }
        detector.start()
        var index = 0
        Timer.onMain(after: 0.025, repeats: true) { timer in
            if finished { return timer.invalidate() }
            if index < buffers.count {
                detector.append(buffers[index])
                index += 1
            } else {
                timer.invalidate()
                self.waitFor("the recognizer's final result", timeout: 10, { await detector.heardEverything() }) { complete() }
            }
        }
    }

    private func waitFor(_ what: String, timeout: TimeInterval, _ work: @escaping () async -> Void, then: @escaping () -> Void) {
        var done = false
        let once = {
            guard !done else { return }
            done = true
            then()
        }
        Timer.onMain(after: timeout) { _ in
            guard !done else { return }
            self.say("(gave up waiting for \(what) after \(Int(timeout)) s)")
            once()
        }
        Task { await work(); once() }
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
