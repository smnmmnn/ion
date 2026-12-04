import AVFoundation
import Foundation

/// Realtime API audio format: 24 kHz, mono, 16-bit little-endian PCM.
nonisolated let realtimeSampleRate: Double = 24_000

/// Captures the default input (the AirPods mic) and delivers it as 24 kHz PCM16,
/// plus the native buffers for the on-device wake-phrase recognizer.
/// Kept separate from playback so playback alone never opens the mic.
///
/// Threads: start and stop on the main thread; the callbacks run on the audio thread, so they
/// are @Sendable and must hop to the main thread themselves. Set them before `start`.
nonisolated final class MicCapture: @unchecked Sendable {
    var onPCM: (@Sendable (Data) -> Void)?
    var onBuffer: (@Sendable (AVAudioPCMBuffer) -> Void)?
    /// Loudness 0…1 of each captured chunk, for the notch waveform.
    var onLevel: (@Sendable (Float) -> Void)?
    var onStarted: (@MainActor () -> Void)?
    private(set) var running = false

    private var engine = AVAudioEngine()
    private var converter: AVAudioConverter?
    private var observer: NSObjectProtocol?
    private let outFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: realtimeSampleRate, channels: 1, interleaved: true)!

    func start() {
        guard !running else { return }
        Self.discardInBackground(engine)
        engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            Log.info("mic: no usable input format (\(format)); is mic access granted?")
            return
        }
        converter = AVAudioConverter(from: format, to: outFormat)
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { @Sendable [weak self] buffer, _ in
            self?.process(buffer)
        }
        do {
            engine.prepare()
            try engine.start()
            running = true
            Log.info("mic: started at \(Int(format.sampleRate)) Hz, \(format.channelCount) ch")
            if let onStarted { MainActor.assumeIsolated { onStarted() } }
        } catch {
            input.removeTap(onBus: 0)
            Log.info("mic: failed to start: \(error)")
            return
        }
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            Log.info("mic: audio configuration changed, restarting")
            self?.stop()
            self?.start()
        }
    }

    func stop() {
        guard running else { return }
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        running = false
        Log.info("mic: stopped")
    }

    private static func discardInBackground(_ engine: AVAudioEngine) {
        let discarded = DiscardedEngine(engine)
        DispatchQueue.global(qos: .utility).async { discarded.engine = nil }
    }

    private func process(_ buffer: AVAudioPCMBuffer) {
        onBuffer?(buffer)
        guard let converter, let out = convertOnce(buffer, with: converter, to: outFormat), let channel = out.int16ChannelData else { return }
        if let onLevel {
            var sum: Float = 0
            for i in 0..<Int(out.frameLength) {
                let v = Float(channel[0][i]) / 32768
                sum += v * v
            }
            onLevel(loudness(rms: (sum / Float(out.frameLength)).squareRoot()))
        }
        onPCM?(Data(bytes: channel[0], count: Int(out.frameLength) * MemoryLayout<Int16>.size))
    }
}

private nonisolated final class DiscardedEngine: @unchecked Sendable {
    var engine: AVAudioEngine?
    init(_ engine: AVAudioEngine) { self.engine = engine }
}

/// Plays the model's 24 kHz PCM16 audio. Can be flushed instantly when the user cuts in.
///
/// Threads: used from the main thread, except `onLevel`, which the audio thread calls.
nonisolated final class SpeechPlayer: @unchecked Sendable {
    /// Called on the main thread when everything queued has played.
    var onIdle: (@MainActor () -> Void)?
    /// Loudness 0…1 of what is actually coming out of the speakers right now. Called on the audio thread.
    var onLevel: (@Sendable (Float) -> Void)?

    private let engine = AVAudioEngine()
    private let node = AVAudioPlayerNode()
    private let format = AVAudioFormat(standardFormatWithSampleRate: realtimeSampleRate, channels: 1)!
    private var pending = 0
    private var generation = 0
    private var itemStartSample: AVAudioFramePosition = 0
    private var observer: NSObjectProtocol?

    var isPlaying: Bool { pending > 0 }

    init() {
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        engine.mainMixerNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { @Sendable [weak self] buffer, _ in
            guard let self, let onLevel = self.onLevel, let data = buffer.floatChannelData, buffer.frameLength > 0 else { return }
            var sum: Float = 0
            for i in 0..<Int(buffer.frameLength) { sum += data[0][i] * data[0][i] }
            onLevel(loudness(rms: (sum / Float(buffer.frameLength)).squareRoot()))
        }
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            self?.release()
        }
    }

    private func ensureRunning() {
        if !engine.isRunning {
            do { try engine.start() } catch { Log.info("player: failed to start: \(error)") }
        }
        if engine.isRunning && !node.isPlaying { node.play() }
    }

    /// Mark where a new response item starts, so we can tell the model how much was actually heard.
    func beginItem() {
        ensureRunning()
        itemStartSample = currentSample() + AVAudioFramePosition(Double(queuedFrames) )
    }

    private var queuedFrames: Int = 0

    func enqueue(_ pcm16: Data) {
        let frames = pcm16.count / MemoryLayout<Int16>.size
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else { return }
        buffer.frameLength = AVAudioFrameCount(frames)
        let dst = buffer.floatChannelData![0]
        pcm16.withUnsafeBytes { raw in
            let src = raw.bindMemory(to: Int16.self)
            for i in 0..<frames { dst[i] = Float(src[i]) / 32768 }
        }
        ensureRunning()
        pending += 1
        queuedFrames += frames
        let gen = generation
        node.scheduleBuffer(buffer) { @Sendable [weak self] in
            DispatchQueue.main.async {
                guard let self, gen == self.generation else { return }
                self.pending -= 1
                self.queuedFrames -= frames
                if self.pending == 0 { self.onIdle?() }
            }
        }
    }

    /// Milliseconds of the current item that have played so far.
    func playedMsOfItem() -> Int {
        max(0, Int(Double(currentSample() - itemStartSample) / realtimeSampleRate * 1000))
    }

    func flush() {
        generation += 1
        pending = 0
        queuedFrames = 0
        node.stop()
        if engine.isRunning { node.play() }
    }

    var holdsOutput: Bool { engine.isRunning }

    func release() {
        flush()
        node.stop()
        engine.stop()
    }

    private func currentSample() -> AVAudioFramePosition {
        guard let nodeTime = node.lastRenderTime, let playerTime = node.playerTime(forNodeTime: nodeTime) else { return 0 }
        return playerTime.sampleTime
    }
}

/// Maps RMS to 0…1 on a -50…-10 dBFS scale, which is roughly where speech lives.
nonisolated func loudness(rms: Float) -> Float {
    guard rms > 0 else { return 0 }
    return min(1, max(0, (20 * log10(rms) + 50) / 40))
}

/// Bounded buffer of the last couple of seconds of mic audio, so the words right
/// after the wake phrase ("hey Ion, check my inbox") aren't lost.
struct PreRoll {
    let maxBytes: Int
    private(set) var data = Data()

    init(seconds: Double) { maxBytes = Int(seconds * realtimeSampleRate) * 2 }

    mutating func append(_ chunk: Data) {
        data.append(chunk)
        if data.count > maxBytes { data.removeFirst(data.count - maxBytes) }
    }

    mutating func drain() -> Data {
        defer { data = Data() }
        return data
    }
}
