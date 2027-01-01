// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif

// Match the studio family’s dark chrome while respecting Light and System.
extension Color {
    static let studioAccent = adaptive(dark: NSColor(srgbRed: 0.72, green: 0.65, blue: 1, alpha: 1),
                                       light: NSColor(srgbRed: 0.39, green: 0.25, blue: 0.8, alpha: 1))
    static let studioPanel = gray(dark: 0.135, light: 0.94)
    static let studioBar = gray(dark: 0.116, light: 0.9)
    static let studioRail = gray(dark: 0.17, light: 0.88)
    private static func gray(dark: CGFloat, light: CGFloat) -> Color {
        adaptive(dark: NSColor(white: dark, alpha: 1), light: NSColor(white: light, alpha: 1))
    }
    private static func adaptive(dark: NSColor, light: NSColor) -> Color {
        Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light })
    }
}

extension Studio {
    func activate(_ tool: Tool) {
        self.tool = tool
        active?.comparison = false
    }
    func resetColors() { foreground = .black; background = .white }
    func swapColors() { (foreground, background) = (background, foreground) }
}

enum ShapeTool: String, CaseIterable, Identifiable {
    case rect, rounded = "rounded-rect", ellipse, line, arrow
    var id: Self { self }
    var title: String {
        switch self {
        case .rect: "Rectangle"
        case .rounded: "Rounded Rectangle"
        default: rawValue.capitalized
        }
    }
    private var symbol: String {
        switch self {
        case .rect: "rectangle"
        case .rounded: "rectangle"
        case .ellipse: "oval"
        case .line: "line.diagonal"
        case .arrow: "arrow.up.right"
        }
    }
    @ViewBuilder var icon: some View {
        if self == .rounded {
            RoundedRectangle(cornerRadius: 4).stroke(lineWidth: 1.4).frame(width: 17, height: 14)
        } else {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium))
        }
    }
}

struct Toolbox: View {
    let app: Studio

    var body: some View {
        GeometryReader { area in
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 2) {
                    row(.move, .marquee)
                    row(.wand, .lasso)
                    row(.ellipse, .crop)
                    rule
                    HStack(spacing: 2) { shape(.line); slot(.text) }
                    HStack(spacing: 2) { shape(.rect); shape(.rounded) }
                    HStack(spacing: 2) { shape(.ellipse); shape(.arrow) }
                    rule
                    row(.brush, .pencil)
                    row(.eraser, .fill)
                    rule
                    row(.gradient, .sample)
                    row(.hand, .zoom)
                    Divider().padding(.horizontal, 6).padding(.vertical, 7)
                    ToolPaint(app: app)
                    Spacer(minLength: 4)
                    Menu {
                        ForEach(Tool.allCases) { tool in
                            Button(tool.hint) { app.activate(tool) }
                        }
                    } label: { Image(systemName: "ellipsis") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width: 28)
                    .help("All tools and shortcuts").accessibilityLabel("All tools and shortcuts")
                }.padding(.vertical, 5).frame(width: 74).frame(minHeight: area.size.height)
            }.scrollBounceBehavior(.basedOnSize)
        }.frame(width: 74).background(Color.studioRail)
    }

    private var rule: some View { Divider().padding(.horizontal, 6).padding(.vertical, 3) }

    private func row(_ first: Tool, _ second: Tool) -> some View {
        HStack(spacing: 2) { slot(first); slot(second) }
    }

    private func slot(_ tool: Tool) -> some View { ToolSlot(app: app, tool: tool) }
    private func shape(_ shape: ShapeTool) -> some View { ToolSlot(app: app, tool: .shape, shape: shape) }
}

extension Tool {
    var guideName: String? {
        switch self {
        case .crop: return "crop"
        case .lasso: return "lasso"
        case .text: return "text"
        case .brush: return "brush"
        case .gradient: return "gradient"
        case .zoom: return "zoom"
        default: return nil
        }
    }
}

private extension Tool {
    var hint: String { "\(rawValue) (\(glyph.key.uppercased()))" }
}

private struct ToolSlot: View {
    let app: Studio
    let tool: Tool
    var shape: ShapeTool?
    @State private var hover = false
    @State private var showing = false
    private var selected: Bool {
        app.activeTool == tool && (shape == nil || shape?.rawValue == app.shape)
            && (app.active?.comparison == false || app.temporaryTool != nil)
    }
    private var help: String {
        switch tool {
        case .hand: "Hand (H) · Hold Space to pan · Double-click to fit"
        case .zoom: "Zoom (Z) · Double-click for 100%"
        case .gradient: "Gradient (G) · Hold or right-click for gradient types"
        default: shape?.title ?? tool.hint
        }
    }

    var body: some View {
        Button {
            if let shape { app.shape = shape.rawValue }
            app.activate(tool)
            if NSApp.currentEvent?.type == .leftMouseUp, NSApp.currentEvent?.clickCount == 2 {
                if tool == .hand { app.active?.fit() }
                if tool == .zoom { app.active?.actualSize() }
            }
        } label: {
            icon.frame(width: 32, height: 30)
                .overlay(alignment: .bottomTrailing) {
                    if tool == .gradient {
                        Path { path in
                            path.move(to: CGPoint(x: 0, y: 5))
                            path.addLine(to: CGPoint(x: 5, y: 0))
                            path.addLine(to: CGPoint(x: 5, y: 5))
                        }.fill().frame(width: 5, height: 5).padding(2)
                    }
                }
                .foregroundStyle(selected ? Color.white : .primary.opacity(0.86))
                .background(selected ? Color(white: 0.075) : hover ? .primary.opacity(0.1) : .clear,
                            in: RoundedRectangle(cornerRadius: 4))
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(selected ? Color.white.opacity(0.24) : .clear))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).onHover { hover = $0 }.help(help).accessibilityLabel(help)
            .guideTarget(tool == .hand ? "hand" : tool.guideName ?? "")
            .accessibilityAddTraits(selected ? .isSelected : [])
            .contextMenu { if tool == .gradient { gradientTypes } }
            .simultaneousGesture(LongPressGesture(minimumDuration: 0.35).onEnded { _ in
                if tool == .gradient { showing = true }
            })
            .popover(isPresented: $showing, arrowEdge: .trailing) {
                VStack(alignment: .leading, spacing: 8) { gradientTypes }.buttonStyle(.plain).padding(12)
            }
    }

    private var gradientTypes: some View {
        ForEach(Tool.gradients, id: \.self) { name in
            Button(name.capitalized) {
                app.gradient = name
                app.activate(.gradient)
                showing = false
            }
        }
    }

    @ViewBuilder private var icon: some View {
        if let shape { shape.icon }
        else if tool == .move {
            let arrow = Path { path in
                path.move(to: CGPoint(x: 3, y: 1))
                for point in [(15, 11), (10, 11), (13, 17), (10, 18), (7, 12), (3, 16)] {
                    path.addLine(to: CGPoint(x: point.0, y: point.1))
                }
                path.closeSubpath()
            }
            ZStack { arrow.fill(.black); arrow.stroke(.white, lineWidth: 1.2) }.frame(width: 18, height: 19)
        } else if tool == .fill {
            ZStack {
                Path { p in
                    p.move(to: CGPoint(x: 1, y: 10))
                    p.addLine(to: CGPoint(x: 8, y: 3))
                    p.addLine(to: CGPoint(x: 16, y: 11))
                    p.addLine(to: CGPoint(x: 9, y: 18))
                    p.closeSubpath()
                    p.move(to: CGPoint(x: 5, y: 0))
                    p.addLine(to: CGPoint(x: 11, y: 6))
                }.stroke(style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))
                Path { p in
                    p.move(to: CGPoint(x: 2, y: 10))
                    p.addLine(to: CGPoint(x: 15, y: 10))
                    p.addLine(to: CGPoint(x: 9, y: 18))
                }.fill()
                Image(systemName: "drop.fill").font(.system(size: 7)).offset(x: 8, y: 6)
            }.frame(width: 20, height: 19)
        } else if tool == .text {
            Text("T").font(.system(size: 21, weight: .semibold, design: .serif))
        } else if tool == .gradient {
            Rectangle().fill(LinearGradient(colors: [.white, .black], startPoint: .leading, endPoint: .trailing))
                .frame(width: 18, height: 14).border(.white.opacity(0.85))
        } else {
            Image(systemName: tool.glyph.symbol).font(.system(size: 16, weight: .medium))
        }
    }
}

private struct ToolPaint: View {
    @Bindable var app: Studio

    var body: some View {
        VStack(spacing: 7) {
            ZStack {
                PaintWell(name: "Background", color: $app.background).offset(x: 10, y: 10)
                PaintWell(name: "Foreground", color: $app.foreground).offset(x: -10, y: -10)
                Button { app.swapColors() } label: {
                    Image(systemName: "arrow.triangle.2.circlepath").frame(width: 18, height: 18)
                }.offset(x: 20, y: -20).help("Swap colors (X)").accessibilityLabel("Swap colors")
                Button { app.resetColors() } label: {
                    ZStack {
                        Rectangle().fill(.white).border(.gray).frame(width: 10, height: 10).offset(x: 2, y: 2)
                        Rectangle().fill(.black).border(.white).frame(width: 10, height: 10).offset(x: -2, y: -2)
                    }.frame(width: 18, height: 18)
                }.offset(x: -20, y: 20).help("Default colors (D)").accessibilityLabel("Default colors")
            }.frame(width: 60, height: 60)
            HStack(spacing: 4) {
                chip(.fill) { app.foreground }
                chip(.gradient) { LinearGradient(colors: [app.foreground, app.background], startPoint: .leading, endPoint: .trailing) }
                chip(.eraser) {
                    Color.white.overlay(Rectangle().fill(.red).frame(height: 2).rotationEffect(.degrees(-45)))
                }
            }
        }.buttonStyle(.plain)
    }

    private func chip(_ tool: Tool, @ViewBuilder content: () -> some View) -> some View {
        Button { app.activate(tool) } label: {
            content().frame(width: 15, height: 15).border(.black.opacity(0.65))
        }.help(tool.hint).accessibilityLabel(tool.hint)
    }
}

struct PaintWell: View {
    let name: String
    @Binding var color: Color
    var size: CGFloat = 34
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: {
            Rectangle().fill(color).frame(width: size, height: size).border(.black)
                .padding(1).background(.white).border(.black.opacity(0.55))
        }.buttonStyle(.plain).accessibilityLabel(name + " color").help(name + " · " + color.hex.uppercased())
            .popover(isPresented: $showing) {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        ColorPicker(name, selection: $color, supportsOpacity: false)
                        Spacer()
                        Text(color.hex.uppercased()).font(.caption.monospaced()).textSelection(.enabled)
                    }
                    Swatches(color: $color)
                }.frame(width: 240).padding(12)
            }
    }
}
