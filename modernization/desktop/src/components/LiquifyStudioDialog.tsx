import React, { useEffect, useRef, useState } from "react";
import {
  ArrowCounterClockwise,
  ArrowsIn,
  ArrowsOut,
  Fingerprint,
  Snowflake,
  Spiral,
  Sun,
  X,
} from "@phosphor-icons/react";
import { LayerNode } from "../protocol";
import {
  StudioCommitMeta,
  StudioSourceBuffer,
  createCheckedWebGL2Program,
  drainGlErrors,
  float32ToRgba8,
  loadStudioSourceBuffer,
  premultiplyRgba8,
  renderWebGL2ToFloat32,
  rgba8ToFloat32,
  uploadRgba32FTexture,
  warpLiquifyFloat32,
} from "../utils/studioPixelPipeline";

type LiquifyTool = "push" | "bloat" | "pucker" | "twirl-cw" | "twirl-ccw" | "reconstruct" | "freeze" | "thaw";

interface LiquifyStudioDialogProps {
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
uniform sampler2D u_disp; // RG = (dx, dy) normalized displacement, B = freeze mask [0..1]
uniform int u_showMask;
uniform int u_showMesh;
uniform int u_premultiplied;
out vec4 outColor;
void main() {
  vec4 d = texture(u_disp, v_uv);
  vec2 uv = clamp(v_uv + d.rg, 0.0, 1.0);
  vec4 c = texture(u_img, uv);
  if (u_premultiplied == 1) {
    c = vec4(c.a > 1e-6 ? c.rgb / c.a : vec3(0.0), c.a);
  }
  if (u_showMesh == 1) {
    vec2 g = abs(fract(uv * 24.0) - 0.5);
    float line = step(0.46, max(g.x, g.y));
    c.rgb = mix(c.rgb, vec3(0.35, 0.78, 1.0), line * 0.35);
  }
  if (u_showMask == 1 && d.b > 0.02) {
    c.rgb = mix(c.rgb, vec3(0.95, 0.22, 0.32), d.b * 0.52);
  }
  outColor = c;
}`;

const GRID_W = 192;
const GRID_H = 192;

export const LiquifyStudioDialog: React.FC<LiquifyStudioDialogProps> = ({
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
  const srcBufRef = useRef<StudioSourceBuffer | null>(null);
  const glRef = useRef<{
    gl: WebGL2RenderingContext;
    prog: WebGLProgram;
    vsh: WebGLShader;
    fsh: WebGLShader;
    buf: WebGLBuffer;
    imgTex: WebGLTexture;
    dispTex: WebGLTexture;
    vao: WebGLVertexArrayObject;
  } | null>(null);
  // Float32 RGBA displacement field: [dx, dy, freeze, 1]
  const fieldRef = useRef<Float32Array>(new Float32Array(GRID_W * GRID_H * 4));
  const undoStackRef = useRef<Float32Array[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const strokeActiveRef = useRef(false);
  const reloadPendingRef = useRef(false);
  const [reloadAfterStroke, setReloadAfterStroke] = useState(0);
  const dragRef = useRef<{ pointerId: number; lastU: number; lastV: number }>({
    pointerId: -1,
    lastU: 0,
    lastV: 0,
  });

  const [tool, setTool] = useState<LiquifyTool>("push");
  const [brushRadius, setBrushRadius] = useState(0.11); // normalized 0.02..0.35
  const [strength, setStrength] = useState(0.55);
  const [showMesh, setShowMesh] = useState(false);
  const [showFreeze, setShowFreeze] = useState(true);
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [cursorUv, setCursorUv] = useState<{ u: number; v: number } | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      fieldRef.current.fill(0);
      undoStackRef.current = [];
      setUndoDepth(0);
      setCommitError(null);
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  const pushUndoSnapshot = () => {
    const stack = undoStackRef.current;
    stack.push(fieldRef.current.slice());
    if (stack.length > 20) stack.shift();
    setUndoDepth(stack.length);
  };

  const handleUndoStroke = () => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    fieldRef.current.set(prev);
    setUndoDepth(undoStackRef.current.length);
    drawFrame();
  };

  const drawFrame = () => {
    const ctx = glRef.current;
    const cv = canvasRef.current;
    if (!ctx || !cv) return;
    const { gl, prog, imgTex, dispTex, vao } = ctx;
    gl.viewport(0, 0, cv.width, cv.height);
    gl.clearColor(0.08, 0.09, 0.12, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.bindVertexArray(vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.uniform1i(gl.getUniformLocation(prog, "u_img"), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, dispTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRID_W, GRID_H, gl.RGBA, gl.FLOAT, fieldRef.current);
    gl.uniform1i(gl.getUniformLocation(prog, "u_disp"), 1);

    gl.uniform1i(gl.getUniformLocation(prog, "u_showMask"), showFreeze ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "u_showMesh"), showMesh ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "u_premultiplied"), 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  };

  const drawFrameRef = useRef(drawFrame);
  React.useLayoutEffect(() => { drawFrameRef.current = drawFrame; });

  useEffect(() => {
    drawFrame();
  }, [showMesh, showFreeze]);

  useEffect(() => () => {
    strokeActiveRef.current = false;
    reloadPendingRef.current = false;
    srcBufRef.current = null;
    if (glRef.current) {
      const { gl, prog, vsh, fsh, buf, imgTex, dispTex, vao } = glRef.current;
      gl.deleteTexture(imgTex);
      gl.deleteTexture(dispTex);
      gl.deleteBuffer(buf);
      gl.deleteVertexArray(vao);
      gl.deleteShader(vsh);
      gl.deleteShader(fsh);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    glRef.current = null;
  }, [open, workerSession, documentId, incarnation, layer?.id, targetComponent]);

  useEffect(() => {
    if (!open || !documentId || !layer) return;
    const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    if (strokeActiveRef.current) {
      reloadPendingRef.current = true;
      return;
    }
    let alive = true;
    srcBufRef.current = null;
    void loadStudioSourceBuffer(documentId, incarnation, workerSession, layer.id, 740, targetComponent).then((buf) => {
      if (!alive) return;
      srcBufRef.current = buf;
      setDims({ w: buf.w, h: buf.h });
      const cv = canvasRef.current;
      if (!cv) return;
      const maxW = 740;
      const maxH = 480;
      const s = Math.min(maxW / Math.max(1, buf.w), maxH / Math.max(1, buf.h), 1);
      const width = Math.max(120, Math.round(buf.w * s));
      const height = Math.max(120, Math.round(buf.h * s));
      if (cv.width !== width) cv.width = width;
      if (cv.height !== height) cv.height = height;
      const uploadSource = (gl: WebGL2RenderingContext, imgTex: WebGLTexture) => {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, imgTex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, buf.previewCanvas);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      };
      if (glRef.current) {
        uploadSource(glRef.current.gl, glRef.current.imgTex);
        drawFrameRef.current();
        return;
      }
      const gl = cv.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true });
      if (!gl) return;
      gl.getExtension("EXT_color_buffer_float");
      gl.getExtension("OES_texture_float_linear");

      const mkShader = (type: number, src: string) => {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        return sh;
      };
      const vsh = mkShader(gl.VERTEX_SHADER, VERT_SRC);
      const fsh = mkShader(gl.FRAGMENT_SHADER, FRAG_SRC);
      const prog = gl.createProgram()!;
      gl.attachShader(prog, vsh);
      gl.attachShader(prog, fsh);
      gl.linkProgram(prog);

      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const vbuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      const imgTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      uploadSource(gl, imgTex);

      const dispTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, dispTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GRID_W, GRID_H, 0, gl.RGBA, gl.FLOAT, fieldRef.current);

      glRef.current = { gl, prog, vsh, fsh, buf: vbuf, imgTex, dispTex, vao };
      drawFrameRef.current();
    }).catch(() => {});
    return () => { alive = false; };
  }, [open, workerSession, documentId, documentRevision, incarnation, layer?.id, targetComponent, reloadAfterStroke]);

  const endStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!strokeActiveRef.current || e.pointerId !== dragRef.current.pointerId) return;
    strokeActiveRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (reloadPendingRef.current) {
      reloadPendingRef.current = false;
      setReloadAfterStroke((n) => n + 1);
    }
  };

  const applyBrushAt = (u: number, v: number, du: number, dv: number) => {
    const f = fieldRef.current;
    // Aspect-ratio corrected circular brush in pixel space (radius fraction of width)
    const aspect = dims.w > 0 && dims.h > 0 ? dims.w / dims.h : 1;
    const rU = brushRadius;
    const rV = brushRadius * aspect;
    const x0 = Math.max(0, Math.floor((u - rU) * GRID_W));
    const x1 = Math.min(GRID_W - 1, Math.ceil((u + rU) * GRID_W));
    const y0 = Math.max(0, Math.floor((v - rV) * GRID_H));
    const y1 = Math.min(GRID_H - 1, Math.ceil((v + rV) * GRID_H));
    const pwr = strength;

    for (let gy = y0; gy <= y1; gy++) {
      const py = (gy + 0.5) / GRID_H;
      const ry = py - v;
      const ny = ry / Math.max(1e-5, rV);
      for (let gx = x0; gx <= x1; gx++) {
        const px = (gx + 0.5) / GRID_W;
        const rx = px - u;
        const nx = rx / Math.max(1e-5, rU);
        const dNorm2 = nx * nx + ny * ny;
        if (dNorm2 >= 1) continue;
        const t = 1 - Math.sqrt(dNorm2);
        const falloff = t * t * (3 - 2 * t);
        const idx = (gy * GRID_W + gx) * 4;

        if (tool === "freeze") {
          f[idx + 2] = Math.min(1, f[idx + 2] + falloff * pwr * 0.45);
          continue;
        }
        if (tool === "thaw") {
          f[idx + 2] = Math.max(0, f[idx + 2] - falloff * pwr * 0.55);
          continue;
        }
        const thawW = 1 - f[idx + 2];
        if (thawW <= 0.01) continue;
        const w = falloff * pwr * thawW;

        if (tool === "push") {
          // Inverse mapping: pulling pixels in direction (du, dv) samples from (-du, -dv)
          f[idx] = Math.max(-0.45, Math.min(0.45, f[idx] - du * w * 0.9));
          f[idx + 1] = Math.max(-0.45, Math.min(0.45, f[idx + 1] - dv * w * 0.9));
        } else if (tool === "bloat") {
          f[idx] = Math.max(-0.45, Math.min(0.45, f[idx] - rx * w * 0.14));
          f[idx + 1] = Math.max(-0.45, Math.min(0.45, f[idx + 1] - ry * w * 0.14));
        } else if (tool === "pucker") {
          f[idx] = Math.max(-0.45, Math.min(0.45, f[idx] + rx * w * 0.14));
          f[idx + 1] = Math.max(-0.45, Math.min(0.45, f[idx + 1] + ry * w * 0.14));
        } else if (tool === "twirl-cw" || tool === "twirl-ccw") {
          const ang = (tool === "twirl-cw" ? -1 : 1) * w * 0.16;
          const ca = Math.cos(ang) - 1;
          const sa = Math.sin(ang);
          f[idx] = Math.max(-0.45, Math.min(0.45, f[idx] + (rx * ca - ry * sa)));
          f[idx + 1] = Math.max(-0.45, Math.min(0.45, f[idx + 1] + (rx * sa + ry * ca)));
        } else if (tool === "reconstruct") {
          f[idx] *= 1 - w * 0.35;
          f[idx + 1] *= 1 - w * 0.35;
        }
      }
    }
    drawFrame();
  };

  const handleCommit = async () => {
    const src = srcBufRef.current;
    if (strokeActiveRef.current || reloadPendingRef.current || !src || dims.w < 1 || dims.h < 1) return;
    setCommitError(null);
    const commitMeta: StudioCommitMeta = {
      expectedSession: src.session,
      baseRevision: src.revision,
      component: src.component ?? targetComponent,
    };
    try {
      if (src.rgbaF32) {
        // Full 32-bit float GPU render target (with exact pure-TS Float32 fallback!) — premultiplied filtering, zero 8-bit quantization!
        let gpuF32: Float32Array | null = null;
        try {
          gpuF32 = renderWebGL2ToFloat32(src.w, src.h, (gl) => {
            const hasLin = Boolean(gl.getExtension("OES_texture_float_linear"));
            if (!hasLin) return false;
            const compiled = createCheckedWebGL2Program(gl, VERT_SRC, FRAG_SRC);
            if (!compiled) return false;
            const { prog, vsh, fsh } = compiled;
            const vao = gl.createVertexArray();
            const vbuf = gl.createBuffer();
            const imgTex = gl.createTexture();
            const dispTex = gl.createTexture();
            if (!vao || !vbuf || !imgTex || !dispTex) {
              if (imgTex) gl.deleteTexture(imgTex);
              if (dispTex) gl.deleteTexture(dispTex);
              if (vbuf) gl.deleteBuffer(vbuf);
              if (vao) gl.deleteVertexArray(vao);
              gl.deleteShader(vsh);
              gl.deleteShader(fsh);
              gl.deleteProgram(prog);
              return false;
            }
            try {
              gl.bindVertexArray(vao);
              gl.bindBuffer(gl.ARRAY_BUFFER, vbuf);
              gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
              gl.enableVertexAttribArray(0);
              gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

              gl.bindTexture(gl.TEXTURE_2D, imgTex);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              uploadRgba32FTexture(gl, src.rgbaF32!, src.w, src.h, true);
              if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) return false;

              gl.bindTexture(gl.TEXTURE_2D, dispTex);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GRID_W, GRID_H, 0, gl.RGBA, gl.FLOAT, fieldRef.current);
              if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) return false;

              gl.useProgram(prog);
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, imgTex);
              gl.uniform1i(gl.getUniformLocation(prog, "u_img"), 0);
              gl.activeTexture(gl.TEXTURE1);
              gl.bindTexture(gl.TEXTURE_2D, dispTex);
              gl.uniform1i(gl.getUniformLocation(prog, "u_disp"), 1);
              gl.uniform1i(gl.getUniformLocation(prog, "u_showMask"), 0);
              gl.uniform1i(gl.getUniformLocation(prog, "u_showMesh"), 0);
              gl.uniform1i(gl.getUniformLocation(prog, "u_premultiplied"), 1);
              gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
              return !gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR;
            } finally {
              if (!gl.isContextLost()) {
                gl.deleteTexture(imgTex);
                gl.deleteTexture(dispTex);
                gl.deleteBuffer(vbuf);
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
        const outF32 =
          gpuF32 ?? warpLiquifyFloat32(src.rgbaF32, src.w, src.h, fieldRef.current, GRID_W, GRID_H);
        await onCommit(outF32, src.w, src.h, commitMeta);
        onClose();
        return;
      }

      // Render full-resolution baked RGBA8 offscreen via WebGL2, falling back to CPU warp on any GL error!
      let out: Uint8Array | null = null;
      const off = document.createElement("canvas");
      off.width = src.w;
      off.height = src.h;
      const gl = off.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true });
      if (gl && !gl.isContextLost()) {
        const hasFloatLinear = Boolean(gl.getExtension("OES_texture_float_linear"));
        const compiled = createCheckedWebGL2Program(gl, VERT_SRC, FRAG_SRC);
        if (!compiled) {
          gl.getExtension("WEBGL_lose_context")?.loseContext();
        } else {
          const { prog, vsh, fsh } = compiled;
          drainGlErrors(gl);
          const vao = gl.createVertexArray();
          const buf = gl.createBuffer();
          let imgTex: WebGLTexture | null = null;
          let dispTex: WebGLTexture | null = null;
          const cleanupGl = () => {
            if (!gl.isContextLost()) {
              if (imgTex) gl.deleteTexture(imgTex);
              if (dispTex) gl.deleteTexture(dispTex);
              if (buf) gl.deleteBuffer(buf);
              if (vao) gl.deleteVertexArray(vao);
              gl.deleteShader(vsh);
              gl.deleteShader(fsh);
              gl.deleteProgram(prog);
            }
            gl.getExtension("WEBGL_lose_context")?.loseContext();
          };
          try {
            let ready = Boolean(vao && buf);
            if (ready) {
              gl.bindVertexArray(vao);
              gl.bindBuffer(gl.ARRAY_BUFFER, buf);
              gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
              gl.enableVertexAttribArray(0);
              gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
              if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) ready = false;
            }
            if (ready) {
              imgTex = gl.createTexture();
              if (!imgTex) {
                ready = false;
              } else {
                gl.bindTexture(gl.TEXTURE_2D, imgTex);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                const premul8 = premultiplyRgba8(src.rgba8);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, src.w, src.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, premul8);
                if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) ready = false;
              }
            }
            if (ready) {
              dispTex = gl.createTexture();
              if (!dispTex) {
                ready = false;
              } else {
                gl.bindTexture(gl.TEXTURE_2D, dispTex);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                const dispFilter = hasFloatLinear ? gl.LINEAR : gl.NEAREST;
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, dispFilter);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, dispFilter);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GRID_W, GRID_H, 0, gl.RGBA, gl.FLOAT, fieldRef.current);
                if (gl.isContextLost() || drainGlErrors(gl) !== gl.NO_ERROR) ready = false;
              }
            }
            if (ready) {
              gl.viewport(0, 0, src.w, src.h);
              gl.useProgram(prog);
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, imgTex);
              gl.uniform1i(gl.getUniformLocation(prog, "u_img"), 0);
              gl.activeTexture(gl.TEXTURE1);
              gl.bindTexture(gl.TEXTURE_2D, dispTex);
              gl.uniform1i(gl.getUniformLocation(prog, "u_disp"), 1);
              gl.uniform1i(gl.getUniformLocation(prog, "u_showMask"), 0);
              gl.uniform1i(gl.getUniformLocation(prog, "u_showMesh"), 0);
              gl.uniform1i(gl.getUniformLocation(prog, "u_premultiplied"), 1);
              gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

              if (!gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR) {
                const pixels = new Uint8Array(src.w * src.h * 4);
                gl.readPixels(0, 0, src.w, src.h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                if (!gl.isContextLost() && drainGlErrors(gl) === gl.NO_ERROR) {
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
            cleanupGl();
          }
        }
      }
      if (!out) {
        // Pure-TS CPU fallback so an 8-bit Liquify commit NEVER silently fails on GPU OOM/context loss!
        const f32 = warpLiquifyFloat32(
          rgba8ToFloat32(src.rgba8),
          src.w,
          src.h,
          fieldRef.current,
          GRID_W,
          GRID_H
        );
        out = new Uint8Array(float32ToRgba8(f32).buffer);
      }
      await onCommit(out, src.w, src.h, commitMeta);
      onClose();
    } catch (err) {
      setCommitError(
        `Liquify commit failed (GPU/memory limit): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  if (!open || !layer) return null;

  const toUv = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      u: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      v: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const TOOLS: Array<{ id: LiquifyTool; label: string; icon: React.ReactNode }> = [
    { id: "push", label: "Push", icon: <Fingerprint size={14} aria-hidden="true" /> },
    { id: "bloat", label: "Bloat", icon: <ArrowsOut size={14} aria-hidden="true" /> },
    { id: "pucker", label: "Pucker", icon: <ArrowsIn size={14} aria-hidden="true" /> },
    { id: "twirl-cw", label: "Twirl CW", icon: <Spiral size={14} aria-hidden="true" /> },
    { id: "twirl-ccw", label: "Twirl CCW", icon: <Spiral size={14} style={{ transform: "scaleX(-1)" }} aria-hidden="true" /> },
    { id: "reconstruct", label: "Restore", icon: <ArrowCounterClockwise size={14} aria-hidden="true" /> },
    { id: "freeze", label: "Freeze", icon: <Snowflake size={14} aria-hidden="true" /> },
    { id: "thaw", label: "Thaw", icon: <Sun size={14} aria-hidden="true" /> },
  ];

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 960, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="liquify-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          handleUndoStroke();
        }
      }}
    >
      <div className="dialog-header">
        <h2 id="liquify-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Spiral size={17} weight="duotone" aria-hidden="true" />
          WebGL2 Liquify Persona (⇧⌘X) — {layer.name}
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
        <button type="button" className="icon-btn" aria-label="Close Liquify workspace" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 210px", gap: 16 }}>
        <div
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#0B0D12",
            borderRadius: 12,
            border: "1px solid var(--border-subtle)",
            minHeight: 440,
            overflow: "hidden",
          }}
        >
          <canvas
            key={JSON.stringify([workerSession, documentId, incarnation, layer.id, targetComponent])}
            ref={canvasRef}
            style={{ maxWidth: "100%", maxHeight: 480, cursor: "crosshair", touchAction: "none" }}
            onPointerDown={(e) => {
              if (!srcBufRef.current || strokeActiveRef.current) return;
              pushUndoSnapshot();
              const uv = toUv(e);
              strokeActiveRef.current = true;
              dragRef.current = { pointerId: e.pointerId, lastU: uv.u, lastV: uv.v };
              e.currentTarget.setPointerCapture(e.pointerId);
              setCursorUv(uv);
              if (tool !== "push") applyBrushAt(uv.u, uv.v, 0, 0);
            }}
            onPointerMove={(e) => {
              const uv = toUv(e);
              setCursorUv(uv);
              if (!strokeActiveRef.current || e.pointerId !== dragRef.current.pointerId) return;
              const du = uv.u - dragRef.current.lastU;
              const dv = uv.v - dragRef.current.lastV;
              dragRef.current.lastU = uv.u;
              dragRef.current.lastV = uv.v;
              applyBrushAt(uv.u, uv.v, du, dv);
            }}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            onLostPointerCapture={endStroke}
            onPointerLeave={() => {
              if (!strokeActiveRef.current) setCursorUv(null);
            }}
          />
          {cursorUv && canvasRef.current && (
            <div
              style={{
                position: "absolute",
                pointerEvents: "none",
                border: `1.5px solid ${tool === "freeze" ? "#F43F5E" : "#38BDF8"}`,
                borderRadius: "999px",
                width: brushRadius * 2 * canvasRef.current.getBoundingClientRect().width,
                height: brushRadius * 2 * canvasRef.current.getBoundingClientRect().width,
                left: `calc(50% + ${(cursorUv.u - 0.5) * canvasRef.current.getBoundingClientRect().width}px)`,
                top: `calc(50% + ${(cursorUv.v - 0.5) * canvasRef.current.getBoundingClientRect().height}px)`,
                transform: "translate(-50%, -50%)",
              }}
            />
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`btn btn-xs ${tool === t.id ? "btn-primary" : "btn-secondary"}`}
                onClick={() => setTool(t.id)}
              >
                {t.icon} {t.label}
              </button>
            ))}
          </div>
          <div className="slider-field">
            <label>
              <span>Brush Size</span>
              <span className="tabular">
                {Math.round(brushRadius * 2 * Math.max(dims.w || 500, 1))} px
              </span>
            </label>
            <input type="range" min={0.02} max={0.34} step={0.005} value={brushRadius} onChange={(e) => setBrushRadius(Number(e.target.value))} />
          </div>
          <div className="slider-field">
            <label><span>Strength</span><span className="tabular">{Math.round(strength * 100)}%</span></label>
            <input type="range" min={0.05} max={1} step={0.05} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
            <input type="checkbox" checked={showMesh} onChange={(e) => setShowMesh(e.target.checked)} />
            Show Displacement Mesh
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
            <input type="checkbox" checked={showFreeze} onChange={(e) => setShowFreeze(e.target.checked)} />
            Show Freeze Mask
          </label>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              style={{ flex: 1 }}
              disabled={undoDepth === 0}
              title="Undo last Liquify stroke (⌘Z)"
              onClick={handleUndoStroke}
            >
              Undo ({undoDepth})
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              style={{ flex: 1 }}
              onClick={() => {
                pushUndoSnapshot();
                fieldRef.current.fill(0);
                drawFrame();
              }}
            >
              Reset
            </button>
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
          {busy ? "Baking Full-Res…" : targetComponent === "mask" ? "Commit Liquify to Mask" : "Commit Liquify to Layer"}
        </button>
      </div>
    </dialog>
  );
};
