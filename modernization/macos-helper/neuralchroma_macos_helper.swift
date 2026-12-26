// SPDX-License-Identifier: GPL-3.0-or-later
// Native macOS Apple Neural Engine (Vision) + Metal (CoreImage) + Window Capture helper for NeuralChroma.

import Foundation
import CoreGraphics
import CoreImage
import ImageIO
import UniformTypeIdentifiers
import Vision
import AppKit

func fail(_ msg: String) -> Never {
    fputs("neuralchroma-macos-helper error: \(msg)\n", stderr)
    exit(1)
}

func loadCGImage(at path: String) -> CGImage {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        fail("Failed to load image at \(path)")
    }
    return img
}

func savePNG(_ image: CGImage, to path: String) {
    let url = URL(fileURLWithPath: path)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        fail("Failed to create PNG destination at \(path)")
    }
    CGImageDestinationAddImage(dest, image, nil)
    if !CGImageDestinationFinalize(dest) {
        fail("Failed to finalize PNG at \(path)")
    }
}

func renderCIImage(_ ci: CIImage, extent: CGRect? = nil) -> CGImage {
    let ctx = CIContext(options: [.useSoftwareRenderer: false])
    let rect = extent ?? ci.extent
    guard let cg = ctx.createCGImage(ci, from: rect) else {
        fail("CoreImage render failed")
    }
    return cg
}

func extractRGBA8(_ cg: CGImage) -> (width: Int, height: Int, data: [UInt8]) {
    let w = cg.width
    let h = cg.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
    guard let ctx = CGContext(data: &buf, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: info) else {
        fail("CGContext creation failed")
    }
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    return (w, h, buf)
}

func makeGrayPNG(_ gray: [UInt8], width: Int, height: Int, to path: String) {
    var rgba = [UInt8](repeating: 255, count: width * height * 4)
    for i in 0..<(width * height) {
        let v = gray[i]
        rgba[i * 4 + 0] = v
        rgba[i * 4 + 1] = v
        rgba[i * 4 + 2] = v
        rgba[i * 4 + 3] = v
    }
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.last.rawValue
    guard let provider = CGDataProvider(data: Data(rgba) as CFData),
          let cg = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                           bytesPerRow: width * 4, space: cs, bitmapInfo: CGBitmapInfo(rawValue: info),
                           provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else {
        fail("Could not build matte CGImage")
    }
    savePNG(cg, to: path)
}

func generateForegroundMaskCI(for cg: CGImage) -> CIImage? {
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    if #available(macOS 14.0, *) {
        let req = VNGenerateForegroundInstanceMaskRequest()
        do {
            try handler.perform([req])
            if let obs = req.results?.first, !obs.allInstances.isEmpty {
                let pb = try obs.generateScaledMaskForImage(forInstances: obs.allInstances, from: handler)
                return CIImage(cvPixelBuffer: pb)
            }
        } catch {
            // Fall through to person segmentation / saliency fallback
        }
    }
    let personReq = VNGeneratePersonSegmentationRequest()
    personReq.qualityLevel = .accurate
    personReq.outputPixelFormat = kCVPixelFormatType_OneComponent8
    if (try? handler.perform([personReq])) != nil,
       let pb = personReq.results?.first?.pixelBuffer {
        let ci = CIImage(cvPixelBuffer: pb)
        let sx = CGFloat(cg.width) / max(1, ci.extent.width)
        let sy = CGFloat(cg.height) / max(1, ci.extent.height)
        return ci.transformed(by: CGAffineTransform(scaleX: sx, y: sy))
    }
    let salReq = VNGenerateAttentionBasedSaliencyImageRequest()
    if (try? handler.perform([salReq])) != nil,
       let pb = salReq.results?.first?.pixelBuffer {
        let ci = CIImage(cvPixelBuffer: pb)
        let sx = CGFloat(cg.width) / max(1, ci.extent.width)
        let sy = CGFloat(cg.height) / max(1, ci.extent.height)
        return ci.transformed(by: CGAffineTransform(scaleX: sx, y: sy))
    }
    return nil
}

// One byte per pixel, zero for background. Keep the instance IDs intact
// so the canvas can preview different subjects without running Vision again.
func cmdObjectLabels(_ inPath: String, _ outPath: String) {
    guard #available(macOS 14.0, *) else { fail("Object detection requires macOS 14") }
    let handler = VNImageRequestHandler(cgImage: loadCGImage(at: inPath), options: [:])
    let request = VNGenerateForegroundInstanceMaskRequest()
    do {
        try handler.perform([request])
        guard let observation = request.results?.first, !observation.allInstances.isEmpty else {
            fail("No foreground instances detected")
        }
        let labels = observation.instanceMask
        let width = CVPixelBufferGetWidth(labels), height = CVPixelBufferGetHeight(labels)
        guard CVPixelBufferGetPixelFormatType(labels) == kCVPixelFormatType_OneComponent8,
              width > 0, height > 0, width <= 1536, height <= 1536,
              CVPixelBufferLockBaseAddress(labels, .readOnly) == kCVReturnSuccess else {
            fail("Unsupported foreground instance map")
        }
        defer { CVPixelBufferUnlockBaseAddress(labels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(labels) else { fail("No instance pixels") }
        let stride = CVPixelBufferGetBytesPerRow(labels)
        var data = Data(capacity: width * height)
        for y in 0..<height {
            data.append(base.advanced(by: y * stride).assumingMemoryBound(to: UInt8.self), count: width)
        }
        try data.write(to: URL(fileURLWithPath: outPath))
        print("{\"ok\":true,\"width\":\(width),\"height\":\(height)}")
    } catch {
        fail("Could not detect objects: \(error.localizedDescription)")
    }
}

func cmdLiftSubject(_ inPath: String, _ outPath: String) {
    let cg = loadCGImage(at: inPath)
    let w = cg.width
    let h = cg.height
    if let maskCI = generateForegroundMaskCI(for: cg) {
        let extent = CGRect(x: 0, y: 0, width: w, height: h)
        let rendered = renderCIImage(maskCI.cropped(to: extent), extent: extent)
        let (_, _, rgba) = extractRGBA8(rendered)
        var gray = [UInt8](repeating: 0, count: w * h)
        for i in 0..<(w * h) {
            gray[i] = rgba[i * 4]
        }
        makeGrayPNG(gray, width: w, height: h, to: outPath)
        print("{\"ok\":true,\"engine\":\"apple-vision-neural\",\"width\":\(w),\"height\":\(h)}")
        return
    }
    // Fallback border-color saliency matte when Vision finds no distinct instance (e.g. flat graphic)
    let (_, _, rgba) = extractRGBA8(cg)
    var bgR = 0.0, bgG = 0.0, bgB = 0.0, cnt = 0.0
    for x in 0..<w {
        for y in [0, h - 1] {
            let i = (y * w + x) * 4
            bgR += Double(rgba[i]); bgG += Double(rgba[i + 1]); bgB += Double(rgba[i + 2]); cnt += 1
        }
    }
    bgR /= max(1, cnt); bgG /= max(1, cnt); bgB /= max(1, cnt)
    var gray = [UInt8](repeating: 0, count: w * h)
    for i in 0..<(w * h) {
        let dr = Double(rgba[i * 4]) - bgR
        let dg = Double(rgba[i * 4 + 1]) - bgG
        let db = Double(rgba[i * 4 + 2]) - bgB
        let d = sqrt(dr * dr + dg * dg + db * db)
        let t = min(1.0, max(0.0, (d - 18.0) / 36.0))
        gray[i] = UInt8((t * 255.0).rounded())
    }
    makeGrayPNG(gray, width: w, height: h, to: outPath)
    print("{\"ok\":true,\"engine\":\"border-saliency-fallback\",\"width\":\(w),\"height\":\(h)}")
}

func cmdSelectSky(_ inPath: String, _ outPath: String) {
    let cg = loadCGImage(at: inPath)
    let (w, h, rgba) = extractRGBA8(cg)
    var fgMask = [UInt8](repeating: 0, count: w * h)
    if let maskCI = generateForegroundMaskCI(for: cg) {
        let extent = CGRect(x: 0, y: 0, width: w, height: h)
        let rendered = renderCIImage(maskCI.cropped(to: extent), extent: extent)
        let (_, _, mrgba) = extractRGBA8(rendered)
        for i in 0..<(w * h) { fgMask[i] = mrgba[i * 4] }
    }
    var gray = [UInt8](repeating: 0, count: w * h)
    for y in 0..<h {
        let yNorm = Double(y) / Double(max(1, h - 1))
        // Sky is strongly weighted toward upper 68% of frame
        let heightWeight = max(0.0, min(1.0, (0.72 - yNorm) / 0.28))
        for x in 0..<w {
            let idx = y * w + x
            let r = Double(rgba[idx * 4]) / 255.0
            let g = Double(rgba[idx * 4 + 1]) / 255.0
            let b = Double(rgba[idx * 4 + 2]) / 255.0
            let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
            let cmax = max(r, max(g, b))
            let cmin = min(r, min(g, b))
            let sat = cmax > 1e-5 ? (cmax - cmin) / cmax : 0.0
            // Blue sky OR bright overcast/sunset sky in upper frame, excluding foreground subject
            let blueScore = max(0.0, min(1.0, (b - r * 0.82) * 3.5)) * max(0.0, min(1.0, (lum - 0.18) * 3.0))
            let overcastScore = max(0.0, min(1.0, (lum - 0.58) * 3.5)) * max(0.0, min(1.0, (0.28 - sat) * 5.0))
            let warmSunset = max(0.0, min(1.0, (r - b * 0.75) * 2.4)) * max(0.0, min(1.0, (lum - 0.42) * 2.5)) * max(0.0, min(1.0, (0.48 - yNorm) * 3.0))
            let skyRaw = max(blueScore, max(overcastScore, warmSunset)) * heightWeight
            let fgExclude = 1.0 - (Double(fgMask[idx]) / 255.0) * 0.92
            let val = max(0.0, min(1.0, skyRaw * fgExclude))
            gray[idx] = UInt8((val * 255.0).rounded())
        }
    }
    makeGrayPNG(gray, width: w, height: h, to: outPath)
    print("{\"ok\":true,\"width\":\(w),\"height\":\(h)}")
}

func cmdSuperRes(_ inPath: String, _ outPath: String, _ scale: Double, _ denoise: Double) {
    let cg = loadCGImage(at: inPath)
    let clampedScale = max(1.0, min(4.0, scale))
    var ci = CIImage(cgImage: cg)

    if denoise > 0.01, let nr = CIFilter(name: "CINoiseReduction") {
        nr.setValue(ci, forKey: kCIInputImageKey)
        nr.setValue(0.015 * denoise, forKey: "inputNoiseLevel")
        nr.setValue(0.45, forKey: "inputSharpness")
        if let out = nr.outputImage { ci = out }
    }
    if let lanczos = CIFilter(name: "CILanczosScaleTransform") {
        lanczos.setValue(ci, forKey: kCIInputImageKey)
        lanczos.setValue(clampedScale, forKey: kCIInputScaleKey)
        lanczos.setValue(1.0, forKey: kCIInputAspectRatioKey)
        if let out = lanczos.outputImage { ci = out }
    }
    if let sharp = CIFilter(name: "CISharpenLuminance") {
        sharp.setValue(ci, forKey: kCIInputImageKey)
        sharp.setValue(0.38, forKey: kCIInputSharpnessKey)
        if let out = sharp.outputImage { ci = out }
    }
    if let usm = CIFilter(name: "CIUnsharpMask") {
        usm.setValue(ci, forKey: kCIInputImageKey)
        usm.setValue(1.2, forKey: kCIInputRadiusKey)
        usm.setValue(0.32, forKey: kCIInputIntensityKey)
        if let out = usm.outputImage { ci = out }
    }
    let outW = Int((Double(cg.width) * clampedScale).rounded())
    let outH = Int((Double(cg.height) * clampedScale).rounded())
    let rendered = renderCIImage(ci, extent: CGRect(x: 0, y: 0, width: outW, height: outH))
    savePNG(rendered, to: outPath)
    print("{\"ok\":true,\"width\":\(outW),\"height\":\(outH),\"scale\":\(clampedScale)}")
}

func cmdAutoEnhance(_ inPath: String, _ outPath: String) {
    let cg = loadCGImage(at: inPath)
    var ci = CIImage(cgImage: cg)
    let filters = ci.autoAdjustmentFilters(options: [
        .enhance: true,
        .redEye: false,
    ])
    for f in filters {
        f.setValue(ci, forKey: kCIInputImageKey)
        if let out = f.outputImage {
            ci = out
        }
    }
    let rendered = renderCIImage(ci, extent: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
    savePNG(rendered, to: outPath)
    print("{\"ok\":true,\"appliedFilters\":\(filters.count),\"width\":\(cg.width),\"height\":\(cg.height)}")
}

func cmdDepthMap(_ inPath: String, _ outPath: String) {
    let cg = loadCGImage(at: inPath)
    let (w, h, rgba) = extractRGBA8(cg)
    var fgMask = [Double](repeating: 0.0, count: w * h)
    if let maskCI = generateForegroundMaskCI(for: cg) {
        let blurred = maskCI.applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: 6.0])
        let extent = CGRect(x: 0, y: 0, width: w, height: h)
        let rendered = renderCIImage(blurred.cropped(to: extent), extent: extent)
        let (_, _, mrgba) = extractRGBA8(rendered)
        for i in 0..<(w * h) { fgMask[i] = Double(mrgba[i * 4]) / 255.0 }
    }
    // Combine foreground instance mask + ground-plane vertical depth + local sharpness cue
    var depth = [UInt8](repeating: 0, count: w * h)
    for y in 0..<h {
        let groundCue = Double(y) / Double(max(1, h - 1)) * 0.42
        for x in 0..<w {
            let idx = y * w + x
            var edgeEnergy = 0.0
            if x > 0 && x + 1 < w && y > 0 && y + 1 < h {
                let l = Double(rgba[(idx - 1) * 4])
                let r = Double(rgba[(idx + 1) * 4])
                let u = Double(rgba[(idx - w) * 4])
                let d = Double(rgba[(idx + w) * 4])
                edgeEnergy = min(1.0, (abs(r - l) + abs(d - u)) / 180.0) * 0.16
            }
            let near = min(1.0, max(0.0, fgMask[idx] * 0.78 + groundCue * (1.0 - fgMask[idx] * 0.5) + edgeEnergy))
            depth[idx] = UInt8((near * 255.0).rounded())
        }
    }
    // Smooth depth map with CoreImage Gaussian blur so bokeh transitions have zero banding
    var tmpRgba = [UInt8](repeating: 255, count: w * h * 4)
    for i in 0..<(w * h) {
        let v = depth[i]
        tmpRgba[i * 4] = v; tmpRgba[i * 4 + 1] = v; tmpRgba[i * 4 + 2] = v; tmpRgba[i * 4 + 3] = 255
    }
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.last.rawValue
    if let provider = CGDataProvider(data: Data(tmpRgba) as CFData),
       let dcg = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32,
                         bytesPerRow: w * 4, space: cs, bitmapInfo: CGBitmapInfo(rawValue: info),
                         provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent) {
        let ci = CIImage(cgImage: dcg)
            .clampedToExtent()
            .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: max(4.0, Double(min(w, h)) * 0.012)])
            .cropped(to: CGRect(x: 0, y: 0, width: w, height: h))
        let smoothCG = renderCIImage(ci, extent: CGRect(x: 0, y: 0, width: w, height: h))
        savePNG(smoothCG, to: outPath)
    } else {
        makeGrayPNG(depth, width: w, height: h, to: outPath)
    }
    print("{\"ok\":true,\"width\":\(w),\"height\":\(h)}")
}

func cmdCaptureWindows(_ outDir: String) {
    let fm = FileManager.default
    try? fm.createDirectory(atPath: outDir, withIntermediateDirectories: true)
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        fail("Unable to query macOS window list (grant Screen Recording permission in System Settings)")
    }
    let screenBounds = NSScreen.main?.frame ?? CGRect(x: 0, y: 0, width: 1920, height: 1080)
    let canvasW = Int(screenBounds.width)
    let canvasH = Int(screenBounds.height)

    var layers: [[String: Any]] = []
    var idx = 0
    for info in list {
        guard let wid = info[kCGWindowNumber as String] as? CGWindowID,
              let layerLevel = info[kCGWindowLayer as String] as? Int,
              layerLevel == 0,
              let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: boundsDict),
              rect.width >= 60, rect.height >= 40 else {
            continue
        }
        let owner = (info[kCGWindowOwnerName as String] as? String) ?? "Window"
        let title = (info[kCGWindowName as String] as? String) ?? ""
        if owner == "Window Server" || owner == "Control Center" { continue }
        let pngPath = (outDir as NSString).appendingPathComponent("win_\(idx + 1).png")
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        proc.arguments = ["-l", String(wid), "-o", "-x", "-t", "png", pngPath]
        proc.standardError = FileHandle.nullDevice
        proc.standardOutput = FileHandle.nullDevice
        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            continue
        }
        guard proc.terminationStatus == 0,
              fm.fileExists(atPath: pngPath),
              let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: pngPath) as CFURL, nil),
              let shot = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
            try? fm.removeItem(atPath: pngPath)
            continue
        }
        idx += 1
        let label = title.isEmpty ? owner : "\(owner) — \(title)"
        layers.append([
            "name": label,
            "path": pngPath,
            "x": Int(rect.origin.x.rounded()),
            "y": Int(rect.origin.y.rounded()),
            "width": shot.width,
            "height": shot.height,
        ])
        if layers.count >= 16 { break }
    }

    let manifest: [String: Any] = [
        "ok": true,
        "width": max(canvasW, layers.map { ($0["x"] as! Int) + ($0["width"] as! Int) }.max() ?? canvasW),
        "height": max(canvasH, layers.map { ($0["y"] as! Int) + ($0["height"] as! Int) }.max() ?? canvasH),
        "layers": layers,
    ]
    if let jsonData = try? JSONSerialization.data(withJSONObject: manifest),
       let jsonStr = String(data: jsonData, encoding: .utf8) {
        let mpath = (outDir as NSString).appendingPathComponent("manifest.json")
        try? jsonStr.write(toFile: mpath, atomically: true, encoding: .utf8)
        print(jsonStr)
    }
}

func cmdDecodeRgba(_ inPath: String, _ outPath: String) {
    let cg = loadCGImage(at: inPath)
    let w = cg.width
    let h = cg.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    // Non-premultiplied RGBA8 via CoreImage or unpremultiply after CGContext draw
    let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
    guard let ctx = CGContext(data: &buf, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: info) else {
        fail("CGContext failed")
    }
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    // Unpremultiply alpha cleanly
    for i in 0..<(w * h) {
        let a = Int(buf[i * 4 + 3])
        if a > 0 && a < 255 {
            buf[i * 4 + 0] = UInt8(min(255, (Int(buf[i * 4 + 0]) * 255 + a / 2) / a))
            buf[i * 4 + 1] = UInt8(min(255, (Int(buf[i * 4 + 1]) * 255 + a / 2) / a))
            buf[i * 4 + 2] = UInt8(min(255, (Int(buf[i * 4 + 2]) * 255 + a / 2) / a))
        }
    }
    do {
        try Data(buf).write(to: URL(fileURLWithPath: outPath))
    } catch {
        fail("Failed writing raw RGBA: \(error)")
    }
    print("{\"ok\":true,\"width\":\(w),\"height\":\(h)}")
}

func cmdOcrText(_ inPath: String) {
    let cg = loadCGImage(at: inPath)
    let (w, h, rgba) = extractRGBA8(cg)
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    do {
        try handler.perform([req])
    } catch {
        fail("VNRecognizeTextRequest failed: \(error)")
    }
    var blocks: [[String: Any]] = []
    for obs in (req.results ?? []) {
        guard let top = obs.topCandidates(1).first else { continue }
        let txt = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if txt.isEmpty { continue }
        let bb = obs.boundingBox
        let px = max(0, Int((bb.origin.x * Double(w)).rounded()))
        let py = max(0, Int(((1.0 - bb.origin.y - bb.size.height) * Double(h)).rounded()))
        let pw = max(4, Int((bb.size.width * Double(w)).rounded()))
        let ph = max(8, Int((bb.size.height * Double(h)).rounded()))

        // Sample border avg color vs highest-contrast interior pixel cluster to estimate text color!
        var bgR = 0.0, bgG = 0.0, bgB = 0.0, bgN = 0.0
        let x0 = max(0, px - 2), x1 = min(w - 1, px + pw + 2)
        let y0 = max(0, py - 2), y1 = min(h - 1, py + ph + 2)
        for sx in stride(from: x0, through: x1, by: max(1, (x1 - x0) / 16)) {
            for sy in [y0, y1] {
                let i = (sy * w + sx) * 4
                bgR += Double(rgba[i]); bgG += Double(rgba[i + 1]); bgB += Double(rgba[i + 2]); bgN += 1
            }
        }
        if bgN > 0 { bgR /= bgN; bgG /= bgN; bgB /= bgN }
        var fgR = 0.0, fgG = 0.0, fgB = 0.0, fgW = 0.0
        let stepX = max(1, pw / 24)
        let stepY = max(1, ph / 14)
        for sy in stride(from: py, to: min(h, py + ph), by: stepY) {
            for sx in stride(from: px, to: min(w, px + pw), by: stepX) {
                let i = (sy * w + sx) * 4
                let r = Double(rgba[i]), g = Double(rgba[i + 1]), b = Double(rgba[i + 2])
                let dist = abs(r - bgR) + abs(g - bgG) + abs(b - bgB)
                if dist > 45 {
                    let wt = dist * dist
                    fgR += r * wt; fgG += g * wt; fgB += b * wt; fgW += wt
                }
            }
        }
        let fr = fgW > 0 ? Int((fgR / fgW).rounded()) : (bgR + bgG + bgB > 380 ? 18 : 245)
        let fg = fgW > 0 ? Int((fgG / fgW).rounded()) : (bgR + bgG + bgB > 380 ? 20 : 247)
        let fb = fgW > 0 ? Int((fgB / fgW).rounded()) : (bgR + bgG + bgB > 380 ? 24 : 250)
        let hex = String(format: "#%02X%02X%02X", min(255, max(0, fr)), min(255, max(0, fg)), min(255, max(0, fb)))
        let estSize = max(12, min(280, Int((Double(ph) * 0.82).rounded())))
        blocks.append([
            "text": txt,
            "x": px,
            "y": py,
            "width": pw,
            "height": ph,
            "fontSizePx": estSize,
            "colorHex": hex,
            "confidence": Double(top.confidence),
        ])
    }
    let payload: [String: Any] = ["ok": true, "width": w, "height": h, "blocks": blocks]
    if let data = try? JSONSerialization.data(withJSONObject: payload),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

func cmdFaceLandmarks(_ inPath: String) {
    let cg = loadCGImage(at: inPath)
    let w = cg.width
    let h = cg.height
    let req = VNDetectFaceLandmarksRequest()
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    do {
        try handler.perform([req])
    } catch {
        fail("VNDetectFaceLandmarksRequest failed: \(error)")
    }
    func regionBox(_ region: VNFaceLandmarkRegion2D?, faceRect: CGRect) -> [Int]? {
        guard let pts = region?.normalizedPoints, !pts.isEmpty else { return nil }
        var minX = 1.0, minY = 1.0, maxX = 0.0, maxY = 0.0
        for p in pts {
            let gx = faceRect.origin.x + Double(p.x) * faceRect.size.width
            let gy = 1.0 - (faceRect.origin.y + Double(p.y) * faceRect.size.height)
            minX = min(minX, gx); maxX = max(maxX, gx)
            minY = min(minY, gy); maxY = max(maxY, gy)
        }
        let x0 = max(0, Int((minX * Double(w)).rounded()))
        let y0 = max(0, Int((minY * Double(h)).rounded()))
        let bw = max(4, Int(((maxX - minX) * Double(w)).rounded()))
        let bh = max(4, Int(((maxY - minY) * Double(h)).rounded()))
        return [x0, y0, bw, bh]
    }
    var faces: [[String: Any]] = []
    for obs in (req.results ?? []) {
        let bb = obs.boundingBox
        let fx = max(0, Int((bb.origin.x * Double(w)).rounded()))
        let fy = max(0, Int(((1.0 - bb.origin.y - bb.size.height) * Double(h)).rounded()))
        let fw = max(8, Int((bb.size.width * Double(w)).rounded()))
        let fh = max(8, Int((bb.size.height * Double(h)).rounded()))
        var entry: [String: Any] = [
            "faceBox": [fx, fy, fw, fh],
            "center": [fx + fw / 2, fy + fh / 2],
        ]
        if let le = regionBox(obs.landmarks?.leftEye, faceRect: bb) { entry["leftEyeBox"] = le }
        if let re = regionBox(obs.landmarks?.rightEye, faceRect: bb) { entry["rightEyeBox"] = re }
        if let nose = regionBox(obs.landmarks?.nose, faceRect: bb) { entry["noseBox"] = nose }
        if let lips = regionBox(obs.landmarks?.outerLips, faceRect: bb) { entry["lipsBox"] = lips }
        faces.append(entry)
    }
    let payload: [String: Any] = ["ok": true, "width": w, "height": h, "faces": faces]
    if let data = try? JSONSerialization.data(withJSONObject: payload),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

let args = CommandLine.arguments
if args.count < 2 {
    fail("Usage: neuralchroma-macos-helper <lift-subject|select-sky|super-res|auto-enhance|depth-map|capture-windows> ...")
}
switch args[1] {
case "object-labels":
    guard args.count == 4 else { fail("object-labels <in.png> <out.bin>") }
    cmdObjectLabels(args[2], args[3])
case "lift-subject":
    guard args.count >= 4 else { fail("lift-subject <in.png> <out.png>") }
    cmdLiftSubject(args[2], args[3])
case "select-sky":
    guard args.count >= 4 else { fail("select-sky <in.png> <out.png>") }
    cmdSelectSky(args[2], args[3])
case "super-res":
    guard args.count >= 5 else { fail("super-res <in.png> <out.png> <scale> [denoise]") }
    let sc = Double(args[4]) ?? 2.0
    let dn = args.count >= 6 ? (Double(args[5]) ?? 0.35) : 0.35
    cmdSuperRes(args[2], args[3], sc, dn)
case "auto-enhance":
    guard args.count >= 4 else { fail("auto-enhance <in.png> <out.png>") }
    cmdAutoEnhance(args[2], args[3])
case "depth-map":
    guard args.count >= 4 else { fail("depth-map <in.png> <out.png>") }
    cmdDepthMap(args[2], args[3])
case "capture-windows":
    guard args.count >= 3 else { fail("capture-windows <out_dir>") }
    cmdCaptureWindows(args[2])
case "decode-rgba":
    guard args.count >= 4 else { fail("decode-rgba <in.img> <out.rgba>") }
    cmdDecodeRgba(args[2], args[3])
case "ocr-text":
    guard args.count >= 3 else { fail("ocr-text <in.png>") }
    cmdOcrText(args[2])
case "face-landmarks":
    guard args.count >= 3 else { fail("face-landmarks <in.png>") }
    cmdFaceLandmarks(args[2])
default:
    fail("Unknown subcommand \(args[1])")
}
