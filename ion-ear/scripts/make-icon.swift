// Draws Ion's app icon and writes Resources/AppIcon.icns (plus a 1024 px PNG for docs and installers).
// Run from ion-ear: `swift scripts/make-icon.swift`. Needs only AppKit and iconutil, both on every Mac.
//
// The design: a dark squircle with a waveform in Ion's blue (the notch's "Ion speaking" palette,
// deep 0.13/0.24/0.96 to icy 0.80/0.90/1.0), matching the waveform in the menu bar.
import AppKit

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let resources = root.appendingPathComponent("Resources")
let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("AppIcon.iconset")

func rgb(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> CGColor {
    CGColor(srgbRed: r, green: g, blue: b, alpha: a)
}

func render(_ px: Int) -> Data {
    let s = CGFloat(px)
    let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.scaleBy(x: s / 1024, y: s / 1024)

    // Apple's macOS grid: an 824 pt rounded square centred in 1024, corner radius ~185.
    let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
    let shape = CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil)

    // Soft drop shadow, as on Apple's own icons.
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 28, color: rgb(0, 0, 0, 0.35))
    ctx.addPath(shape); ctx.setFillColor(rgb(0.03, 0.04, 0.09)); ctx.fillPath()
    ctx.restoreGState()

    // Background: near-black at the bottom, deep navy at the top.
    ctx.saveGState()
    ctx.addPath(shape); ctx.clip()
    let bg = CGGradient(colorsSpace: nil, colors: [rgb(0.02, 0.03, 0.08), rgb(0.07, 0.10, 0.26)] as CFArray,
                        locations: [0, 1])!
    ctx.drawLinearGradient(bg, start: CGPoint(x: 512, y: 100), end: CGPoint(x: 512, y: 924), options: [])
    // A faint blue glow behind the waveform.
    let glow = CGGradient(colorsSpace: nil, colors: [rgb(0.20, 0.35, 1.0, 0.38), rgb(0.20, 0.35, 1.0, 0)] as CFArray,
                          locations: [0, 1])!
    ctx.drawRadialGradient(glow, startCenter: CGPoint(x: 512, y: 512), startRadius: 0,
                           endCenter: CGPoint(x: 512, y: 512), endRadius: 400, options: [])
    ctx.restoreGState()

    // Waveform: seven rounded bars, tallest in the middle, deep blue at the edges to icy at the centre.
    let heights: [CGFloat] = [150, 270, 400, 520, 400, 270, 150]
    let bar: CGFloat = 58, gap: CGFloat = 34
    let total = CGFloat(heights.count) * bar + CGFloat(heights.count - 1) * gap
    var x = 512 - total / 2
    let deep = (0.13, 0.24, 0.96), light = (0.80, 0.90, 1.0)
    for (i, h) in heights.enumerated() {
        let t = 1 - abs(Double(i) - 3) / 3 // 0 at the edges, 1 in the middle
        let lo = rgb(deep.0 + (light.0 - deep.0) * t * 0.6, deep.1 + (light.1 - deep.1) * t * 0.6,
                     deep.2 + (light.2 - deep.2) * t * 0.6)
        let hi = rgb(deep.0 + (light.0 - deep.0) * (0.4 + t * 0.6), deep.1 + (light.1 - deep.1) * (0.4 + t * 0.6),
                     deep.2 + (light.2 - deep.2) * (0.4 + t * 0.6))
        let r = CGRect(x: x, y: 512 - h / 2, width: bar, height: h)
        ctx.saveGState()
        ctx.addPath(CGPath(roundedRect: r, cornerWidth: bar / 2, cornerHeight: bar / 2, transform: nil))
        ctx.clip()
        let g = CGGradient(colorsSpace: nil, colors: [lo, hi, lo] as CFArray, locations: [0, 0.5, 1])!
        ctx.drawLinearGradient(g, start: CGPoint(x: x, y: r.minY), end: CGPoint(x: x, y: r.maxY), options: [])
        ctx.restoreGState()
        x += bar + gap
    }

    // A thin light rim along the top edge of the tile.
    ctx.saveGState()
    ctx.addPath(CGPath(roundedRect: tile.insetBy(dx: 2, dy: 2), cornerWidth: 183, cornerHeight: 183, transform: nil))
    ctx.setStrokeColor(rgb(1, 1, 1, 0.10)); ctx.setLineWidth(3); ctx.strokePath()
    ctx.restoreGState()

    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return rep.representation(using: .png, properties: [:])!
}

try? FileManager.default.removeItem(at: iconset)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
for pt in [16, 32, 128, 256, 512] {
    try render(pt).write(to: iconset.appendingPathComponent("icon_\(pt)x\(pt).png"))
    try render(pt * 2).write(to: iconset.appendingPathComponent("icon_\(pt)x\(pt)@2x.png"))
}
try render(1024).write(to: resources.appendingPathComponent("AppIcon.png"))

let p = Process()
p.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
p.arguments = ["-c", "icns", iconset.path, "-o", resources.appendingPathComponent("AppIcon.icns").path]
try p.run(); p.waitUntilExit()
guard p.terminationStatus == 0 else { fatalError("iconutil failed") }
print("Wrote Resources/AppIcon.icns and Resources/AppIcon.png")
