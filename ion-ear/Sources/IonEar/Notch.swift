import AppKit
import SwiftUI

/// What the notch shows. Hidden when idle; grows a chin below the notch while a conversation is open.
enum NotchState: Equatable {
    case idle, listening, userSpeaking, thinking, ionSpeaking
    /// Recording a dictation that will be typed into the focused text field.
    case dictating
}

final class NotchModel: ObservableObject {
    @Published var state: NotchState = .idle
    @Published var hovered = false
    @Published var notchSize = CGSize(width: 185, height: 32)
    @Published var lastLine = ""
    @Published var detail = ""
    @Published var hotkeyHint = ""
    var onClick: (() -> Void)?

    // Written by the audio callbacks (on main), read every frame by the waveform.
    // Not published, so audio doesn't churn the SwiftUI tree.
    var micLevel: Float = 0
    var outLevel: Float = 0
    let motion = NotchMotion()

    /// The notch grows straight down by this much, at its own width; the ribbon lives in that strip.
    static let drop: CGFloat = 24
    nonisolated static let flare: CGFloat = 6
    /// On hover it widens into a card with the details below the ribbon.
    static let expandedWidth: CGFloat = 340
    static let detailsHeight: CGFloat = 50
}

/// A borderless panel above the menu bar, centred on the notch, on every Space and over full-screen apps.
/// It ignores the mouse except while hovered, so it never steals clicks from the menu bar.
final class NotchOverlay {
    let model = NotchModel()
    private let panel: NSPanel
    private var hoverTimer: Timer?
    private var hoverSince: Date?
    private var screenFrame = NSRect.zero

    init() {
        panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 3)
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        panel.isMovable = false
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.contentView = ClickThroughHostingView(rootView: NotchView(model: model))
        layout()
        panel.orderFrontRegardless()

        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.layout() }
        }
        hoverTimer = Timer.onMain(after: 0.08, repeats: true) { [weak self] _ in self?.trackHover() }
    }

    /// The notch is the gap between the two menu-bar areas on either side of the camera.
    private func layout() {
        let screen = NSScreen.screens.first { $0.safeAreaInsets.top > 0 } ?? NSScreen.main ?? NSScreen.screens[0]
        screenFrame = screen.frame
        if screen.safeAreaInsets.top > 0, let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea {
            model.notchSize = CGSize(width: screenFrame.width - left.width - right.width, height: screen.safeAreaInsets.top)
        } else {
            // No notch: a pill of the same proportions, sitting in the menu bar.
            model.notchSize = CGSize(width: 160, height: NSStatusBar.system.thickness)
        }
        let n = model.notchSize
        let width = max(n.width, NotchModel.expandedWidth) + 2 * NotchModel.flare + 20
        let height = n.height + NotchModel.drop + NotchModel.detailsHeight + 20
        panel.setFrame(NSRect(x: screenFrame.midX - width / 2, y: screenFrame.maxY - height, width: width, height: height), display: true)
    }

    /// Polls the pointer instead of using event monitors: no permissions needed, and cheap at 12 Hz.
    private func trackHover() {
        let mouse = NSEvent.mouseLocation
        let n = model.notchSize
        let rect: NSRect
        if model.hovered {
            // Once open, stay open while the pointer is anywhere over the expanded card.
            let w = max(n.width, NotchModel.expandedWidth) + 2 * NotchModel.flare
            let h = n.height + NotchModel.drop + NotchModel.detailsHeight
            rect = NSRect(x: screenFrame.midX - w / 2, y: screenFrame.maxY - h, width: w, height: h).insetBy(dx: -6, dy: -6)
        } else {
            let h = n.height + (model.state == .idle ? 0 : NotchModel.drop) + 1
            rect = NSRect(x: screenFrame.midX - n.width / 2, y: screenFrame.maxY - h, width: n.width, height: h)
        }
        let inside = rect.contains(mouse)
        if inside && !model.hovered {
            // A short dwell, so passing through on the way to a menu doesn't pop it open.
            if hoverSince == nil { hoverSince = Date() }
            if Date().timeIntervalSince(hoverSince!) > 0.2 { setHovered(true) }
        } else if !inside {
            hoverSince = nil
            if model.hovered { setHovered(false) }
        }
    }

    private func setHovered(_ hovered: Bool) {
        model.hovered = hovered
        panel.ignoresMouseEvents = !hovered
    }

    func setState(_ state: NotchState) {
        if model.state != state { model.state = state }
    }

    func setTranscript(role: String, text: String) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        model.lastLine = (role == "user" ? "You: " : "Ion: ") + clean
    }
}

/// Lets the first click land even though Ion never becomes the active app.
private final class ClickThroughHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

// MARK: - View

private struct NotchView: View {
    @ObservedObject var model: NotchModel

    var body: some View {
        let n = model.notchSize
        let active = model.state != .idle
        let expanded = model.hovered
        // Collapsed: the notch, extended down. Hovered: a wider card with the details underneath.
        let bodyWidth = expanded ? max(n.width, NotchModel.expandedWidth) : n.width
        let height = n.height + ((active || expanded) ? NotchModel.drop : 0) + (expanded ? NotchModel.detailsHeight : 0)
        let visible = active || expanded

        VStack(spacing: 0) {
            ZStack(alignment: .top) {
                NotchShape(bottomRadius: expanded ? 18 : 12).fill(Color.black)
                VStack(spacing: 0) {
                    Color.clear.frame(height: n.height) // the camera housing
                    Wing(model: model)
                        .frame(width: n.width - 28, height: NotchModel.drop - 4)
                        .frame(height: NotchModel.drop, alignment: .top)
                    if expanded {
                        Details(model: model)
                            .padding(.horizontal, 18)
                            .padding(.bottom, 12)
                            .transition(.opacity)
                    }
                }
                .padding(.horizontal, NotchModel.flare)
            }
            .frame(width: bodyWidth + 2 * NotchModel.flare, height: height)
            .clipShape(NotchShape(bottomRadius: expanded ? 18 : 10))
            .contentShape(NotchShape(bottomRadius: expanded ? 18 : 10))
            .onTapGesture { model.onClick?() }
            .opacity(visible ? 1 : 0)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .animation(.spring(response: 0.38, dampingFraction: 0.82), value: model.state)
        .animation(.spring(response: 0.38, dampingFraction: 0.82), value: model.hovered)
    }
}

/// The notch outline: straight top that flares into the menu bar, rounded bottom corners.
private struct NotchShape: Shape {
    var bottomRadius: CGFloat
    var animatableData: CGFloat {
        get { bottomRadius }
        set { bottomRadius = newValue }
    }

    func path(in r: CGRect) -> Path {
        let f = NotchModel.flare
        let br = min(bottomRadius, r.height / 2)
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: r.minY))
        p.addQuadCurve(to: CGPoint(x: r.minX + f, y: r.minY + f), control: CGPoint(x: r.minX + f, y: r.minY))
        p.addLine(to: CGPoint(x: r.minX + f, y: r.maxY - br))
        p.addQuadCurve(to: CGPoint(x: r.minX + f + br, y: r.maxY), control: CGPoint(x: r.minX + f, y: r.maxY))
        p.addLine(to: CGPoint(x: r.maxX - f - br, y: r.maxY))
        p.addQuadCurve(to: CGPoint(x: r.maxX - f, y: r.maxY - br), control: CGPoint(x: r.maxX - f, y: r.maxY))
        p.addLine(to: CGPoint(x: r.maxX - f, y: r.minY + f))
        p.addQuadCurve(to: CGPoint(x: r.maxX, y: r.minY), control: CGPoint(x: r.maxX - f, y: r.minY))
        p.closeSubpath()
        return p
    }
}

/// Two voices, two palettes (after ElevenLabs' motion identity): silver silk for you, deep-to-icy blue for Ion.
private struct Palette {
    let deepRGB: (Double, Double, Double)
    let lightRGB: (Double, Double, Double)
    var light: Color { mix(1) }
    /// Deep at 0, light at 1. Mixed by hand: cheaper per frame than layering two strokes.
    func mix(_ t: Double) -> Color {
        Color(red: deepRGB.0 + (lightRGB.0 - deepRGB.0) * t,
              green: deepRGB.1 + (lightRGB.1 - deepRGB.1) * t,
              blue: deepRGB.2 + (lightRGB.2 - deepRGB.2) * t)
    }
    static let you = Palette(deepRGB: (0.38, 0.38, 0.38), lightRGB: (1, 1, 1))
    static let ion = Palette(deepRGB: (0.13, 0.24, 0.96), lightRGB: (0.80, 0.90, 1.0))
    static let dim = Palette(deepRGB: (0.22, 0.22, 0.22), lightRGB: (0.55, 0.55, 0.55))
}

private extension NotchState {
    var palette: Palette {
        switch self {
        case .idle: return .dim
        case .listening, .userSpeaking, .dictating: return .you
        case .thinking, .ionSpeaking: return .ion
        }
    }

    var label: String {
        switch self {
        case .idle: return "Ion"
        case .listening: return "Listening"
        case .userSpeaking: return "Hearing you"
        case .thinking: return "Working on it"
        case .ionSpeaking: return "Ion is speaking"
        case .dictating: return "Dictating"
        }
    }

    /// "Resting" motion (slow, low swell) vs "realtime" motion driven by the voice level.
    var followsVoice: Bool { self == .listening || self == .userSpeaking || self == .ionSpeaking || self == .dictating }
}

/// One frame of motion, passed to the ribbon by value. It must be a value that changes every frame:
/// a view handed the same object each time looks unchanged to SwiftUI and is never redrawn.
struct MotionFrame: Equatable {
    var level: Double = 0
    var flow: Double = 0
    var twist: Double = 0
}

/// Per-frame motion state. Speeds change with the voice, so phases are integrated rather than
/// computed from the clock: that keeps the motion continuous when the level jumps.
final class NotchMotion {
    private var current = MotionFrame()
    private var last: Date?

    func tick(_ now: Date, state: NotchState, target: Double) -> MotionFrame {
        let dt = min(0.05, last.map { now.timeIntervalSince($0) } ?? 0)
        last = now
        // Fast attack, slow release: reads as speech rather than flicker.
        current.level += (target - current.level) * (target > current.level ? 0.40 : 0.08)
        let voice = state.followsVoice ? current.level : 0
        current.flow += dt * (state == .thinking ? 3.2 : 1.1 + voice * 5)
        current.twist += dt * (state == .thinking ? 1.6 : 0.4)
        return current
    }
}

/// The ribbon below the notch, driven by one clock.
private struct Wing: View {
    @ObservedObject var model: NotchModel

    var body: some View {
        let state = model.state
        TimelineView(.animation(minimumInterval: 1 / 60, paused: state == .idle && !model.hovered)) { timeline in
            let frame = model.motion.tick(timeline.date, state: state,
                                          target: Double(state == .ionSpeaking ? model.outLevel : state.followsVoice ? model.micLevel : 0))
            Ribbon(state: state, motion: frame)
        }
    }
}

/// A silk ribbon of fine lines, each a sum of two travelling sines. A per-line offset that rolls
/// along the length gives the band thickness, so it opens and folds. Tapers to a thread at both ends.
private struct Ribbon: View {
    let state: NotchState
    let motion: MotionFrame
    private let lines = 18

    var body: some View {
        let p = state.palette
        Canvas { ctx, size in
            let voice = state.followsVoice ? motion.level : 0
            let amp: Double = state == .thinking ? 0.5 : state == .idle ? 0.12 : 0.2 + 0.7 * voice
            let thickness: Double = state == .idle ? 0.12 : 0.28 + 0.25 * voice
            let mid = size.height / 2
            let steps = 56
            for i in 0..<lines {
                let u = Double(i) / Double(lines - 1)
                let phase = u * 0.9
                let across = u - 0.5
                var path = Path()
                for s in 0...steps {
                    let fx = Double(s) / Double(steps)
                    let envelope = pow(sin(.pi * fx), 1.3)
                    let wave = 0.62 * sin(fx * 2 * .pi * 1.6 + motion.flow * 2.1 + phase)
                        + 0.38 * sin(fx * 2 * .pi * 3.1 - motion.flow * 1.3 + phase * 0.55)
                    let fold = cos(fx * 2 * .pi * 1.3 - motion.flow * 0.8 + motion.twist)
                    let y = wave * amp + across * thickness * 2 * fold
                    let point = CGPoint(x: CGFloat(fx) * size.width, y: mid - CGFloat(y * envelope) * mid)
                    s == 0 ? path.move(to: point) : path.addLine(to: point)
                }
                // Shade across the band: one face catches the light, the other falls into the deep tone.
                let c = p.mix(0.5 + 0.5 * sin(u * .pi * 1.6 + motion.twist * 0.7))
                ctx.stroke(path, with: .linearGradient(
                    Gradient(colors: [c.opacity(0), c, c, c.opacity(0)]),
                    startPoint: .zero, endPoint: CGPoint(x: size.width, y: 0)), lineWidth: 0.8)
            }
        }
    }
}

/// Shown on hover: what Ion is doing, the last thing said, and how to talk.
private struct Details: View {
    @ObservedObject var model: NotchModel

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(model.state.label)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(model.state == .idle ? Color.white : model.state.palette.light)
                Spacer()
                Text(model.state == .idle ? "\(model.hotkeyHint) or click to talk" : model.state == .dictating ? "\(model.hotkeyHint) to finish" : "\(model.hotkeyHint) to stop")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.white.opacity(0.45))
            }
            Text(model.lastLine.isEmpty ? model.detail : model.lastLine)
                .font(.system(size: 11))
                .foregroundStyle(.white.opacity(0.7))
                .lineLimit(1)
                .truncationMode(.head)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// `IonEar --notch-demo`: the overlay alone, stepping through every state with synthetic audio.
final class NotchDemo {
    private let overlay = NotchOverlay()
    private var timer: Timer?

    init() {
        overlay.model.hotkeyHint = "⌥Space"
        overlay.model.detail = "Demo · no audio"
        let steps: [(NotchState, String)] = [
            (.listening, ""), (.userSpeaking, "You: what's on my calendar this afternoon?"),
            (.thinking, ""), (.ionSpeaking, "Ion: You have two meetings, the first at three."),
            (.dictating, "Dictating: Hi Mia, thanks for the deck"), (.idle, ""),
        ]
        var index = 0
        let start = Date()
        let seconds = Double(ProcessInfo.processInfo.environment["ION_NOTCH_DEMO_STEP"] ?? "") ?? 3
        let only = ProcessInfo.processInfo.environment["ION_NOTCH_DEMO_STATE"]
        timer = Timer.onMain(after: 1 / 30, repeats: true) { [weak self] _ in
            guard let self else { return }
            let t = Date().timeIntervalSince(start)
            if only == nil, Int(t / seconds) % steps.count != index { index = Int(t / seconds) % steps.count }
            let step = only.flatMap { name in steps.first { "\($0.0)" == name } } ?? steps[index]
            self.overlay.setState(step.0)
            if !step.1.isEmpty && self.overlay.model.lastLine != step.1 { self.overlay.model.lastLine = step.1 }
            // Speech-like envelope: syllables riding on phrases.
            let speech = Float(max(0, sin(t * 2.1)) * (0.55 + 0.45 * abs(sin(t * 13))))
            self.overlay.model.micLevel = step.0 == .userSpeaking ? speech : 0.05
            self.overlay.model.outLevel = step.0 == .ionSpeaking ? speech : 0
        }
    }
}
