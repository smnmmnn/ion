import AppKit
import Observation
import SwiftUI

// The task overview: a desktop window listing Ion's tasks, for when the user is at the screen.
// Data comes from ion-core's GET /tasks/overview (shaped in ion-core/src/overview.ts); "Open
// Session" calls POST /tasks/<id>/show, the same handover as saying "my controls".

// MARK: Data

nonisolated struct TaskRow: Decodable, Identifiable, Hashable, Sendable {
    struct Decision: Decodable, Hashable, Sendable {
        let id: String
        let question: String
        let options: [String]
    }

    let id: String
    let title: String
    let project: String
    let folder: String
    let status: String // running | waiting_decision | done | failed | cancelled
    let group: String // needs_you | running | recent
    let detail: String
    let createdAt: String
    let updatedAt: String
    let costUsd: Double?
    let opensAs: String? // session | handover | nil (no session yet)
    let decision: Decision?
    let instructions: String
    let result: String?
    let followUpsQueued: Int

    var updated: Date { Self.parse(updatedAt) }
    var created: Date { Self.parse(createdAt) }

    private static func parse(_ s: String) -> Date {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s)) ?? (try? Date.ISO8601FormatStyle().parse(s)) ?? .distantPast
    }
}

nonisolated struct TaskOverviewData: Decodable, Sendable {
    struct Counts: Decodable, Sendable {
        let needs_you: Int
        let running: Int
        let recent: Int
    }
    let generatedAt: String
    let counts: Counts
    let tasks: [TaskRow]
}

/// Where the window gets its tasks: ion-core over HTTP, or made-up ones for the demo.
protocol TaskSource {
    func load(_ done: @escaping @MainActor (Result<TaskOverviewData, Error>) -> Void)
    func show(_ id: String, _ done: @escaping @MainActor (Result<String, Error>) -> Void)
}

final class CoreTaskSource: TaskSource {
    private let session = URLSession(configuration: .ephemeral)

    private func request(_ path: String, method: String = "GET") -> URLRequest {
        var r = URLRequest(url: Config.coreURL.appendingPathComponent(path))
        r.httpMethod = method
        r.timeoutInterval = 15
        r.setValue("Bearer \(Config.token)", forHTTPHeaderField: "Authorization")
        return r
    }

    func load(_ done: @escaping @MainActor (Result<TaskOverviewData, Error>) -> Void) {
        session.dataTask(with: request("tasks/overview")) { data, response, error in
            let result: Result<TaskOverviewData, Error>
            if let error {
                result = .failure(error)
            } else if (response as? HTTPURLResponse)?.statusCode == 200, let data {
                result = Result { try JSONDecoder().decode(TaskOverviewData.self, from: data) }
            } else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                result = .failure(NSError(domain: "ion", code: code, userInfo: [NSLocalizedDescriptionKey: code == 404 ? "This ion-core is too old for the task window; restart it." : "ion-core answered \(code)"]))
            }
            DispatchQueue.main.async { done(result) }
        }.resume()
    }

    func show(_ id: String, _ done: @escaping @MainActor (Result<String, Error>) -> Void) {
        session.dataTask(with: request("tasks/\(id)/show", method: "POST")) { data, _, error in
            let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let result: Result<String, Error>
            if let error { result = .failure(error) }
            else if let message = obj?["error"] as? String { result = .failure(NSError(domain: "ion", code: 0, userInfo: [NSLocalizedDescriptionKey: message])) }
            else { result = .success(obj?["note"] as? String ?? "Opened in your terminal.") }
            DispatchQueue.main.async { done(result) }
        }.resume()
    }
}

// MARK: Model

@Observable
final class TaskOverviewModel {
    var tasks: [TaskRow] = []
    var counts = TaskOverviewData.Counts(needs_you: 0, running: 0, recent: 0)
    var selection: String?
    var filter = ""
    var problem: String?
    var banner: String?
    /// Ticks with each poll so relative times ("2 min ago") stay current.
    var now = Date()

    @ObservationIgnored private let source: TaskSource
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var bannerTimer: Timer?

    init(source: TaskSource) {
        self.source = source
    }

    var selected: TaskRow? { tasks.first { $0.id == selection } }

    func visible(_ group: String) -> [TaskRow] {
        let words = filter.lowercased().split(separator: " ")
        return tasks.filter { t in
            t.group == group && words.allSatisfy { w in "\(t.title) \(t.project) \(t.detail)".lowercased().contains(w) }
        }
    }

    /// Polls while the window is open; nothing runs while it's closed.
    func start() {
        refresh()
        timer?.invalidate()
        timer = Timer.onMain(after: 2, repeats: true) { [weak self] _ in self?.refresh() }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }

    func refresh() {
        source.load { [weak self] result in
            guard let self else { return }
            self.now = Date()
            switch result {
            case .success(let data):
                self.tasks = data.tasks
                self.counts = data.counts
                self.problem = nil
                if self.selection == nil || !data.tasks.contains(where: { $0.id == self.selection }) {
                    self.selection = data.tasks.first?.id
                }
            case .failure(let error):
                self.problem = "Can't reach ion-core: \(error.localizedDescription)"
            }
        }
    }

    func open(_ id: String?) {
        guard let task = tasks.first(where: { $0.id == id }) else { return }
        guard task.opensAs != nil else {
            flash("That task hasn't started its session yet.")
            return
        }
        source.show(task.id) { [weak self] result in
            switch result {
            case .success(let note): self?.flash(note)
            case .failure(let error): self?.flash(error.localizedDescription)
            }
        }
    }

    func revealFolder(_ id: String?) {
        guard let task = tasks.first(where: { $0.id == id }) else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: task.folder)])
    }

    func copySummary(_ id: String?) {
        guard let task = tasks.first(where: { $0.id == id }) else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(task.result ?? task.detail, forType: .string)
        flash("Copied.")
    }

    private func flash(_ text: String) {
        banner = text
        bannerTimer?.invalidate()
        bannerTimer = Timer.onMain(after: 5, repeats: false) { [weak self] _ in self?.banner = nil }
    }
}

// MARK: Views

private struct StatusStyle {
    let symbol: String
    let color: Color
    let label: String

    init(_ status: String) {
        switch status {
        case "running": (symbol, color, label) = ("circle.dotted.circle", .blue, "Running")
        case "waiting_decision": (symbol, color, label) = ("questionmark.circle.fill", .orange, "Needs you")
        case "with_you": (symbol, color, label) = ("person.crop.circle", .purple, "On your screen")
        case "done": (symbol, color, label) = ("checkmark.circle.fill", .green, "Done")
        case "failed": (symbol, color, label) = ("exclamationmark.triangle.fill", .red, "Failed")
        default: (symbol, color, label) = ("minus.circle", .secondary, "Cancelled")
        }
    }
}

private func ago(_ date: Date, now: Date) -> String {
    let s = Int(now.timeIntervalSince(date))
    if s < 60 { return "just now" }
    if s < 3600 { return "\(s / 60) min ago" }
    if s < 86_400 { return "\(s / 3600) h ago" }
    return date.formatted(.dateTime.month(.abbreviated).day())
}

private struct StatusIcon: View {
    let status: String
    var body: some View {
        let style = StatusStyle(status)
        Image(systemName: style.symbol)
            .foregroundStyle(style.color)
            .symbolEffect(.rotate, options: .repeating, isActive: status == "running")
            .frame(width: 18)
            .help(style.label)
    }
}

private struct TaskRowView: View {
    let task: TaskRow
    let now: Date
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusIcon(status: task.status)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text(task.title).font(.body.weight(.medium)).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(ago(task.updated, now: now)).font(.caption).foregroundStyle(.secondary).monospacedDigit()
                }
                HStack(spacing: 6) {
                    Text(task.project)
                        .font(.caption2.weight(.medium))
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(.quaternary, in: Capsule())
                    Text(task.detail).font(.caption).foregroundStyle(task.status == "failed" ? .red : .secondary).lineLimit(1)
                }
            }
        }
        .padding(.vertical, 3)
    }
}

private struct TaskDetailView: View {
    let task: TaskRow
    let now: Date
    let model: TaskOverviewModel

    var body: some View {
        let style = StatusStyle(task.status)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(task.title).font(.title2.weight(.semibold)).textSelection(.enabled)
                    HStack(spacing: 8) {
                        Label(style.label, systemImage: style.symbol).foregroundStyle(style.color)
                        Text("·").foregroundStyle(.tertiary)
                        Text(task.project)
                        Text("·").foregroundStyle(.tertiary)
                        Text("updated \(ago(task.updated, now: now))")
                        if let cost = task.costUsd {
                            Text("·").foregroundStyle(.tertiary)
                            Text(cost, format: .currency(code: "USD").precision(.fractionLength(2)))
                        }
                    }
                    .font(.callout).foregroundStyle(.secondary)
                    Text(task.folder).font(.caption.monospaced()).foregroundStyle(.tertiary).textSelection(.enabled)
                }

                if let d = task.decision {
                    GroupBox {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Wants to \(d.question)").font(.body.weight(.medium))
                            Text("Answer by voice or with a nod. Options: \(d.options.joined(separator: ", ")).")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    } label: {
                        Label("Waiting for you", systemImage: "questionmark.circle.fill").foregroundStyle(.orange)
                    }
                }

                HStack {
                    Button {
                        model.open(task.id)
                    } label: {
                        Label("Open Session", systemImage: "terminal")
                    }
                    .keyboardShortcut("o", modifiers: .command)
                    .disabled(task.opensAs == nil)
                    Button("Show Folder") { model.revealFolder(task.id) }
                    Button("Copy Summary") { model.copySummary(task.id) }
                }
                if task.opensAs == "handover" {
                    Text("Still running: it moves to your terminal and keeps going there, with you steering. Say \"your controls\" to hand it back.")
                        .font(.caption).foregroundStyle(.secondary)
                }

                section("Asked", task.instructions)
                if task.followUpsQueued > 0 {
                    Text("\(task.followUpsQueued) follow-up\(task.followUpsQueued == 1 ? "" : "s") queued").font(.caption).foregroundStyle(.secondary)
                }
                if let result = task.result { section(task.status == "failed" ? "Error" : "Result", result) }
                else if task.status == "running" { section("Now", task.detail) }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func section(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title.uppercased()).font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
            Text(text).font(.callout).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct TaskOverviewView: View {
    @Bindable var model: TaskOverviewModel
    @FocusState private var filterFocused: Bool

    private let groups = [("needs_you", "Needs you"), ("running", "Running"), ("recent", "Recent")]

    var body: some View {
        NavigationSplitView {
            VStack(spacing: 0) {
                TextField("Filter tasks", text: $model.filter)
                    .textFieldStyle(.roundedBorder)
                    .focused($filterFocused)
                    .padding(8)
                List(selection: $model.selection) {
                    ForEach(groups, id: \.0) { key, label in
                        let rows = model.visible(key)
                        if !rows.isEmpty {
                            Section("\(label) (\(rows.count))") {
                                ForEach(rows) { TaskRowView(task: $0, now: model.now).tag($0.id) }
                            }
                        }
                    }
                }
                .contextMenu(forSelectionType: String.self) { ids in
                    Button("Open Session") { model.open(ids.first) }
                    Button("Show Folder") { model.revealFolder(ids.first) }
                    Button("Copy Summary") { model.copySummary(ids.first) }
                } primaryAction: { ids in
                    // Double-click or Return.
                    model.open(ids.first)
                }
                .overlay {
                    if model.tasks.isEmpty && model.problem == nil {
                        ContentUnavailableView("No tasks yet", systemImage: "tray", description: Text("Ask Ion to do something and it shows up here."))
                    }
                }
            }
            .navigationSplitViewColumnWidth(min: 300, ideal: 360)
        } detail: {
            if let task = model.selected {
                TaskDetailView(task: task, now: model.now, model: model)
            } else {
                ContentUnavailableView("Select a task", systemImage: "list.bullet.rectangle")
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let line = model.problem ?? model.banner {
                Text(line)
                    .font(.callout)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(model.problem != nil ? AnyShapeStyle(Color.red.opacity(0.15)) : AnyShapeStyle(.bar))
            }
        }
        .background {
            Button("") { filterFocused = true }.keyboardShortcut("f", modifiers: .command).hidden()
        }
    }
}

// MARK: Window

/// The task window, made on first use and kept. Polls ion-core only while it's on screen.
final class TaskOverviewWindow: NSObject, NSWindowDelegate {
    let model: TaskOverviewModel
    private var window: NSWindow?

    init(source: TaskSource = CoreTaskSource()) {
        model = TaskOverviewModel(source: source)
    }

    func makeWindow() -> NSWindow {
        if let window { return window }
        let w = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 900, height: 580),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false
        )
        w.title = "Ion Tasks"
        w.isReleasedWhenClosed = false
        w.contentView = NSHostingView(rootView: TaskOverviewView(model: model))
        w.setFrameAutosaveName("IonTasks")
        w.center()
        w.delegate = self
        window = w
        return w
    }

    func show() {
        let w = makeWindow()
        model.start()
        // Ion is a menu-bar app. While this window is open it shows in the Dock and Cmd-Tab like
        // any other app, so it can be found again behind other windows; closing it hides Ion again.
        NSApp.setActivationPolicy(.regular)
        NSApp.activate()
        w.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        model.stop()
        NSApp.setActivationPolicy(.accessory)
    }
}

// MARK: Demo

/// Made-up tasks for `--tasks-demo` and `--tasks-snapshot`, so the window can be designed without ion-core.
final class DemoTaskSource: TaskSource {
    private func iso(_ minutesAgo: Double) -> String {
        Date().addingTimeInterval(-minutesAgo * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    private func row(_ id: String, _ title: String, _ project: String, _ status: String, _ group: String, _ detail: String, _ minutes: Double,
                     opens: String? = "session", cost: Double? = nil, decision: TaskRow.Decision? = nil, result: String? = nil) -> TaskRow {
        TaskRow(id: id, title: title, project: project, folder: "/Users/you/Dev/\(project)", status: status, group: group, detail: detail,
                createdAt: iso(minutes + 12), updatedAt: iso(minutes), costUsd: cost, opensAs: opens, decision: decision,
                instructions: "\(title). Work on your own and summarise what you did.", result: result, followUpsQueued: 0)
    }

    func load(_ done: @escaping @MainActor (Result<TaskOverviewData, Error>) -> Void) {
        let tasks = [
            row("t42", "Push the login fix", "webapp", "waiting_decision", "needs_you", "Wants to push branch login-fix to origin", 1, opens: "handover", cost: 0.41,
                decision: .init(id: "d7", question: "push branch login-fix to origin", options: ["yes", "no"])),
            row("t43", "Draft reply to the Q4 planning email", "inbox", "running", "running", "reading the thread in Gmail", 0.3, opens: "handover"),
            row("t41", "Find why the nightly build is slow", "ion", "running", "running", "running npm test", 4, opens: "handover", cost: 0.88),
            row("t40", "Summarise LinkedIn messages", "linkedin", "done", "recent", "Three unread: two recruiters, one intro request from a founder.", 18, cost: 0.22,
                result: "Three unread messages. Two are recruiters; one is an intro request you may want to answer."),
            row("t39", "Upgrade the Swift toolchain", "ion", "failed", "recent", "xcodebuild: no such SDK macosx26.2", 52, cost: 1.10,
                result: "xcodebuild: no such SDK macosx26.2"),
            row("t38", "Add dark mode to the settings page", "webapp", "done", "recent", "Added a theme toggle and tests; all passing.", 140, cost: 2.35,
                result: "Added a theme toggle to settings, stored in local storage, with tests. All 48 tests pass."),
            row("t37", "Book a table for Friday", "personal", "cancelled", "recent", "Cancelled", 60 * 26),
        ]
        let counts = TaskOverviewData.Counts(needs_you: 1, running: 2, recent: 4)
        done(.success(TaskOverviewData(generatedAt: iso(0), counts: counts, tasks: tasks)))
    }

    func show(_ id: String, _ done: @escaping @MainActor (Result<String, Error>) -> Void) {
        done(.success("Demo: would open \(id) in your terminal."))
    }
}

enum TaskOverviewDemo {
    /// `IonEar --tasks-demo`: the window with made-up tasks. Add `--live` to read from ion-core instead.
    static func run(live: Bool) -> TaskOverviewWindow {
        let window = TaskOverviewWindow(source: live ? CoreTaskSource() : DemoTaskSource())
        window.show()
        return window
    }

    /// `IonEar --tasks-snapshot out.png [--live]`: renders the window to a PNG and quits. For design reviews and docs.
    static func snapshot(to path: String, live: Bool) -> TaskOverviewWindow {
        let controller = TaskOverviewWindow(source: live ? CoreTaskSource() : DemoTaskSource())
        let window = controller.makeWindow()
        controller.model.refresh()
        if !live { controller.model.selection = "t42" }
        window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
        window.orderFrontRegardless()
        _ = Timer.onMain(after: live ? 2 : 1, repeats: false) { _ in
            guard let view = window.contentView?.superview ?? window.contentView,
                  let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { exit(1) }
            view.cacheDisplay(in: view.bounds, to: rep)
            do {
                try rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
                print("wrote \(path)")
                exit(0)
            } catch {
                print("could not write \(path): \(error)")
                exit(1)
            }
        }
        return controller
    }
}
