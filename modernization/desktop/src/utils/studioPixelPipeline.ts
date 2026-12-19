import { layerExportStudioBuffer } from "../protocol";
import type { CompiledPixelKernel } from "./safeKernel";

export interface StudioCommitMeta {
  expectedSession?: string;
  baseRevision?: number;
  component?: "layer" | "mask";
}

export interface StudioSourceBuffer {
  w: number;
  h: number;
  offsetX: number;
  offsetY: number;
  bitDepth: 8 | 32;
  /** Document revision captured when this studio buffer was exported (prevents stale overwrites). */
  revision?: number;
  /** Worker session captured when this studio buffer was exported. */
  session?: string;
  /** Layer component ("layer" or "mask") captured when this studio buffer was exported. */
  component?: "layer" | "mask";
  /** True when the underlying document precision is linear light. */
  linear?: boolean;
  /** Display-clamped 8-bit full-resolution RGBA (always available for fast UI/preview). */
  rgba8: Uint8ClampedArray;
  /** Full-precision 32-bit float RGBA (present on 16-bit and 32-bit float documents; preserves HDR > 1.0). */
  rgbaF32: Float32Array | null;
  pw: number;
  ph: number;
  previewRgba: Uint8ClampedArray;
  /** Unclipped Float32 downsampled preview (present on >8-bit docs so HDR Develop preview matches commit!). */
  previewRgbaF32: Float32Array | null;
  /** 8-bit preview canvas ready for drawImage / WebGL2 preview textures. */
  previewCanvas: HTMLCanvasElement;
}

/**
 * Downsamples a straight Float32 RGBA buffer without clamping HDR > 1.0 or signed < 0 values.
 * Uses alpha-weighted (premultiplied) RGB accumulation so fully transparent pixels' hidden RGB
 * never leaks into adjacent opaque pixels during preview downsampling.
 */
export function downsampleRgbaFloat32(
  src: Float32Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number
): Float32Array {
  if (sw === dw && sh === dh) return src.slice();
  const out = new Float32Array(dw * dh * 4);
  const scaleX = sw / dw;
  const scaleY = sh / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * scaleY);
    const y1 = Math.max(y0 + 1, Math.min(sh, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * scaleX);
      const x1 = Math.max(x0 + 1, Math.min(sw, Math.ceil((x + 1) * scaleX)));
      let rPremul = 0, gPremul = 0, bPremul = 0, aSum = 0, count = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const o = (sy * sw + sx) * 4;
          const a = Math.max(0, Math.min(1, src[o + 3]));
          rPremul += src[o] * a;
          gPremul += src[o + 1] * a;
          bPremul += src[o + 2] * a;
          aSum += a;
          count += 1;
        }
      }
      const inv = 1 / Math.max(1, count);
      const dst = (y * dw + x) * 4;
      if (aSum > 1e-6) {
        const invA = 1 / aSum;
        out[dst] = rPremul * invA;
        out[dst + 1] = gPremul * invA;
        out[dst + 2] = bPremul * invA;
      } else {
        out[dst] = 0;
        out[dst + 1] = 0;
        out[dst + 2] = 0;
      }
      out[dst + 3] = aSum * inv;
    }
  }
  return out;
}

/** Extended sRGB transfer function (matches babl R'G'B' <-> linear RGB, preserving HDR > 1 and signed < 0). */
export function extendedSrgbToLinear(u: number): number {
  const sign = u < 0 ? -1 : 1;
  const a = Math.abs(u);
  return sign * (a <= 0.04045 ? a / 12.92 : Math.pow((a + 0.055) / 1.055, 2.4));
}

export function extendedLinearToSrgb(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  return sign * (a <= 0.0031308 ? a * 12.92 : 1.055 * Math.pow(a, 1 / 2.4) - 0.055);
}

/** Premultiply straight RGBA32F into (R*A, G*A, B*A, A) before GPU/CPU bilinear filtering to prevent alpha fringes. */
export function premultiplyRgbaF32(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = Math.max(0, Math.min(1, src[i + 3]));
    out[i] = src[i] * a;
    out[i + 1] = src[i + 1] * a;
    out[i + 2] = src[i + 2] * a;
    out[i + 3] = a;
  }
  return out;
}

/** Converts display-range RGBA8 into straight Float32 RGBA (0..1) for CPU warp fallback when WebGL2 fails. */
export function rgba8ToFloat32(src: Uint8ClampedArray | Uint8Array): Float32Array {
  const out = new Float32Array(src.length);
  const inv = 1 / 255;
  for (let i = 0; i < src.length; i++) {
    out[i] = src[i] * inv;
  }
  return out;
}

/** Premultiply straight RGBA8 before GPU bilinear filtering to prevent dark/colored alpha fringes. */
export function premultiplyRgba8(src: Uint8ClampedArray | Uint8Array): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    const af = a / 255;
    out[i] = Math.round(src[i] * af);
    out[i + 1] = Math.round(src[i + 1] * af);
    out[i + 2] = Math.round(src[i + 2] * af);
    out[i + 3] = a;
  }
  return out;
}

function bytesToFloat32ViewOrCopy(bytes: Uint8Array): Float32Array {
  if (bytes.byteOffset % 4 === 0 && bytes.byteLength % 4 === 0) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  }
  const aligned = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(aligned).set(bytes);
  return new Float32Array(aligned);
}

function bytesToUint16ViewOrCopy(bytes: Uint8Array): Uint16Array {
  if (bytes.byteOffset % 2 === 0 && bytes.byteLength % 2 === 0) {
    return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  }
  const aligned = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(aligned).set(bytes);
  return new Uint16Array(aligned);
}

/**
 * Uploads a straight Float32 RGBA buffer to the currently bound WebGL2 TEXTURE_2D,
 * optionally premultiplying in 256-row strips (~24 MB scratch on a 24 MP layer instead
 * of allocating a full 384 MB premultiplied copy on the JS heap).
 */
export function uploadRgba32FTexture(
  gl: WebGL2RenderingContext,
  src: Float32Array,
  w: number,
  h: number,
  premultiply: boolean
): void {
  if (!premultiply) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, src);
    return;
  }
  if (typeof gl.texSubImage2D !== "function") {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, premultiplyRgbaF32(src));
    return;
  }
  const stripRows = Math.max(1, Math.min(h, 256));
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
  const strip = new Float32Array(w * stripRows * 4);
  for (let y = 0; y < h; y += stripRows) {
    const rows = Math.min(stripRows, h - y);
    const count = rows * w * 4;
    const base = y * w * 4;
    for (let i = 0; i < count; i += 4) {
      const a = Math.max(0, Math.min(1, src[base + i + 3]));
      strip[i] = src[base + i] * a;
      strip[i + 1] = src[base + i + 1] * a;
      strip[i + 2] = src[base + i + 2] * a;
      strip[i + 3] = a;
    }
    const view = rows === stripRows ? strip : strip.subarray(0, count);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, rows, gl.RGBA, gl.FLOAT, view);
  }
}

/**
 * Converts a 32-bit float RGBA buffer to display-clamped 8-bit RGBA for preview rendering.
 */
export function float32ToRgba8(src: Float32Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    out[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
  }
  return out;
}

/**
 * Loads a layer's full-precision studio buffer from the native worker.
 * - On 8-bit documents: raw RGBA8 (bitDepth: 8, rgbaF32: null).
 * - On 16-bit / 32-bit float documents: raw RGBA32F (bitDepth: 32, rgbaF32 populated with zero quantization!).
 */
export async function loadStudioSourceBuffer(
  documentId: string,
  incarnation: number,
  workerSession: string,
  layerId: string,
  maxPreviewDim = 520,
  component: "layer" | "mask" = "layer"
): Promise<StudioSourceBuffer> {
  const res = await layerExportStudioBuffer(documentId, incarnation, workerSession, layerId, component);
  const { width: w, height: h, offsetX, offsetY } = res;
  let rgba8: Uint8ClampedArray;
  let rgbaF32: Float32Array | null = null;
  let bitDepth: 8 | 32 = 8;

  if (res.bitDepth === 32) {
    rgbaF32 = bytesToFloat32ViewOrCopy(res.data);
    // Avoid duplicating a full-resolution 8-bit RGBA copy (~96 MB on 24 MP) when float data is authoritative.
    rgba8 = new Uint8ClampedArray(0);
    bitDepth = 32;
  } else if (res.bitDepth === 16) {
    const u16 = bytesToUint16ViewOrCopy(res.data);
    rgbaF32 = new Float32Array(u16.length);
    for (let i = 0; i < u16.length; i++) {
      rgbaF32[i] = u16[i] / 65535;
    }
    rgba8 = new Uint8ClampedArray(0);
    bitDepth = 32;
  } else {
    rgba8 = new Uint8ClampedArray(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    bitDepth = 8;
  }

  const sc = Math.min(1, maxPreviewDim / Math.max(w, h, 1));
  const pw = Math.max(1, Math.round(w * sc));
  const ph = Math.max(1, Math.round(h * sc));

  const previewCanvas = document.createElement("canvas");
  previewCanvas.width = pw;
  previewCanvas.height = ph;
  const pctx = previewCanvas.getContext("2d")!;

  let previewRgba: Uint8ClampedArray;
  let previewRgbaF32: Float32Array | null = null;
  if (rgbaF32) {
    // Downsample directly from Float32 without ever allocating a full-res 2D canvas or full-res RGBA8 copy.
    previewRgbaF32 = downsampleRgbaFloat32(rgbaF32, w, h, pw, ph);
    previewRgba = float32ToRgba8(previewRgbaF32);
    pctx.putImageData(new ImageData(new Uint8ClampedArray(previewRgba), pw, ph), 0, 0);
  } else {
    const fullCanvas = document.createElement("canvas");
    fullCanvas.width = w;
    fullCanvas.height = h;
    const fctx = fullCanvas.getContext("2d")!;
    fctx.putImageData(new ImageData(new Uint8ClampedArray(rgba8), w, h), 0, 0);
    pctx.drawImage(fullCanvas, 0, 0, pw, ph);
    previewRgba = pctx.getImageData(0, 0, pw, ph).data;
  }

  return {
    w,
    h,
    offsetX,
    offsetY,
    bitDepth,
    revision: res.revision,
    session: res.session,
    component: res.component ?? component,
    linear: res.linear,
    rgba8,
    rgbaF32,
    pw,
    ph,
    previewRgba,
    previewRgbaF32,
    previewCanvas,
  };
}

/**
 * Compiles and links a WebGL2 shader program with strict status checks.
 * Returns null (cleaning up all partial GL objects) if compilation, linking, or context state fails.
 */
export function createCheckedWebGL2Program(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string
): { prog: WebGLProgram; vsh: WebGLShader; fsh: WebGLShader } | null {
  if (gl.isContextLost()) return null;
  const vsh = gl.createShader(gl.VERTEX_SHADER);
  const fsh = gl.createShader(gl.FRAGMENT_SHADER);
  const prog = gl.createProgram();
  if (!vsh || !fsh || !prog) {
    if (vsh) gl.deleteShader(vsh);
    if (fsh) gl.deleteShader(fsh);
    if (prog) gl.deleteProgram(prog);
    return null;
  }
  gl.shaderSource(vsh, vertSrc);
  gl.compileShader(vsh);
  if (!gl.getShaderParameter(vsh, gl.COMPILE_STATUS)) {
    gl.deleteShader(vsh);
    gl.deleteShader(fsh);
    gl.deleteProgram(prog);
    return null;
  }
  gl.shaderSource(fsh, fragSrc);
  gl.compileShader(fsh);
  if (!gl.getShaderParameter(fsh, gl.COMPILE_STATUS)) {
    gl.deleteShader(vsh);
    gl.deleteShader(fsh);
    gl.deleteProgram(prog);
    return null;
  }
  gl.attachShader(prog, vsh);
  gl.attachShader(prog, fsh);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteShader(vsh);
    gl.deleteShader(fsh);
    gl.deleteProgram(prog);
    return null;
  }
  return { prog, vsh, fsh };
}

/** Drains any prior GL errors and returns whether an error was observed. */
export function drainGlErrors(gl: WebGL2RenderingContext): number {
  let first: number = gl.NO_ERROR;
  for (let i = 0; i < 16; i++) {
    const err = gl.getError();
    if (err === gl.NO_ERROR) break;
    if (first === gl.NO_ERROR) first = err;
  }
  return first;
}

/**
 * Helper to create an RGBA32F WebGL2 framebuffer render target when EXT_color_buffer_float
 * is supported, run a draw callback, and read back top-down Float32Array RGBA pixels.
 * Strictly checks context loss, FBO completeness, shader/program status, and gl.getError()
 * so a failed GPU upload or OOM returns null (triggering CPU Float32 fallback) instead of zeros.
 */
export function renderWebGL2ToFloat32(
  w: number,
  h: number,
  renderFn: (gl: WebGL2RenderingContext) => boolean,
  getGl?: () => WebGL2RenderingContext | null
): Float32Array | null {
  let gl: WebGL2RenderingContext | null;
  if (getGl) {
    gl = getGl();
  } else {
    const off = document.createElement("canvas");
    off.width = Math.max(1, Math.min(16, w));
    off.height = Math.max(1, Math.min(16, h));
    gl = off.getContext("webgl2", {
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
  }
  if (!gl || gl.isContextLost()) return null;
  if (!gl.getExtension("EXT_color_buffer_float")) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
  gl.getExtension("OES_texture_float_linear");

  const rtTex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!rtTex || !fbo) {
    if (rtTex) gl.deleteTexture(rtTex);
    if (fbo) gl.deleteFramebuffer(fbo);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
  drainGlErrors(gl);
  gl.bindTexture(gl.TEXTURE_2D, rtTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
  if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(rtTex);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rtTex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE || gl.isContextLost()) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(rtTex);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }

  let out: Float32Array | null = null;
  try {
    drainGlErrors(gl);
    gl.viewport(0, 0, w, h);
    const ok = renderFn(gl);
    if (ok && !gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR) {
      // Flip bottom-up WebGL rows in-place with a single 1-row scratch buffer (saves 384 MB on 24 MP!).
      const pixels = new Float32Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, pixels);
      if (!gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR) {
        const stride = w * 4;
        const rowTmp = new Float32Array(stride);
        const halfH = Math.floor(h / 2);
        for (let y = 0; y < halfH; y++) {
          const topOff = y * stride;
          const botOff = (h - 1 - y) * stride;
          rowTmp.set(pixels.subarray(topOff, topOff + stride));
          pixels.copyWithin(topOff, botOff, botOff + stride);
          pixels.set(rowTmp, botOff);
        }
        out = pixels;
      }
    }
  } catch {
    // Gracefully handle JS heap RangeError / OOM on huge float textures and let caller fall back cleanly.
    out = null;
  } finally {
    if (!gl.isContextLost()) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(rtTex);
    }
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return out;
}

function hexToRgb01(hex: string): [number, number, number] {
  const c = hex.replace("#", "");
  const n = parseInt(c.length === 3 ? c.split("").map((x) => x + x).join("") : c, 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hh = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [hue2rgb(hh + 1 / 3), hue2rgb(hh), hue2rgb(hh - 1 / 3)];
}

// ---------------------------------------------------------------------------
// 1. Develop Studio — Full 32-bit Float Pipeline (preserves 16-bit & HDR!)
// ---------------------------------------------------------------------------
export interface DevelopFloatParams {
  exposure: number;
  contrast: number;
  dehaze: number;
  clarity: number;
  vibrance: number;
  temp: number;
  tint: number;
  hslBands: Array<{ id: string; centerHue: number }>;
  hslAdj: Record<string, { h: number; s: number; l: number }>;
  splitShadowHex: string;
  splitHighHex: string;
  splitStrength: number;
  gradMapEnabled: boolean;
  gradShadowHex: string;
  gradMidHex: string;
  gradHighHex: string;
  gradMix: number;
  toneMode: "none" | "aces" | "reinhard" | "drago";
  hdrGain: number;
  hdrComp: number;
}

export function processDevelopFloat32(
  src: Float32Array,
  w: number,
  h: number,
  p: DevelopFloatParams
): Float32Array {
  const out = new Float32Array(src.length);
  const hasExposure = Math.abs(p.exposure) > 1e-6;
  const evMult = hasExposure ? Math.pow(2, p.exposure) : 1;
  const applyExposure = (v: number) =>
    hasExposure ? extendedLinearToSrgb(extendedSrgbToLinear(v) * evMult) : v;
  const conFactor = 1 + p.contrast * 0.9;
  const [shR, shG, shB] = hexToRgb01(p.splitShadowHex);
  const [hiR, hiG, hiB] = hexToRgb01(p.splitHighHex);
  const [gm0R, gm0G, gm0B] = hexToRgb01(p.gradShadowHex);
  const [gm1R, gm1G, gm1B] = hexToRgb01(p.gradMidHex);
  const [gm2R, gm2G, gm2B] = hexToRgb01(p.gradHighHex);

  const anyHsl = p.hslBands.some((b) => {
    const a = p.hslAdj[b.id];
    return a && (Math.abs(a.h) > 0.5 || Math.abs(a.s) > 0.01 || Math.abs(a.l) > 0.01);
  });

  let localLumBlur: Float32Array | null = null;
  if (Math.abs(p.clarity) > 0.005 && w > 2 && h > 2) {
    const lum = new Float32Array(w * h);
    const tmp = new Float32Array(w * h);
    localLumBlur = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      const lr = applyExposure(src[o]);
      const lg = applyExposure(src[o + 1]);
      const lb = applyExposure(src[o + 2]);
      lum[i] = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    }
    const rad = Math.max(2, Math.min(10, Math.round(Math.min(w, h) * 0.012)));
    const win = rad * 2 + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = lum[row] * (rad + 1);
      for (let k = 1; k <= rad; k++) acc += lum[row + Math.min(w - 1, k)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc / win;
        acc += lum[row + Math.min(w - 1, x + rad + 1)] - lum[row + Math.max(0, x - rad)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = tmp[x] * (rad + 1);
      for (let k = 1; k <= rad; k++) acc += tmp[Math.min(h - 1, k) * w + x];
      for (let y = 0; y < h; y++) {
        localLumBlur[y * w + x] = acc / win;
        acc += tmp[Math.min(h - 1, y + rad + 1) * w + x] - tmp[Math.max(0, y - rad) * w + x];
      }
    }
  }

  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const a = src[o + 3];
    if (a <= 0) {
      out[o] = src[o];
      out[o + 1] = src[o + 1];
      out[o + 2] = src[o + 2];
      out[o + 3] = a;
      continue;
    }
    let r = applyExposure(src[o]);
    let g = applyExposure(src[o + 1]);
    let b = applyExposure(src[o + 2]);

    if (p.temp !== 0 || p.tint !== 0) {
      r *= 1 + p.temp * 0.22;
      b *= 1 - p.temp * 0.22;
      g *= 1 - p.tint * 0.16;
    }
    if (p.dehaze !== 0) {
      const d = p.dehaze * 0.35;
      const minC = Math.min(r, g, b);
      const shift = minC * d;
      const scale = 1 / Math.max(0.25, 1 - d);
      r = (r - shift) * scale;
      g = (g - shift) * scale;
      b = (b - shift) * scale;
    }
    if (Math.abs(conFactor - 1) > 0.002) {
      r = (r - 0.5) * conFactor + 0.5;
      g = (g - 0.5) * conFactor + 0.5;
      b = (b - 0.5) * conFactor + 0.5;
    }
    if (localLumBlur) {
      const curLum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const clampedL = Math.max(0, Math.min(1, curLum));
      const midMask = 4 * clampedL * (1 - clampedL);
      const detail = (curLum - localLumBlur[i]) * p.clarity * midMask * 1.15;
      r += detail;
      g += detail;
      b += detail;
    }
    if (p.toneMode !== "none") {
      const mapVal = (v: number) => {
        const x = Math.max(0, v * p.hdrGain);
        if (p.toneMode === "aces") {
          return (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
        }
        if (p.toneMode === "reinhard") {
          return x / (1 + x * (0.4 + p.hdrComp));
        }
        return Math.log1p(x * (1 + p.hdrComp * 4)) / Math.log1p(1 + p.hdrComp * 4);
      };
      r = mapVal(r);
      g = mapVal(g);
      b = mapVal(b);
    }

    if (Math.abs(p.vibrance) > 0.005) {
      const pr = Math.max(0, r);
      const pg = Math.max(0, g);
      const pb = Math.max(0, b);
      const maxC = Math.max(pr, pg, pb);
      const avg = (pr + pg + pb) / 3;
      const amt = p.vibrance * (1 - Math.min(1, maxC - avg)) * 1.3;
      r = Math.max(0, pr + (maxC - pr) * -amt);
      g = Math.max(0, pg + (maxC - pg) * -amt);
      b = Math.max(0, pb + (maxC - pb) * -amt);
    }
    if (anyHsl) {
      const pr = Math.max(0, r);
      const pg = Math.max(0, g);
      const pb = Math.max(0, b);
      const peak = Math.max(1, pr, pg, pb);
      let [hDeg, s, l] = rgbToHsl(pr / peak, pg / peak, pb / peak);
      if (s > 0.04) {
        let dh = 0, ds = 0, dl = 0;
        for (const band of p.hslBands) {
          const adj = p.hslAdj[band.id];
          if (!adj || (adj.h === 0 && adj.s === 0 && adj.l === 0)) continue;
          let dist = Math.abs(hDeg - band.centerHue);
          if (dist > 180) dist = 360 - dist;
          if (dist < 42) {
            const wt = 1 - dist / 42;
            dh += adj.h * wt;
            ds += adj.s * wt;
            dl += adj.l * wt;
          }
        }
        hDeg += dh;
        s = Math.max(0, Math.min(1, s * (1 + ds)));
        l = Math.max(0, Math.min(1, l + dl * 0.35));
        const [nr, ng, nb] = hslToRgb(hDeg, s, l);
        r = nr * peak;
        g = ng * peak;
        b = nb * peak;
      }
    }
    if (p.splitStrength > 0.005) {
      const lum = Math.max(0, Math.min(1, 0.2126 * r + 0.7152 * g + 0.0722 * b));
      const wt = p.splitStrength * 0.35;
      const tr = shR * (1 - lum) + hiR * lum;
      const tg = shG * (1 - lum) + hiG * lum;
      const tb = shB * (1 - lum) + hiB * lum;
      r = r * (1 - wt) + tr * wt;
      g = g * (1 - wt) + tg * wt;
      b = b * (1 - wt) + tb * wt;
    }
    if (p.gradMapEnabled) {
      const lum = Math.max(0, Math.min(1, 0.2126 * r + 0.7152 * g + 0.0722 * b));
      let gr: number, gg: number, gb: number;
      if (lum < 0.5) {
        const t = lum * 2;
        gr = gm0R * (1 - t) + gm1R * t;
        gg = gm0G * (1 - t) + gm1G * t;
        gb = gm0B * (1 - t) + gm1B * t;
      } else {
        const t = (lum - 0.5) * 2;
        gr = gm1R * (1 - t) + gm2R * t;
        gg = gm1G * (1 - t) + gm2G * t;
        gb = gm1B * (1 - t) + gm2B * t;
      }
      r = r * (1 - p.gradMix) + gr * p.gradMix;
      g = g * (1 - p.gradMix) + gg * p.gradMix;
      b = b * (1 - p.gradMix) + gb * p.gradMix;
    }

    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = a;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. Color Wheels Studio — Full 32-bit Float Pipeline
// ---------------------------------------------------------------------------
export interface ColorWheelsFloatParams {
  shadowShift: [number, number, number];
  midShift: [number, number, number];
  highShift: [number, number, number];
  lift: number;
  gamma: number;
  gain: number;
}

export function processColorWheelsFloat32(
  src: Float32Array,
  p: ColorWheelsFloatParams
): Float32Array {
  const out = new Float32Array(src.length);
  const [sr, sg, sb] = p.shadowShift;
  const [mr, mg, mb] = p.midShift;
  const [hr, hg, hb] = p.highShift;
  const gammaPow = Math.pow(2, -p.gamma * 1.4);
  const gainMult = 1 + p.gain;

  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a <= 0) {
      out[i] = src[i];
      out[i + 1] = src[i + 1];
      out[i + 2] = src[i + 2];
      out[i + 3] = a;
      continue;
    }
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const lum = Math.max(0, Math.min(1, 0.2126 * r + 0.7152 * g + 0.0722 * b));
    const wSh = Math.pow(Math.max(0, 1 - lum * 1.6), 1.4);
    const wHi = Math.pow(Math.max(0, lum * 1.6 - 0.6), 1.4);
    const wMid = Math.max(0, 1 - wSh - wHi);
    const apply = (v: number, sh: number, md: number, hi: number) => {
      const shifted = v * gainMult + p.lift + sh * wSh + md * wMid + hi * wHi;
      if (gammaPow === 1) return shifted;
      return shifted < 0 ? -Math.pow(-shifted, gammaPow) : Math.pow(shifted, gammaPow);
    };
    out[i] = apply(r, sr, mr, hr);
    out[i + 1] = apply(g, sg, mg, hg);
    out[i + 2] = apply(b, sb, mb, hb);
    out[i + 3] = a;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Channels & Blend-If Studio — Full 32-bit Float Pipeline
// ---------------------------------------------------------------------------
export function processBlendIfFloat32(
  src: Float32Array,
  blackLo: number,
  blackHi: number,
  whiteLo: number,
  whiteHi: number
): Float32Array {
  const out = new Float32Array(src.length);
  const bLo = blackLo / 255;
  const bHi = blackHi / 255;
  const wLo = whiteLo / 255;
  const wHi = whiteHi / 255;
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const a = src[i + 3];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let wt = 1.0;
    if (bHi > 0 || bLo > 0) {
      if (lum <= bLo) wt = 0;
      else if (lum < bHi) wt *= (lum - bLo) / Math.max(1e-6, bHi - bLo);
    }
    if (wLo < 1 || wHi < 1) {
      if (lum >= wHi) wt = 0;
      else if (lum > wLo) wt *= (wHi - lum) / Math.max(1e-6, wHi - wLo);
    }
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a * wt;
  }
  return out;
}

export function extractChannelPlateFloat32(
  src: Float32Array,
  channel: string
): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const a = src[i + 3];
    const k = Math.max(0, 1 - Math.max(r, g, b));
    const inv = k >= 0.9999 ? 0 : 1 / (1 - k);
    const v =
      channel === "r"
        ? r
        : channel === "g"
        ? g
        : channel === "b"
        ? b
        : channel === "a"
        ? a
        : channel === "c"
        ? 1 - Math.max(0, (1 - r - k) * inv)
        : channel === "m"
        ? 1 - Math.max(0, (1 - g - k) * inv)
        : channel === "y"
        ? 1 - Math.max(0, (1 - b - k) * inv)
        : 1 - k;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 1.0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. Relight Studio — Full 32-bit Float Pipeline
// ---------------------------------------------------------------------------
export interface RelightLightInput {
  enabled: boolean;
  x: number;
  y: number;
  z: number;
  color: string;
  intensity: number;
  radius: number;
}

export function buildNormalMapFloat32(
  src: Float32Array,
  w: number,
  h: number,
  relief: number
): Float32Array {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    lum[i] = 0.299 * src[o] + 0.587 * src[o + 1] + 0.114 * src[o + 2];
  }
  const out = new Float32Array(w * h * 4);
  const sample = (x: number, y: number) => {
    const cx = Math.max(0, Math.min(w - 1, x));
    const cy = Math.max(0, Math.min(h - 1, y));
    return lum[cy * w + cx];
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx1 =
        -sample(x - 1, y - 1) - 2 * sample(x - 1, y) - sample(x - 1, y + 1) +
        sample(x + 1, y - 1) + 2 * sample(x + 1, y) + sample(x + 1, y + 1);
      const gy1 =
        -sample(x - 1, y - 1) - 2 * sample(x, y - 1) - sample(x + 1, y - 1) +
        sample(x - 1, y + 1) + 2 * sample(x, y + 1) + sample(x + 1, y + 1);
      const gx2 = (sample(x + 4, y) - sample(x - 4, y)) * 1.6;
      const gy2 = (sample(x, y + 4) - sample(x, y - 4)) * 1.6;
      const nx = -(gx1 * 0.55 + gx2 * 0.45) * relief;
      const ny = -(gy1 * 0.55 + gy2 * 0.45) * relief;
      const nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const o = (y * w + x) * 4;
      out[o] = nx * inv;
      out[o + 1] = ny * inv;
      out[o + 2] = nz * inv;
      out[o + 3] = lum[y * w + x];
    }
  }
  return out;
}

export function processRelightFloat32(
  src: Float32Array,
  w: number,
  h: number,
  opts: {
    ambient: number;
    specular: number;
    shininess: number;
    relief: number;
    lights: RelightLightInput[];
  }
): Float32Array {
  const nm = buildNormalMapFloat32(src, w, h, opts.relief);
  const out = new Float32Array(w * h * 4);
  const activeLights = opts.lights
    .filter((l) => l.enabled && l.intensity > 0.001)
    .map((l) => ({
      ...l,
      rgb: hexToRgb01(l.color),
      radSq: Math.max(0.04, l.radius * l.radius),
    }));
  const invW = 1 / Math.max(1, w);
  const invH = 1 / Math.max(1, h);

  for (let y = 0; y < h; y++) {
    const uvY = (y + 0.5) * invH;
    for (let x = 0; x < w; x++) {
      const uvX = (x + 0.5) * invW;
      const o = (y * w + x) * 4;
      const br = src[o];
      const bg = src[o + 1];
      const bb = src[o + 2];
      const ba = src[o + 3];
      const nx = nm[o];
      const ny = nm[o + 1];
      const nz = nm[o + 2];
      const pz = nm[o + 3] * 0.18;

      let lr = br * opts.ambient;
      let lg = bg * opts.ambient;
      let lb = bb * opts.ambient;

      for (const l of activeLights) {
        const dx = l.x - uvX;
        const dy = l.y - uvY;
        const dz = l.z - pz;
        const dist = Math.hypot(dx, dy, dz);
        const invD = 1 / Math.max(dist, 1e-4);
        const lx = dx * invD;
        const ly = dy * invD;
        const lz = dz * invD;
        const atten = 1 / (1 + (dist * dist) / l.radSq);
        const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
        const hx = lx;
        const hy = ly;
        const hz = lz + 1.0;
        const invHlen = 1 / Math.hypot(hx, hy, hz);
        const ndh = Math.max(0, (nx * hx + ny * hy + nz * hz) * invHlen);
        const spec = Math.pow(ndh, opts.shininess) * opts.specular;
        const rim = Math.pow(1 - Math.max(0, nz), 2.5) * diff * 0.35;
        const scale = l.intensity * atten;
        lr += (br * (diff + rim) + spec) * l.rgb[0] * scale;
        lg += (bg * (diff + rim) + spec) * l.rgb[1] * scale;
        lb += (bb * (diff + rim) + spec) * l.rgb[2] * scale;
      }
      const shoulder = (v: number) => Math.max(0, v / (1 + Math.max(0, v - 0.88) * 0.55));
      out[o] = shoulder(lr);
      out[o + 1] = shoulder(lg);
      out[o + 2] = shoulder(lb);
      out[o + 3] = ba;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 5. Creative FX & Pixel Kernel Studio — Full 32-bit Float Pipeline
// ---------------------------------------------------------------------------
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export function processCreativeFxFloat32(
  src: Float32Array,
  w: number,
  h: number,
  fx: string,
  strength: number
): Float32Array {
  const out = new Float32Array(src.length);
  const sample = (x: number, y: number, c: number) => {
    const cx = Math.max(0, Math.min(w - 1, x));
    const cy = Math.max(0, Math.min(h - 1, y));
    return src[(cy * w + cx) * 4 + c];
  };

  if (fx === "chromatic-aberration") {
    const shift = Math.max(1, Math.round(strength * Math.max(4, w * 0.018)));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const dx = (x - w * 0.5) / Math.max(1, w * 0.5);
        const s = Math.round(dx * shift);
        out[i] = sample(x + s, y, 0);
        out[i + 1] = src[i + 1];
        out[i + 2] = sample(x - s, y, 2);
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "anamorphic-flare") {
    out.set(src);
    const streakR = Math.max(12, Math.round(w * 0.22 * strength));
    for (let y = 0; y < h; y++) {
      let rowEnergy = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = (src[i] + src[i + 1] + src[i + 2]) / 3;
        if (lum > 0.78) rowEnergy += (lum - 0.78) * 1.6;
      }
      if (rowEnergy < 0.8) continue;
      const gain = Math.min(1.0, (rowEnergy / Math.max(1, streakR)) * strength * 1.45);
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        out[i] += gain * (46 / 255);
        out[i + 1] += gain * (135 / 255);
        out[i + 2] += gain;
      }
    }
    return out;
  }

  if (fx === "vhs-glitch") {
    const maxShift = Math.max(2, Math.round(strength * w * 0.04));
    for (let y = 0; y < h; y++) {
      const band = Math.sin(y * 0.14) * Math.sin(y * 0.037);
      const tear = band > 0.72 ? Math.round((band - 0.72) * maxShift * 4.5) : 0;
      const chroma = Math.max(1, Math.round(strength * 5));
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const scan = y % 3 === 0 ? 0.86 : 1.0;
        const grain = ((((x * 1103515245 + y * 12345) >>> 16) & 31) - 16) / 255;
        out[i] = Math.max(0, sample(x + tear + chroma, y, 0) * scan + grain * strength);
        out[i + 1] = Math.max(0, sample(x + tear, y, 1) * scan + grain * strength * 0.7);
        out[i + 2] = Math.max(0, sample(x + tear - chroma, y, 2) * scan + grain * strength);
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "pixel-dither") {
    const cell = Math.max(2, Math.round(2 + strength * 8));
    const levels = Math.max(3, Math.round(7 - strength * 4));
    for (let y = 0; y < h; y++) {
      const sy = Math.floor(y / cell) * cell;
      for (let x = 0; x < w; x++) {
        const sx = Math.floor(x / cell) * cell;
        const bayer = (BAYER4[(Math.floor(y / cell) & 3) * 4 + (Math.floor(x / cell) & 3)] / 16 - 0.5) / levels;
        const i = (y * w + x) * 4;
        const si = (sy * w + sx) * 4;
        for (let c = 0; c < 3; c++) {
          const v = Math.max(0, Math.min(1, src[si + c] + bayer));
          out[i + c] = Math.round(v * (levels - 1)) / (levels - 1);
        }
        out[i + 3] = src[si + 3];
      }
    }
    return out;
  }

  if (fx === "crt-scanlines") {
    for (let y = 0; y < h; y++) {
      const ny = (y / Math.max(1, h)) * 2 - 1;
      for (let x = 0; x < w; x++) {
        const nx = (x / Math.max(1, w)) * 2 - 1;
        const barrel = 1 + (nx * nx + ny * ny) * 0.14 * strength;
        const sx = Math.round((nx * barrel * 0.5 + 0.5) * w);
        const sy = Math.round((ny * barrel * 0.5 + 0.5) * h);
        const i = (y * w + x) * 4;
        if (sx < 0 || sx >= w || sy < 0 || sy >= h) {
          out[i] = 8 / 255; out[i + 1] = 10 / 255; out[i + 2] = 14 / 255; out[i + 3] = 1;
          continue;
        }
        const scan = y % 2 === 0 ? 1.0 - 0.38 * strength : 1.04;
        const vig = Math.max(0.25, 1.0 - (nx * nx + ny * ny) * 0.35 * strength);
        const triad = x % 3;
        out[i] = sample(sx, sy, 0) * scan * vig * (triad === 0 ? 1.12 : 0.94);
        out[i + 1] = sample(sx, sy, 1) * scan * vig * (triad === 1 ? 1.12 : 0.94);
        out[i + 2] = sample(sx, sy, 2) * scan * vig * (triad === 2 ? 1.12 : 0.94);
        out[i + 3] = src[(sy * w + sx) * 4 + 3];
      }
    }
    return out;
  }

  if (fx === "isometric-extrude") {
    const depth = Math.max(4, Math.round(strength * Math.min(w, h) * 0.06));
    for (let d = depth; d >= 1; d--) {
      const shade = 0.25 + (1 - d / depth) * 0.35;
      for (let y = 0; y < h; y++) {
        const ty = y + d;
        if (ty >= h) continue;
        for (let x = 0; x < w; x++) {
          const tx = x + d;
          if (tx >= w) continue;
          const si = (y * w + x) * 4;
          if (src[si + 3] < 24 / 255) continue;
          const di = (ty * w + tx) * 4;
          out[di] = src[si] * shade * 0.72;
          out[di + 1] = src[si + 1] * shade * 0.8;
          out[di + 2] = src[si + 2] * shade;
          out[di + 3] = 1.0;
        }
      }
    }
    for (let i = 0; i < src.length; i += 4) {
      if (src[i + 3] >= 24 / 255) {
        out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2]; out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "watercolor") {
    const r = Math.max(1, Math.round(1 + strength * 3));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let ra = 0, ga = 0, ba = 0, cnt = 0;
        for (let ky = -r; ky <= r; ky += r) {
          for (let kx = -r; kx <= r; kx += r) {
            ra += sample(x + kx, y + ky, 0);
            ga += sample(x + kx, y + ky, 1);
            ba += sample(x + kx, y + ky, 2);
            cnt++;
          }
        }
        const paper = (Math.sin(x * 0.35) * Math.cos(y * 0.35) * 9 * strength) / 255;
        const i = (y * w + x) * 4;
        const quant = 22 / 255;
        out[i] = Math.max(0, Math.round(ra / cnt / quant) * quant + paper);
        out[i + 1] = Math.max(0, Math.round(ga / cnt / quant) * quant + paper);
        out[i + 2] = Math.max(0, Math.round(ba / cnt / quant) * quant + paper);
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "blueprint") {
    for (let y = 0; y < h; y++) {
      const gridY = y % 32 === 0 ? 18 / 255 : 0;
      for (let x = 0; x < w; x++) {
        const gridX = x % 32 === 0 ? 18 / 255 : 0;
        const lC = (sample(x, y, 0) + sample(x, y, 1) + sample(x, y, 2)) / 3;
        const lR = (sample(x + 1, y, 0) + sample(x + 1, y, 1) + sample(x + 1, y, 2)) / 3;
        const lD = (sample(x, y + 1, 0) + sample(x, y + 1, 1) + sample(x, y + 1, 2)) / 3;
        const edge = Math.min(1, Math.hypot(lR - lC, lD - lC) * (2.5 + strength * 4.5));
        const g = gridX || gridY;
        const i = (y * w + x) * 4;
        out[i] = Math.min(1, 12 / 255 + edge * 0.88 + g);
        out[i + 1] = Math.min(1, 52 / 255 + edge * 0.82 + g * 1.2);
        out[i + 2] = Math.min(1, 122 / 255 + edge * 0.55 + g * 1.4);
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "kaleidoscope") {
    const segs = Math.max(4, Math.round(4 + strength * 10));
    const slice = (Math.PI * 2) / segs;
    const cx = w * 0.5;
    const cy = h * 0.5;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const rad = Math.hypot(dx, dy);
        let a = Math.atan2(dy, dx);
        if (a < 0) a += Math.PI * 2;
        let local = a % slice;
        if (local > slice * 0.5) local = slice - local;
        const sx = Math.round(cx + Math.cos(local) * rad);
        const sy = Math.round(cy + Math.sin(local) * rad);
        const i = (y * w + x) * 4;
        out[i] = sample(sx, sy, 0);
        out[i + 1] = sample(sx, sy, 1);
        out[i + 2] = sample(sx, sy, 2);
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  // Infrared Aerochrome
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const nr = g * 1.18 + r * 0.2;
    const ng = r * 0.65 + b * 0.2;
    const nb = b * 0.92 + g * 0.25;
    out[i] = Math.max(0, r * (1 - strength) + nr * strength);
    out[i + 1] = Math.max(0, g * (1 - strength) + ng * strength);
    out[i + 2] = Math.max(0, b * (1 - strength) + nb * strength);
    out[i + 3] = src[i + 3];
  }
  return out;
}

export function processCustomKernelFloat32(
  src: Float32Array,
  w: number,
  h: number,
  compiled: CompiledPixelKernel,
  primarySliderValue: number,
  numericKernelParams: Record<string, number>
): Float32Array {
  const out = new Float32Array(src.length);
  const invW = 1 / Math.max(1, w - 1);
  const invH = 1 / Math.max(1, h - 1);
  for (let y = 0; y < h; y++) {
    const v = y * invH;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const res = compiled.evalPixel({
        r: src[i] * 255,
        g: src[i + 1] * 255,
        b: src[i + 2] * 255,
        a: src[i + 3] * 255,
        u: x * invW,
        v,
        p: primarySliderValue,
        params: numericKernelParams,
      });
      // Keep full floating-point precision without 8-bit integer rounding!
      out[i] = Math.max(0, res[0] / 255);
      out[i + 1] = Math.max(0, res[1] / 255);
      out[i + 2] = Math.max(0, res[2] / 255);
      out[i + 3] = Math.max(0, Math.min(1, res[3] / 255));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 6. Bilinear Float32 Texture Sampler (used by Liquify, Mesh Warp, Depth)
// ---------------------------------------------------------------------------
function sampleBilinearF32(
  src: Float32Array,
  w: number,
  h: number,
  u: number,
  v: number,
  out: Float32Array,
  outOffset: number
): void {
  const fx = Math.max(0, Math.min(w - 1, u * w - 0.5));
  const fy = Math.max(0, Math.min(h - 1, v * h - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  // Premultiplied bilinear filtering: prevents transparent pixels' RGB from creating dark/colored edge fringes!
  const a00 = Math.max(0, Math.min(1, src[i00 + 3]));
  const a10 = Math.max(0, Math.min(1, src[i10 + 3]));
  const a01 = Math.max(0, Math.min(1, src[i01 + 3]));
  const a11 = Math.max(0, Math.min(1, src[i11 + 3]));
  const p00 = w00 * a00;
  const p10 = w10 * a10;
  const p01 = w01 * a01;
  const p11 = w11 * a11;
  const a = p00 + p10 + p01 + p11;
  if (a > 1e-6) {
    const invA = 1 / a;
    out[outOffset] = (src[i00] * p00 + src[i10] * p10 + src[i01] * p01 + src[i11] * p11) * invA;
    out[outOffset + 1] = (src[i00 + 1] * p00 + src[i10 + 1] * p10 + src[i01 + 1] * p01 + src[i11 + 1] * p11) * invA;
    out[outOffset + 2] = (src[i00 + 2] * p00 + src[i10 + 2] * p10 + src[i01 + 2] * p01 + src[i11 + 2] * p11) * invA;
    out[outOffset + 3] = a;
  } else {
    out[outOffset] = 0;
    out[outOffset + 1] = 0;
    out[outOffset + 2] = 0;
    out[outOffset + 3] = 0;
  }
}

// ---------------------------------------------------------------------------
// 7. Liquify Studio — Full 32-bit Float Displacement Warp
// ---------------------------------------------------------------------------
export function warpLiquifyFloat32(
  src: Float32Array,
  w: number,
  h: number,
  field: Float32Array,
  gridW: number,
  gridH: number
): Float32Array {
  const out = new Float32Array(w * h * 4);
  const invW = 1 / Math.max(1, w);
  const invH = 1 / Math.max(1, h);
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) * invH;
    const gyf = Math.max(0, Math.min(gridH - 1, v * gridH - 0.5));
    const gy0 = Math.floor(gyf);
    const gy1 = Math.min(gridH - 1, gy0 + 1);
    const gty = gyf - gy0;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) * invW;
      const gxf = Math.max(0, Math.min(gridW - 1, u * gridW - 0.5));
      const gx0 = Math.floor(gxf);
      const gx1 = Math.min(gridW - 1, gx0 + 1);
      const gtx = gxf - gx0;
      const f00 = (gy0 * gridW + gx0) * 4;
      const f10 = (gy0 * gridW + gx1) * 4;
      const f01 = (gy1 * gridW + gx0) * 4;
      const f11 = (gy1 * gridW + gx1) * 4;
      const gw00 = (1 - gtx) * (1 - gty);
      const gw10 = gtx * (1 - gty);
      const gw01 = (1 - gtx) * gty;
      const gw11 = gtx * gty;
      const du = field[f00] * gw00 + field[f10] * gw10 + field[f01] * gw01 + field[f11] * gw11;
      const dv = field[f00 + 1] * gw00 + field[f10 + 1] * gw10 + field[f01 + 1] * gw01 + field[f11 + 1] * gw11;
      sampleBilinearF32(src, w, h, u + du, v + dv, out, (y * w + x) * 4);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 8. Mesh / Perspective Warp — Full 32-bit Float Triangle Rasterizer Fallback
// ---------------------------------------------------------------------------
export function rasterizeWarpTrianglesFloat32(
  src: Float32Array,
  w: number,
  h: number,
  verts: Float32Array
): Float32Array {
  const out = new Float32Array(w * h * 4);
  const triCount = Math.floor(verts.length / 12);
  const edge = (ax: number, ay: number, bx: number, by: number, px: number, py: number) =>
    (px - ax) * (by - ay) - (py - ay) * (bx - ax);

  for (let t = 0; t < triCount; t++) {
    const b = t * 12;
    const x0 = verts[b] * w;
    const y0 = verts[b + 1] * h;
    const u0 = verts[b + 2];
    const v0 = verts[b + 3];
    const x1 = verts[b + 4] * w;
    const y1 = verts[b + 5] * h;
    const u1 = verts[b + 6];
    const v1 = verts[b + 7];
    const x2 = verts[b + 8] * w;
    const y2 = verts[b + 9] * h;
    const u2 = verts[b + 10];
    const v2 = verts[b + 11];

    const area = edge(x0, y0, x1, y1, x2, y2);
    if (Math.abs(area) < 1e-6) continue;
    const invArea = 1 / area;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)));

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = edge(x1, y1, x2, y2, px, py) * invArea;
        const w1 = edge(x2, y2, x0, y0, px, py) * invArea;
        const w2 = edge(x0, y0, x1, y1, px, py) * invArea;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          const u = u0 * w0 + u1 * w1 + u2 * w2;
          const v = v0 * w0 + v1 * w1 + v2 * w2;
          sampleBilinearF32(src, w, h, u, v, out, (y * w + x) * 4);
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 9. Depth Studio — Full 32-bit Float Bokeh + 3D Relight + Atmospheric Fog
// ---------------------------------------------------------------------------
export interface DepthStudioFloatParams {
  /** Original dimensions for the shader's three-source-pixel normal offset. */
  sourceWidth?: number;
  sourceHeight?: number;
  focusDepth: number;
  aperture: number;
  fogDensity: number;
  fogColor: string;
  lightIntensity: number;
  lightX: number;
  lightY: number;
  lightColor: string;
}

export function renderDepthStudioFloat32(
  src: Float32Array,
  w: number,
  h: number,
  depthRgba8: Uint8ClampedArray,
  dw: number,
  dh: number,
  p: DepthStudioFloatParams
): Float32Array {
  const out = new Float32Array(w * h * 4);
  const [fr, fg, fb] = hexToRgb01(p.fogColor);
  const [lr, lg, lb] = hexToRgb01(p.lightColor);
  const texelX = 1 / Math.max(1, w);
  const texelY = 1 / Math.max(1, h);
  const normalStepX = 3 / Math.max(1, p.sourceWidth ?? w);
  const normalStepY = 3 / Math.max(1, p.sourceHeight ?? h);
  const tmpPx = new Float32Array(4);

  const sampleDepth = (u: number, v: number): number => {
    const cu = Math.max(0, Math.min(1, u));
    const cv = Math.max(0, Math.min(1, v));
    const fx = Math.max(0, Math.min(dw - 1, cu * dw - 0.5));
    const fy = Math.max(0, Math.min(dh - 1, cv * dh - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(dw - 1, x0 + 1);
    const y1 = Math.min(dh - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const d00 = depthRgba8[(y0 * dw + x0) * 4] / 255;
    const d10 = depthRgba8[(y0 * dw + x1) * 4] / 255;
    const d01 = depthRgba8[(y1 * dw + x0) * 4] / 255;
    const d11 = depthRgba8[(y1 * dw + x1) * 4] / 255;
    return d00 * (1 - tx) * (1 - ty) + d10 * tx * (1 - ty) + d01 * (1 - tx) * ty + d11 * tx * ty;
  };

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) * texelY;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) * texelX;
      const o = (y * w + x) * 4;
      const d = sampleDepth(u, v);
      const coc = Math.abs(d - p.focusDepth) * p.aperture;
      const a0 = Math.max(0, Math.min(1, src[o + 3]));
      let pr = src[o] * a0;
      let pg = src[o + 1] * a0;
      let pb = src[o + 2] * a0;
      let pa = a0;
      let wsum = 1.0;

      if (coc > 0.35) {
        for (let i = 0; i < 16; i++) {
          const ang = i * 2.3999632;
          const rad = Math.sqrt((i + 0.5) / 16.0) * coc;
          const su = Math.max(0, Math.min(1, u + Math.cos(ang) * rad * texelX));
          const sv = Math.max(0, Math.min(1, v + Math.sin(ang) * rad * texelY));
          const sd = sampleDepth(su, sv);
          const wt = sd >= d - 0.12 ? 1.0 : 0.35;
          sampleBilinearF32(src, w, h, su, sv, tmpPx, 0);
          const wa = wt * tmpPx[3];
          pr += tmpPx[0] * wa;
          pg += tmpPx[1] * wa;
          pb += tmpPx[2] * wa;
          pa += wa;
          wsum += wt;
        }
      }
      const ca = pa / wsum;
      let cr = pa > 1e-6 ? pr / pa : coc <= 0.35 ? src[o] : 0;
      let cg = pa > 1e-6 ? pg / pa : coc <= 0.35 ? src[o + 1] : 0;
      let cb = pa > 1e-6 ? pb / pa : coc <= 0.35 ? src[o + 2] : 0;

      if (p.lightIntensity > 0.01 && ca > 1e-6) {
        const dx = sampleDepth(u + normalStepX, v) - sampleDepth(u - normalStepX, v);
        const dy = sampleDepth(u, v + normalStepY) - sampleDepth(u, v - normalStepY);
        const nx0 = -dx * 4.5;
        const ny0 = -dy * 4.5;
        const nz0 = 0.38;
        const nInv = 1 / Math.hypot(nx0, ny0, nz0);
        const nx = nx0 * nInv;
        const ny = ny0 * nInv;
        const nz = nz0 * nInv;
        const lx0 = p.lightX - u;
        const ly0 = p.lightY - v;
        const lz0 = 0.85 - d * 0.6;
        const dist = Math.hypot(lx0, ly0, lz0);
        const lInv = 1 / Math.max(dist, 1e-4);
        const atten = 1 / (1 + dist * dist * 1.35);
        const diff = Math.max(0, (nx * lx0 + ny * ly0 + nz * lz0) * lInv);
        const rim = Math.pow(1 - Math.max(0, nz), 2) * d;
        const gain = (diff * atten * 1.4 + rim * 0.45) * p.lightIntensity;
        cr += cr * lr * gain;
        cg += cg * lg * gain;
        cb += cb * lb * gain;
      }

      if (p.fogDensity > 0.005 && ca > 1e-6) {
        const farFactor = Math.pow(Math.max(0, Math.min(1, 1 - d)), 1.45);
        const fogAmt = Math.max(0, Math.min(0.92, farFactor * p.fogDensity));
        cr = cr * (1 - fogAmt) + fr * fogAmt;
        cg = cg * (1 - fogAmt) + fg * fogAmt;
        cb = cb * (1 - fogAmt) + fb * fogAmt;
      }

      out[o] = cr;
      out[o + 1] = cg;
      out[o + 2] = cb;
      out[o + 3] = Math.max(0, Math.min(1, ca));
    }
  }
  return out;
}
