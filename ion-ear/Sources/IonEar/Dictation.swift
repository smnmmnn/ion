import AppKit
import ApplicationServices
import AVFAudio
import Carbon.HIToolbox

/// While dictating: on-device recognition, used only to tell when the user has stopped talking
/// and to show their words in the notch. The text that gets pasted comes from ion-core.
final class DictationListener {
    /// Everything heard so far, on the main thread.
    var onWords: ((String) -> Void)?
    /// False when the recognizer can't run; the caller then falls back to the mic level.
    private(set) var available = false

    private let engine = OnDeviceTranscriber(purpose: .dictation, locale: Locale(identifier: Config.wakeLocale))
    private var session = 0
    private var committed = ""
    private var current = ""

    init() {
        engine.onResult = { [weak self] words, isFinal, session in self?.result(words, isFinal: isFinal, session: session) }
        Task { [engine] in _ = await engine.prepare() }
    }

    func start() {
        committed = ""
        current = ""
        available = engine.ready
        if available { session = engine.start() } else { Log.info("dictation: on-device recognizer not ready, ending on mic level instead") }
    }

    func stop() {
        engine.stop()
    }

    /// Called on the audio thread.
    nonisolated func append(_ buffer: AVAudioPCMBuffer) {
        engine.append(buffer)
    }

    private func result(_ words: [HeardWord], isFinal: Bool, session: Int) {
        guard session == self.session else { return }
        let text = words.map(\.text).joined(separator: " ")
        if isFinal {
            committed = [committed, text].filter { !$0.isEmpty }.joined(separator: " ")
            current = ""
        } else {
            current = text
        }
        onWords?([committed, current].filter { !$0.isEmpty }.joined(separator: " "))
    }
}

/// Puts text into whatever text field has focus, the way dictation apps do: through the clipboard
/// and ⌘V, putting the user's own clipboard back afterwards. Pasting needs Accessibility access.
enum Paster {
    enum Outcome { case pasted, copiedOnly }

    /// Asks macOS for Accessibility access (System Settings opens the first time). Needed to send ⌘V.
    @discardableResult
    static func requestAccess() -> Bool {
        AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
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
