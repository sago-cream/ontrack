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
  ["搭台鐵", "不用再輸入車站", "自動定位起點，依搭車習慣預測目的地"],
  ["下一班車", "就在主畫面", "小工具讓你連 App 都不用開"],
  ["轉乘更快？", "幫你找好"],
  ["一鍵分享", "抵達時間"],
  ["火車誤點", "即時更新"],
]
let en = [
  ["Your usual route", "No typing needed", "OnTrack finds your station and learns your trips."],
  ["Train times on", "your Home Screen", "Check the widget without opening the app."],
  ["Faster with a transfer?", "We’ll find it"],
  ["Share your ETA", "in one tap"],
  ["Live delays", "Updated ETAs"],
]
let blue = color(0x357DE9)
let deep = color(0x1858B8)
let navy = color(0x0F172A)
let ice = color(0xE1ECFC)
let sky = color(0xA9CCFF)

func panel(_ rect: CGRect, radius: CGFloat = 76, fill: NSColor = .white, content: () -> Void) {
  let ctx = NSGraphicsContext.current!.cgContext
  let path = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
  ctx.saveGState()
  ctx.setShadow(
    offset: CGSize(width: 0, height: -24), blur: 54, color: navy.withAlphaComponent(0.19).cgColor)
  fill.setFill()
  path.fill()
  ctx.restoreGState()
  ctx.saveGState()
  path.addClip()
  content()
  ctx.restoreGState()
}

func center(
  _ text: String, _ mid: CGFloat, _ y: CGFloat, _ pt: CGFloat, _ ink: NSColor, _ width: CGFloat
) {
  var size = pt
  while size > 0 {
    let attrs: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: size, weight: .bold), .kern: -size * 0.025,
      .foregroundColor: ink,
    ]
    let measured = (text as NSString).size(withAttributes: attrs).width
    if measured <= width {
      (text as NSString).draw(at: CGPoint(x: mid - measured / 2, y: y), withAttributes: attrs)
      return
    }
    size -= 1
  }
}

// Use a single, undistorted screenshot inside each bezel.
func device(_ file: String, _ rect: CGRect, pad: Bool) {
  let rim: CGFloat = pad ? 46 : 24
  let radius: CGFloat = pad ? 54 : rect.width * 0.142
  let body = rect.insetBy(dx: -rim, dy: -rim)
  panel(body.insetBy(dx: -6, dy: -6), radius: radius + rim + 6, fill: color(0x9AA7BA)) {
    let bezel = NSBezierPath(roundedRect: body, xRadius: radius + rim, yRadius: radius + rim)
    color(0x080B12).setFill()
    bezel.fill()
    NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).addClip()
    photo(file, rect)
  }
}

// A single brand line travels behind the device rather than dividing the screen.
func route(_ w: CGFloat, _ y: CGFloat, _ drop: CGFloat, _ tint: NSColor) {
  let line = NSBezierPath()
  line.move(to: CGPoint(x: 0, y: y))
  line.line(to: CGPoint(x: w * 0.24, y: y))
  line.curve(
    to: CGPoint(x: w * 0.76, y: y - drop), controlPoint1: CGPoint(x: w * 0.47, y: y),
    controlPoint2: CGPoint(x: w * 0.53, y: y - drop))
  line.line(to: CGPoint(x: w, y: y - drop))
  line.lineWidth = 22
  tint.setStroke()
  line.stroke()
}

func poster(_ i: Int, english: Bool, pad: Bool = false, phoneSize: (Int, Int)? = nil) -> String {
  let folder = phoneSize.map { "iPhone-\($0.0)" } ?? (pad ? "iPad" : "iPhone")
  let output = "store/" + (english ? "en-US" : "zh-Hant") + "/" + folder + "/" + names[i]
  let lang = english ? "en" : "zh"
  let source = "source/otstore-" + (pad ? "pad-" : "phone-") + lang + "-"
  let w: CGFloat = pad ? 2064 : 1320
  let (pixelsWide, pixelsHigh) = phoneSize ?? (pad ? (2064, 2752) : (1320, 2868))
  let scale = CGFloat(pixelsWide) / w
  let h = CGFloat(pixelsHigh) / scale
  let mid = w / 2
  let margin: CGFloat = pad ? 140 : 84
  let title = (english ? en : zh)[i]
  canvas(pixelsWide, pixelsHigh, output) { ctx in
    ctx.scaleBy(x: scale, y: scale)
    let page = CGRect(x: 0, y: 0, width: w, height: h)
    let light = i == 1 || i == 4
    let ink: NSColor = light ? navy : .white
    let accent: NSColor = light ? deep : (i == 2 ? sky : .white)
    let bg = [deep, ice, navy, deep, ice][i]
    bg.setFill()
    page.fill()
    if i == 0 {
      NSGradient(starting: deep, ending: blue)!.draw(in: page, angle: 82)
      center(title[0], mid, 55, english ? 142 : 155, .white, w - 140)
      center(title[1], mid, 233, english ? 148 : 156, .white, w - 132)
      center(title[2], mid, 452, pad ? 75 : 68, .white, w - 140)
      let height: CGFloat = h - 720
      let width = height * (pad ? 2064 / 2752 : 1320 / 2868)
      route(w, h * 0.77, h * 0.36, sky.withAlphaComponent(0.55))
      device(
        source + "transfer", CGRect(x: mid - width / 2, y: 625, width: width, height: height),
        pad: pad)
      return
    }
    let font: CGFloat = pad ? 187 : (english ? 137 : 191)
    let top: CGFloat = pad ? 99 : 144
    let step: CGFloat = pad ? 217 : (english ? 174 : 222)
    label(title[0], margin, top, font, ink, w - 2 * margin)
    label(title[1], margin, top + step, font, accent, w - 2 * margin)
    func detail(_ scene: String, top: CGFloat, offset: CGFloat, height: CGFloat) {
      let frame = CGRect(x: margin - 20, y: top, width: w - 2 * margin + 40, height: height)
      let scale = frame.width / (pad ? 1100 : 1320)
      let width = (pad ? 2064 : 1320) * scale
      panel(frame) {
        photo(
          source + scene,
          CGRect(
            x: mid - width / 2, y: top - offset * scale, width: width,
            height: (pad ? 2752 : 2868) * scale))
      }
    }
    switch i {
    case 1:
      label(title[2], margin, top + 2 * step + 54, pad ? 75 : 68, ink, w - 2 * margin)
      // The background is artwork. Only the real SwiftUI widget carries train data.
      let base: CGFloat = pad ? 1620 : 1700
      let path = NSBezierPath()
      path.move(to: CGPoint(x: 0, y: base))
      path.curve(
        to: CGPoint(x: w, y: base - 590), controlPoint1: CGPoint(x: w * 0.58, y: base),
        controlPoint2: CGPoint(x: w * 0.42, y: base - 590))
      path.line(to: CGPoint(x: w, y: h))
      path.line(to: CGPoint(x: 0, y: h))
      path.close()
      NSGradient(starting: blue, ending: deep)!.draw(in: path, angle: 83)
      route(w, h - 235, 420, sky.withAlphaComponent(0.38))
      let widget = CGRect(x: 54, y: pad ? 850 : 1185, width: w - 108, height: (w - 108) * 170 / 364)
      panel(widget, radius: widget.width * 0.077) { photo("source/" + lang + "-widget", widget) }
      center("OnTrack", mid, widget.maxY + 52, 72, .white, 760)
    case 2, 4:
      let transfer = i == 2
      let from = transfer ? "12:04" : "06:58"
      let to = transfer ? "11:56" : "07:02"
      let a = transfer ? (english ? "Direct" : "直達") : (english ? "Scheduled" : "原訂抵達")
      let b = transfer ? (english ? "Via Hsinchu" : "新竹轉乘") : (english ? "Updated" : "預計抵達")
      let y: CGFloat = pad ? 662 : (transfer ? 720 : 845)
      let pt: CGFloat = pad ? 246 : 175
      let textSize: CGFloat = pad ? 74 : 57
      center(a, w * 0.26, y, textSize, ink, w * 0.38)
      center(b, w * 0.74, y, textSize, accent, w * 0.38)
      center(from, w * 0.26, y + textSize * 1.38, pt, ink, w * 0.405)
      center("→", mid, y + textSize * 1.46, pt * 0.8, transfer ? sky : blue, w * 0.12)
      center(to, w * 0.74, y + textSize * 1.38, pt, accent, w * 0.405)
      if transfer {
        detail(
          "transfer", top: pad ? 1130 : 1170, offset: pad ? 1536 : 1045, height: pad ? 1530 : 1598)
      } else {
        detail(
          "delay", top: pad ? 1310 : 1510, offset: pad ? 1866 : 1510, height: pad ? 1034 : 1230)
      }
    default:
      let arrival = pad ? "11:40" : "13:15"
      let reply = english ? "Arrive at Taichung at " + arrival : arrival + "到臺中"
      let incoming = english ? "When do you get in?" : "幾點到？"
      let length: CGFloat = english ? 936 : 545
      let start = w - margin - (english ? 1140 : 789)
      panel(
        CGRect(x: margin, y: pad ? 657 : 780, width: length, height: 211), radius: 102, fill: ice
      ) {
        center(incoming, margin + length / 2, pad ? 703 : 826, 88, navy, length - 116)
      }
      panel(
        CGRect(x: start, y: pad ? 944 : 1080, width: w - margin - start, height: 238), radius: 112
      ) {
        center(
          reply, (w - margin + start) / 2, pad ? 996 : 1132, 99, deep, w - margin - start - 100)
      }
      // The entire selection, including its matching share preview.
      detail("direct", top: pad ? 1280 : 1530, offset: pad ? 1870 : 1510, height: pad ? 1355 : 1230)
    }
  }
  return output
}
// Match the Face ID and Dynamic Island sizes that can override the large artwork.
for size in [(1170, 2532), (1206, 2622), (1284, 2778)] {
  for english in [false, true] {
    for i in names.indices { _ = poster(i, english: english, phoneSize: size) }
  }
}
if CommandLine.arguments.contains("--overrides-only") { exit(0) }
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

canvas(1580, 1140, "preview-search") { _ in
  color(0xF8FAFC).setFill()
  CGRect(x: 0, y: 0, width: 1580, height: 1140).fill()
  for i in 0..<3 {
    photo(phones[i], CGRect(x: 20 + 520 * i, y: 27, width: 500, height: 1086))
  }
}
