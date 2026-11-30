import Foundation

nonisolated enum ListenMode: String, Sendable {
    /// Mic stays open while the AirPods are in; a local wake phrase opens the conversation.
    case wake
    /// Mic opens only after a stem press. Better battery and audio quality, no always-on mic.
    case press
}

/// Settings come from ~/.ion/ear.json (all keys optional), then environment variables.
/// Read once and never changed, so any thread may use them.
nonisolated enum Config {
    static let ionHome: String = ProcessInfo.processInfo.environment["ION_HOME"] ?? NSHomeDirectory() + "/.ion"

    // Immutable after first use.
    nonisolated(unsafe) private static let file: [String: Any] = {
        guard let data = FileManager.default.contents(atPath: ionHome + "/ear.json"),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return obj
    }()

    private static func value(_ key: String, env: String) -> String? {
        if let v = ProcessInfo.processInfo.environment[env] { return v }
        // JSON booleans arrive as NSNumber; "\(true)" would give "1", so spell them out.
        if let b = file[key] as? Bool, CFGetTypeID(file[key] as CFTypeRef) == CFBooleanGetTypeID() { return b ? "true" : "false" }
        if let v = file[key] { return "\(v)" }
        return nil
    }

    private static func flag(_ key: String, env: String, default def: Bool) -> Bool {
        guard let v = value(key, env: env)?.lowercased() else { return def }
        return ["true", "1", "yes", "on"].contains(v)
    }

    static let coreURL = URL(string: value("coreURL", env: "ION_CORE_URL") ?? "http://127.0.0.1:7811")!
    static let headsetMatch = value("headsetMatch", env: "ION_HEADSET_MATCH") ?? "AirPods"
    static let listenMode = ListenMode(rawValue: value("listenMode", env: "ION_LISTEN") ?? "wake") ?? .wake
    static let wakeLocale = value("wakeLocale", env: "ION_WAKE_LOCALE") ?? "en-US"
    static let wakePhrases: [String] = (value("wakePhrases", env: "ION_WAKE_PHRASES")
        ?? "hey ion,hi ion,okay ion,hey ian,hey eon,hey aeon,hey iron,hey ayan,hey i on,hey eye on,hey ions,hey eyon,hey aion,hey ein,hey ayn,hey ione,hey i an,hey eye in,hi eon,okay eon")
        .split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
    /// Phrases the recognizer often stops at ("Hey I"). They only count if nothing follows for a moment,
    /// so "hey, I think…" doesn't wake Ion.
    static let wakePhrasesAtPause: [String] = (value("wakePhrasesAtPause", env: "ION_WAKE_PHRASES_AT_PAUSE") ?? "hey i,hi i,hey eye")
        .split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
    /// Seconds of quiet after the last exchange before the conversation window closes.
    static let windowSeconds = Double(value("windowSeconds", env: "ION_WINDOW_SECONDS") ?? "") ?? 10
    /// Words that start a dictation when said first after a pause ("Dictate. Hi John, …"). Needs the
    /// wake recognizer, so it works in wake mode; "hey Ion, dictate" works in both modes. "" turns it off.
    static let dictateWords: [String] = (value("dictateWords", env: "ION_DICTATE_WORDS") ?? "dictate")
        .split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.filter { !$0.isEmpty }
    /// Seconds of quiet that end a dictation and paste it.
    static let dictateSilenceSeconds = Double(value("dictateSilenceSeconds", env: "ION_DICTATE_SILENCE_SECONDS") ?? "") ?? 2.5
    /// Make the AirPods the system's default input and output when they connect.
    static let takeOverDefaults = flag("takeOverDefaults", env: "ION_TAKE_OVER_DEFAULTS", default: true)

    /// Save each conversation's audio (your side and Ion's) next to its session log. Off by default:
    /// it records whoever is near you too.
    static let recordAudio = flag("recordAudio", env: "ION_RECORD_AUDIO", default: false)

    /// Log what the wake-phrase recognizer hears (last few words) to tune wakePhrases. Off by default.
    static let logWakeTranscripts = flag("logWakeTranscripts", env: "ION_LOG_WAKE", default: false)

    /// Show Ion's activity in the MacBook notch (a small pill in the menu bar on Macs without one).
    static let notch = flag("notch", env: "ION_NOTCH", default: true)
    /// System-wide shortcut that opens or closes a conversation, like a stem press. "off" disables it.
    static let hotkey = value("hotkey", env: "ION_HOTKEY") ?? "option+space"

    static var token: String {
        (try? String(contentsOfFile: ionHome + "/token", encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
}

/// Writes to stderr and ~/.ion/ear.log. Safe from any thread.
nonisolated enum Log {
    private static let path = Config.ionHome + "/ear.log"
    private static let queue = DispatchQueue(label: "ion.log")

    static func info(_ message: String) {
        let line = Data("[\(Date.now.ISO8601Format())] \(message)\n".utf8)
        try? FileHandle.standardError.write(contentsOf: line)
        queue.async {
            try? FileManager.default.createDirectory(atPath: Config.ionHome, withIntermediateDirectories: true)
            if let handle = FileHandle(forWritingAtPath: path) {
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: line)
                try? handle.close()
            } else {
                FileManager.default.createFile(atPath: path, contents: line)
            }
        }
    }
}

extension Timer {
    /// A timer on the main run loop whose block runs on the main actor.
    @discardableResult
    static func onMain(after seconds: TimeInterval, repeats: Bool = false, _ block: @escaping @MainActor (Timer) -> Void) -> Timer {
        scheduledTimer(withTimeInterval: seconds, repeats: repeats) { timer in
            nonisolated(unsafe) let timer = timer // only ever touched on the main run loop
            MainActor.assumeIsolated { block(timer) }
        }
    }
}
