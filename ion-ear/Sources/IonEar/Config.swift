import Foundation

nonisolated enum ListenMode: String, Sendable {
    case wake
    case press
}

nonisolated enum Config {
    static let ionHome: String = ProcessInfo.processInfo.environment["ION_HOME"] ?? NSHomeDirectory() + "/.ion"

    nonisolated(unsafe) private static let file: [String: Any] = {
        guard let data = FileManager.default.contents(atPath: ionHome + "/ear.json"),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return obj
    }()

    private static func value(_ key: String, env: String) -> String? {
        if let v = ProcessInfo.processInfo.environment[env] { return v }
        if let b = file[key] as? Bool, CFGetTypeID(file[key] as CFTypeRef) == CFBooleanGetTypeID() { return b ? "true" : "false" }
        if let v = file[key] { return "\(v)" }
        return nil
    }

    private static func flag(_ key: String, env: String, default def: Bool) -> Bool {
        guard let v = value(key, env: env)?.lowercased() else { return def }
        return ["true", "1", "yes", "on"].contains(v)
    }

    static let coreURL = URL(string: value("coreURL", env: "ION_CORE_URL") ?? "http://127.0.0.1:7811")!
    static let boardURL = URL(string: value("boardURL", env: "ION_BOARD_URL") ?? "http://127.0.0.1:\(value("boardPort", env: "ION_BOARD_PORT") ?? "4100")/c/ion") ?? URL(string: "http://127.0.0.1:4100/c/ion")!
    static let headsetMatch = value("headsetMatch", env: "ION_HEADSET_MATCH") ?? "AirPods"
    static let listenMode = ListenMode(rawValue: value("listenMode", env: "ION_LISTEN") ?? "wake") ?? .wake
    static let wakeLocale = value("wakeLocale", env: "ION_WAKE_LOCALE") ?? "en-US"
    static let wakePhrases: [String] = (value("wakePhrases", env: "ION_WAKE_PHRASES")
        ?? WakePhrases.standard.joined(separator: ","))
        .split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
    static let wakePhrasesAtPause: [String] = (value("wakePhrasesAtPause", env: "ION_WAKE_PHRASES_AT_PAUSE") ?? WakePhrases.standardAtPause.joined(separator: ","))
        .split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
    static let windowSeconds = Double(value("windowSeconds", env: "ION_WINDOW_SECONDS") ?? "") ?? 10
    static let newsWindowSeconds = Double(value("newsWindowSeconds", env: "ION_NEWS_WINDOW_SECONDS") ?? "") ?? 60
    static let takeOverDefaults = flag("takeOverDefaults", env: "ION_TAKE_OVER_DEFAULTS", default: true)

    static let recordAudio = flag("recordAudio", env: "ION_RECORD_AUDIO", default: false)

    static let logWakeTranscripts = flag("logWakeTranscripts", env: "ION_LOG_WAKE", default: false)

    static let notch = flag("notch", env: "ION_NOTCH", default: true)
    static let hotkey = value("hotkey", env: "ION_HOTKEY") ?? "control+space"

    static var token: String {
        (try? String(contentsOfFile: ionHome + "/token", encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
}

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
    @discardableResult
    static func onMain(after seconds: TimeInterval, repeats: Bool = false, _ block: @escaping @MainActor (Timer) -> Void) -> Timer {
        scheduledTimer(withTimeInterval: seconds, repeats: repeats) { timer in
            nonisolated(unsafe) let timer = timer
            MainActor.assumeIsolated { block(timer) }
        }
    }
}
