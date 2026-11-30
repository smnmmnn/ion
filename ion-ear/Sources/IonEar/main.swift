import AppKit

let app = NSApplication.shared
if CommandLine.arguments.contains("--notch-demo") {
    // Cycles the notch through its states with made-up levels, for working on the design.
    app.setActivationPolicy(.accessory)
    let demo = NotchDemo()
    _ = demo
    app.run()
} else if CommandLine.arguments.contains("--wake-test") {
    // Plays recorded clips through the wake detector and reports what fired.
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
