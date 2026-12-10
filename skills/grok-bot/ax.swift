// Small Accessibility helper for Grok Bot (bundle id com.anysphere.sand).
// Built and signed by drive.py into ~/.ion/bin/ion-ax. It relaunches itself as its own
// responsible process, so macOS asks about ion-ax alone, whoever runs it. Every command works on the app's own
// windows only. Paths look like "0/3/1/2": window index, then child indices.
//
//   ax trusted                      -> "true" / "false" (no prompt)
//   ax ask                          -> list ion-ax in System Settings > Accessibility, then "true" / "false"
//   ax dump                         -> JSON list of elements in all Grok Bot windows
//   ax press <path> <label>         -> AXPress, only if the element's label is exactly <label>
//   ax focus <path>                 -> set AXFocused
//   ax setvalue <path> <text>       -> set AXValue (text fields only, never secure fields)
//   ax value <path>                 -> print AXValue
//   ax key <paste|clear|return>     -> post keys to Grok Bot only (Cmd+V / Cmd+A Delete / Return)
import AppKit
import ApplicationServices
import Foundation

let bundleId = "com.anysphere.sand"

func fail(_ msg: String, _ code: Int32 = 1) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(code)
}

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}

func str(_ el: AXUIElement, _ name: String) -> String {
    guard let v = attr(el, name) else { return "" }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return ""
}

func bool(_ el: AXUIElement, _ name: String) -> Bool {
    (attr(el, name) as? NSNumber)?.boolValue ?? false
}

func children(_ el: AXUIElement) -> [AXUIElement] {
    (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

func appElement() -> (AXUIElement, pid_t) {
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first else {
        fail("Grok Bot is not running", 3)
    }
    let el = AXUIElementCreateApplication(app.processIdentifier)
    // Electron only builds its web accessibility tree when asked.
    AXUIElementSetAttributeValue(el, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    return (el, app.processIdentifier)
}

func windows(_ app: AXUIElement) -> [AXUIElement] {
    (attr(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []
}

func label(_ el: AXUIElement) -> String {
    for name in [kAXTitleAttribute, kAXDescriptionAttribute] {
        let s = str(el, name).trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { return s }
    }
    return ""
}

func resolve(_ path: String) -> AXUIElement {
    let (app, _) = appElement()
    let parts = path.split(separator: "/").compactMap { Int($0) }
    guard let first = parts.first else { fail("bad path") }
    let wins = windows(app)
    guard first < wins.count else { fail("window \(first) is gone", 4) }
    var el = wins[first]
    for i in parts.dropFirst() {
        let kids = children(el)
        guard i < kids.count else { fail("element at \(path) is gone (the window changed)", 4) }
        el = kids[i]
    }
    return el
}

func dump() {
    let (app, _) = appElement()
    var wins = windows(app)
    var tries = 0
    // Give Electron a moment to build the tree the first time.
    while tries < 10 {
        let count = wins.reduce(0) { $0 + children($1).count }
        if !wins.isEmpty && count > 0 { break }
        usleep(300_000); tries += 1; wins = windows(app)
    }
    var out: [[String: Any]] = []
    var budget = 30000
    func walk(_ el: AXUIElement, _ path: String, _ depth: Int, _ win: Int) {
        if budget <= 0 || depth > 80 { return }
        budget -= 1
        let role = str(el, kAXRoleAttribute)
        var row: [String: Any] = ["path": path, "win": win, "role": role]
        let sub = str(el, kAXSubroleAttribute); if !sub.isEmpty { row["subrole"] = sub }
        let title = str(el, kAXTitleAttribute); if !title.isEmpty { row["title"] = title }
        let desc = str(el, kAXDescriptionAttribute); if !desc.isEmpty { row["desc"] = desc }
        let ph = str(el, kAXPlaceholderValueAttribute); if !ph.isEmpty { row["placeholder"] = ph }
        let help = str(el, kAXHelpAttribute); if !help.isEmpty { row["help"] = help }
        let ident = str(el, kAXIdentifierAttribute); if !ident.isEmpty { row["id"] = ident }
        let current = str(el, "AXARIACurrent"); if !current.isEmpty && current != "false" && current != "0" { row["current"] = current }
        if role != "AXSecureTextField" {
            let v = str(el, kAXValueAttribute)
            if !v.isEmpty { row["value"] = String(v.prefix(2000)) }
        }
        if attr(el, kAXEnabledAttribute) != nil { row["enabled"] = bool(el, kAXEnabledAttribute) }
        if bool(el, kAXFocusedAttribute) { row["focused"] = true }
        if bool(el, kAXSelectedAttribute) { row["selected"] = true }
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable) == .success, settable.boolValue {
            row["editable"] = true
        }
        out.append(row)
        for (i, kid) in children(el).enumerated() { walk(kid, "\(path)/\(i)", depth + 1, win) }
    }
    for (i, w) in wins.enumerated() {
        walk(w, "\(i)", 0, i)
    }
    let data = try! JSONSerialization.data(withJSONObject: out, options: [])
    FileHandle.standardOutput.write(data)
}

func postKeys(_ pid: pid_t, _ keys: [(CGKeyCode, CGEventFlags)]) {
    let src = CGEventSource(stateID: .hidSystemState)
    for (code, flags) in keys {
        for down in [true, false] {
            guard let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { fail("could not make key event") }
            e.flags = flags
            e.postToPid(pid)
            usleep(40_000)
        }
    }
}

@_silgen_name("responsibility_spawnattrs_setdisclaim")
func responsibility_spawnattrs_setdisclaim(_ attrs: UnsafeMutablePointer<posix_spawnattr_t?>, _ disclaim: Int32) -> Int32

func runDisclaimed() -> Never {
    var attrs: posix_spawnattr_t?
    posix_spawnattr_init(&attrs)
    _ = responsibility_spawnattrs_setdisclaim(&attrs, 1)
    setenv("ION_AX_DISCLAIMED", "1", 1)
    let path = Bundle.main.executablePath ?? CommandLine.arguments[0]
    let argv = CommandLine.arguments.map { strdup($0) } + [nil]
    var pid: pid_t = 0
    guard posix_spawn(&pid, path, nil, &attrs, argv, environ) == 0 else { fail("could not start ion-ax") }
    var status: Int32 = 0
    while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
    exit((status & 0x7f) == 0 ? (status >> 8) & 0xff : 1)
}

if ProcessInfo.processInfo.environment["ION_AX_DISCLAIMED"] == nil { runDisclaimed() }

let args = CommandLine.arguments
guard args.count >= 2 else { fail("usage: ax trusted|dump|press|focus|setvalue|value|key") }

switch args[1] {
case "trusted":
    print(AXIsProcessTrusted() ? "true" : "false")
case "ask":
    print(AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) ? "true" : "false")
case "dump":
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    dump()
case "press":
    guard args.count == 4 else { fail("usage: ax press <path> <label>") }
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    let el = resolve(args[2])
    let got = label(el)
    guard got == args[3] else { fail("element at \(args[2]) is '\(got)', not '\(args[3])': nothing pressed", 5) }
    if attr(el, kAXEnabledAttribute) != nil && !bool(el, kAXEnabledAttribute) { fail("'\(got)' is disabled: nothing pressed", 5) }
    let r = AXUIElementPerformAction(el, kAXPressAction as CFString)
    guard r == .success else { fail("press failed (\(r.rawValue))", 6) }
    print("pressed")
case "focus":
    guard args.count == 3 else { fail("usage: ax focus <path>") }
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    let el = resolve(args[2])
    let r = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard r == .success else { fail("focus failed (\(r.rawValue))", 6) }
    print("focused")
case "setvalue":
    guard args.count == 4 else { fail("usage: ax setvalue <path> <text>") }
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    let el = resolve(args[2])
    let role = str(el, kAXRoleAttribute)
    guard role == "AXTextArea" || role == "AXTextField" || role == "AXComboBox" else { fail("element is \(role), not a text field", 5) }
    let r = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, args[3] as CFString)
    guard r == .success else { fail("set value failed (\(r.rawValue))", 6) }
    print("set")
case "value":
    guard args.count == 3 else { fail("usage: ax value <path>") }
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    print(str(resolve(args[2]), kAXValueAttribute))
case "key":
    guard args.count == 3 else { fail("usage: ax key paste|clear|return") }
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    let (_, pid) = appElement()
    switch args[2] {
    case "paste": postKeys(pid, [(9, .maskCommand)])
    case "clear": postKeys(pid, [(0, .maskCommand), (51, [])])
    case "return": postKeys(pid, [(36, [])])
    default: fail("unknown key")
    }
    print("posted")
default:
    fail("unknown command \(args[1])")
}
