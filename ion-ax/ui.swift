import AppKit
import ApplicationServices
import Foundation

var target = ""

let never: Set<String> = [
    "com.apple.systempreferences", "com.apple.SecurityAgent", "com.apple.UserNotificationCenter",
    "com.apple.coreservices.uiagent", "com.apple.keychainaccess", "com.apple.Passwords",
    "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop",
    "com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "com.mitchellh.ghostty",
    "com.apple.ScriptEditor2", "com.apple.Automator", "com.anthropic.claudefordesktop", "dev.ion.ax",
]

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

func secure(_ el: AXUIElement) -> Bool {
    str(el, kAXRoleAttribute) == "AXSecureTextField" || str(el, kAXSubroleAttribute) == "AXSecureTextField"
}

func apps() {
    let rows = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map { a -> [String: Any] in
        let id = a.bundleIdentifier ?? ""
        var row: [String: Any] = ["name": a.localizedName ?? "", "app": id]
        if never.contains(id) { row["never"] = true }
        if a.isActive { row["front"] = true }
        return row
    }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: rows, options: []))
}

func appElement() -> (AXUIElement, pid_t) {
    if target.isEmpty { fail("say which app: ion-ax --app <bundle-id> \(CommandLine.arguments.dropFirst().joined(separator: " ")) (ion-ax apps lists them)") }
    if never.contains(target) { fail("ion-ax never drives \(target)", 7) }
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: target).first else {
        fail("\(target) is not running", 3)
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

func menuBar(_ app: AXUIElement) -> AXUIElement {
    guard let m = attr(app, kAXMenuBarAttribute) else { fail("no menu bar", 4) }
    return m as! AXUIElement
}

func resolve(_ path: String) -> AXUIElement {
    let (app, _) = appElement()
    let head = path.split(separator: "/").first.map(String.init) ?? ""
    let parts = path.split(separator: "/").dropFirst().compactMap { Int($0) }
    var el: AXUIElement
    if head == "m" {
        el = menuBar(app)
    } else {
        guard let first = Int(head) else { fail("bad path") }
        let wins = windows(app)
        guard first < wins.count else { fail("window \(first) is gone", 4) }
        el = wins[first]
    }
    for i in parts {
        let kids = children(el)
        guard i < kids.count else { fail("element at \(path) is gone (the window changed)", 4) }
        el = kids[i]
    }
    return el
}

func dump(menu: Bool) {
    let (app, _) = appElement()
    var wins = menu ? [] : windows(app)
    var tries = 0
    while !menu && tries < 10 {
        let count = wins.reduce(0) { $0 + children($1).count }
        if !wins.isEmpty && count > 0 { break }
        usleep(300_000); tries += 1; wins = windows(app)
    }
    var out: [[String: Any]] = []
    var budget = 30000
    func walk(_ el: AXUIElement, _ path: String, _ depth: Int, _ win: Int?) {
        if budget <= 0 || depth > 80 { return }
        budget -= 1
        let role = str(el, kAXRoleAttribute)
        var row: [String: Any] = ["path": path, "role": role]
        if let win { row["win"] = win }
        let sub = str(el, kAXSubroleAttribute); if !sub.isEmpty { row["subrole"] = sub }
        let title = str(el, kAXTitleAttribute); if !title.isEmpty { row["title"] = title }
        let desc = str(el, kAXDescriptionAttribute); if !desc.isEmpty { row["desc"] = desc }
        let ph = str(el, kAXPlaceholderValueAttribute); if !ph.isEmpty { row["placeholder"] = ph }
        let help = str(el, kAXHelpAttribute); if !help.isEmpty { row["help"] = help }
        let ident = str(el, kAXIdentifierAttribute); if !ident.isEmpty { row["id"] = ident }
        let current = str(el, "AXARIACurrent"); if !current.isEmpty && current != "false" && current != "0" { row["current"] = current }
        if !secure(el) {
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
    if menu { walk(menuBar(app), "m", 0, nil) }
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
