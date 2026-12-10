import AppKit
import AVFoundation
import Foundation

let noMic = "ion-ax has no Microphone access: turn on ion-ax in System Settings > Privacy & Security > Microphone"

final class Level: @unchecked Sendable {
    let lock = NSLock()
    var heard = false
    var lastLoud = Date()
    var error: Error?
    var open = false
}

func micAllowed() -> Bool {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return true
    case .notDetermined:
        let done = DispatchSemaphore(value: 0)
        var granted = false
        AVCaptureDevice.requestAccess(for: .audio) { granted = $0; done.signal() }
        while done.wait(timeout: .now() + 0.1) == .timedOut { RunLoop.current.run(until: Date() + 0.1) }
        return granted
    default: return false
    }
}

func record(_ path: String, maxSeconds: Double, silence: Double, waitForSpeech: Double, lead: Double) {
    guard micAllowed() else { fail(noMic, 8) }
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0 else { fail("no microphone input", 8) }
    let url = URL(fileURLWithPath: path)
    let file: AVAudioFile
    do { file = try AVAudioFile(forWriting: url, settings: format.settings) } catch { fail("can't write \(path): \(error)") }
    let level = Level()
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
        var sum: Float = 0
        let n = Int(buffer.frameLength)
        if let data = buffer.floatChannelData?[0], n > 0 {
            for i in 0..<n { sum += data[i] * data[i] }
        }
        let db = n > 0 ? 10 * log10(max(sum / Float(n), 1e-12)) : -120
        level.lock.lock()
        defer { level.lock.unlock() }
        guard level.open else { return }
        do { try file.write(from: buffer) } catch { level.error = error }
        if db > -45 { level.heard = true; level.lastLoud = Date() }
    }
    do { try engine.start() } catch { fail("microphone didn't start: \(error)", 8) }
    RunLoop.current.run(until: Date() + lead)
    NSSound(named: "Tink")?.play()
    level.lock.lock()
    level.open = true
    level.lastLoud = Date()
    level.lock.unlock()
    let start = Date()
    var reason = "max"
    while true {
        RunLoop.current.run(until: Date() + 0.1)
        level.lock.lock()
        let heard = level.heard, lastLoud = level.lastLoud, err = level.error
        level.lock.unlock()
        if let err { engine.stop(); fail("recording failed: \(err)") }
        let elapsed = Date().timeIntervalSince(start)
        if !heard && elapsed > waitForSpeech { reason = "no speech"; break }
        if heard && Date().timeIntervalSince(lastLoud) > silence { reason = "silence"; break }
        if elapsed > maxSeconds { break }
    }
    input.removeTap(onBus: 0)
    engine.stop()
    NSSound(named: "Pop")?.play()
    RunLoop.current.run(until: Date() + 0.4)
    let seconds = Date().timeIntervalSince(start)
    print(#"{"file":"\#(path)","seconds":\#(String(format: "%.1f", seconds)),"stopped":"\#(reason)"}"#)
    if reason == "no speech" { exit(9) }
}
