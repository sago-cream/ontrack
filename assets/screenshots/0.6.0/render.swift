import AppKit
import ImageIO

// Run with swift render.swift from this directory. Coordinates use a top-left origin.
func color(_ hex: Int) -> NSColor {
  NSColor(
    srgbRed: CGFloat(hex >> 16) / 255, green: CGFloat((hex >> 8) & 255) / 255,
    blue: CGFloat(hex & 255) / 255, alpha: 1)
}
func canvas(_ width: Int, _ height: Int, _ name: String, draw: (CGContext) -> Void) {
  let ctx = CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8,
    bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  ctx.translateBy(x: 0, y: CGFloat(height))
  ctx.scaleBy(x: 1, y: -1)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
  draw(ctx)
  NSGraphicsContext.restoreGraphicsState()
  let url = URL(fileURLWithPath: name + ".png")
  try! FileManager.default.createDirectory(
    at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  let file = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
  CGImageDestinationAddImage(file, ctx.makeImage()!, nil)
  precondition(CGImageDestinationFinalize(file))
}
func photo(_ file: String, _ rect: CGRect) {
  let img = NSImage(contentsOfFile: file + ".png")!
  img.draw(
    in: rect, from: .zero, operation: .copy, fraction: 1, respectFlipped: true,
    hints: [.interpolation: NSImageInterpolation.high])
}
func label(
  _ string: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ ink: NSColor, _ maxWidth: CGFloat
) {
  let s = string as NSString
  var pt = size
  while true {
    let font = NSFont.systemFont(ofSize: pt, weight: .bold)
    let attrs: [NSAttributedString.Key: Any] = [
      .font: font, .foregroundColor: ink, .kern: -pt * 0.025,
    ]
    if s.size(withAttributes: attrs).width <= maxWidth {
      s.draw(at: CGPoint(x: x, y: y), withAttributes: attrs)
      return
    }
    pt -= 1
  }
}
let names = ["01-trains", "02-widgets", "03-transfer", "04-share", "05-delay"]
let zh = [
  ["打開就有", "下一班車", "自動定位，預測常去的車站"],
  ["連 App 都", "不用開", "在主畫面比較班次和票價"],
  ["轉乘更快", "也幫你找", "在哪換車、等多久，一目了然"],
  ["一鍵分享", "抵達時間", "選好車次，訊息就寫好了"],
  ["火車誤點", "即時更新", "直接看預計幾點到"],
]
let en = [
  ["Your next train", "at a glance", "OnTrack finds your station and learns your routes."],
  ["Check trains", "without a tap", "Compare departures on your Home Screen."],
  ["Get there sooner", "with a transfer", "See where to change and how long you have."],
  ["Share your ETA", "in one tap", "Pick a train and your message is ready."],
  ["Live delays", "Updated ETAs", "Check the latest arrival time before you leave."],
]
let blue = color(0x357DE9)
let deep = color(0x1858B8)
let navy = color(0x0F172A)
let ice = color(0xE1ECFC)
let sky = color(0xA9CCFF)
let iconFile = "../../../apps/ios/OnTrack/Assets.xcassets/AppIcon.appiconset/icon-1024"

func panel(_ rect: CGRect, radius: CGFloat = 76, fill: NSColor = .white, content: () -> Void) {
  let ctx = NSGraphicsContext.current!.cgContext
  let path = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
  ctx.saveGState()
  ctx.setShadow(
    offset: CGSize(width: 0, height: -18), blur: 45, color: navy.withAlphaComponent(0.16).cgColor)
  fill.setFill()
  path.fill()
  ctx.restoreGState()
  ctx.saveGState()
  path.addClip()
  content()
  ctx.restoreGState()
}

func track(_ index: Int, _ width: CGFloat, _ y: CGFloat, _ bg: NSColor, _ tint: NSColor) {
  let rail = NSBezierPath()
  rail.move(to: CGPoint(x: 0, y: y))
  rail.line(to: CGPoint(x: width * 0.65, y: y))
  rail.curve(
    to: CGPoint(x: width * 0.84, y: y - 108),
    controlPoint1: CGPoint(x: width * 0.74, y: y),
    controlPoint2: CGPoint(x: width * 0.75, y: y - 108))
  rail.line(to: CGPoint(x: width, y: y - 108))
  tint.setStroke()
  rail.lineWidth = 14
  rail.stroke()
  for j in names.indices {
    let r: CGFloat = index == j ? 35 : 22
    let stop = NSBezierPath(
      ovalIn: CGRect(
        x: width * (0.1 + CGFloat(j) * 0.112) - r, y: y - r, width: r * 2, height: r * 2))
    (index == j ? tint : bg).setFill()
    stop.fill()
    stop.lineWidth = 12
    stop.stroke()
  }
}

func poster(_ i: Int, english: Bool, pad: Bool = false) -> String {
  let output = "store/" + (english ? "en-US" : "zh-Hant") + (pad ? "/iPad/" : "/iPhone/") + names[i]
  let lang = english ? "en" : "zh"
  let source = "source/otstore-" + (pad ? "pad-" : "phone-") + lang + "-"
  let w: CGFloat = pad ? 2064 : 1320
  let h: CGFloat = pad ? 2752 : 2868
  canvas(Int(w), Int(h), output) { ctx in
    let bg = [deep, ice, navy, deep, ice][i]
    let ink = i == 1 || i == 4 ? navy : NSColor.white
    let accent = [NSColor.white, deep, sky, NSColor.white, deep][i]
    bg.setFill()
    CGRect(x: 0, y: 0, width: w, height: h).fill()
    if i == 0 && !pad {
      let icon = CGRect(x: 96, y: 86, width: 100, height: 100)
      panel(icon, radius: 23) { photo(iconFile, icon) }
      label(english ? "OnTrack  /  Taiwan Railways" : "OnTrack  /  台鐵時刻表", 228, 97, 58, ink, 990)
    }
    let titles = (english ? en : zh)[i]
    let x: CGFloat = pad ? 156 : 96
    let y: CGFloat = pad ? 56 : (i == 0 ? 248 : 126)
    let size: CGFloat = pad ? 159 : (english ? 132 : 182)
    let step: CGFloat = pad ? 192 : (english ? 183 : 215)
    label(titles[0], x, y, size, ink, w - 2 * x)
    label(titles[1], x, y + step, size, accent, w - 2 * x)
    if !pad {
      label(titles[2], x, y + step * 2 + 50, english ? 49 : 60, ink, w - 2 * x)
    }
    track(i, w, pad ? 555 : 1000, bg, [sky, blue, blue, sky, blue][i])
    func crop(_ scene: String, _ top: CGFloat, _ offset: CGFloat, _ height: CGFloat) {
      let rect = CGRect(x: 62, y: top, width: w - 124, height: height)
      let scale = rect.width / 1320
      panel(rect) {
        photo(
          source + scene,
          CGRect(x: rect.minX, y: top - offset * scale, width: rect.width, height: 2868 * scale))
      }
    }
    if pad {
      func tabletCrop(_ scene: String, _ y: CGFloat, _ offset: CGFloat, _ height: CGFloat) {
        let scale: CGFloat = 1814 / 1100
        panel(CGRect(x: 125, y: y, width: 1814, height: height)) {
          photo(
            source + scene,
            CGRect(
              x: (w - 2064 * scale) / 2, y: y - offset * scale, width: 2064 * scale,
              height: 2752 * scale))
        }
      }
      switch i {
      case 0:
        tabletCrop("direct", 700, 178, 460)
        tabletCrop("direct", 1240, 1860, 1400)
      case 1:
        for (j, widget) in ["widget", "routes"].enumerated() {
          let rect = CGRect(
            x: 172, y: 780 + CGFloat(j) * 947, width: 1720, height: 1720 * 170 / 364)
          panel(rect, radius: 110) { photo("source/" + lang + "-" + widget, rect) }
        }
      case 2:
        tabletCrop("transfer", 700, 1545, 1950)
      case 3:
        tabletCrop("transfer", 700, 1640, 840)
        tabletCrop("transfer", 1610, 2475, 355)
        panel(
          CGRect(x: 125, y: 2070, width: english ? 980 : 580, height: 220), radius: 105, fill: ice
        ) {
          label(english ? "When do you get in?" : "幾點到？", 205, 2120, 92, navy, english ? 825 : 425)
        }
        let left: CGFloat = english ? 590 : 1080
        panel(CGRect(x: left, y: 2380, width: 1939 - left, height: 250), radius: 120) {
          label(
            english ? "Arrive at Taichung at 11:56" : "11:56到臺中", left + 78, 2438, 100, deep,
            1784 - left)
        }
      default:
        label("06:58", 177, 905, 228, navy, 660)
        label("→", 890, 875, 240, blue, 302)
        label("07:02", 1220, 845, 300, deep, 720)
        tabletCrop("delay", 1540, 1866, 1032)
      }
      return
    }
    switch i {
    case 0:
      crop("direct", 1190, 347, 405)
      crop("direct", 1650, 1510, 1128)
    case 1:
      // Show both medium widgets against an abstract Home Screen wallpaper.
      let phone = CGRect(x: 72, y: 1120, width: 1176, height: 2400)
      panel(phone, radius: 158, fill: navy) {
        let screen = phone.insetBy(dx: 20, dy: 20)
        NSBezierPath(roundedRect: screen, xRadius: 138, yRadius: 138).addClip()
        NSGradient(starting: deep, ending: sky)!.draw(in: screen, angle: 62)
        blue.setFill()
        NSBezierPath(ovalIn: CGRect(x: 300, y: 1940, width: 2100, height: 2100)).fill()
        navy.setFill()
        NSBezierPath(
          roundedRect: CGRect(x: 497, y: 1170, width: 326, height: 88), xRadius: 44, yRadius: 44
        ).fill()
        for (j, widget) in ["widget", "routes"].enumerated() {
          let top = 1370 + CGFloat(j) * 710
          let rect = CGRect(x: 152, y: top, width: 1016, height: 1016 * 170 / 364)
          panel(rect, radius: 72) { photo("source/" + lang + "-" + widget, rect) }
          label("OnTrack", 570, top + 500, 42, .white, 220)
        }
      }
    case 2:
      crop("transfer", 1127, 1045, 1651)
    case 3:
      crop("transfer", 1130, 1195, 667)
      crop("transfer", 1835, 2423, 334)
      let incoming = english ? "When do you get in?" : "幾點到？"
      let outgoing = english ? "Arrive at Taichung at 11:56" : "11:56到臺中"
      let width: CGFloat = english ? 840 : 490
      panel(CGRect(x: 78, y: 2250, width: width, height: 210), radius: 98, fill: ice) {
        label(incoming, 145, 2298, 84, navy, width - 130)
      }
      let left: CGFloat = english ? 168 : 455
      panel(CGRect(x: left, y: 2530, width: 1242 - left, height: 228), radius: 108) {
        label(outgoing, left + 68, 2586, 87, deep, 1242 - left - 135)
      }
    default:
      label("06:58", 88, 1190, 154, navy, 434)
      label("→", 544, 1180, 146, blue, 175)
      label("07:02", 730, 1150, 208, deep, 530)
      crop("delay", 1550, 1510, 1228)
    }
  }
  return output
}
let phones = [false, true].flatMap { english in names.indices.map { poster($0, english: english) } }
let tablets = [false, true].flatMap { english in
  names.indices.map { poster($0, english: english, pad: true) }
}
canvas(1320, 2868, "review/supporter") { _ in
  photo("source/supporter", CGRect(x: 0, y: 0, width: 1320, height: 2868))
}
canvas(1628, 1370, "preview") { _ in
  color(0xF8FAFC).setFill()
  CGRect(x: 0, y: 0, width: 1628, height: 1370).fill()
  for (i, file) in phones.enumerated() {
    photo(file, CGRect(x: 24 + 320 * (i % 5), y: 24 + 672 * (i / 5), width: 300, height: 652))
  }
}

canvas(1628, 868, "preview-ipad") { _ in
  color(0xF8FAFC).setFill()
  CGRect(x: 0, y: 0, width: 1628, height: 868).fill()
  for (i, file) in tablets.enumerated() {
    photo(file, CGRect(x: 24 + 320 * (i % 5), y: 24 + 420 * (i / 5), width: 300, height: 400))
  }
}
