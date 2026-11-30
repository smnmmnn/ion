import AppKit
import ApplicationServices
import AVFAudio
import Carbon.HIToolbox
import Speech

/// While dictating: on-device recognition, used only to tell when the user has stopped talking
/// and to show their words in the notch. The text that gets pasted comes from ion-core.
final class DictationListener {
    /// Everything heard so far, on the main thread.
    var onWords: ((String) -> Void)?
    /// False when the recognizer can't run; the caller then falls back to the mic level.
    private(set) var available = false

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: Config.wakeLocale))
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var active = false
    private var generation = 0
    private var committed = ""
    private var current = ""
    private var restartTimer: Timer?
    private let lock = NSLock()

    func start() {
        active = true
        committed = ""
        current = ""
        available = SFSpeechRecognizer.authorizationStatus() == .authorized && recognizer?.isAvailable == true
        if available { begin() } else { Log.info("dictation: on-device recognizer unavailable, ending on mic level instead") }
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
        guard active, let recognizer else { return }
        end()
        generation += 1
        let gen = generation
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        request.addsPunctuation = true
        lock.lock()
        self.request = request
        lock.unlock()
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self, self.active, gen == self.generation else { return }
                if let text = result?.bestTranscription.formattedString, !text.isEmpty, text != self.current {
                    self.current = text
                    self.onWords?(self.heard)
                }
                if result?.isFinal == true || error != nil {
                    self.commit()
                    // A failing recognizer would otherwise restart in a tight loop.
                    DispatchQueue.main.asyncAfter(deadline: .now() + (error != nil ? 0.5 : 0)) { [weak self] in
                        guard let self, gen == self.generation else { return }
                        self.begin()
                    }
                }
            }
        }
        // Long recognition runs degrade; carry on in a fresh one.
        restartTimer = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
            self?.commit()
            self?.begin()
        }
    }

    private var heard: String { [committed, current].filter { !$0.isEmpty }.joined(separator: " ") }

    private func commit() {
        committed = heard
        current = ""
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
}

/// Puts text into whatever text field has focus, the way dictation apps do: through the clipboard
/// and ⌘V, putting the user's own clipboard back afterwards. Pasting needs Accessibility access.
enum Paster {
    enum Outcome { case pasted, copiedOnly }

    /// Asks macOS for Accessibility access (System Settings opens the first time). Needed to send ⌘V.
    @discardableResult
    static func requestAccess() -> Bool {
        AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    }

    static func paste(_ text: String) -> Outcome {
        let board = NSPasteboard.general
        guard AXIsProcessTrusted() else {
            // Can't type into other apps yet: leave the text on the clipboard so ⌘V works by hand.
            board.clearContents()
            board.setString(text, forType: .string)
            requestAccess()
            return .copiedOnly
        }
        let saved = snapshot(board)
        board.clearContents()
        let item = NSPasteboardItem()
        item.setString(text, forType: .string)
        // Clipboard managers skip transient items, so the dictation doesn't land in their history.
        item.setString("", forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
        board.writeObjects([item])
        let ours = board.changeCount
        pressCommandV()
        // Give the target app time to read the clipboard, then put the user's back,
        // unless something else has written to it in the meantime.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
            guard board.changeCount == ours else { return }
            board.clearContents()
            if !saved.isEmpty { board.writeObjects(saved) }
        }
        return .pasted
    }

    private static func snapshot(_ board: NSPasteboard) -> [NSPasteboardItem] {
        (board.pasteboardItems ?? []).map { item in
            let copy = NSPasteboardItem()
            for type in item.types {
                if let data = item.data(forType: type) { copy.setData(data, forType: type) }
            }
            return copy
        }
    }

    private static func pressCommandV() {
        let source = CGEventSource(stateID: .combinedSessionState)
        let down = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: true)
        let up = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: false)
        down?.flags = .maskCommand
        up?.flags = .maskCommand
        down?.post(tap: .cghidEventTap)
        up?.post(tap: .cghidEventTap)
    }
}

/// Loudness 0…1 of a chunk of 16-bit PCM, on the same scale as the mic level.
func pcmLoudness(_ pcm: Data) -> Float {
    let count = pcm.count / 2
    guard count > 0 else { return 0 }
    var sum: Float = 0
    pcm.withUnsafeBytes { raw in
        for v in raw.bindMemory(to: Int16.self) {
            let x = Float(v) / 32768
            sum += x * x
        }
    }
    return loudness(rms: (sum / Float(count)).squareRoot())
}
