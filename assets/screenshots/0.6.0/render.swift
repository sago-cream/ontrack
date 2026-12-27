import AppKit
import ImageIO

// Run with swift render.swift from this directory. Coordinates use a top-left origin.
func color(_ hex: Int) -> NSColor {
    NSColor(srgbRed: CGFloat(hex >> 16)/255, green: CGFloat((hex >> 8) & 255)/255,
            blue: CGFloat(hex & 255)/255, alpha: 1)
}
func canvas(_ width: Int, _ height: Int, _ name: String, draw: (CGContext) -> Void) {
    let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                        bytesPerRow: width*4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.translateBy(x: 0, y: CGFloat(height))
    ctx.scaleBy(x: 1, y: -1)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
    draw(ctx)
    NSGraphicsContext.restoreGraphicsState()
    let url = URL(fileURLWithPath: name + ".png")
    try! FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let file = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(file, ctx.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(file))
}
func photo(_ file: String, _ rect: CGRect) {
    let img = NSImage(contentsOfFile: file + ".png")!
    img.draw(in: rect, from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: [.interpolation: NSImageInterpolation.high])
}
func label(_ string: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ ink: NSColor, _ maxWidth: CGFloat) {
    let s = string as NSString
    var pt = size
    while true {
        let font = NSFont.systemFont(ofSize: pt, weight: .bold)
        let attrs: [NSAttributedString.Key:Any] = [.font:font, .foregroundColor:ink, .kern: -pt*0.025]
        if s.size(withAttributes: attrs).width <= maxWidth {
            s.draw(at: CGPoint(x:x,y:y), withAttributes:attrs)
            return
        }
        pt -= 1
    }
}
let names = ["01-trains","02-transfer","03-share"]
let routes = ["direct","transfer","share"]
let zh = [["臺北到臺中","哪班先到？"],["在新竹換車","有 15 分鐘"],["傳個訊息","說你幾點到"]]
let en = [["Taipei to Taichung","Which gets in first?"],["15 minutes to","change at Hsinchu"],["Share your ETA","in your own words"]]
func poster(_ i: Int, english: Bool = false, pad: Bool = false) -> String {
    let output = "store/" + (english ? "en-US" : "zh-Hant") + (pad ? "/iPad/" : "/iPhone/") + names[i]
    let file = "source/otstore-" + (pad ? "pad-" : "phone-") + (english ? "en-" : "zh-") + routes[i]
    let w: CGFloat = pad ? 2064 : 1320
    let h: CGFloat = pad ? 2752 : 2868
    canvas(Int(w),Int(h),output) { ctx in
        let bg = color([0x134DE0,0xDDEBFF,0x101E3C][i])
        let ink = i == 1 ? color(0x10234A) : NSColor.white
        let accent = color([0xA6F4DC,0x1557E8,0xA6F4DC][i])
        bg.setFill()
        CGRect(x:0,y:0,width:w,height:h).fill()
        if i == 0 {
            let icon = CGRect(x:96,y:116,width:112,height:112)
            ctx.saveGState()
            NSBezierPath(roundedRect:icon,xRadius:26,yRadius:26).addClip()
            photo("../../../apps/ios/OnTrack/Assets.xcassets/AppIcon.appiconset/icon-1024", icon)
            ctx.restoreGState()
            label(english ? "OnTrack  /  Taiwan Railways" : "OnTrack  /  台鐵時刻表",240,134,58,ink,975)
        }
        let titles = (english ? en : zh)[i]
        let x: CGFloat = pad ? 156 : 96
        let top: CGFloat = [1548,1127,897][i]
        let baseline = pad ? 560 : top - (i == 0 ? 270 : 165)
        // A continuous railway with three stops. The filled stop advances across the set.
        let rail = NSBezierPath()
        rail.move(to: CGPoint(x:0,y:baseline))
        rail.line(to:CGPoint(x:w*0.69,y:baseline))
        rail.curve(to:CGPoint(x:w*0.84,y:baseline-118),controlPoint1:CGPoint(x:w*0.76,y:baseline),controlPoint2:CGPoint(x:w*0.77,y:baseline-118))
        rail.line(to:CGPoint(x:w,y:baseline-118))
        accent.setStroke()
        rail.lineWidth = 14
        rail.stroke()
        for j in 0...2 {
            let r: CGFloat = i == j ? 36 : 23
            let stop = NSBezierPath(ovalIn:CGRect(x:x+34+CGFloat(j)*152-r,y:baseline-r,width:r*2,height:r*2))
            (i == j ? accent : bg).setFill()
            stop.fill()
            stop.lineWidth = 13
            stop.stroke()
        }
        let size: CGFloat = pad ? 159 : (english ? 139 : (i == 0 ? 210 : (i == 1 ? 175 : 145)))
        let y: CGFloat = pad ? 71 : (i == 0 ? 380 : (i == 1 ? 170 : 92))
        label(titles[0],x,y,size,ink,w-2*x)
        label(titles[1],x,y+size*1.26,size,i == 1 ? accent : ink,w-2*x)
        // Crop only the viewport. All device pixels keep their original proportions.
        let frame = pad ? CGRect(x:125,y:700,width:1814,height:1950) :
            CGRect(x:62,y:top,width:w-124,height:h-top-90)
        let scale = frame.width / (pad ? 1100 : 1320)
        let offset: CGFloat = pad ? 1545 : [1510,1045,201][i]
        let mask = NSBezierPath(roundedRect: frame,xRadius:82,yRadius:82)
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width:0,height:-24), blur:58, color:color(0x00102B).withAlphaComponent(0.19).cgColor)
        NSColor.white.setFill()
        mask.fill()
        ctx.restoreGState()
        ctx.saveGState()
        mask.addClip()
        photo(file,CGRect(x:(w-(pad ? 2064 : 1320)*scale)/2,y:frame.minY-offset*scale,width:(pad ? 2064 : 1320)*scale,height:(pad ? 2752 : 2868)*scale))
        ctx.restoreGState()
    }
    return output
}
let phones = [false,true].flatMap { english in (0...2).map { poster($0,english:english) } }
let tablet = poster(1,pad:true)
canvas(1320,2868,"review/supporter") { _ in photo("source/supporter",CGRect(x:0,y:0,width:1320,height:2868)) }
canvas(1480,1370,"preview") { _ in
    color(0xF1F4FA).setFill()
    CGRect(x:0,y:0,width:1480,height:1370).fill()
    for (i,file) in phones.enumerated() {
        photo(file,CGRect(x:24+320*(i%3),y:24+672*(i/3),width:300,height:652))
    }
    photo(tablet,CGRect(x:984,y:24,width:472,height:629))
    label("iPad · 繁體中文",984,675,32,color(0x10234A),470)
}
