// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI

// AppKit delivers precise trackpad deltas, momentum, wheel ticks and pinch
// increments to the view under the pointer. Scrolling a dock stays in that dock.
struct CanvasInput: NSViewRepresentable {
    let app: Studio
    let tab: Tab
    let fit: CGFloat
    let rect: CGRect
    let scale: CGFloat
    let documentSize: CGSize
    let zoomWheel: Bool
    @Binding var points: [CGPoint]
    @Binding var marquee: CGRect?

    func makeNSView(context: Context) -> Surface { Surface(input: self) }
    func updateNSView(_ view: Surface, context: Context) {
        view.input = self
        view.updateCursor()
    }

    final class Surface: NSView {
        var input: CanvasInput
        private var monitor: Any?
        private var option = false
        private var cursor = NSCursor.arrow
        private var start = CGPoint.zero
        private var drag: Drag?
        private enum Drag {
            case pan(CGSize), zoom(Bool), split, edit(Tool)
        }

        init(input: CanvasInput) {
            self.input = input
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { nil }
        override var isFlipped: Bool { true }
        override var acceptsFirstResponder: Bool { true }

        override func viewWillMove(toWindow window: NSWindow?) {
            if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
            NotificationCenter.default.removeObserver(self)
            if let window {
                monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp, .flagsChanged]) {
                    [weak self] event in self?.keyEvent(event) == true ? nil : event
                }
                NotificationCenter.default.addObserver(self, selector: #selector(cancelInput),
                    name: NSWindow.didResignKeyNotification, object: window)
            }
            super.viewWillMove(toWindow: window)
        }

        @objc private func cancelInput() {
            drag = nil
            input.points = []
            input.marquee = nil
            input.app.temporaryTool = nil
            option = false
            updateCursor()
        }

        private func keyEvent(_ event: NSEvent) -> Bool {
            guard let window, window.isKeyWindow, event.window === window else { return false }
            let app = input.app
            if event.type == .keyUp && event.keyCode == 49 && app.temporaryTool != nil {
                app.temporaryTool = nil
                updateCursor()
                return true
            }
            guard app.editing, !(window.firstResponder is NSText), window.attachedSheet == nil,
                  NSApp.modalWindow == nil else { return false }
            let flags = event.modifierFlags
            if event.type == .flagsChanged {
                option = flags.contains(.option)
                if app.temporaryTool != nil { app.temporaryTool = flags.contains(.command) ? .zoom : .hand }
                updateCursor()
            } else if event.type == .keyDown {
                if event.keyCode == 53, drag != nil { cancelInput(); return true }
                if event.keyCode == 49, !flags.contains(.control), !flags.contains(.function) {
                    app.temporaryTool = flags.contains(.command) ? .zoom : .hand
                    updateCursor()
                    return true
                }
            }
            return false
        }

        func updateCursor() {
            let next: NSCursor
            if case .pan = drag { next = .closedHand }
            else if input.tab.comparison && input.app.temporaryTool == nil { next = .resizeLeftRight }
            else {
                switch input.app.activeTool {
                case .hand: next = .openHand
                case .zoom: next = option ? .zoomOut : .zoomIn
                case .move: next = .arrow
                case .text: next = .iBeam
                default: next = .crosshair
                }
            }
            guard next !== cursor else { return }
            cursor = next
            window?.invalidateCursorRects(for: self)
        }

        override func resetCursorRects() { addCursorRect(bounds, cursor: cursor) }
        private func location(_ event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) }
        private func anchor(_ point: CGPoint) -> CGPoint {
            CGPoint(x: point.x - bounds.midX, y: point.y - bounds.midY)
        }

        override func scrollWheel(with event: NSEvent) {
            guard input.app.editing, drag == nil else { return }
            let precise = event.hasPreciseScrollingDeltas
            let flags = event.modifierFlags
            let wheelZoom = input.zoomWheel && !precise
            input.tab.navigation.scroll(dx: event.scrollingDeltaX, dy: event.scrollingDeltaY,
                precise: precise, horizontal: flags.contains(.shift), zooming: flags.contains(.option) != wheelZoom,
                fit: input.fit, at: anchor(location(event)))
        }

        override func magnify(with event: NSEvent) {
            guard input.app.editing, drag == nil, event.magnification != 0 else { return }
            input.tab.navigation.magnify(1 + event.magnification, fit: input.fit, at: anchor(location(event)))
        }

        override func otherMouseDown(with event: NSEvent) {
            guard event.buttonNumber == 2, input.app.editing, drag == nil else { return }
            start = location(event)
            drag = .pan(input.tab.navigation.pan)
            updateCursor()
        }
        override func otherMouseDragged(with event: NSEvent) {
            if event.buttonNumber == 2, case .pan = drag { mouseDragged(with: event) }
        }
        override func otherMouseUp(with event: NSEvent) {
            if event.buttonNumber == 2, case .pan = drag { mouseUp(with: event) }
        }

        override func mouseDown(with event: NSEvent) {
            guard input.app.editing, drag == nil else { return }
            window?.makeFirstResponder(self)
            start = location(event)
            if input.tab.comparison && input.app.temporaryTool == nil { drag = .split }
            else if input.app.activeTool == .hand { drag = .pan(input.tab.navigation.pan) }
            else if input.app.activeTool == .zoom { drag = .zoom(event.modifierFlags.contains(.option)) }
            else if input.rect.contains(start) { drag = .edit(input.app.tool) }
            updateCursor()
            mouseDragged(with: event)
        }

        override func mouseDragged(with event: NSEvent) {
            let p = location(event)
            switch drag {
            case .pan(let initial):
                input.tab.navigation.pan = CGSize(width: initial.width + p.x - start.x,
                                                   height: initial.height + p.y - start.y)
            case .zoom(let out):
                if !out && abs(p.x - start.x) > 3 && abs(p.y - start.y) > 3 {
                    input.marquee = CGRect(x: start.x, y: start.y, width: p.x - start.x, height: p.y - start.y).standardized
                } else { input.marquee = nil }
            case .split:
                input.tab.split = min(1, max(0, (p.x - input.rect.minX) / input.rect.width))
            case .edit:
                let point = CGPoint(x: max(0, min(input.documentSize.width - 0.001, (p.x - input.rect.minX) / input.scale)),
                                    y: max(0, min(input.documentSize.height - 0.001, (p.y - input.rect.minY) / input.scale)))
                if input.points.last != point { input.points.append(point) }
            case nil: break
            }
        }

        override func mouseUp(with event: NSEvent) {
            defer {
                drag = nil
                input.points = []
                input.marquee = nil
                updateCursor()
            }
            guard input.app.editing, input.tab === input.app.active else { return }
            mouseDragged(with: event)
            switch drag {
            case .zoom(let out):
                if let box = input.marquee {
                    input.tab.navigation.zoomTo(box, viewport: bounds.size, fit: input.fit)
                } else {
                    input.tab.navigation.magnify(out ? 0.5 : 2, fit: input.fit, at: anchor(start))
                }
            case .edit(let tool) where tool == input.app.tool && !input.tab.comparison:
                input.app.apply(input.points)
            default: break
            }
        }
    }
}
