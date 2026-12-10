// ion-ax: the one helper Ion uses for what macOS guards (Accessibility, Full Disk Access, Contacts, Microphone).
// ./ion builds and signs it into ~/.ion/bin/ion-ax. It relaunches itself as its own responsible
// process, so macOS asks about ion-ax alone, whoever runs it.
//
//   ion-ax trusted | ask              Accessibility allowed? ask lists ion-ax in System Settings
//   ion-ax apps                       running apps with their bundle ids, and the ones it never drives
//   ion-ax --app <bundle-id> dump     JSON of every element in that app's windows (dump menu: its menu bar)
//   ion-ax --app <id> press <path> <label>   AXPress, only if the element's label is exactly <label>
//   ion-ax --app <id> focus <path>           set AXFocused
//   ion-ax --app <id> setvalue <path> <text> set a text field's value (never password fields)
//   ion-ax --app <id> value <path>           print AXValue (never password fields)
//   ion-ax --app <id> key <paste|clear|return>   post keys to that app only
//   Paths are window index then child indexes (0/3/1), or m/... for the menu bar.
//   Apps in `never` (System Settings, password managers, terminals, Claude) are refused.
//   ion-ax messages <sql>             run one query on ~/Library/Messages/chat.db, read-only, as JSON
//   ion-ax contacts <name>            people whose name contains <name>, with their phones and emails
//   ion-ax record <file.caf> [max] [silence]   after 2.5 s (Ion steps aside) a tone, then record the default mic
//                                     until <silence> seconds of quiet after speech; exit 9 if no speech in 15 s
import AppKit
import ApplicationServices
import Foundation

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

var args = CommandLine.arguments
if args.count >= 3 && args[1] == "--app" {
    target = args[2]
    args.removeSubrange(1...2)
}
guard args.count >= 2 else { fail("usage: ion-ax trusted|ask|apps|messages|contacts|record, or ion-ax --app <bundle-id> dump|press|focus|setvalue|value|key") }

switch args[1] {
case "trusted":
    print(AXIsProcessTrusted() ? "true" : "false")
case "ask":
    print(AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) ? "true" : "false")
case "apps":
    apps()
case "dump":
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    dump(menu: args.count == 3 && args[2] == "menu")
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
    if secure(el) { fail("that is a password field: nothing set", 5) }
    let r = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, args[3] as CFString)
    guard r == .success else { fail("set value failed (\(r.rawValue))", 6) }
    print("set")
case "value":
    guard args.count == 3 else { fail("usage: ax value <path>") }
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    let el = resolve(args[2])
    if secure(el) { fail("that is a password field: not read", 5) }
    print(str(el, kAXValueAttribute))
case "key":
    guard args.count == 3 else { fail("usage: ax key paste|clear|return") }
    if !AXIsProcessTrusted() { fail("no Accessibility permission", 2) }
    let (app, pid) = appElement()
    if let f = attr(app, kAXFocusedUIElementAttribute), secure(f as! AXUIElement) { fail("the focused field is a password field: nothing typed", 5) }
    switch args[2] {
    case "paste": postKeys(pid, [(9, .maskCommand)])
    case "clear": postKeys(pid, [(0, .maskCommand), (51, [])])
    case "return": postKeys(pid, [(36, [])])
    default: fail("unknown key")
    }
    print("posted")
case "messages":
    guard args.count == 3 else { fail("usage: ion-ax messages <sql>") }
    messages(args[2])
case "record":
    guard args.count >= 3 else { fail("usage: ion-ax record <file.caf> [max seconds] [silence seconds]") }
    record(args[2], maxSeconds: args.count > 3 ? Double(args[3]) ?? 120 : 120, silence: args.count > 4 ? Double(args[4]) ?? 3 : 3, waitForSpeech: 15, lead: 2.5)
case "contacts":
    guard args.count == 3 else { fail("usage: ion-ax contacts <name>") }
    contacts(args[2])
default:
    fail("unknown command \(args[1])")
}
