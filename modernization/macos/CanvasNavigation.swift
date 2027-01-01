// SPDX-License-Identifier: GPL-3.0-or-later
import CoreGraphics

// Translation and zoom belong to each document. All input here is in view
// points relative to the center of the viewport, independent of Retina scale.
struct CanvasNavigation {
    var zoom: CGFloat?
    var pan = CGSize.zero

    mutating func magnify(_ factor: CGFloat, fit: CGFloat, at anchor: CGPoint = .zero) {
        let old = zoom ?? fit
        let next = min(32, max(0.01, old * factor))
        let ratio = next / old
        // The same document pixel must remain under the pointer, even at a limit.
        pan = CGSize(width: anchor.x + (pan.width - anchor.x) * ratio,
                     height: anchor.y + (pan.height - anchor.y) * ratio)
        zoom = next
    }

    mutating func scroll(dx: CGFloat, dy: CGFloat, precise: Bool, horizontal: Bool,
                         zooming: Bool, fit: CGFloat, at anchor: CGPoint) {
        if zooming {
            let amount = dy != 0 ? dy : dx
            guard amount != 0 else { return }
            magnify(pow(2, amount / (precise ? 240 : 4)), fit: fit, at: anchor)
        } else {
            // AppKit already rotates some Shift-wheel events onto the X axis.
            let unit: CGFloat = precise ? 1 : 32
            pan.width += (horizontal && abs(dy) > abs(dx) ? dy : dx) * unit
            if !horizontal { pan.height += dy * unit }
        }
    }

    mutating func zoomTo(_ box: CGRect, viewport: CGSize, fit: CGFloat) {
        guard box.width > 0, box.height > 0 else { return }
        let center = CGPoint(x: box.midX - viewport.width / 2, y: box.midY - viewport.height / 2)
        pan.width -= center.x
        pan.height -= center.y
        magnify(min(viewport.width / box.width, viewport.height / box.height), fit: fit)
    }
}
