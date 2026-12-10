// ion-ax: the one helper Ion uses for what macOS guards (Accessibility, Full Disk Access, Contacts).
// ./ion builds and signs it into ~/.ion/bin/ion-ax. It relaunches itself as its own responsible
// process, so macOS asks about ion-ax alone, whoever runs it.
//
//   ion-ax trusted | ask              Accessibility allowed? ask lists ion-ax in System Settings
//   ion-ax dump                       JSON of every element in Grok Bot's windows
//   ion-ax press <path> <label>       AXPress, only if the element's label is exactly <label>
//   ion-ax focus <path>               set AXFocused
//   ion-ax setvalue <path> <text>     set a text field's value (never secure fields)
//   ion-ax value <path>               print AXValue
//   ion-ax key <paste|clear|return>   post keys to Grok Bot only
//   ion-ax messages <sql>             run one query on ~/Library/Messages/chat.db, read-only, as JSON
//   ion-ax contacts <name>            people whose name contains <name>, with their phones and emails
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

let args = CommandLine.arguments
guard args.count >= 2 else { fail("usage: ion-ax trusted|ask|dump|press|focus|setvalue|value|key|messages|contacts") }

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
case "messages":
    guard args.count == 3 else { fail("usage: ion-ax messages <sql>") }
    messages(args[2])
case "contacts":
    guard args.count == 3 else { fail("usage: ion-ax contacts <name>") }
    contacts(args[2])
default:
    fail("unknown command \(args[1])")
}
