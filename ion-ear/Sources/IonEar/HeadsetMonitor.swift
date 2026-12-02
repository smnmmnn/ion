import CoreAudio
import Foundation

struct Headset: Equatable {
    let name: String
    let inputID: AudioDeviceID?
    let outputID: AudioDeviceID?
}

final class HeadsetMonitor {
    var onChange: ((Headset?) -> Void)?
    private(set) var current: Headset?

    func start() {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &addr, DispatchQueue.main) { [weak self] _, _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self?.scan() }
        }
        scan()
    }

    func scan() {
        let matches = Self.allDevices().filter {
            Self.isBluetooth($0) && Self.name($0).localizedCaseInsensitiveContains(Config.headsetMatch)
        }
        let input = matches.first { Self.streamCount($0, scope: kAudioObjectPropertyScopeInput) > 0 }
        let output = matches.first { Self.streamCount($0, scope: kAudioObjectPropertyScopeOutput) > 0 }
        let headset = (output ?? input).map { Headset(name: Self.name($0), inputID: input, outputID: output) }
        if headset != current {
            current = headset
            onChange?(headset)
        }
    }

    func makeDefault(_ headset: Headset) {
        if let id = headset.outputID { Self.setDefault(kAudioHardwarePropertyDefaultOutputDevice, id) }
        if let id = headset.inputID { Self.setDefault(kAudioHardwarePropertyDefaultInputDevice, id) }
    }

    private static func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }

    static func allDevices() -> [AudioDeviceID] {
        var addr = address(kAudioHardwarePropertyDevices)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else { return [] }
        return ids
    }

    static func name(_ id: AudioDeviceID) -> String {
        var addr = address(kAudioObjectPropertyName)
        var name: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &name) == noErr, let cf = name else { return "" }
        return cf.takeRetainedValue() as String
    }

    static func isBluetooth(_ id: AudioDeviceID) -> Bool {
        var addr = address(kAudioDevicePropertyTransportType)
        var transport: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &transport) == noErr else { return false }
        return transport == kAudioDeviceTransportTypeBluetooth || transport == kAudioDeviceTransportTypeBluetoothLE
    }

    static func streamCount(_ id: AudioDeviceID, scope: AudioObjectPropertyScope) -> Int {
        var addr = address(kAudioDevicePropertyStreams, scope)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr else { return 0 }
        return Int(size) / MemoryLayout<AudioStreamID>.size
    }

    private static func setDefault(_ selector: AudioObjectPropertySelector, _ device: AudioDeviceID) {
        var addr = address(selector)
        var id = device
        let status = AudioObjectSetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, UInt32(MemoryLayout<AudioDeviceID>.size), &id)
        if status != noErr { Log.info("could not set default device (\(status))") }
    }
}
