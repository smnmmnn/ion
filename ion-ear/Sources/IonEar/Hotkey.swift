import Carbon.HIToolbox
import Foundation

/// A system-wide shortcut (Carbon hot key): works from any app and needs no Accessibility permission.
/// Written like "control+space", "ctrl+shift+i" or "cmd+f5".
final class GlobalHotkey {
    var onPress: (() -> Void)?
    let display: String

    private let keyCode: UInt32
    private let modifiers: UInt32
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?

    init?(_ spec: String) {
        var mods: UInt32 = 0
        var symbols = ""
        var key: (code: UInt32, name: String)?
        for part in spec.lowercased().split(separator: "+").map({ $0.trimmingCharacters(in: .whitespaces) }) {
            switch part {
            case "cmd", "command": mods |= UInt32(cmdKey); symbols += "⌘"
            case "opt", "option", "alt": mods |= UInt32(optionKey); symbols += "⌥"
            case "ctrl", "control": mods |= UInt32(controlKey); symbols += "⌃"
            case "shift": mods |= UInt32(shiftKey); symbols += "⇧"
            default:
                guard let code = GlobalHotkey.keyCodes[part] else { return nil }
                key = (code, part.count == 1 ? part.uppercased() : part.capitalized)
            }
        }
        guard let key else { return nil }
        keyCode = key.code
        modifiers = mods
        // Canonical modifier order for display: ⌃⌥⇧⌘
        let order: [Character] = ["⌃", "⌥", "⇧", "⌘"]
        display = String(order.filter { symbols.contains($0) }) + key.name
    }

    @discardableResult
    func register() -> Bool {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let me = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(GetEventDispatcherTarget(), { _, _, userData in
            guard let userData else { return noErr }
            let hotkey = Unmanaged<GlobalHotkey>.fromOpaque(userData).takeUnretainedValue()
            DispatchQueue.main.async { hotkey.onPress?() }
            return noErr
        }, 1, &spec, me, &handler)
        let id = EventHotKeyID(signature: OSType(0x494F4E31) /* "ION1" */, id: 1)
        let status = RegisterEventHotKey(keyCode, modifiers, id, GetEventDispatcherTarget(), 0, &ref)
        if status != noErr {
            Log.info("hotkey: could not register \(display) (status \(status)); another app may own it. Set \"hotkey\" in ear.json.")
            return false
        }
        Log.info("hotkey: \(display) talks to Ion")
        return true
    }

    isolated deinit {
        if let ref { UnregisterEventHotKey(ref) }
        if let handler { RemoveEventHandler(handler) }
    }

    private static let keyCodes: [String: UInt32] = {
        var map: [String: UInt32] = [
            "space": UInt32(kVK_Space), "return": UInt32(kVK_Return), "enter": UInt32(kVK_Return),
            "tab": UInt32(kVK_Tab), "escape": UInt32(kVK_Escape), "esc": UInt32(kVK_Escape),
            "`": UInt32(kVK_ANSI_Grave), "grave": UInt32(kVK_ANSI_Grave),
            ";": UInt32(kVK_ANSI_Semicolon), "'": UInt32(kVK_ANSI_Quote), ",": UInt32(kVK_ANSI_Comma),
            ".": UInt32(kVK_ANSI_Period), "/": UInt32(kVK_ANSI_Slash), "\\": UInt32(kVK_ANSI_Backslash),
            "-": UInt32(kVK_ANSI_Minus), "=": UInt32(kVK_ANSI_Equal),
        ]
        let letters: [(String, Int)] = [
            ("a", kVK_ANSI_A), ("b", kVK_ANSI_B), ("c", kVK_ANSI_C), ("d", kVK_ANSI_D), ("e", kVK_ANSI_E),
            ("f", kVK_ANSI_F), ("g", kVK_ANSI_G), ("h", kVK_ANSI_H), ("i", kVK_ANSI_I), ("j", kVK_ANSI_J),
            ("k", kVK_ANSI_K), ("l", kVK_ANSI_L), ("m", kVK_ANSI_M), ("n", kVK_ANSI_N), ("o", kVK_ANSI_O),
            ("p", kVK_ANSI_P), ("q", kVK_ANSI_Q), ("r", kVK_ANSI_R), ("s", kVK_ANSI_S), ("t", kVK_ANSI_T),
            ("u", kVK_ANSI_U), ("v", kVK_ANSI_V), ("w", kVK_ANSI_W), ("x", kVK_ANSI_X), ("y", kVK_ANSI_Y),
            ("z", kVK_ANSI_Z), ("0", kVK_ANSI_0), ("1", kVK_ANSI_1), ("2", kVK_ANSI_2), ("3", kVK_ANSI_3),
            ("4", kVK_ANSI_4), ("5", kVK_ANSI_5), ("6", kVK_ANSI_6), ("7", kVK_ANSI_7), ("8", kVK_ANSI_8),
            ("9", kVK_ANSI_9),
            ("f1", kVK_F1), ("f2", kVK_F2), ("f3", kVK_F3), ("f4", kVK_F4), ("f5", kVK_F5), ("f6", kVK_F6),
            ("f7", kVK_F7), ("f8", kVK_F8), ("f9", kVK_F9), ("f10", kVK_F10), ("f11", kVK_F11), ("f12", kVK_F12),
            ("f13", kVK_F13), ("f14", kVK_F14), ("f15", kVK_F15), ("f16", kVK_F16), ("f17", kVK_F17), ("f18", kVK_F18),
            ("f19", kVK_F19),
        ]
        for (name, code) in letters { map[name] = UInt32(code) }
        return map
    }()
}
