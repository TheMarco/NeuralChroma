// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
import MetalKit
import CoreImage.CIFilterBuiltins

private struct DetailRequest: Equatable {
    let pixels: CGRect
    let revision: Int
}

private struct Detail {
    let request: DetailRequest
    let image: CGImage
}

// Only the viewport owns a drawable, even at 3200% zoom. Coordinates in SwiftUI
// are top-left points, whereas Core Image composites bottom-left device pixels.
private struct MetalProjection: NSViewRepresentable {
    let image: CGImage
    let before: CGImage?
    let detail: Detail?
    let documentSize: CGSize
    let split: CGFloat
    let rect: CGRect
    let dark: Bool
    let device: MTLDevice

    final class Renderer: NSObject, MTKViewDelegate {
        let queue: MTLCommandQueue?
        let context: CIContext
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        var scene: MetalProjection?

        init(device: MTLDevice) {
            queue = device.makeCommandQueue()
            context = CIContext(mtlDevice: device, options: [.cacheIntermediates: false])
        }

        func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) { view.needsDisplay = true }

        func draw(in view: MTKView) {
            guard let scene, view.bounds.width > 0, let buffer = queue?.makeCommandBuffer(),
                  let drawable = view.currentDrawable else { return }
            let bounds = CGRect(origin: .zero, size: view.drawableSize)
            let ratio = bounds.width / view.bounds.width
            let area = CGRect(x: scene.rect.minX * ratio, y: bounds.height - scene.rect.maxY * ratio,
                              width: scene.rect.width * ratio, height: scene.rect.height * ratio)
            func gray(_ level: CGFloat) -> CIColor { CIColor(red: level, green: level, blue: level) }
            let background = CIImage(color: gray(scene.dark ? 0.083 : 0.81)).cropped(to: bounds)
            func scaled(_ image: CGImage, into area: CGRect) -> CIImage {
                let transform = CGAffineTransform(translationX: area.minX, y: area.minY)
                    .scaledBy(x: area.width / CGFloat(image.width), y: area.height / CGFloat(image.height))
                let source = CIImage(cgImage: image)
                return (transform.a > 3 ? source.samplingNearest() : source).transformed(by: transform)
            }
            var canvas = background
            if area.intersects(bounds) {
                let checker = CIFilter.checkerboardGenerator()
                checker.width = Float(9 * ratio)
                checker.sharpness = 1
                checker.color0 = gray(0.7)
                checker.color1 = gray(0.86)
                let base = (checker.outputImage ?? background).cropped(to: area)
                var output = scaled(scene.image, into: area).composited(over: base)
                if let detail = scene.detail {
                    let box = detail.request.pixels
                    let scale = area.width / scene.documentSize.width
                    let target = CGRect(x: area.minX + box.minX * scale, y: area.maxY - box.maxY * scale,
                                        width: box.width * scale, height: box.height * scale)
                    let focused = scaled(detail.image, into: target).composited(over: base).cropped(to: target)
                    output = focused.composited(over: output)
                }
                if let original = scene.before {
                    let crop = CGRect(x: area.minX, y: area.minY, width: area.width * scene.split, height: area.height)
                    let left = scaled(original, into: area).composited(over: base).cropped(to: crop)
                    output = left.composited(over: output)
                }
                canvas = output.cropped(to: area).composited(over: background)
            }
            context.render(canvas, to: drawable.texture, commandBuffer: buffer, bounds: bounds, colorSpace: space)
            buffer.present(drawable)
            buffer.commit()
        }
    }

    func makeCoordinator() -> Renderer { Renderer(device: device) }
    func makeNSView(context: Context) -> MTKView {
        let view = MTKView(frame: .zero, device: device)
        view.framebufferOnly = false
        view.enableSetNeedsDisplay = true
        view.isPaused = true
        view.delegate = context.coordinator
        return view
    }
    func updateNSView(_ view: MTKView, context: Context) {
        context.coordinator.scene = self
        view.needsDisplay = true
    }
}

struct Viewport: View {
    @Environment(\.colorScheme) private var scheme
    let app: Studio
    let tab: Tab
    let doc: Snapshot
    let image: CGImage
    @Environment(\.displayScale) private var displayScale
    @State private var detail: Detail?
    @State private var points: [CGPoint] = []
    @State private var marquee: CGRect?
    @AppStorage("studio.zoomWheel") private var zoomWheel = false
    private static let gpu = MTLCreateSystemDefaultDevice()

    var body: some View {
        GeometryReader { proxy in
            let fit = max(0.01, min(32, (proxy.size.width-64) / doc.size.width, (proxy.size.height-64) / doc.size.height))
            let scale = tab.navigation.zoom ?? fit
            let size = CGSize(width: doc.size.width * scale, height: doc.size.height * scale)
            let rect = CGRect(x: (proxy.size.width-size.width)/2 + tab.navigation.pan.width,
                              y: (proxy.size.height-size.height)/2 + tab.navigation.pan.height,
                              width: size.width, height: size.height)
            let request = detailRequest(rect, scale: scale, viewport: proxy.size)
            ZStack {
                if let gpu = Self.gpu {
                    MetalProjection(image: image, before: tab.comparison ? tab.original : nil,
                                    detail: detail?.request == request ? detail : nil, documentSize: doc.size,
                                    split: tab.split, rect: rect, dark: scheme == .dark, device: gpu)
                        .allowsHitTesting(false)
                        .task(id: request) {
                            detail = nil
                            guard let request else { return }
                            // Coalesce pinch and pan updates before requesting full-resolution pixels.
                            do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
                            if let frame = await tab.detail(request.pixels, revision: request.revision), !Task.isCancelled {
                                detail = Detail(request: request, image: frame)
                            }
                        }
                } else {
                    Image(decorative: image, scale: 1).resizable()
                        .frame(width: rect.width, height: rect.height)
                        .overlay(alignment: .leading) {
                            if tab.comparison, let original = tab.original {
                                Image(decorative: original, scale: 1).resizable()
                                    .frame(width: rect.width, height: rect.height)
                                    .frame(width: rect.width * tab.split, alignment: .leading).clipped()
                            }
                        }
                        .position(x: rect.midX, y: rect.midY)
                }
                overlays(rect, scale)
                if let marquee {
                    Rectangle().stroke(.white, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                        .background(.black.opacity(0.18)).frame(width: marquee.width, height: marquee.height)
                        .position(x: marquee.midX, y: marquee.midY).allowsHitTesting(false)
                }
                CanvasInput(app: app, tab: tab, fit: fit, rect: rect, scale: scale, documentSize: doc.size,
                            zoomWheel: zoomWheel, points: $points, marquee: $marquee)
            }
            .frame(width: proxy.size.width, height: proxy.size.height).clipped().contentShape(Rectangle())
            .onChange(of: fit, initial: true) { app.fitScale = fit }
            .accessibilityElement(children: .ignore).accessibilityLabel("Image canvas, \(doc.name), \(app.tool.rawValue)")
        }
    }

    private func detailRequest(_ rect: CGRect, scale: CGFloat, viewport: CGSize) -> DetailRequest? {
        guard image.width < doc.width, scale * displayScale > CGFloat(image.width) / doc.size.width else { return nil }
        let visible = rect.intersection(CGRect(origin: .zero, size: viewport))
        guard !visible.isEmpty else { return nil }
        let box = CGRect(x: (visible.minX-rect.minX)/scale, y: (visible.minY-rect.minY)/scale,
                         width: visible.width/scale, height: visible.height/scale)
            .integral.intersection(CGRect(origin: .zero, size: doc.size))
        guard box.width * box.height <= 8 * 1024 * 1024 else { return nil }
        return DetailRequest(pixels: box, revision: doc.revision)
    }

    private func overlays(_ rect: CGRect, _ scale: CGFloat) -> some View {
        Canvas { context, _ in
            let transform = CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale)
            if tab.comparison {
                let x = rect.minX + tab.split * rect.width
                context.fill(Path(CGRect(x: x-1, y: rect.minY, width: 2, height: rect.height)), with: .color(.white))
                return
            }
            if !doc.selection.empty {
                var edges = Path()
                for loop in doc.selection.contours ?? [] where loop.count >= 6 && loop.count.isMultiple(of: 2) {
                    for i in stride(from: 0, to: loop.count, by: 2) {
                        let p = CGPoint(x: loop[i], y: loop[i+1]).applying(transform)
                        if i == 0 { edges.move(to: p) } else { edges.addLine(to: p) }
                    }
                    edges.closeSubpath()
                }
                if edges.isEmpty { edges.addRect(doc.selection.rect.applying(transform)) }
                context.stroke(edges, with: .color(.black))
                context.stroke(edges, with: .color(.white), style: StrokeStyle(dash: [4,4]))
            }
            if app.tool == .move, let box = tab.layer?.rect {
                var bounds = box.applying(transform)
                if let start = points.first, let end = points.last {
                    bounds = bounds.offsetBy(dx: (end.x-start.x)*scale, dy: (end.y-start.y)*scale)
                }
                context.stroke(Path(bounds), with: .color(.studioAccent), lineWidth: 1)
            }
            guard let a = points.first?.applying(transform), let b = points.last?.applying(transform) else { return }
            let box = CGRect(x: min(a.x,b.x), y: min(a.y,b.y), width: abs(a.x-b.x), height: abs(a.y-b.y))
            var path = Path()
            if app.tool.paint || app.tool == .lasso {
                path.addLines(points.map { $0.applying(transform) })
            } else if app.tool == .gradient || (app.tool == .shape && ["line","arrow"].contains(app.shape)) {
                path.addLines([a,b])
            } else if app.tool == .ellipse || (app.tool == .shape && app.shape == "ellipse") {
                path.addEllipse(in: box)
            } else if [.marquee, .crop, .shape].contains(app.tool) { path.addRect(box) }
            if app.tool.paint {
                context.clip(to: Path(rect))
                let color = app.tool == .eraser ? Color.gray.opacity(0.7) : app.foreground
                context.stroke(path, with: .color(color.opacity(app.brushOpacity)), style: StrokeStyle(lineWidth: app.brushSize * scale, lineCap: .round, lineJoin: .round))
            } else {
                context.stroke(path, with: .color(.black.opacity(0.7)), lineWidth: 2)
                context.stroke(path, with: .color(.white), style: StrokeStyle(dash: [5,3]))
            }
        }
        .allowsHitTesting(false)
    }
}
