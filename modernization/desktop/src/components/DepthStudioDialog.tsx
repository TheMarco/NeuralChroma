import React, { useEffect, useRef, useState } from "react";
import { Aperture, CloudFog, Sun, X } from "@phosphor-icons/react";
import { LayerNode, localDepthMapBytes } from "../protocol";
import {
  DepthStudioFloatParams,
  float32ToRgba8,
  rgba8ToFloat32,
  StudioCommitMeta,
  StudioSourceBuffer,
  createCheckedWebGL2Program,
  drainGlErrors,
  loadStudioSourceBuffer,
  renderDepthStudioFloat32,
  renderWebGL2ToFloat32,
  uploadRgba32FTexture,
} from "../utils/studioPixelPipeline";

// Compare the original full-resolution bytes, including HDR values and signed zero.
function buffersEqual(prev: StudioSourceBuffer | null, next: StudioSourceBuffer) {
  if (!prev || prev.w !== next.w || prev.h !== next.h || prev.bitDepth !== next.bitDepth ||
      prev.linear !== next.linear || prev.session !== next.session || prev.component !== next.component ||
      Boolean(prev.rgbaF32) !== Boolean(next.rgbaF32)) return false;
  const a = prev.rgbaF32 ?? prev.rgba8;
  const b = next.rgbaF32 ?? next.rgba8;
  if (a.byteLength !== b.byteLength) return false;
  const words = a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0 ? Math.floor(a.byteLength / 4) : 0;
  if (words) {
    const prevWords = new Uint32Array(a.buffer, a.byteOffset, words);
    const nextWords = new Uint32Array(b.buffer, b.byteOffset, words);
    for (let i = 0; i < words; i++) {
      if (prevWords[i] !== nextWords[i]) return false;
    }
    if (words * 4 === a.byteLength) return true;
  }
  const prevBytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const nextBytes = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = words * 4; i < prevBytes.length; i++) {
    if (prevBytes[i] !== nextBytes[i]) return false;
  }
  return true;
}

function imagePixels(img: HTMLImageElement, width = img.width, height = img.height) {
  const cv = document.createElement("canvas");
  cv.width = width;
  cv.height = height;
  const ctx = cv.getContext("2d");
  if (!ctx) throw new Error("Cannot read depth studio pixels");
  ctx.drawImage(img, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

export function renderDepthU8(
  gpu: () => Uint8Array | null,
  source: () => Uint8ClampedArray, width: number, height: number,
  depth: () => Uint8ClampedArray, dw: number, dh: number,
  params: DepthStudioFloatParams
): Uint8Array {
  try {
    const pixels = gpu();
    if (pixels?.length === width * height * 4) return pixels;
  } catch {
    // Initialization, texture allocation and readback can all fail independently.
  }
  const rendered = renderDepthStudioFloat32(rgba8ToFloat32(source()), width, height,
    depth(), dw, dh, params);
  return new Uint8Array(float32ToRgba8(rendered).buffer);
}

interface DepthStudioDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  documentRevision?: number;
  incarnation: number;
  precision?: string;
  layer: LayerNode | null;
  targetComponent?: "layer" | "mask";
  busy: boolean;
  onClose: () => void;
  onCommit: (
    rgba: Uint8Array | Float32Array,
    width: number,
    height: number,
    layerName: string,
    meta?: StudioCommitMeta
  ) => Promise<void>;
}

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_uv;
uniform sampler2D u_img;
uniform sampler2D u_depth;
uniform vec2 u_texel;
uniform float u_focusDepth;
uniform float u_aperture;
uniform float u_fogDensity;
uniform vec3 u_fogColor;
uniform float u_lightIntensity;
uniform vec3 u_lightPos;
uniform vec3 u_lightColor;
uniform int u_showDepth;
uniform int u_premultiplied;
uniform int u_preserveHdr;
out vec4 outColor;

void main() {
  float d = texture(u_depth, v_uv).r;
  if (u_showDepth == 1) {
    outColor = vec4(vec3(d), 1.0);
    return;
  }

  // 1. Optical Depth-of-Field Bokeh (17-tap spiral bokeh disc scaled by |depth - focusDepth|)
  float coc = abs(d - u_focusDepth) * u_aperture;
  vec4 acc = texture(u_img, v_uv);
  float wsum = 1.0;
  if (coc > 0.35) {
    for (int i = 0; i < 16; i++) {
      float ang = float(i) * 2.3999632; // golden angle
      float rad = sqrt((float(i) + 0.5) / 16.0) * coc;
      vec2 off = vec2(cos(ang), sin(ang)) * rad * u_texel;
      vec2 suv = clamp(v_uv + off, 0.0, 1.0);
      float sd = texture(u_depth, suv).r;
      // Prevent near sharp foreground from bleeding onto far blur
      float wt = (sd >= d - 0.12) ? 1.0 : 0.35;
      acc += texture(u_img, suv) * wt;
      wsum += wt;
    }
  }
  vec4 col;
  if (u_premultiplied == 1) {
    float outA = acc.a / wsum;
    vec3 rgb = acc.a > 1e-6 ? acc.rgb / acc.a : vec3(0.0);
    col = vec4(rgb, outA);
  } else {
    col = acc / wsum;
  }

  // 2. Interactive 3D Depth-Normal Relighting (skip fully transparent pixels to preserve hidden RGB)
  if (u_lightIntensity > 0.01 && col.a > 1e-6) {
    float dx = texture(u_depth, clamp(v_uv + vec2(u_texel.x * 3.0, 0.0), 0.0, 1.0)).r
             - texture(u_depth, clamp(v_uv - vec2(u_texel.x * 3.0, 0.0), 0.0, 1.0)).r;
    float dy = texture(u_depth, clamp(v_uv + vec2(0.0, u_texel.y * 3.0), 0.0, 1.0)).r
             - texture(u_depth, clamp(v_uv - vec2(0.0, u_texel.y * 3.0), 0.0, 1.0)).r;
    vec3 normal = normalize(vec3(-dx * 4.5, -dy * 4.5, 0.38));
    vec3 fragPos = vec3(v_uv.x, v_uv.y, d * 0.6);
    vec3 ldir = normalize(u_lightPos - fragPos);
    float dist = length(u_lightPos - fragPos);
    float atten = 1.0 / (1.0 + dist * dist * 1.35);
    float diff = max(0.0, dot(normal, ldir));
    float rim = pow(1.0 - max(0.0, normal.z), 2.0) * d;
    col.rgb += col.rgb * u_lightColor * (diff * atten * 1.4 + rim * 0.45) * u_lightIntensity;
  }

  // 3. 3D Atmospheric Depth Fog (stronger in far background where d -> 0)
  if (u_fogDensity > 0.005 && col.a > 1e-6) {
    float farFactor = pow(clamp(1.0 - d, 0.0, 1.0), 1.45);
    float fogAmt = clamp(farFactor * u_fogDensity, 0.0, 0.92);
    col.rgb = mix(col.rgb, u_fogColor, fogAmt);
  }

  if (u_preserveHdr == 1) {
    outColor = vec4(col.rgb, clamp(col.a, 0.0, 1.0));
  } else {
    outColor = vec4(clamp(col.rgb, 0.0, 1.0), clamp(col.a, 0.0, 1.0));
  }
}`;

function hexToRgb01(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    (parseInt(h.slice(0, 2), 16) || 0) / 255,
    (parseInt(h.slice(2, 4), 16) || 0) / 255,
    (parseInt(h.slice(4, 6), 16) || 0) / 255,
  ];
}

export const DepthStudioDialog: React.FC<DepthStudioDialogProps> = ({
  open,
  workerSession,
  documentId,
  documentRevision,
  incarnation,
  precision,
  layer,
  targetComponent = "layer",
  busy,
  onClose,
  onCommit,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const srcImgRef = useRef<HTMLImageElement | null>(null);
  const srcStudioRef = useRef<StudioSourceBuffer | null>(null);
  const pendingEstimateRef = useRef<{
    source: StudioSourceBuffer;
    result: ReturnType<typeof localDepthMapBytes>;
  } | null>(null);
  const depthMetaRef = useRef<{ revision?: number; session?: string } | null>(null);
  const depthImgRef = useRef<HTMLImageElement | null>(null);
  const depthDataRef = useRef<{ w: number; h: number; data: Uint8ClampedArray } | null>(null);
  const previewGlRef = useRef<{
    gl: WebGL2RenderingContext;
    prog: WebGLProgram;
    vsh: WebGLShader;
    fsh: WebGLShader;
    vao: WebGLVertexArrayObject;
    buf: WebGLBuffer;
    tImg: WebGLTexture;
    tDepth: WebGLTexture;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  // Matches worker component check (gimp_image_get_component_type != GIMP_COMPONENT_TYPE_U8):
  // u8-non-linear, u8-linear, u8-perceptual are 8-bit; u16/u32/half/float require float32 buffers.
  const requiresDeepBuffer = Boolean(precision && !precision.startsWith("u8"));
  const targetKey = documentId && layer ? `${documentId}:${incarnation}:${layer.id}:${targetComponent}:${documentRevision}` : null;
  const [focusDepth, setFocusDepth] = useState(0.82);
  const [focusPt, setFocusPt] = useState<{ u: number; v: number }>({ u: 0.5, v: 0.45 });
  const [aperture, setAperture] = useState(14);
  const [fogDensity, setFogDensity] = useState(0.22);
  const [fogColor, setFogColor] = useState("#BBD4F2");
  const [lightIntensity, setLightIntensity] = useState(0.45);
  const [lightX, setLightX] = useState(0.25);
  const [lightY, setLightY] = useState(0.22);
  const [lightColor, setLightColor] = useState("#FFD6A5");
  const [showDepth, setShowDepth] = useState(false);
  const params = { focusDepth, aperture, fogDensity, fogColor, lightIntensity, lightX, lightY, lightColor };

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  const disposeDepthGl = (
    ctx: {
      gl: WebGL2RenderingContext;
      prog: WebGLProgram;
      vsh: WebGLShader;
      fsh: WebGLShader;
      vao: WebGLVertexArrayObject;
      buf: WebGLBuffer;
      tImg: WebGLTexture;
      tDepth: WebGLTexture;
    } | null,
    loseContext = false
  ) => {
    if (!ctx) return;
    const { gl, prog, vsh, fsh, vao, buf, tImg, tDepth } = ctx;
    gl.deleteTexture(tImg);
    gl.deleteTexture(tDepth);
    gl.deleteBuffer(buf);
    gl.deleteVertexArray(vao);
    gl.deleteShader(vsh);
    gl.deleteShader(fsh);
    gl.deleteProgram(prog);
    if (loseContext) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  };

  const initDepthGl = (
    cv: HTMLCanvasElement,
    srcImg: HTMLImageElement,
    depthImg: HTMLImageElement
  ) => {
    const gl = cv.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl || gl.isContextLost()) return null;
    const compiled = createCheckedWebGL2Program(gl, VERT_SRC, FRAG_SRC);
    if (!compiled) return null;
    const { prog, vsh, fsh } = compiled;
    drainGlErrors(gl);
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    if (!vao || !buf) {
      if (buf) gl.deleteBuffer(buf);
      if (vao) gl.deleteVertexArray(vao);
      gl.deleteShader(vsh);
      gl.deleteShader(fsh);
      gl.deleteProgram(prog);
      return null;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const mkTex = (img: HTMLImageElement, premultiply: boolean): WebGLTexture | null => {
      const t = gl.createTexture();
      if (!t) return null;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      if (premultiply) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) {
        if (!gl.isContextLost()) gl.deleteTexture(t);
        return null;
      }
      return t;
    };
    const tImg = mkTex(srcImg, true);
    const tDepth = tImg ? mkTex(depthImg, false) : null;
    if (!tImg || !tDepth) {
      if (!gl.isContextLost()) {
        if (tImg) gl.deleteTexture(tImg);
        if (tDepth) gl.deleteTexture(tDepth);
        gl.deleteBuffer(buf);
        gl.deleteVertexArray(vao);
        gl.deleteShader(vsh);
        gl.deleteShader(fsh);
        gl.deleteProgram(prog);
      }
      return null;
    }
    return { gl, prog, vsh, fsh, vao, buf, tImg, tDepth };
  };

  const drawDepthGl = (
    ctx: NonNullable<typeof previewGlRef.current>,
    cv: HTMLCanvasElement,
    srcImg: HTMLImageElement,
    forceFinal = false
  ) => {
    const { gl, prog, vao, tImg, tDepth } = ctx;
    gl.viewport(0, 0, cv.width, cv.height);
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tImg);
    gl.uniform1i(gl.getUniformLocation(prog, "u_img"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tDepth);
    gl.uniform1i(gl.getUniformLocation(prog, "u_depth"), 1);

    // H20: Compute texel step in source-image UV space so preview and full-res
    // commit produce identical optical bokeh radii!
    gl.uniform2f(
      gl.getUniformLocation(prog, "u_texel"),
      1 / Math.max(1, srcImg.width),
      1 / Math.max(1, srcImg.height)
    );
    gl.uniform1f(gl.getUniformLocation(prog, "u_focusDepth"), focusDepth);
    gl.uniform1f(gl.getUniformLocation(prog, "u_aperture"), aperture);
    gl.uniform1f(gl.getUniformLocation(prog, "u_fogDensity"), fogDensity);
    const [fr, fg, fb] = hexToRgb01(fogColor);
    gl.uniform3f(gl.getUniformLocation(prog, "u_fogColor"), fr, fg, fb);
    gl.uniform1f(gl.getUniformLocation(prog, "u_lightIntensity"), lightIntensity);
    gl.uniform3f(gl.getUniformLocation(prog, "u_lightPos"), lightX, lightY, 0.85);
    const [lr, lg, lb] = hexToRgb01(lightColor);
    gl.uniform3f(gl.getUniformLocation(prog, "u_lightColor"), lr, lg, lb);
    gl.uniform1i(gl.getUniformLocation(prog, "u_showDepth"), !forceFinal && showDepth ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "u_premultiplied"), 1);
    gl.uniform1i(gl.getUniformLocation(prog, "u_preserveHdr"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    return gl;
  };

  useEffect(() => () => {
    pendingEstimateRef.current = null;
    srcImgRef.current = null;
    srcStudioRef.current = null;
    depthMetaRef.current = null;
    depthImgRef.current = null;
    depthDataRef.current = null;
    disposeDepthGl(previewGlRef.current, true);
    previewGlRef.current = null;
  }, [open, workerSession, documentId, incarnation, layer?.id, precision, targetComponent]);

  useEffect(() => {
    setLoadedKey(null);
    setLoadError(null);
    if (!open || !documentId || !layer || !targetKey) return;
    const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    let alive = true;
    const urls: string[] = [];
    setLoading(true);
    void loadStudioSourceBuffer(documentId, incarnation, workerSession, layer.id, 680, targetComponent)
      .then((buf) => ({ buf, err: null as string | null }))
      .catch((err) => ({ buf: null as StudioSourceBuffer | null, err: String(err) }))
      .then(async (studioRes) => {
        if (!alive) return;
        const buf = studioRes.buf;
        if (buf && depthImgRef.current && srcImgRef.current && (!requiresDeepBuffer || buf.rgbaF32)
          && buffersEqual(srcStudioRef.current, buf)) {
          srcStudioRef.current = buf;
          depthMetaRef.current = { revision: buf.revision, session: buf.session };
          setLoadedKey(targetKey);
          setLoading(false);
          return;
        }
        srcStudioRef.current = null;
        const pending = pendingEstimateRef.current;
        const reuse = buf && pending && buffersEqual(pending.source, buf) ? pending : null;
        const result = reuse?.result ?? localDepthMapBytes({
          document: documentId, expectedSession: workerSession, incarnation, layerId: layer.id,
        });
        pendingEstimateRef.current = reuse ?? (buf ? { source: buf, result } : null);
        const res = await result;
        if (!alive || !res.depthPng.byteLength || !res.sourcePng.byteLength) {
          if (alive) {
            pendingEstimateRef.current = null;
            setLoading(false);
          }
          return;
        }
        const depthRev = typeof res.meta?.revision === "number" ? res.meta.revision : undefined;
        const depthSess = typeof res.meta?.session === "string" && res.meta.session ? res.meta.session : undefined;
        depthMetaRef.current = { revision: buf?.revision ?? depthRev, session: buf?.session ?? depthSess };
        if (requiresDeepBuffer && (!studioRes.buf || !studioRes.buf.rgbaF32)) {
          pendingEstimateRef.current = null;
          setLoadError(
            studioRes.err ||
              `Could not load high-bit-depth buffer for ${precision} document; refusing silent 8-bit downgrade.`
          );
          setLoadedKey(null);
          setLoading(false);
          return;
        }
        const revMismatch =
          depthRev !== undefined &&
          studioRes.buf?.revision !== undefined &&
          depthRev !== studioRes.buf.revision &&
          depthRev !== reuse?.source.revision;
        const sessionMismatch =
          depthSess !== undefined &&
          studioRes.buf?.session !== undefined &&
          depthSess !== studioRes.buf.session;
        if (revMismatch || sessionMismatch) {
          pendingEstimateRef.current = null;
          setLoadError(
            "Layer or worker session changed while computing depth map — close and reopen 3D Depth Studio to stay synchronized."
          );
          setLoadedKey(null);
          setLoading(false);
          return;
        }
        const sArr = res.sourcePng;
        const dArr = res.depthPng;
        const sUrl =
          targetComponent === "mask" && studioRes.buf
            ? studioRes.buf.previewCanvas.toDataURL("image/png")
            : URL.createObjectURL(new Blob([new Uint8Array(sArr)], { type: "image/png" }));
        const dUrl = URL.createObjectURL(new Blob([new Uint8Array(dArr)], { type: "image/png" }));
        if (sUrl.startsWith("blob:")) urls.push(sUrl);
        urls.push(dUrl);
        const sImg = new Image();
        const dImg = new Image();
        let loaded = 0;
        const done = () => {
          loaded += 1;
          if (loaded < 2 || !alive) return;
          pendingEstimateRef.current = null;
          srcStudioRef.current = buf;
          srcImgRef.current = sImg;
          depthImgRef.current = dImg;
          // Sample depth map into small offscreen buffer for click-to-focus
          const dc = document.createElement("canvas");
          dc.width = Math.min(256, dImg.width);
          dc.height = Math.min(256, dImg.height);
          const dctx = dc.getContext("2d");
          if (dctx) {
            dctx.drawImage(dImg, 0, 0, dc.width, dc.height);
            depthDataRef.current = {
              w: dc.width,
              h: dc.height,
              data: dctx.getImageData(0, 0, dc.width, dc.height).data,
            };
          }
          const cv = canvasRef.current;
          if (cv) {
            const s = Math.min(680 / Math.max(1, sImg.width), 440 / Math.max(1, sImg.height), 1);
            cv.width = Math.max(1, Math.round(sImg.width * s));
            cv.height = Math.max(1, Math.round(sImg.height * s));
            // Keep the visible canvas usable for a 2D fallback after context loss.
            const off = document.createElement("canvas");
            off.width = cv.width;
            off.height = cv.height;
            disposeDepthGl(previewGlRef.current, true);
            try {
              previewGlRef.current = initDepthGl(off, sImg, dImg);
            } catch {
              previewGlRef.current = null;
            }
          }
          setLoadedKey(targetKey);
          setLoading(false);
        };
        const fail = () => {
          if (!alive) return;
          pendingEstimateRef.current = null;
          srcImgRef.current = null;
          srcStudioRef.current = null;
          depthImgRef.current = null;
          depthDataRef.current = null;
          setLoadedKey(null);
          setLoading(false);
        };
        sImg.onload = done;
        dImg.onload = done;
        sImg.onerror = fail;
        dImg.onerror = fail;
        sImg.src = sUrl;
        dImg.src = dUrl;
      })
      .catch(() => {
        if (alive) {
          pendingEstimateRef.current = null;
          srcImgRef.current = null;
          srcStudioRef.current = null;
          depthImgRef.current = null;
          depthDataRef.current = null;
          setLoadedKey(null);
          setLoading(false);
        }
      });
    return () => {
      alive = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [open, workerSession, documentId, documentRevision, incarnation, layer?.id, precision, requiresDeepBuffer, targetKey, targetComponent]);

  useEffect(() => {
    const cv = canvasRef.current;
    const src = srcImgRef.current;
    const depth = depthImgRef.current;
    if (!open || !loadedKey || !cv || !src || !depth) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const preview = previewGlRef.current;
    const cpuPreview = () => {
      try {
        const { width: w, height: h } = cv;
        const pixels = showDepth ? imagePixels(depth, w, h) : renderDepthU8(
          () => null, () => imagePixels(src, w, h), w, h,
          () => imagePixels(depth), depth.width, depth.height,
          { ...params, aperture: aperture * w / src.width, sourceWidth: src.width, sourceHeight: src.height }
        );
        const frame = ctx.createImageData(w, h);
        frame.data.set(pixels);
        ctx.putImageData(frame, 0, 0);
      } catch (error) {
        setLoadError(`Depth preview failed: ${error}`);
      }
    };
    if (preview && !preview.gl.isContextLost()) {
      try {
        const gl = drawDepthGl(preview, cv, src, false);
        if (!gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR) {
          ctx.clearRect(0, 0, cv.width, cv.height);
          ctx.drawImage(gl.canvas, 0, 0);
          gl.canvas.addEventListener("webglcontextlost", cpuPreview);
          return () => gl.canvas.removeEventListener("webglcontextlost", cpuPreview);
        }
      } catch {
        // Fall through to the same depth renderer used for CPU commits.
      }
    }
    cpuPreview();
  }, [open, loadedKey, focusDepth, aperture, fogDensity, fogColor, lightIntensity, lightX, lightY, lightColor, showDepth]);

  if (!open || !layer) return null;

  const handleClickFocus = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    setFocusPt({ u, v });
    const dd = depthDataRef.current;
    if (dd) {
      const ix = Math.min(dd.w - 1, Math.floor(u * dd.w));
      const iy = Math.min(dd.h - 1, Math.floor(v * dd.h));
      const val = dd.data[(iy * dd.w + ix) * 4] / 255;
      setFocusDepth(val);
    }
  };

  const handleCommit = async () => {
    if (!targetKey || loadedKey !== targetKey) return;
    const sImg = srcImgRef.current;
    const dImg = depthImgRef.current;
    if (!sImg || !dImg) return;
    const studioBuf = srcStudioRef.current;
    if (requiresDeepBuffer && !studioBuf?.rgbaF32) {
      setLoadError(`High-bit-depth buffer unavailable for ${precision} document; commit blocked.`);
      return;
    }
    const commitMeta: StudioCommitMeta | undefined =
      studioBuf || depthMetaRef.current
        ? {
            expectedSession: studioBuf?.session ?? depthMetaRef.current?.session,
            baseRevision: studioBuf?.revision ?? depthMetaRef.current?.revision,
            component: studioBuf?.component ?? targetComponent,
          }
        : undefined;
    try {
      if (studioBuf?.rgbaF32) {
        const sw = studioBuf.w;
        const sh = studioBuf.h;
        // Neutral pass-through: bit-exact identity preserving HDR > 1.0, signed floats, AND hidden RGB on alpha=0!
        if (aperture <= 0.01 && fogDensity <= 0.005 && lightIntensity <= 0.01) {
          await onCommit(studioBuf.rgbaF32.slice(), sw, sh, `${layer.name} · 3D Depth FX`, commitMeta);
          onClose();
          return;
        }
        // Only premultiply when bokeh aperture is active; with aperture <= 0.01 there is zero neighbor blending
        // so straight upload preserves hidden RGB on alpha=0 pixels even when relight/fog runs!
        const usePremul = aperture > 0.01;
        let gpuF32: Float32Array | null = null;
        try {
          gpuF32 = renderWebGL2ToFloat32(sw, sh, (gl) => {
            if (!gl.getExtension("OES_texture_float_linear")) return false;
            const compiled = createCheckedWebGL2Program(gl, VERT_SRC, FRAG_SRC);
            if (!compiled) return false;
            const { prog, vsh, fsh } = compiled;
            const vao = gl.createVertexArray();
            const buf = gl.createBuffer();
            const tImg = gl.createTexture();
            const tDepth = gl.createTexture();
            if (!vao || !buf || !tImg || !tDepth) {
              if (tImg) gl.deleteTexture(tImg);
              if (tDepth) gl.deleteTexture(tDepth);
              if (buf) gl.deleteBuffer(buf);
              if (vao) gl.deleteVertexArray(vao);
              gl.deleteShader(vsh);
              gl.deleteShader(fsh);
              gl.deleteProgram(prog);
              return false;
            }
            try {
              gl.bindVertexArray(vao);
              gl.bindBuffer(gl.ARRAY_BUFFER, buf);
              gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
              gl.enableVertexAttribArray(0);
              gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

              gl.bindTexture(gl.TEXTURE_2D, tImg);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              uploadRgba32FTexture(gl, studioBuf.rgbaF32!, sw, sh, usePremul);
              if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) return false;

              gl.bindTexture(gl.TEXTURE_2D, tDepth);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, dImg);
              if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) return false;

              gl.useProgram(prog);
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, tImg);
              gl.uniform1i(gl.getUniformLocation(prog, "u_img"), 0);
              gl.activeTexture(gl.TEXTURE1);
              gl.bindTexture(gl.TEXTURE_2D, tDepth);
              gl.uniform1i(gl.getUniformLocation(prog, "u_depth"), 1);
              gl.uniform2f(gl.getUniformLocation(prog, "u_texel"), 1 / Math.max(1, sw), 1 / Math.max(1, sh));
              gl.uniform1f(gl.getUniformLocation(prog, "u_focusDepth"), focusDepth);
              gl.uniform1f(gl.getUniformLocation(prog, "u_aperture"), aperture);
              gl.uniform1f(gl.getUniformLocation(prog, "u_fogDensity"), fogDensity);
              const [fr, fg, fb] = hexToRgb01(fogColor);
              gl.uniform3f(gl.getUniformLocation(prog, "u_fogColor"), fr, fg, fb);
              gl.uniform1f(gl.getUniformLocation(prog, "u_lightIntensity"), lightIntensity);
              gl.uniform3f(gl.getUniformLocation(prog, "u_lightPos"), lightX, lightY, 0.85);
              const [lr, lg, lb] = hexToRgb01(lightColor);
              gl.uniform3f(gl.getUniformLocation(prog, "u_lightColor"), lr, lg, lb);
              gl.uniform1i(gl.getUniformLocation(prog, "u_showDepth"), 0);
              gl.uniform1i(gl.getUniformLocation(prog, "u_premultiplied"), usePremul ? 1 : 0);
              gl.uniform1i(gl.getUniformLocation(prog, "u_preserveHdr"), 1);
              gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
              return !gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR;
            } finally {
              if (!gl.isContextLost()) {
                gl.deleteTexture(tImg);
                gl.deleteTexture(tDepth);
                gl.deleteBuffer(buf);
                gl.deleteVertexArray(vao);
                gl.deleteShader(vsh);
                gl.deleteShader(fsh);
                gl.deleteProgram(prog);
              }
            }
          });
        } catch {
          gpuF32 = null;
        }
        let outF32 = gpuF32;
        if (!outF32) {
          outF32 = renderDepthStudioFloat32(studioBuf.rgbaF32, sw, sh,
            imagePixels(dImg), dImg.width, dImg.height, params);
        }
        await onCommit(outF32, sw, sh, `${layer.name} · 3D Depth FX`, commitMeta);
        onClose();
        return;
      }
      // U8 neutral pass-through: preserve hidden RGB on alpha=0 pixels identically!
      if (aperture <= 0.01 && fogDensity <= 0.005 && lightIntensity <= 0.01 && studioBuf?.rgba8) {
        await onCommit(
          new Uint8Array(studioBuf.rgba8),
          studioBuf.w,
          studioBuf.h,
          `${layer.name} · 3D Depth FX`,
          commitMeta
        );
        onClose();
        return;
      }
      const w = studioBuf?.w ?? sImg.width;
      const h = studioBuf?.h ?? sImg.height;
      const out = renderDepthU8(() => {
        if (targetComponent === "mask" || sImg.width !== w || sImg.height !== h) return null;
        const off = document.createElement("canvas");
        off.width = w;
        off.height = h;
        const ctx = initDepthGl(off, sImg, dImg);
        if (!ctx) return null;
        const { gl } = ctx;
        try {
          if (gl.isContextLost() || gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) return null;
          drawDepthGl(ctx, off, sImg, true);
          if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) return null;
          const pixels = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) return null;
          const stride = w * 4;
          const row = new Uint8Array(stride);
          for (let y = 0; y < Math.floor(h / 2); y++) {
            const top = y * stride;
            const bottom = (h - 1 - y) * stride;
            row.set(pixels.subarray(top, top + stride));
            pixels.copyWithin(top, bottom, bottom + stride);
            pixels.set(row, bottom);
          }
          return pixels;
        } finally {
          disposeDepthGl(ctx, true);
        }
      }, () => studioBuf?.rgba8 ?? imagePixels(sImg), w, h,
      () => imagePixels(dImg), dImg.width, dImg.height, params);
      await onCommit(out, w, h, `${layer.name} · 3D Depth FX`, commitMeta);
      onClose();
    } catch (err) {
      setLoadError(
        `Depth Studio commit failed (GPU/memory limit): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 920, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="depth-studio-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="depth-studio-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Aperture size={17} weight="duotone" aria-hidden="true" />
          3D Depth Studio · Optical Bokeh, Atmospheric Fog &amp; Relighting
        </h2>
        <button type="button" className="icon-btn" aria-label="Close 3D Depth Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 240px", gap: 16 }}>
        <div
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#0B0D12",
            borderRadius: 12,
            border: "1px solid var(--border-subtle)",
            minHeight: 420,
            overflow: "hidden",
          }}
        >
          {loading && (
            <div style={{ position: "absolute", fontSize: 12, color: "var(--ink-secondary)" }}>
              Estimating local depth map…
            </div>
          )}
          {!loading && loadError && (
            <div style={{ position: "absolute", padding: 14, maxWidth: 420, textAlign: "center", fontSize: 12, color: "#fca5a5" }}>
              {loadError}
            </div>
          )}
          <canvas
            ref={canvasRef}
            onClick={handleClickFocus}
            title="Click anywhere to pull optical focus plane"
            style={{ maxWidth: "100%", maxHeight: 440, cursor: "crosshair" }}
          />
          {!loading && canvasRef.current && (
            <div
              style={{
                position: "absolute",
                pointerEvents: "none",
                width: 24,
                height: 24,
                borderRadius: 999,
                border: "1.5px solid #38BDF8",
                left: `calc(50% + ${(focusPt.u - 0.5) * canvasRef.current.getBoundingClientRect().width}px)`,
                top: `calc(50% + ${(focusPt.v - 0.5) * canvasRef.current.getBoundingClientRect().height}px)`,
                transform: "translate(-50%, -50%)",
              }}
            />
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          <strong style={{ fontSize: 11.5, display: "flex", alignItems: "center", gap: 6, color: "var(--ink-secondary)" }}>
            <Aperture size={14} aria-hidden="true" /> DEPTH OF FIELD BOKEH
          </strong>
          <div className="slider-field">
            <label><span>Focus Plane</span><span className="tabular">{Math.round(focusDepth * 100)}%</span></label>
            <input type="range" min={0} max={1} step={0.01} value={focusDepth} onChange={(e) => setFocusDepth(Number(e.target.value))} />
          </div>
          <div className="slider-field">
            <label><span>Aperture Bokeh</span><span className="tabular">{aperture} px</span></label>
            <input type="range" min={0} max={32} step={1} value={aperture} onChange={(e) => setAperture(Number(e.target.value))} />
          </div>

          <strong style={{ fontSize: 11.5, display: "flex", alignItems: "center", gap: 6, color: "var(--ink-secondary)", marginTop: 4 }}>
            <CloudFog size={14} aria-hidden="true" /> ATMOSPHERIC 3D FOG
          </strong>
          <div className="slider-field">
            <label><span>Fog Density</span><span className="tabular">{Math.round(fogDensity * 100)}%</span></label>
            <input type="range" min={0} max={0.9} step={0.02} value={fogDensity} onChange={(e) => setFogDensity(Number(e.target.value))} />
          </div>
          <div className="form-row-inline">
            <span className="field-label">Fog Color</span>
            <input type="color" value={fogColor} onChange={(e) => setFogColor(e.target.value)} />
          </div>

          <strong style={{ fontSize: 11.5, display: "flex", alignItems: "center", gap: 6, color: "var(--ink-secondary)", marginTop: 4 }}>
            <Sun size={14} aria-hidden="true" /> 3D KEY / RIM RELIGHTING
          </strong>
          <div className="slider-field">
            <label><span>Light Intensity</span><span className="tabular">{Math.round(lightIntensity * 100)}%</span></label>
            <input type="range" min={0} max={1.2} step={0.05} value={lightIntensity} onChange={(e) => setLightIntensity(Number(e.target.value))} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            <div className="slider-field">
              <label><span>Light X</span><span className="tabular">{Math.round(lightX * 100)}%</span></label>
              <input type="range" min={0} max={1} step={0.02} value={lightX} onChange={(e) => setLightX(Number(e.target.value))} />
            </div>
            <div className="slider-field">
              <label><span>Light Y</span><span className="tabular">{Math.round(lightY * 100)}%</span></label>
              <input type="range" min={0} max={1} step={0.02} value={lightY} onChange={(e) => setLightY(Number(e.target.value))} />
            </div>
          </div>
          <div className="form-row-inline">
            <span className="field-label">Light Color</span>
            <input type="color" value={lightColor} onChange={(e) => setLightColor(e.target.value)} />
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5 }}>
            <input type="checkbox" checked={showDepth} onChange={(e) => setShowDepth(e.target.checked)} />
            Inspect Raw Depth Map
          </label>
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || loading || !targetKey || loadedKey !== targetKey}
          onClick={() => void handleCommit()}
        >
          {busy ? "Rendering…" : "Commit 3D Depth FX as New Layer"}
        </button>
      </div>
    </dialog>
  );
};
