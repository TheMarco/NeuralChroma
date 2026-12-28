export interface MarqueeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes a marquee bounding box from start -> current document coordinates,
 * supporting Photoshop-exact Shift (1:1 square/circle) and Option/Alt (draw from center).
 */
export function computeMarqueeBox(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
  constrainSquare: boolean,
  fromCenter: boolean,
  constraint?: {mode:"free"|"ratio"|"size";w:number;h:number}
): MarqueeBox {
  let dx = curX - startX;
  let dy = curY - startY;
  if (constraint?.mode==="size") {
    dx = constraint.w * (dx<0?-1:1) / (fromCenter?2:1);
    dy = constraint.h * (dy<0?-1:1) / (fromCenter?2:1);
  } else if (constraint?.mode==="ratio") {
    const ratio=constraint.w/constraint.h;
    if (Math.abs(dx)>=Math.abs(dy)*ratio) dy=(dy<0?-1:1)*Math.abs(dx)/ratio;
    else dx=(dx<0?-1:1)*Math.abs(dy)*ratio;
  } else if (constrainSquare) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * side;
    dy = Math.sign(dy || 1) * side;
  }
  if (fromCenter) {
    const rx = Math.abs(dx);
    const ry = Math.abs(dy);
    return {
      x: startX - rx,
      y: startY - ry,
      width: rx * 2,
      height: ry * 2,
    };
  }
  const ex = startX + dx;
  const ey = startY + dy;
  return {
    x: Math.min(startX, ex),
    y: Math.min(startY, ey),
    width: Math.abs(dx),
    height: Math.abs(dy),
  };
}

/**
 * Exact even-odd ray-casting point-in-polygon across multiple closed selection loops
 * (supports L-shapes, disconnected islands, and interior subtracted holes).
 * Each contour is a flat array `[x0, y0, x1, y1, ...]`.
 */
export function pointInSelectionContours(
  px: number,
  py: number,
  contours: readonly (readonly number[])[]
): boolean {
  let inside = false;
  for (const loop of contours) {
    const n = loop.length >> 1;
    if (n < 3) continue;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = loop[i * 2];
      const yi = loop[i * 2 + 1];
      const xj = loop[j * 2];
      const yj = loop[j * 2 + 1];
      const crossesY = (yi > py) !== (yj > py);
      if (crossesY) {
        const intersectX = ((xj - xi) * (py - yi)) / (yj - yi) + xi;
        if (px < intersectX) {
          inside = !inside;
        }
      }
    }
  }
  return inside;
}
