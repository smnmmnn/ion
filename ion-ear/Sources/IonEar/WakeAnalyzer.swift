import AVFAudio
import CoreMedia
import Foundation
import Speech

/// One recognized word and where it sits in the audio, in seconds (start < 0 when unknown).
struct HeardWord {
    let text: String
    let start: Double
    let duration: Double
}

/// Wake-phrase recognition with Apple's SpeechAnalyzer and DictationTranscriber (macOS 26), on device.
/// It is biased toward "Ion" with contextual strings, which fix most mishearings ("Aion", "Zion",
/// "Dion"), and a small custom language model built from the wake phrases.
@available(macOS 26.0, *)
final class AnalyzerWakeEngine: @unchecked Sendable {
    /// Called on the main thread. Final results are settled; a volatile result replaces the previous volatile one.
    var onResult: ((_ words: [HeardWord], _ isFinal: Bool, _ session: Int) -> Void)?
    private(set) var ready = false

    private var locale: Locale
    private let contextualStrings: [String]
    private var languageModel: SFSpeechLanguageModel.Configuration?
    private var analyzerFormat: AVAudioFormat?

    private let lock = NSLock()
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var converter: AVAudioConverter?
    private var analyzer: SpeechAnalyzer?
    private var resultsTask: Task<Void, Never>?
    private var session = 0

    init(locale: Locale, contextualStrings: [String]) {
        self.locale = locale
        self.contextualStrings = contextualStrings
    }

    private func makeTranscriber() -> DictationTranscriber {
        var hints: Set<DictationTranscriber.ContentHint> = [.shortForm]
        if let languageModel { hints.insert(.customizedLanguage(modelConfiguration: languageModel)) }
        return DictationTranscriber(
            locale: locale, contentHints: hints, transcriptionOptions: [],
            reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [.audioTimeRange])
    }

    /// Checks the language, downloads the speech model if needed and builds the custom language model.
    /// Returns whether the engine can run.
    func prepare() async -> Bool {
        guard let supported = await DictationTranscriber.supportedLocale(equivalentTo: locale) else {
            Log.info("wake: SpeechAnalyzer doesn't support \(locale.identifier)")
            return false
        }
        locale = supported
        let probe = makeTranscriber()
        switch await AssetInventory.status(forModules: [probe]) {
        case .installed:
            break
        case .unsupported:
            Log.info("wake: no SpeechAnalyzer model for \(locale.identifier)")
            return false
        default:
            Log.info("wake: downloading the speech model for \(locale.identifier)")
            do {
                if let request = try await AssetInventory.assetInstallationRequest(supporting: [probe]) {
                    try await request.downloadAndInstall()
                }
            } catch {
                Log.info("wake: speech model download failed: \(error.localizedDescription)")
                return false
            }
        }
        languageModel = await buildLanguageModel()
        analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [makeTranscriber()])
        ready = analyzerFormat != nil
        return ready
    }

    /// A small model that knows "Ion" and the wake phrases. Rebuilt only when its training data changes.
    private func buildLanguageModel() async -> SFSpeechLanguageModel.Configuration? {
        let dir = URL(fileURLWithPath: Config.ionHome).appendingPathComponent("wake-model/\(locale.identifier)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = SFCustomLanguageModelData(locale: locale, identifier: "ion.wake", version: "1") {
            SFCustomLanguageModelData.PhraseCountsFromTemplates(classes: [
                "greet": ["hey", "hi", "okay"],
                "ask": ["what's the time", "check my inbox", "how are my tasks going", "what can you do",
                        "what's new", "start a task", "remind me", "read my messages"],
            ]) {
                SFCustomLanguageModelData.TemplatePhraseCountGenerator.Template("<greet> Ion <ask>", count: 5000)
                SFCustomLanguageModelData.TemplatePhraseCountGenerator.Template("<greet> Ion", count: 3000)
            }
            SFCustomLanguageModelData.CustomPronunciation(grapheme: "Ion", phonemes: ["\"aI A n", "\"aI @ n", "\"aI Q n"])
        }
        let training = dir.appendingPathComponent("training.bin")
        let config = SFSpeechLanguageModel.Configuration(
            languageModel: dir.appendingPathComponent("lm"), vocabulary: dir.appendingPathComponent("vocabulary"))
        do {
            try await data.export(to: training)
            try await SFSpeechLanguageModel.prepareCustomLanguageModel(for: training, configuration: config)
            return config
        } catch {
            Log.info("wake: custom language model unavailable (\(error.localizedDescription)); using contextual strings only")
            return nil
        }
    }

    /// Starts a fresh recognition session and returns its number; results carry it.
    @discardableResult
    func start() -> Int {
        stop()
        guard ready else { return session }
        session += 1
        let current = session
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingNewest(256))
        let transcriber = makeTranscriber()
        let context = AnalysisContext()
        context.contextualStrings[.general] = contextualStrings
        let analyzer = SpeechAnalyzer(
            inputSequence: stream, modules: [transcriber],
            options: .init(priority: .userInitiated, modelRetention: .processLifetime),
            analysisContext: context)
        lock.lock()
        self.continuation = continuation
        converter = nil
        lock.unlock()
        self.analyzer = analyzer
        let deliver = onResult
        resultsTask = Task {
            do {
                for try await result in transcriber.results {
                    let words = Self.words(of: result)
                    let isFinal = result.isFinal
                    await MainActor.run { deliver?(words, isFinal, current) }
                }
            } catch {
                if !Task.isCancelled { Log.info("wake: SpeechAnalyzer stopped: \(error.localizedDescription)") }
            }
        }
        return current
    }

    func stop() {
        lock.lock()
        continuation?.finish()
        continuation = nil
        lock.unlock()
        resultsTask?.cancel()
        resultsTask = nil
        if let analyzer {
            Task { await analyzer.cancelAndFinishNow() }
        }
        analyzer = nil
    }

    /// Thread-safe; called from the audio thread with the mic's native buffers.
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard let continuation, let analyzerFormat else { return }
        if converter == nil || converter?.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: analyzerFormat)
        }
        guard let converter, let converted = Self.convert(buffer, with: converter, to: analyzerFormat) else { return }
        continuation.yield(AnalyzerInput(buffer: converted))
    }

    private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
        if buffer.format == format { return buffer }
        let ratio = format.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var fed = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if fed {
                inputStatus.pointee = .noDataNow
                return nil
            }
            fed = true
            inputStatus.pointee = .haveData
            return buffer
        }
        return status == .error || out.frameLength == 0 ? nil : out
    }

    private static func words(of result: DictationTranscriber.Result) -> [HeardWord] {
        var words: [HeardWord] = []
        for run in result.text.runs {
            let parts = String(result.text[run.range].characters).split(whereSeparator: \.isWhitespace)
            guard !parts.isEmpty else { continue }
            let range = run.audioTimeRange
            let start = range.map { $0.start.seconds } ?? -1
            let duration = parts.count == 1 ? (range.map { $0.duration.seconds } ?? 0) : 0
            for part in parts { words.append(HeardWord(text: String(part), start: start, duration: duration)) }
        }
        return words
    }
}
