import React, { useEffect, useRef, useState } from "react";
import { CornersOut, GridFour, X } from "@phosphor-icons/react";
import { LayerNode } from "../protocol";
import {
  StudioCommitMeta,
  StudioSourceBuffer,
  createCheckedWebGL2Program,
  drainGlErrors,
  float32ToRgba8,
  loadStudioSourceBuffer,
  premultiplyRgba8,
  rasterizeWarpTrianglesFloat32,
  renderWebGL2ToFloat32,
  rgba8ToFloat32,
  uploadRgba32FTexture,
} from "../utils/studioPixelPipeline";

type WarpMode = "perspective" | "mesh";

interface MeshWarpDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  documentRevision?: number;
  incarnation: number;
  layer: LayerNode | null;
  targetComponent?: "layer" | "mask";
  busy: boolean;
  onClose: () => void;
  onCommit: (
    rgba: Uint8Array | Float32Array,
    width: number,
    height: number,
    meta?: StudioCommitMeta
  ) => Promise<void>;
}

// 4x4 grid (16 points) normalized in [0..1]x[0..1]
function makeIdentityMesh(): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      pts.push([c / 3, r / 3]);
    }
  }
  return pts;
}

// Cubic Bernstein polynomial
function bernstein(i: number, t: number): number {
  const s = 1 - t;
  if (i === 0) return s * s * s;
  if (i === 1) return 3 * s * s * t;
  if (i === 2) return 3 * s * t * t;
  return t * t * t;
}

function evalBezierPatch(pts: Array<[number, number]>, u: number, v: number): [number, number] {
  let x = 0;
  let y = 0;
  for (let r = 0; r < 4; r++) {
    const bv = bernstein(r, v);
    for (let c = 0; c < 4; c++) {
      const w = bernstein(c, u) * bv;
      const p = pts[r * 4 + c];
      x += p[0] * w;
      y += p[1] * w;
    }
  }
  return [x, y];
}

// Solve 3x3 projective homography mapping unit square -> 4 corners [TL, TR, BR, BL]
function evalPerspectiveQuad(corners: Array<[number, number]>, u: number, v: number): [number, number] {
  // Bilinear projective interpolation matching 4-corner pin warp
  const [x0, y0] = corners[0];
  const [x1, y1] = corners[1];
  const [x2, y2] = corners[2];
  const [x3, y3] = corners[3];
  const x = (1 - u) * (1 - v) * x0 + u * (1 - v) * x1 + u * v * x2 + (1 - u) * v * x3;
  const y = (1 - u) * (1 - v) * y0 + u * (1 - v) * y1 + u * v * y2 + (1 - u) * v * y3;
  return [x, y];
}

interface CachedWarpGl {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  vsh: WebGLShader;
  fsh: WebGLShader;
  vao: WebGLVertexArrayObject;
  buf: WebGLBuffer;
  tex: WebGLTexture;
  texLoc: WebGLUniformLocation | null;
}

function buildWarpVerts(
  mode: WarpMode,
  corners: Array<[number, number]>,
  mesh: Array<[number, number]>
): Float32Array {
  const N = 36;
  const verts = new Float32Array(N * N * 6 * 4);
  let k = 0;
  for (let r = 0; r < N; r++) {
    const v0 = r / N;
    const v1 = (r + 1) / N;
    for (let c = 0; c < N; c++) {
      const u0 = c / N;
      const u1 = (c + 1) / N;
      const ev = (u: number, v: number) =>
        mode === "perspective" ? evalPerspectiveQuad(corners, u, v) : evalBezierPatch(mesh, u, v);
      const p00 = ev(u0, v0);
      const p10 = ev(u1, v0);
      const p11 = ev(u1, v1);
      const p01 = ev(u0, v1);
      verts[k++] = p00[0]; verts[k++] = p00[1]; verts[k++] = u0; verts[k++] = v0;
      verts[k++] = p10[0]; verts[k++] = p10[1]; verts[k++] = u1; verts[k++] = v0;
      verts[k++] = p11[0]; verts[k++] = p11[1]; verts[k++] = u1; verts[k++] = v1;
      verts[k++] = p00[0]; verts[k++] = p00[1]; verts[k++] = u0; verts[k++] = v0;
      verts[k++] = p11[0]; verts[k++] = p11[1]; verts[k++] = u1; verts[k++] = v1;
      verts[k++] = p01[0]; verts[k++] = p01[1]; verts[k++] = u0; verts[k++] = v1;
    }
  }
  return verts;
}

function initCachedWarpGl(
  canvas: HTMLCanvasElement,
  img: TexImageSource | { width: number; height: number; rgba8: Uint8ClampedArray }
): CachedWarpGl | null {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl || gl.isContextLost()) return null;
  const vs = `#version 300 es
  precision highp float;
  layout(location = 0) in vec2 a_pos;
  layout(location = 1) in vec2 a_uv;
  out vec2 v_uv;
  void main() {
    v_uv = a_uv;
    gl_Position = vec4(a_pos.x * 2.0 - 1.0, 1.0 - a_pos.y * 2.0, 0.0, 1.0);
  }`;
  const fs = `#version 300 es
  precision highp float;
  precision highp sampler2D;
  in vec2 v_uv;
  uniform sampler2D u_tex;
  out vec4 outColor;
  void main() {
    vec4 c = texture(u_tex, v_uv);
    outColor = vec4(c.a > 1e-6 ? c.rgb / c.a : vec3(0.0), c.a);
  }`;

  const compiled = createCheckedWebGL2Program(gl, vs, fs);
  if (!compiled) return null;
  const { prog, vsh, fsh } = compiled;

  drainGlErrors(gl);
  const vao = gl.createVertexArray();
  const buf = gl.createBuffer();
  const tex = gl.createTexture();
  if (!vao || !buf || !tex) {
    if (tex) gl.deleteTexture(tex);
    if (buf) gl.deleteBuffer(buf);
    if (vao) gl.deleteVertexArray(vao);
    gl.deleteShader(vsh);
    gl.deleteShader(fsh);
    gl.deleteProgram(prog);
    return null;
  }
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);

  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if ("rgba8" in img) {
    const premul8 = premultiplyRgba8(img.rgba8);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, premul8);
  } else {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }
  if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) {
    if (!gl.isContextLost()) {
      gl.deleteTexture(tex);
      gl.deleteBuffer(buf);
      gl.deleteVertexArray(vao);
      gl.deleteShader(vsh);
      gl.deleteShader(fsh);
      gl.deleteProgram(prog);
    }
    return null;
  }

  return { gl, prog, vsh, fsh, vao, buf, tex, texLoc: gl.getUniformLocation(prog, "u_tex") };
}

function drawCachedWarp(
  ctx: CachedWarpGl,
  width: number,
  height: number,
  mode: WarpMode,
  corners: Array<[number, number]>,
  mesh: Array<[number, number]>,
  blend = false
): void {
  const { gl, prog, vao, buf, tex, texLoc } = ctx;
  const verts = buildWarpVerts(mode, corners, mesh);
  gl.viewport(0, 0, width, height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  // H12 / Wave 3c: Keep blending off for both preview and commit bake on the cleared
  // non-premultiplied canvas so straight RGBA output is never alpha-squared!
  if (blend) {
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  } else {
    gl.disable(gl.BLEND);
  }
  gl.useProgram(prog);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(texLoc, 0);
  gl.drawArrays(gl.TRIANGLES, 0, verts.length / 4);
  gl.bindVertexArray(null);
}

function disposeCachedWarp(ctx: CachedWarpGl | null, loseContext = false): void {
  if (!ctx) return;
  const { gl, prog, vsh, fsh, vao, buf, tex } = ctx;
  gl.deleteTexture(tex);
  gl.deleteBuffer(buf);
  gl.deleteVertexArray(vao);
  gl.deleteShader(vsh);
  gl.deleteShader(fsh);
  gl.deleteProgram(prog);
  if (loseContext) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

const IDENTITY_CORNERS: Array<[number, number]> = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

export const MeshWarpDialog: React.FC<MeshWarpDialogProps> = ({
  open,
  workerSession,
  documentId,
  documentRevision,
  incarnation,
  layer,
  targetComponent = "layer",
  busy,
  onClose,
  onCommit,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const srcBufRef = useRef<StudioSourceBuffer | null>(null);
  const glCacheRef = useRef<CachedWarpGl | null>(null);
  const [mode, setMode] = useState<WarpMode>("perspective");
  const [corners, setCorners] = useState<Array<[number, number]>>(() =>
    IDENTITY_CORNERS.map((p) => [p[0], p[1]])
  );
  const [mesh, setMesh] = useState<Array<[number, number]>>(() => makeIdentityMesh());
  const meshRef = useRef({ mode, corners, mesh });
  React.useLayoutEffect(() => {
    meshRef.current = { mode, corners, mesh };
  }, [mode, corners, mesh]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [previewSize, setPreviewSize] = useState<{ w: number; h: number }>({ w: 680, h: 420 });
  const [commitError, setCommitError] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setCorners(IDENTITY_CORNERS.map((p) => [p[0], p[1]]));
      setMesh(makeIdentityMesh());
      setCommitError(null);
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !documentId || !layer) return;
    const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    let alive = true;
    srcBufRef.current = null;
    void loadStudioSourceBuffer(documentId, incarnation, workerSession, layer.id, 720, targetComponent).then((buf) => {
      if (!alive) return;
      srcBufRef.current = buf;
      setDims({ w: buf.w, h: buf.h });
      const scale = Math.min(720 / Math.max(1, buf.w), 420 / Math.max(1, buf.h), 1);
      const pw = Math.max(120, Math.round(buf.w * scale));
      const ph = Math.max(120, Math.round(buf.h * scale));
      setPreviewSize({ w: pw, h: ph });
      if (canvasRef.current) {
        canvasRef.current.width = pw;
        canvasRef.current.height = ph;
        disposeCachedWarp(glCacheRef.current, false);
        glCacheRef.current = initCachedWarpGl(canvasRef.current, buf.previewCanvas);
        if (glCacheRef.current) {
          const live = meshRef.current;
          drawCachedWarp(glCacheRef.current, pw, ph, live.mode, live.corners, live.mesh);
        }
      }
    }).catch(() => {});
    return () => {
      alive = false;
      srcBufRef.current = null;
      disposeCachedWarp(glCacheRef.current, true);
      glCacheRef.current = null;
    };
  }, [open, workerSession, documentId, documentRevision, incarnation, layer?.id, targetComponent]);

  useEffect(() => {
    if (open && glCacheRef.current && canvasRef.current) {
      drawCachedWarp(
        glCacheRef.current,
        canvasRef.current.width,
        canvasRef.current.height,
        mode,
        corners,
        mesh
      );
    }
  }, [open, mode, corners, mesh, previewSize]);

  if (!open || !layer) return null;

  const activePts = mode === "perspective" ? corners : mesh;

  const applyPreset = (kind: "reset" | "arch" | "wave" | "bulge") => {
    if (kind === "reset") {
      setCorners(IDENTITY_CORNERS.map((p) => [p[0], p[1]]));
      setMesh(makeIdentityMesh());
      return;
    }
    setMode("mesh");
    const next = makeIdentityMesh().map(([x, y]): [number, number] => {
      if (kind === "arch") {
        const lift = Math.sin(x * Math.PI) * 0.18;
        return [x, Math.max(0.02, Math.min(0.98, y - lift + 0.08))];
      }
      if (kind === "wave") {
        return [x, Math.max(0.02, Math.min(0.98, y + Math.sin(x * Math.PI * 2) * 0.1))];
      }
      const dx = x - 0.5;
      const dy = y - 0.5;
      return [0.5 + dx * 1.18, 0.5 + dy * 1.18];
    });
    setMesh(next);
  };

  const handleCommit = async () => {
    const src = srcBufRef.current;
    if (!src || dims.w < 1 || dims.h < 1) return;
    const commitMeta: StudioCommitMeta = {
      expectedSession: src.session,
      baseRevision: src.revision,
      component: src.component ?? targetComponent,
    };
    setCommitError(null);
    const verts = buildWarpVerts(mode, corners, mesh);
    try {
      if (src.rgbaF32) {
        let gpuF32: Float32Array | null = null;
        try {
          gpuF32 = renderWebGL2ToFloat32(src.w, src.h, (gl) => {
            if (!gl.getExtension("OES_texture_float_linear")) return false;
            const vs = `#version 300 es
            precision highp float;
            layout(location = 0) in vec2 a_pos;
            layout(location = 1) in vec2 a_uv;
            out vec2 v_uv;
            void main() {
              v_uv = a_uv;
              gl_Position = vec4(a_pos.x * 2.0 - 1.0, 1.0 - a_pos.y * 2.0, 0.0, 1.0);
            }`;
            const fs = `#version 300 es
            precision highp float;
            precision highp sampler2D;
            in vec2 v_uv;
            uniform sampler2D u_tex;
            out vec4 outColor;
            void main() {
              vec4 c = texture(u_tex, v_uv);
              outColor = vec4(c.a > 1e-6 ? c.rgb / c.a : vec3(0.0), c.a);
            }`;
            const compiled = createCheckedWebGL2Program(gl, vs, fs);
            if (!compiled) return false;
            const { prog, vsh, fsh } = compiled;
            const vao = gl.createVertexArray();
            const buf = gl.createBuffer();
            const tex = gl.createTexture();
            if (!vao || !buf || !tex) {
              if (tex) gl.deleteTexture(tex);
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
              gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
              gl.enableVertexAttribArray(0);
              gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
              gl.enableVertexAttribArray(1);
              gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
              gl.bindTexture(gl.TEXTURE_2D, tex);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              uploadRgba32FTexture(gl, src.rgbaF32!, src.w, src.h, true);
              if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) return false;
              gl.clearColor(0, 0, 0, 0);
              gl.clear(gl.COLOR_BUFFER_BIT);
              gl.disable(gl.BLEND);
              gl.useProgram(prog);
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, tex);
              gl.uniform1i(gl.getUniformLocation(prog, "u_tex"), 0);
              gl.drawArrays(gl.TRIANGLES, 0, verts.length / 4);
              return !gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR;
            } finally {
              if (!gl.isContextLost()) {
                gl.deleteTexture(tex);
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
        const outF32 = gpuF32 ?? rasterizeWarpTrianglesFloat32(src.rgbaF32, src.w, src.h, verts);
        await onCommit(outF32, src.w, src.h, commitMeta);
        onClose();
        return;
      }

      let out: Uint8Array | null = null;
      const off = document.createElement("canvas");
      off.width = src.w;
      off.height = src.h;
      const ctx = initCachedWarpGl(off, { width: src.w, height: src.h, rgba8: src.rgba8 });
      if (ctx) {
        try {
          if (!ctx.gl.isContextLost()) {
            drainGlErrors(ctx.gl);
            drawCachedWarp(ctx, src.w, src.h, mode, corners, mesh, false);
            if (!ctx.gl.isContextLost() && drainGlErrors(ctx.gl) === ctx.gl.NO_ERROR) {
              const pixels = new Uint8Array(src.w * src.h * 4);
              ctx.gl.readPixels(0, 0, src.w, src.h, ctx.gl.RGBA, ctx.gl.UNSIGNED_BYTE, pixels);
              if (!ctx.gl.isContextLost() && drainGlErrors(ctx.gl) === ctx.gl.NO_ERROR) {
                const stride = src.w * 4;
                const rowTmp = new Uint8Array(stride);
                const halfH = Math.floor(src.h / 2);
                for (let y = 0; y < halfH; y++) {
                  const topOff = y * stride;
                  const botOff = (src.h - 1 - y) * stride;
                  rowTmp.set(pixels.subarray(topOff, topOff + stride));
                  pixels.copyWithin(topOff, botOff, botOff + stride);
                  pixels.set(rowTmp, botOff);
                }
                out = pixels;
              }
            }
          }
        } catch {
          out = null;
        } finally {
          disposeCachedWarp(ctx, true);
        }
      }
      if (!out) {
        // Pure-TS CPU fallback so an 8-bit Mesh/Perspective Warp commit NEVER silently fails on GPU OOM/context loss!
        const f32 = rasterizeWarpTrianglesFloat32(rgba8ToFloat32(src.rgba8), src.w, src.h, verts);
        out = new Uint8Array(float32ToRgba8(f32).buffer);
      }
      await onCommit(out, src.w, src.h, commitMeta);
      onClose();
    } catch (err) {
      setCommitError(
        `Warp commit failed (GPU/memory limit): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 820, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="warp-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="warp-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {mode === "perspective" ? <CornersOut size={17} weight="duotone" aria-hidden="true" /> : <GridFour size={17} weight="duotone" aria-hidden="true" />}
          Perspective &amp; Bézier Mesh Warp — {layer.name}
          {targetComponent === "mask" && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 650,
                padding: "2px 7px",
                borderRadius: 999,
                background: "rgba(245, 158, 11, 0.16)",
                border: "1px solid rgba(245, 158, 11, 0.45)",
                color: "#fbbf24",
              }}
            >
              Editing Mask
            </span>
          )}
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Warp dialog" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div className="segmented-mini">
            <button type="button" className={mode === "perspective" ? "is-active" : ""} onClick={() => setMode("perspective")}>
              Perspective 4-Corner Pin
            </button>
            <button type="button" className={mode === "mesh" ? "is-active" : ""} onClick={() => setMode("mesh")}>
              4×4 Bézier Mesh Warp
            </button>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => applyPreset("arch")}>Arch</button>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => applyPreset("wave")}>Wave</button>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => applyPreset("bulge")}>Bulge</button>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => applyPreset("reset")}>Reset</button>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: "100%",
            minHeight: 440,
            padding: 18,
            borderRadius: 12,
            border: "1px solid var(--border-subtle)",
            background: "#0B0D12",
            userSelect: "none",
          }}
        >
          <div
            ref={stageBoxRef}
            style={{
              position: "relative",
              width: previewSize.w,
              height: previewSize.h,
              maxWidth: "100%",
              touchAction: "none",
            }}
            onPointerMove={(e) => {
              if (dragIdx === null || !stageBoxRef.current) return;
              const rect = stageBoxRef.current.getBoundingClientRect();
              const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
              if (mode === "perspective") {
                setCorners((prev) => prev.map((p, i) => (i === dragIdx ? [nx, ny] : p)));
              } else {
                setMesh((prev) => prev.map((p, i) => (i === dragIdx ? [nx, ny] : p)));
              }
            }}
            onPointerUp={(e) => {
              setDragIdx(null);
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={(e) => {
              setDragIdx(null);
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
          >
            <canvas
              key={documentRevision}
              ref={canvasRef}
              width={previewSize.w}
              height={previewSize.h}
              style={{ width: "100%", height: "100%", display: "block" }}
            />
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
            >
              {mode === "perspective" ? (
                <polygon
                  points={corners.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")}
                  fill="none"
                  stroke="#38BDF8"
                  strokeWidth="0.4"
                  strokeDasharray="1.2 0.8"
                />
              ) : (
                <>
                  {[0, 1, 2, 3].map((r) => (
                    <polyline
                      key={`r-${r}`}
                      fill="none"
                      stroke="rgba(56,189,248,0.65)"
                      strokeWidth="0.3"
                      points={[0, 1, 2, 3].map((c) => `${mesh[r * 4 + c][0] * 100},${mesh[r * 4 + c][1] * 100}`).join(" ")}
                    />
                  ))}
                  {[0, 1, 2, 3].map((c) => (
                    <polyline
                      key={`c-${c}`}
                      fill="none"
                      stroke="rgba(56,189,248,0.65)"
                      strokeWidth="0.3"
                      points={[0, 1, 2, 3].map((r) => `${mesh[r * 4 + c][0] * 100},${mesh[r * 4 + c][1] * 100}`).join(" ")}
                    />
                  ))}
                </>
              )}
            </svg>
            {activePts.map(([px, py], i) => (
              <button
                key={i}
                type="button"
                aria-label={`Warp handle ${i + 1}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDragIdx(i);
                  try {
                    stageBoxRef.current?.setPointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                }}
                style={{
                  position: "absolute",
                  left: `${px * 100}%`,
                  top: `${py * 100}%`,
                  transform: "translate(-50%, -50%)",
                  width: 14,
                  height: 14,
                  borderRadius: 999,
                  background: dragIdx === i ? "#38BDF8" : "#FFFFFF",
                  border: "2px solid #0F172A",
                  boxShadow: "0 2px 6px rgba(0,0,0,0.5)",
                  cursor: dragIdx === i ? "grabbing" : "grab",
                  padding: 0,
                }}
              />
            ))}
          </div>
        </div>
      </div>

      {commitError && (
        <div className="status-banner is-error" role="alert" style={{ margin: "0 16px 8px" }}>
          {commitError}
        </div>
      )}
      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleCommit()}>
          {busy ? "Warping…" : targetComponent === "mask" ? "Commit Warp to Mask" : "Commit Warp to Layer"}
        </button>
      </div>
    </dialog>
  );
};
