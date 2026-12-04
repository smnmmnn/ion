import CoreAudio
import Foundation

nonisolated enum MicUsers {
    static let backgroundListeners: Set<String> = [
        "com.apple.CoreSpeech", "com.apple.assistantd", "com.apple.Siri", "com.apple.accessibility.heard",
    ]

    static func counts(_ bundle: String) -> Bool {
        !backgroundListeners.contains(bundle)
    }

    static func others() -> [String] {
        let system = AudioObjectID(kAudioObjectSystemObject)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyProcessObjectList,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var processes = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &processes) == noErr else { return [] }
        let me = getpid()
        var names: [String] = []
        for process in processes {
            guard value(process, kAudioProcessPropertyIsRunningInput, UInt32(0)) == 1 else { continue }
            let pid = value(process, kAudioProcessPropertyPID, pid_t(0)) ?? 0
            guard pid != me else { continue }
            let bundle = (value(process, kAudioProcessPropertyBundleID, "" as CFString) as String?) ?? ""
            guard counts(bundle) else { continue }
            let name = bundle.isEmpty ? "pid \(pid)" : bundle
            if !names.contains(name) { names.append(name) }
        }
        return names.sorted()
    }

    private static func value<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: T) -> T? {
        var address = AudioObjectPropertyAddress(
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var result = initial
        var size = UInt32(MemoryLayout<T>.size)
        return withUnsafeMutablePointer(to: &result) { pointer in
            AudioObjectGetPropertyData(object, &address, 0, nil, &size, pointer)
        } == noErr ? result : nil
    }
}

struct MicUseDebounce {
    var yieldAfter = 2
    var resumeAfter = 3
    private(set) var taken = false
    private var streak = 0

    mutating func assumeTaken() {
        taken = true
        streak = 0
    }

    mutating func observe(othersUsing: Bool) -> Bool? {
        if othersUsing == taken {
            streak = 0
            return nil
        }
        streak += 1
        guard streak >= (othersUsing ? yieldAfter : resumeAfter) else { return nil }
        streak = 0
        taken = othersUsing
        return taken
    }
}
