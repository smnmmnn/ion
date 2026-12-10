import AppKit

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let resources = root.appendingPathComponent("Resources")
let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("AppIcon.iconset")

func rgb(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> CGColor {
    CGColor(srgbRed: r, green: g, blue: b, alpha: a)
}

func glyph(center c: CGPoint, k: CGFloat, flip: Bool) -> CGPath {
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: c.x + (x - 57.5) * k, y: c.y + (flip ? -1 : 1) * (y - 119) * k)
    }
    func rounded(_ points: [CGPoint], _ r: CGFloat, into path: CGMutablePath) {
        let n = points.count
        path.move(to: CGPoint(x: (points[n - 1].x + points[0].x) / 2, y: (points[n - 1].y + points[0].y) / 2))
        for i in 0..<n {
            path.addArc(tangent1End: points[i], tangent2End: points[(i + 1) % n], radius: r)
        }
        path.closeSubpath()
    }
    let path = CGMutablePath()
    rounded([pt(47, 27), pt(84, 27), pt(84, 61), pt(47, 61)], 5 * k, into: path)
    rounded([pt(48, 84), pt(83, 84), pt(83, 131), pt(66, 145),
             pt(66, 211), pt(31, 211), pt(31, 164), pt(48, 152)], 4.5 * k, into: path)
    return path
}

func render(_ px: Int) -> Data {
    let s = CGFloat(px)
    let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.scaleBy(x: s / 1024, y: s / 1024)

    let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
    let shape = CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil)

    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 28, color: rgb(0, 0, 0, 0.35))
    ctx.addPath(shape); ctx.setFillColor(rgb(0, 0, 0)); ctx.fillPath()
    ctx.restoreGState()

    ctx.setFillColor(rgb(1, 1, 1))
    ctx.addPath(glyph(center: CGPoint(x: 512, y: 512), k: 2.7, flip: true))
    ctx.fillPath()

    ctx.saveGState()
    ctx.addPath(CGPath(roundedRect: tile.insetBy(dx: 2, dy: 2), cornerWidth: 183, cornerHeight: 183, transform: nil))
    ctx.setStrokeColor(rgb(1, 1, 1, 0.12)); ctx.setLineWidth(3); ctx.strokePath()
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

let phone = root.deletingLastPathComponent().appendingPathComponent("ion-core/phone")
let phoneGlyph = glyph(center: CGPoint(x: 90, y: 90), k: 2.7 * 180 / 824, flip: false)

func f(_ v: CGFloat) -> String { String(format: "%.2f", v) }
var d = ""
phoneGlyph.applyWithBlock { e in
    let p = e.pointee.points
    switch e.pointee.type {
    case .moveToPoint: d += "M\(f(p[0].x)) \(f(p[0].y))"
    case .addLineToPoint: d += "L\(f(p[0].x)) \(f(p[0].y))"
    case .addQuadCurveToPoint: d += "Q\(f(p[0].x)) \(f(p[0].y)) \(f(p[1].x)) \(f(p[1].y))"
    case .addCurveToPoint: d += "C\(f(p[0].x)) \(f(p[0].y)) \(f(p[1].x)) \(f(p[1].y)) \(f(p[2].x)) \(f(p[2].y))"
    case .closeSubpath: d += "Z"
    @unknown default: break
    }
}
let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 180 180\"><rect width=\"180\" height=\"180\" fill=\"#000\"/><path fill=\"#fff\" d=\"\(d)\"/></svg>\n"
try svg.write(to: phone.appendingPathComponent("icon.svg"), atomically: true, encoding: .utf8)

let pctx = CGContext(data: nil, width: 180, height: 180, bitsPerComponent: 8, bytesPerRow: 0,
                     space: CGColorSpace(name: CGColorSpace.sRGB)!,
                     bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
pctx.setFillColor(rgb(0, 0, 0)); pctx.fill(CGRect(x: 0, y: 0, width: 180, height: 180))
pctx.translateBy(x: 0, y: 180); pctx.scaleBy(x: 1, y: -1)
pctx.setFillColor(rgb(1, 1, 1)); pctx.addPath(phoneGlyph); pctx.fillPath()
try NSBitmapImageRep(cgImage: pctx.makeImage()!).representation(using: .png, properties: [:])!
    .write(to: phone.appendingPathComponent("icon.png"))
print("Wrote ion-core/phone/icon.svg and ion-core/phone/icon.png")
