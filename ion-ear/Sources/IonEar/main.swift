import AppKit

let app = NSApplication.shared
if CommandLine.arguments.contains("--notch-demo") {
    app.setActivationPolicy(.accessory)
    let demo = NotchDemo()
    _ = demo
    app.run()
} else if CommandLine.arguments.contains("--tasks-demo") {
    app.setActivationPolicy(.regular)
    let window = TaskOverviewDemo.run(live: CommandLine.arguments.contains("--live"))
    _ = window
    app.run()
} else if let i = CommandLine.arguments.firstIndex(of: "--tasks-snapshot"), i + 1 < CommandLine.arguments.count {
    app.setActivationPolicy(.accessory)
    let window = TaskOverviewDemo.snapshot(to: CommandLine.arguments[i + 1], live: CommandLine.arguments.contains("--live"))
    _ = window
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
