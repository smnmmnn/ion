import AppKit

let app = NSApplication.shared
if CommandLine.arguments.contains("--notch-demo") {
    app.setActivationPolicy(.accessory)
    let demo = NotchDemo()
    _ = demo
    app.run()
} else if CommandLine.arguments.contains("--wake-test") {
    app.setActivationPolicy(.prohibited)
    let test = WakeTest(arguments: CommandLine.arguments)
    test.run()
    app.run()
} else {
    let controller = AppController()
    app.delegate = controller
    app.setActivationPolicy(.accessory)
    app.run()
}
