export type Raster = { rgba8: Uint8ClampedArray; w: number; h: number };
export type Registration = { matrix: number[]; score: number; matches: number };
type Mode = "translation" | "similarity" | "perspective";
type Low = { g: Float32Array; w: number; h: number; s: number };
type Feat = { x: number; y: number; a: number; d: Float32Array };
type Pair = { mx: number; my: number; rx: number; ry: number; dist: number };
const MAX_EDGE = 700, MAX_FEATS = 420, NMS_R = 7, DESC_N = 8, DESC_R = 10, INLIER_PX = 3, RMAX2 = 0.64;
function fail(why: string): never { throw new Error("" + why); }
function checkRaster(r: Raster, name: string): void {
  if (!r || !Number.isInteger(r.w) || !Number.isInteger(r.h) || r.w < 16 || r.h < 16) fail(name + " raster must be >=16x16");
  if (!(r.rgba8 instanceof Uint8ClampedArray) || r.rgba8.length !== r.w * r.h * 4) fail(name + " rgba8 length must equal w*h*4");
}
function downsample(r: Raster): Low {
  const s = Math.min(1, MAX_EDGE / Math.max(r.w, r.h));
  const w = Math.max(16, Math.round(r.w * s)), h = Math.max(16, Math.round(r.h * s));
  const g = new Float32Array(w * h);
  const sx = r.w / w, sy = r.h / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.min(r.h, Math.ceil((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.min(r.w, Math.ceil((x + 1) * sx));
      let sum=0, count=0;
      // Preserve silhouettes on sparsely painted layers. RGB under zero alpha is undefined.
      for(let yy=y0;yy<y1;yy++)for(let xx=x0;xx<x1;xx++){
        const o=(yy*r.w+xx)*4,alpha=r.rgba8[o+3]/255;
        const luma=.299*r.rgba8[o]+.587*r.rgba8[o+1]+.114*r.rgba8[o+2];
        sum+=alpha*luma+(1-alpha)*127.5;
        count++;
      }
      g[y*w+x]=sum/count;
    }
  }
  return { g, w, h, s: w / r.w };
}
function variance(g: Float32Array): number {
  let n = 0, mean = 0;
  for (let i = 0; i < g.length; i++) { n++; mean += g[i]; }
  if (n < 64) return 0;
  mean /= n; let v = 0;
  for (let i = 0; i < g.length; i++) { const d = g[i] - mean; v += d * d; }
  return v / n;
}
function solve(n: number, a: Float64Array, b: Float64Array): number[] | null {
  const aug: number[][] = [];
  for (let i = 0; i < n; i++) { const row: number[] = []; for (let j = 0; j < n; j++) row.push(a[i * n + j]); row.push(b[i]); aug.push(row); }
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(aug[r][c]) > Math.abs(aug[p][c])) p = r;
    if (Math.abs(aug[p][c]) < 1e-12) return null;
    const t = aug[c]; aug[c] = aug[p]; aug[p] = t;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = aug[r][c] / aug[c][c];
      if (f !== 0) for (let k = c; k <= n; k++) aug[r][k] -= f * aug[c][k];
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(aug[i][n] / aug[i][i]);
  return out;
}
function detect(low: Low): { x: number; y: number; r: number }[] {
  const { g, w, h } = low;
  const ix = new Float32Array(w * h), iy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    ix[i] = (g[i + 1] - g[i - 1]) / 2; iy[i] = (g[i + w] - g[i - w]) / 2;
  }
  const resp = new Float32Array(w * h);
  let max = 0;
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    let a = 0, b = 0, c = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const j = i + dy * w + dx;
      a += ix[j] * ix[j]; b += iy[j] * iy[j]; c += ix[j] * iy[j];
    }
    const v = a * b - c * c - 0.04 * (a + b) * (a + b);
    resp[i] = v; if (v > max) max = v;
  }
  if (!(max > 0)) return [];
  const th = max * 0.01, pts: { x: number; y: number; r: number }[] = [];
  for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    const i = y * w + x, v = resp[i];
    if (v < th) continue;
    let peak = true;
    for (let dy = -NMS_R; dy <= NMS_R && peak; dy++) for (let dx = -NMS_R; dx <= NMS_R; dx++) {
      if (!dx && !dy) continue;
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      if (resp[yy * w + xx] > v) { peak = false; break; }
    }
    if (peak) pts.push({ x, y, r: v });
  }
  pts.sort((p, q) => q.r - p.r);
  return pts.slice(0, MAX_FEATS);
}
function bilin(g: Float32Array, w: number, h: number, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) return NaN;
  const i = y0 * w + x0;
  return g[i] * (1 - fx) * (1 - fy) + g[i + 1] * fx * (1 - fy) + g[i + w] * (1 - fx) * fy + g[i + w + 1] * fx * fy;
}
function orient(low: Low, x: number, y: number): number {
  let m10 = 0, m01 = 0;
  for (let dy = -DESC_R; dy <= DESC_R; dy++) for (let dx = -DESC_R; dx <= DESC_R; dx++) {
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= low.w || yy >= low.h) continue;
    const i = yy * low.w + xx;
    m10 += dx * low.g[i]; m01 += dy * low.g[i];
  }
  return Math.abs(m10) < 1e-9 && Math.abs(m01) < 1e-9 ? 0 : Math.atan2(m01, m10);
}
function describe(low: Low, x: number, y: number, ang: number): Float32Array | null {
  const half = DESC_N / 2, scale = (2 * DESC_R) / DESC_N, ca = Math.cos(ang), sa = Math.sin(ang);
  const v = new Float32Array(DESC_N * DESC_N);
  let k = 0;
  for (let j = 0; j < DESC_N; j++) for (let i = 0; i < DESC_N; i++) {
    const px = (i - half + 0.5) * scale, py = (j - half + 0.5) * scale;
    const s = bilin(low.g, low.w, low.h, x + px * ca - py * sa, y + px * sa + py * ca);
    if (Number.isNaN(s)) return null;
    v[k++] = s;
  }
  let mean = 0;
  for (let i = 0; i < v.length; i++) mean += v[i];
  mean /= v.length;
  let sd = 0;
  for (let i = 0; i < v.length; i++) { const d = v[i] - mean; sd += d * d; }
  sd = Math.sqrt(sd / v.length);
  if (!(sd > 1.5)) return null;
  for (let i = 0; i < v.length; i++) v[i] = (v[i] - mean) / sd;
  return v;
}
function features(low: Low): Feat[] {
  const out: Feat[] = [], pts = detect(low);
  for (const p of pts) {
    const a = orient(low, p.x, p.y), d = describe(low, p.x, p.y, a);
    if (d) { out.push({ x: p.x, y: p.y, a, d }); if (out.length >= MAX_FEATS) break; }
  }
  return out;
}
function matchFeats(mv: Feat[], rf: Feat[]): Pair[] {
  const bestJ = new Array<number>(mv.length).fill(-1);
  const b1 = new Float64Array(mv.length).fill(Infinity), b2 = new Float64Array(mv.length).fill(Infinity);
  const rb = new Float64Array(rf.length).fill(Infinity), ri = new Array<number>(rf.length).fill(-1);
  for (let i = 0; i < mv.length; i++) for (let j = 0; j < rf.length; j++) {
    const a = mv[i].d, b = rf[j].d;
    let s = 0;
    for (let q = 0; q < a.length; q++) { const d = a[q] - b[q]; s += d * d; }
    if (s < b1[i]) { b2[i] = b1[i]; b1[i] = s; bestJ[i] = j; } else if (s < b2[i]) b2[i] = s;
    if (s < rb[j]) { rb[j] = s; ri[j] = i; }
  }
  const pairs: Pair[] = [];
  for (let i = 0; i < mv.length; i++) {
    const j = bestJ[i];
    if (j < 0 || ri[j] !== i) continue;
    if (!(b1[i] < RMAX2 * Math.max(b2[i], 1e-12))) continue;
    pairs.push({ mx: mv[i].x, my: mv[i].y, rx: rf[j].x, ry: rf[j].y, dist: b1[i] });
  }
  pairs.sort((a, b) => a.dist - b.dist);
  return pairs.slice(0, 300);
}
function applyH(h: number[], x: number, y: number): [number, number] {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}
function fitSimilarity(ps: Pair[]): number[] | null {
  const ata = new Float64Array(16), atb = new Float64Array(4);
  for (const p of ps) {
    const rows = [{ r: [p.mx, -p.my, 1, 0], b: p.rx }, { r: [p.my, p.mx, 0, 1], b: p.ry }];
    for (const row of rows) for (let i = 0; i < 4; i++) { atb[i] += row.r[i] * row.b; for (let j = 0; j < 4; j++) ata[i * 4 + j] += row.r[i] * row.r[j]; }
  }
  const s = solve(4, ata, atb);
  return s ? [s[0], -s[1], s[2], s[1], s[0], s[3], 0, 0, 1] : null;
}
function fitPerspective(ps: Pair[]): number[] | null {
  let cxm = 0, cym = 0, cxr = 0, cyr = 0;
  for (const p of ps) { cxm += p.mx; cym += p.my; cxr += p.rx; cyr += p.ry; }
  cxm /= ps.length; cym /= ps.length; cxr /= ps.length; cyr /= ps.length;
  let dm = 0, dr = 0;
  for (const p of ps) { dm += Math.hypot(p.mx - cxm, p.my - cym); dr += Math.hypot(p.rx - cxr, p.ry - cyr); }
  dm /= ps.length; dr /= ps.length;
  if (!(dm > 1e-9) || !(dr > 1e-9)) return null;
  const sm = Math.SQRT2 / Math.max(1e-9, dm), sr = Math.SQRT2 / Math.max(1e-9, dr);
  const ata = new Float64Array(64), atb = new Float64Array(8);
  for (const p of ps) {
    const xn = (p.mx - cxm) * sm, yn = (p.my - cym) * sm, un = (p.rx - cxr) * sr, vn = (p.ry - cyr) * sr;
    const rows = [
      { r: [xn, yn, 1, 0, 0, 0, -un * xn, -un * yn], b: un },
      { r: [0, 0, 0, xn, yn, 1, -vn * xn, -vn * yn], b: vn },
    ];
    for (const row of rows) for (let i = 0; i < 8; i++) { atb[i] += row.r[i] * row.b; for (let j = 0; j < 8; j++) ata[i * 8 + j] += row.r[i] * row.r[j]; }
  }
  const s = solve(8, ata, atb);
  if (!s) return null;
  const hn = [s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7], 1];
  const t1 = [sm, 0, -sm * cxm, 0, sm, -sm * cym, 0, 0, 1], t2i = [1 / sr, 0, cxr, 0, 1 / sr, cyr, 0, 0, 1];
  const tmp = new Array<number>(9).fill(0), out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { let v = 0; for (let k = 0; k < 3; k++) v += hn[r * 3 + k] * t1[k * 3 + c]; tmp[r * 3 + c] = v; }
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { let v = 0; for (let k = 0; k < 3; k++) v += t2i[r * 3 + k] * tmp[k * 3 + c]; out[r * 3 + c] = v; }
  if (!Number.isFinite(out[8]) || Math.abs(out[8]) < 1e-12) return null;
  for (let i = 0; i < 9; i++) out[i] /= out[8];
  return out;
}
function fitFor(mode: Mode, ps: Pair[]): number[] | null {
  if (mode === "translation") {
    if (ps.length < 1) return null;
    let dx = 0, dy = 0;
    for (const p of ps) { dx += p.rx - p.mx; dy += p.ry - p.my; }
    return [1, 0, dx / ps.length, 0, 1, dy / ps.length, 0, 0, 1];
  }
  if (mode === "similarity") { if (ps.length < 2) return null; return fitSimilarity(ps); }
  if (ps.length < 4) return null;
  return fitPerspective(ps);
}
function inliersOf(h: number[], ps: Pair[], th: number): { idx: number[]; rmse: number } {
  const idx: number[] = [];
  let se = 0;
  for (let i = 0; i < ps.length; i++) {
    const [px, py] = applyH(h, ps[i].mx, ps[i].my);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    const e = Math.hypot(px - ps[i].rx, py - ps[i].ry);
    if (e <= th) { idx.push(i); se += e * e; }
  }
  return { idx, rmse: idx.length > 0 ? Math.sqrt(se / idx.length) : Infinity };
}
function ransac(mode: Mode, ps: Pair[]): { h: number[]; idx: number[]; rmse: number } | null {
  const need = mode === "translation" ? 1 : mode === "similarity" ? 2 : 4;
  if (ps.length < need) return null;
  if (mode === "translation") {
    let best: { h: number[]; idx: number[]; rmse: number } | null = null;
    for (const p of ps) {
      const h = [1, 0, p.rx - p.mx, 0, 1, p.ry - p.my, 0, 0, 1];
      const r = inliersOf(h, ps, INLIER_PX);
      if (!best || r.idx.length > best.idx.length || (r.idx.length === best.idx.length && r.rmse < best.rmse)) best = { h, idx: r.idx, rmse: r.rmse };
    }
    return best;
  }
  const iters = Math.min(mode === "similarity" ? 600 : 800, 900);
  let seed = 0x12345678;
  const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let best: { h: number[]; idx: number[]; rmse: number } | null = null;
  for (let t = 0; t < iters; t++) {
    const use: Pair[] = [], picked = new Set<number>();
    let guard = 0;
    while (picked.size < need && guard++ < 40) {
      const k = t < need * 8 ? (t * 7 + picked.size * 13) % ps.length : Math.floor(rnd() * ps.length);
      if (!picked.has(k)) { picked.add(k); use.push(ps[k]); }
    }
    if (use.length !== need) continue;
    const h = fitFor(mode, use);
    if (!h) continue;
    const r = inliersOf(h, ps, INLIER_PX);
    if (!best || r.idx.length > best.idx.length || (r.idx.length === best.idx.length && r.rmse < best.rmse)) best = { h, idx: r.idx, rmse: r.rmse };
  }
  return best;
}
export function registerLayers(moving: Raster, reference: Raster, mode: Mode): Registration {
  checkRaster(moving, "moving");
  checkRaster(reference, "reference");
  if (mode !== "translation" && mode !== "similarity" && mode !== "perspective") fail("mode must be translation|similarity|perspective");
  const lm = downsample(moving), lr = downsample(reference);
  const vm = variance(lm.g), vr = variance(lr.g);
  if (vm < 16 || vr < 16) fail("flat or textureless image (variance " + vm.toFixed(1) + "/" + vr.toFixed(1) + "); needs overlapping detail");
  const fm = features(lm), fr = features(lr);
  if (fm.length < 12 || fr.length < 12) fail("too few corner features (" + fm.length + "/" + fr.length + "); flat image or no overlapping detail");
  const ps = matchFeats(fm, fr);
  const minPut = mode === "translation" ? 6 : 8;
  if (ps.length < minPut) fail("unrelated images: only " + ps.length + " candidate matches (need " + minPut + ")");
  const r = ransac(mode, ps);
  if (!r) fail("unrelated images: no geometric hypothesis fit the matches");
  const inPs = r.idx.map((i) => ps[i]);
  const refined = fitFor(mode, inPs);
  let h = refined ?? r.h;
  let fin = inliersOf(h, ps, INLIER_PX);
  if (refined) {
    const h2 = fitFor(mode, fin.idx.map((i) => ps[i]));
    if (h2) { h = h2; fin = inliersOf(h, ps, INLIER_PX); }
  }
  const inCount = fin.idx.length, minIn = mode === "translation" ? 6 : mode === "similarity" ? 8 : 10, ratio = inCount / ps.length;
  const det = h[0] * h[4] - h[1] * h[3];
  if (mode !== "translation" && (!Number.isFinite(det) || det < 0.0625 || det > 16)) fail("untrustworthy matches: degenerate scale/rotation (det " + String(det) + ")");
  if (!h.every(Number.isFinite)) fail("untrustworthy matches: non-finite homography");
  if (inCount < minIn || ratio < 0.2 || !(fin.rmse < INLIER_PX * 1.5)) fail("untrustworthy matches: " + inCount + "/" + ps.length + " inliers, rmse " + fin.rmse.toFixed(2) + "px; images may be unrelated");
  const score = Math.min(1, Math.max(0, ratio * (1 / (1 + fin.rmse / INLIER_PX)) * Math.min(1, inCount / 8)));
  if (!(score > 0.12)) fail("untrustworthy matches: low registration score " + score.toFixed(3));
  const k = lm.s / lr.s;
  const full = [h[0] * k, h[1] * k, h[2] / lr.s, h[3] * k, h[4] * k, h[5] / lr.s, h[6] * lm.s, h[7] * lm.s, 1];
  if (!full.every((v) => Number.isFinite(v))) fail("untrustworthy matches: non-finite full-resolution matrix");
  return { matrix: full, score, matches: inCount };
}
