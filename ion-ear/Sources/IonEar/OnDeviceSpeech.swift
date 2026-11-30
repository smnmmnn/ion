import AVFAudio
import CoreMedia
import Foundation
import Speech

/// One recognized word and where it sits in the audio, in seconds (start < 0 when unknown).
nonisolated struct HeardWord: Sendable {
    let text: String
    let start: Double
    let duration: Double
}

/// On-device speech recognition with Apple's SpeechAnalyzer and DictationTranscriber. Nothing is
/// sent anywhere. Used for the wake phrase and, while dictating, to show the words in the notch
/// and tell when the user has stopped (the text that gets pasted comes from ion-core).
///
/// For the wake phrase it is biased toward "Ion" with contextual strings, which fix most
/// mishearings ("Aion", "Zion", "Dion"), and a small custom language model built from the wake phrases.
///
/// Threads: `append` is called on the audio thread; everything else on the main thread. What
/// `append` touches is behind `lock`.
nonisolated final class OnDeviceTranscriber: @unchecked Sendable {
    enum Purpose { case wake, dictation }

    /// Called on the main thread with the session number `start` returned. Final results are
    /// settled; a volatile result replaces the previous volatile one.
    var onResult: (@MainActor (_ words: [HeardWord], _ isFinal: Bool, _ session: Int) -> Void)?

    private let purpose: Purpose
    private let contextualStrings: [String]
    private var locale: Locale
    private var languageModel: SFSpeechLanguageModel.Configuration?
    private var analyzer: SpeechAnalyzer?
    private var resultsTask: Task<Void, Never>?
    private var session = 0

    private let lock = NSLock()
    private var _ready = false
    private var analyzerFormat: AVAudioFormat?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var converter: AVAudioConverter?

    var ready: Bool { lock.withLock { _ready } }

    init(purpose: Purpose, locale: Locale, contextualStrings: [String] = []) {
        self.purpose = purpose
        self.locale = locale
        self.contextualStrings = contextualStrings
    }

    private func makeTranscriber() -> DictationTranscriber {
        switch purpose {
        case .wake:
            var hints: Set<DictationTranscriber.ContentHint> = [.shortForm]
            if let languageModel { hints.insert(.customizedLanguage(modelConfiguration: languageModel)) }
            return DictationTranscriber(
                locale: locale, contentHints: hints, transcriptionOptions: [],
                reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [.audioTimeRange])
        case .dictation:
            return DictationTranscriber(
                locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
                reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [])
        }
    }

    /// Checks the language, downloads the speech model if needed and, for the wake phrase, builds
    /// the custom language model. Call once, before `start`. Returns whether the engine can run.
    func prepare() async -> Bool {
        let tag = purpose == .wake ? "wake" : "dictation"
        guard let supported = await DictationTranscriber.supportedLocale(equivalentTo: locale) else {
            Log.info("\(tag): SpeechAnalyzer doesn't support \(locale.identifier)")
            return false
        }
        locale = supported
        let probe = makeTranscriber()
        switch await AssetInventory.status(forModules: [probe]) {
        case .installed:
            break
        case .unsupported:
            Log.info("\(tag): no SpeechAnalyzer model for \(locale.identifier)")
            return false
        default:
            Log.info("\(tag): downloading the speech model for \(locale.identifier)")
            do {
                if let request = try await AssetInventory.assetInstallationRequest(supporting: [probe]) {
                    try await request.downloadAndInstall()
                }
            } catch {
                Log.info("\(tag): speech model download failed: \(error.localizedDescription)")
                return false
            }
        }
        if purpose == .wake { languageModel = await buildLanguageModel() }
        let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [makeTranscriber()])
        return lock.withLock {
            analyzerFormat = format
            _ready = format != nil
            return _ready
        }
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
        if !contextualStrings.isEmpty { context.contextualStrings[.general] = contextualStrings }
        let analyzer = SpeechAnalyzer(
            inputSequence: stream, modules: [transcriber],
            options: .init(priority: .userInitiated, modelRetention: .processLifetime),
            analysisContext: context)
        lock.withLock {
            self.continuation = continuation
            converter = nil
        }
        self.analyzer = analyzer
        let deliver = onResult
        let tag = purpose == .wake ? "wake" : "dictation"
        resultsTask = Task {
            do {
                for try await result in transcriber.results {
                    let words = Self.words(of: result)
                    let isFinal = result.isFinal
                    await deliver?(words, isFinal, current)
                }
            } catch {
                if !Task.isCancelled { Log.info("\(tag): SpeechAnalyzer stopped: \(error.localizedDescription)") }
            }
        }
        return current
    }

    func stop() {
        lock.withLock {
            continuation?.finish()
            continuation = nil
        }
        resultsTask?.cancel()
        resultsTask = nil
        if let analyzer {
            Task { await analyzer.cancelAndFinishNow() }
        }
        analyzer = nil
    }

    /// Called on the audio thread with the mic's native buffers.
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard let continuation, let analyzerFormat else { return }
        if converter == nil || converter?.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: analyzerFormat)
        }
        guard let converter, let converted = convertOnce(buffer, with: converter, to: analyzerFormat) else { return }
        continuation.yield(AnalyzerInput(buffer: converted))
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

/// Converts one buffer with a reusable converter (e.g. the mic's 48 kHz float to 24 kHz PCM16).
nonisolated func convertOnce(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
    if buffer.format == format { return buffer }
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
    guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
    // The converter calls this block synchronously, on this thread.
    nonisolated(unsafe) var fed = false
    nonisolated(unsafe) let input = buffer
    var error: NSError?
    let status = converter.convert(to: out, error: &error) { _, inputStatus in
        if fed {
            inputStatus.pointee = .noDataNow
            return nil
        }
        fed = true
        inputStatus.pointee = .haveData
        return input
    }
    return status == .error || out.frameLength == 0 ? nil : out
}
