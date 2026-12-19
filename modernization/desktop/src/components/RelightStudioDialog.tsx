import React, { useEffect, useRef, useState } from "react";
import { useStudioEditTarget } from "./StudioEditTarget";
import { LightbulbFilament, Sparkle, Sun, X } from "@phosphor-icons/react";
import { LayerNode } from "../protocol";
import {
  StudioCommitMeta,
  downsampleRgbaFloat32,
  float32ToRgba8,
  rgba8ToFloat32,
  processRelightFloat32,
} from "../utils/studioPixelPipeline";

interface LightSource {
  id: string;
  label: string;
  enabled: boolean;
  x: number; // 0..1
  y: number; // 0..1
  z: number; // 0.1..1.5
  color: string;
  intensity: number; // 0..2.5
  radius: number; // 0.25..1.8
}

const LIGHTING_PRESETS: Array<{
  name: string;
  ambient: number;
  specular: number;
  shininess: number;
  relief: number;
  lights: LightSource[];
}> = [
  {
    name: "Golden Hour Rim",
    ambient: 0.42,
    specular: 0.45,
    shininess: 26,
    relief: 2.2,
    lights: [
      { id: "key", label: "Key Sun", enabled: true, x: 0.18, y: 0.24, z: 0.55, color: "#ffb347", intensity: 1.45, radius: 1.15 },
      { id: "rim", label: "Cool Rim", enabled: true, x: 0.86, y: 0.28, z: 0.35, color: "#38bdf8", intensity: 0.95, radius: 0.95 },
      { id: "fill", label: "Bounce", enabled: true, x: 0.52, y: 0.88, z: 0.65, color: "#fde68a", intensity: 0.35, radius: 1.2 },
    ],
  },
  {
    name: "Cyberpunk Dual Neon",
    ambient: 0.28,
    specular: 0.65,
    shininess: 34,
    relief: 2.6,
    lights: [
      { id: "key", label: "Magenta Neon", enabled: true, x: 0.16, y: 0.35, z: 0.42, color: "#ec4899", intensity: 1.65, radius: 1.05 },
      { id: "rim", label: "Electric Cyan", enabled: true, x: 0.85, y: 0.32, z: 0.42, color: "#06b6d4", intensity: 1.55, radius: 1.05 },
      { id: "fill", label: "Violet Rim", enabled: false, x: 0.5, y: 0.12, z: 0.45, color: "#8b5cf6", intensity: 0.6, radius: 0.9 },
    ],
  },
  {
    name: "Rembrandt Studio",
    ambient: 0.32,
    specular: 0.3,
    shininess: 18,
    relief: 2.0,
    lights: [
      { id: "key", label: "45° Softbox", enabled: true, x: 0.25, y: 0.22, z: 0.68, color: "#fff1d6", intensity: 1.55, radius: 0.95 },
      { id: "rim", label: "Hair Kicker", enabled: true, x: 0.82, y: 0.18, z: 0.38, color: "#93c5fd", intensity: 0.72, radius: 0.75 },
      { id: "fill", label: "Subtle Fill", enabled: true, x: 0.78, y: 0.76, z: 0.85, color: "#cbd5e1", intensity: 0.25, radius: 1.25 },
    ],
  },
  {
    name: "Moonlit Silver",
    ambient: 0.26,
    specular: 0.55,
    shininess: 38,
    relief: 2.5,
    lights: [
      { id: "key", label: "Moon Key", enabled: true, x: 0.72, y: 0.16, z: 0.58, color: "#bae6fd", intensity: 1.4, radius: 1.15 },
      { id: "rim", label: "Warm Lamp", enabled: true, x: 0.24, y: 0.72, z: 0.4, color: "#fb923c", intensity: 0.85, radius: 0.8 },
      { id: "fill", label: "Deep Sky", enabled: true, x: 0.45, y: 0.15, z: 0.9, color: "#3b82f6", intensity: 0.32, radius: 1.4 },
    ],
  },
];

function hexToFloatRgb(hex: string): [number, number, number] {
  const c = hex.replace("#", "");
  const n = parseInt(c.length === 3 ? c.split("").map((x) => x + x).join("") : c, 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Compute Sobel surface normal map + subtle height estimate from RGBA pixels
function buildNormalMapRgba(src: Uint8ClampedArray | Float32Array, w: number, h: number, relief: number): Uint8ClampedArray {
  const lum = new Float32Array(w * h);
  const scale = src instanceof Float32Array ? 1 : 255;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    lum[i] = (0.299 * src[o] + 0.587 * src[o + 1] + 0.114 * src[o + 2]) / scale;
  }
  const out = new Uint8ClampedArray(w * h * 4);
  const sample = (x: number, y: number) => {
    const cx = Math.max(0, Math.min(w - 1, x));
    const cy = Math.max(0, Math.min(h - 1, y));
    return lum[cy * w + cx];
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Multi-tap broad + fine gradient so large forms & micro-textures catch light cleanly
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
      out[o] = Math.max(0, Math.min(255, Math.round((nx * inv * 0.5 + 0.5) * 255)));
      out[o + 1] = Math.max(0, Math.min(255, Math.round((ny * inv * 0.5 + 0.5) * 255)));
      out[o + 2] = Math.max(0, Math.min(255, Math.round((nz * inv * 0.5 + 0.5) * 255)));
      out[o + 3] = Math.round(lum[y * w + x] * 255);
    }
  }
  return out;
}

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x, 1.0 - a_pos.y);
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_albedo;
uniform sampler2D u_normal;
uniform float u_ambient;
uniform float u_specular;
uniform float u_shininess;
uniform int u_showNormals;
uniform vec3 u_lightPos[3];
uniform vec3 u_lightCol[3];
uniform float u_lightInt[3];
uniform float u_lightRad[3];
out vec4 outColor;

void main() {
  vec4 base = texture(u_albedo, v_uv);
  vec4 nm = texture(u_normal, v_uv);
  if (u_showNormals == 1) {
    outColor = vec4(nm.rgb, base.a);
    return;
  }
  vec3 N = normalize(nm.rgb * 2.0 - 1.0);
  vec3 P = vec3(v_uv.x, v_uv.y, nm.a * 0.18);
  vec3 V = vec3(0.0, 0.0, 1.0);

  vec3 lit = base.rgb * u_ambient;
  for (int i = 0; i < 3; i++) {
    if (u_lightInt[i] <= 0.001) continue;
    vec3 Lvec = u_lightPos[i] - P;
    float dist = length(Lvec);
    vec3 L = Lvec / max(dist, 0.0001);
    float atten = 1.0 / (1.0 + (dist * dist) / max(0.04, u_lightRad[i] * u_lightRad[i]));
    float diff = max(dot(N, L), 0.0);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), u_shininess) * u_specular;
    float rim = pow(1.0 - max(dot(N, V), 0.0), 2.5) * diff * 0.35;
    lit += (base.rgb * (diff + rim) + vec3(spec)) * u_lightCol[i] * (u_lightInt[i] * atten);
  }
  // Filmic soft shoulder to prevent harsh RGB clipping
  lit = lit / (1.0 + max(vec3(0.0), lit - vec3(0.88)) * 0.55);
  outColor = vec4(clamp(lit, 0.0, 1.0), base.a);
}
`;

function renderRelightWebGL(
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  albedoRgba: Uint8ClampedArray,
  normalRgba: Uint8ClampedArray,
  opts: { ambient: number; specular: number; shininess: number; showNormals: boolean; lights: LightSource[] }
): Uint8Array | null {
  canvas.width = w;
  canvas.height = h;
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, premultipliedAlpha: false });
  if (!gl) return null;

  const compile = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s;
    gl.deleteShader(s);
    return null;
  };
  const prog = gl.createProgram();
  const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!prog || !vs || !fs) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(prog);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(prog);
    return null;
  }
  gl.useProgram(prog);

  const vbo = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const makeTex = (unit: number, data: Uint8ClampedArray) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return t;
  };
  const t0 = makeTex(0, albedoRgba);
  const t1 = makeTex(1, normalRgba);

  gl.uniform1i(gl.getUniformLocation(prog, "u_albedo"), 0);
  gl.uniform1i(gl.getUniformLocation(prog, "u_normal"), 1);
  gl.uniform1f(gl.getUniformLocation(prog, "u_ambient"), opts.ambient);
  gl.uniform1f(gl.getUniformLocation(prog, "u_specular"), opts.specular);
  gl.uniform1f(gl.getUniformLocation(prog, "u_shininess"), opts.shininess);
  gl.uniform1i(gl.getUniformLocation(prog, "u_showNormals"), opts.showNormals ? 1 : 0);

  const posArr = new Float32Array(9);
  const colArr = new Float32Array(9);
  const intArr = new Float32Array(3);
  const radArr = new Float32Array(3);
  for (let i = 0; i < 3; i++) {
    const l = opts.lights[i];
    if (!l || !l.enabled) {
      intArr[i] = 0;
      radArr[i] = 1;
      continue;
    }
    posArr[i * 3] = l.x;
    posArr[i * 3 + 1] = l.y;
    posArr[i * 3 + 2] = l.z;
    const [r, g, b] = hexToFloatRgb(l.color);
    colArr[i * 3] = r;
    colArr[i * 3 + 1] = g;
    colArr[i * 3 + 2] = b;
    intArr[i] = l.intensity;
    radArr[i] = l.radius;
  }
  gl.uniform3fv(gl.getUniformLocation(prog, "u_lightPos"), posArr);
  gl.uniform3fv(gl.getUniformLocation(prog, "u_lightCol"), colArr);
  gl.uniform1fv(gl.getUniformLocation(prog, "u_lightInt"), intArr);
  gl.uniform1fv(gl.getUniformLocation(prog, "u_lightRad"), radArr);

  gl.viewport(0, 0, w, h);
  gl.drawArrays(gl.TRIANGLES, 0, 6);

  const raw = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
  // Flip Y back to top-down RGBA for worker commit
  const flipped = new Uint8Array(w * h * 4);
  const stride = w * 4;
  for (let y = 0; y < h; y++) {
    flipped.set(raw.subarray((h - 1 - y) * stride, (h - y) * stride), y * stride);
  }

  gl.deleteTexture(t0);
  gl.deleteTexture(t1);
  gl.deleteBuffer(vbo);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  gl.deleteProgram(prog);
  return flipped;
}

interface RelightStudioDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  documentRevision?: number;
  incarnation: number | null;
  layer: LayerNode | null;
  targetComponent?: "layer" | "mask";
  busy: boolean;
  onClose: () => void;
  onCommit: (
    rgba: Uint8Array | Float32Array,
    w: number,
    h: number,
    asNewLayerName?: string,
    meta?: StudioCommitMeta
  ) => Promise<void>;
}

export const RelightStudioDialog: React.FC<RelightStudioDialogProps> = ({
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
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const target = useStudioEditTarget(
    open, workerSession, documentId, incarnation, layer?.id, targetComponent, 520, busy, documentRevision
  );
  const { source: src, loading } = target;

  const [lights, setLights] = useState<LightSource[]>(() => LIGHTING_PRESETS[0].lights.map((l) => ({ ...l })));
  const [selectedId, setSelectedId] = useState("key");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [ambient, setAmbient] = useState(LIGHTING_PRESETS[0].ambient);
  const [specular, setSpecular] = useState(LIGHTING_PRESETS[0].specular);
  const [shininess, setShininess] = useState(LIGHTING_PRESETS[0].shininess);
  const [relief, setRelief] = useState(LIGHTING_PRESETS[0].relief);
  const [showNormals, setShowNormals] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!open) {
      if (dlg.open) dlg.close();
      return;
    }
    if (!dlg.open) dlg.showModal();
  }, [open]);

  const [previewError, setPreviewError] = useState("");
  const [cpuOnly, setCpuOnly] = useState(false);
  React.useLayoutEffect(() => {
    setPreviewError("");
    if (!open || !src || !previewCanvasRef.current) return;
    const canvas = previewCanvasRef.current;
    try {
      const { pw, ph, previewRgba } = src;
      const hdr = src.previewRgbaF32 ?? (src.rgbaF32
        ? downsampleRgbaFloat32(src.rgbaF32, src.w, src.h, pw, ph) : null);
      const normals = !hdr || showNormals ? buildNormalMapRgba(hdr ?? previewRgba, pw, ph, relief) : null;
      if (!hdr && normals && !cpuOnly) {
        if (!renderRelightWebGL(canvas, pw, ph, previewRgba, normals, {
          ambient, specular, shininess, showNormals, lights,
        })) {
          // A WebGL canvas cannot acquire a 2D context. Remount a fresh
          // canvas for CPU rendering before the browser paints.
          setCpuOnly(true);
        }
        return;
      }
      canvas.width = pw;
      canvas.height = ph;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No WebGL2 or 2D canvas available.");
      let pixels: Uint8ClampedArray;
      if (showNormals && normals) {
        // The packed texture stores height in alpha. Inspection displays
        // the original coverage, just like the shader's base.a.
        pixels = normals;
        for (let i = 3; i < pixels.length; i += 4) pixels[i] = previewRgba[i];
      } else {
        pixels = float32ToRgba8(processRelightFloat32(hdr ?? rgba8ToFloat32(previewRgba), pw, ph,
          { ambient, specular, shininess, relief, lights }));
      }
      ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), src.pw, src.ph), 0, 0);
    } catch (err) {
      setPreviewError("Could not render the relight preview. " + String(err));
    }
  }, [open, src, lights, ambient, specular, shininess, relief, showNormals, cpuOnly]);

  if (!open) return null;

  const activeLight = lights.find((l) => l.id === selectedId) ?? lights[0];

  const handleDrag = (e: React.PointerEvent<HTMLDivElement>, id: string) => {
    const r = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / Math.max(1, r.width)));
    const ny = Math.max(0.02, Math.min(0.98, (e.clientY - r.top) / Math.max(1, r.height)));
    setLights((prev) => prev.map((l) => (l.id === id ? { ...l, x: nx, y: ny } : l)));
  };

  const handleCommit = (asNewLayer: boolean) => target.commit(async (close) => {
    if (!src || previewError || target.disabled || (asNewLayer ? src.component !== "layer" : src.component !== targetComponent)) return;
    const commitMeta: StudioCommitMeta = {
      expectedSession: src.session,
      baseRevision: src.revision,
      component: src.component,
    };
    if (src.rgbaF32) {
      const relitF32 = processRelightFloat32(src.rgbaF32, src.w, src.h, {
        ambient,
        specular,
        shininess,
        relief,
        lights,
      });
      await onCommit(relitF32, src.w, src.h, asNewLayer ? "3D Relit Layer" : undefined, commitMeta);
      close();
      return;
    }
    const normals = buildNormalMapRgba(src.rgba8, src.w, src.h, relief);
    const offscreen = document.createElement("canvas");
    const relit = cpuOnly ? null : renderRelightWebGL(offscreen, src.w, src.h, src.rgba8, normals, {
      ambient,
      specular,
      shininess,
      showNormals: false,
      lights,
    });
    const pixels = relit ?? new Uint8Array(float32ToRgba8(processRelightFloat32(
      rgba8ToFloat32(src.rgba8), src.w, src.h, { ambient, specular, shininess, relief, lights }
    )));
    await onCommit(pixels, src.w, src.h, asNewLayer ? "3D Relit Layer" : undefined, commitMeta);
    close();
  }, onClose);

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 900, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="relight-studio-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="relight-studio-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Sun size={17} weight="duotone" color="#fbbf24" aria-hidden="true" />
          Real-Time 3D WebGL2 Relighting Rig &amp; Normal Map Studio
          {target.editingMask && (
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
        <button type="button" className="icon-btn" aria-label="Close 3D Relighting Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 310px", gap: 16, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              position: "relative",
              borderRadius: 10,
              overflow: "hidden",
              border: "1px solid var(--border-strong)",
              background: "#07090f",
              userSelect: "none",
              cursor: draggingId ? "grabbing" : "default",
            }}
            onPointerMove={(e) => {
              if (draggingId) handleDrag(e, draggingId);
            }}
            onPointerUp={() => setDraggingId(null)}
            onPointerLeave={() => setDraggingId(null)}
          >
            <canvas
              key={cpuOnly || src?.previewRgbaF32 || src?.rgbaF32 ? "cpu" : "webgl"}
              ref={previewCanvasRef}
              style={{ width: "100%", height: "auto", display: src ? "block" : "none" }}
            />
            {lights.map((light) =>
              light.enabled ? (
                <button
                  key={light.id}
                  type="button"
                  aria-label={`Drag 3D light ${light.label}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedId(light.id);
                    setDraggingId(light.id);
                  }}
                  style={{
                    position: "absolute",
                    left: `${light.x * 100}%`,
                    top: `${light.y * 100}%`,
                    transform: "translate(-50%, -50%)",
                    width: light.id === selectedId ? 28 : 22,
                    height: light.id === selectedId ? 28 : 22,
                    borderRadius: "50%",
                    background: light.color,
                    border: light.id === selectedId ? "3px solid #fff" : "2px solid rgba(255,255,255,0.8)",
                    boxShadow: `0 0 18px ${light.color}, 0 2px 8px rgba(0,0,0,0.8)`,
                    cursor: "grab",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: 0,
                  }}
                >
                  <LightbulbFilament size={12} color="#090b10" weight="fill" aria-hidden="true" />
                </button>
              ) : null
            )}
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
              {loading ? "Estimating 3D surface normals…" : "Drag the 3D light orbs directly over your photo to sculpt Key, Rim, and Fill lighting live at 60fps."}
            </span>
            <button
              type="button"
              className={showNormals ? "btn-primary" : "btn-ghost"}
              style={{ fontSize: 11 }}
              onClick={() => setShowNormals((v) => !v)}
            >
              {showNormals ? "Viewing Normal Map" : "Inspect Normal Map"}
            </button>
          </div>
        </div>

        <div className="enhance-card" style={{ gap: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
            3D Lighting Presets
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {LIGHTING_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className="btn-ghost"
                style={{ fontSize: 11, padding: "4px 8px" }}
                onClick={() => {
                  setAmbient(p.ambient);
                  setSpecular(p.specular);
                  setShininess(p.shininess);
                  setRelief(p.relief);
                  setLights(p.lights.map((l) => ({ ...l })));
                }}
              >
                {p.name}
              </button>
            ))}
          </div>

          <div className="segmented-control" style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr 1fr" }}>
            {lights.map((l) => (
              <button
                key={l.id}
                type="button"
                className={selectedId === l.id ? "is-active" : ""}
                style={{ justifyContent: "center", fontSize: 11 }}
                onClick={() => setSelectedId(l.id)}
              >
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: l.enabled ? l.color : "#475569" }} />
                {l.id.toUpperCase()}
              </button>
            ))}
          </div>

          {activeLight && (
            <div style={{ padding: 9, borderRadius: 8, background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)", display: "flex", flexDirection: "column", gap: 7 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={activeLight.enabled}
                    onChange={(e) =>
                      setLights((prev) => prev.map((l) => (l.id === activeLight.id ? { ...l, enabled: e.target.checked } : l)))
                    }
                  />
                  <strong>{activeLight.label}</strong>
                </label>
                <input
                  type="color"
                  value={activeLight.color}
                  onChange={(e) =>
                    setLights((prev) => prev.map((l) => (l.id === activeLight.id ? { ...l, color: e.target.value } : l)))
                  }
                />
              </div>

              <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Intensity</span>
                  <strong>{Math.round(activeLight.intensity * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2.4}
                  step={0.05}
                  value={activeLight.intensity}
                  onChange={(e) =>
                    setLights((prev) => prev.map((l) => (l.id === activeLight.id ? { ...l, intensity: Number(e.target.value) } : l)))
                  }
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>3D Elevation (Z Height)</span>
                  <strong>{activeLight.z.toFixed(2)}</strong>
                </div>
                <input
                  type="range"
                  min={0.12}
                  max={1.4}
                  step={0.04}
                  value={activeLight.z}
                  onChange={(e) =>
                    setLights((prev) => prev.map((l) => (l.id === activeLight.id ? { ...l, z: Number(e.target.value) } : l)))
                  }
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Falloff Radius</span>
                  <strong>{activeLight.radius.toFixed(2)}</strong>
                </div>
                <input
                  type="range"
                  min={0.3}
                  max={1.8}
                  step={0.05}
                  value={activeLight.radius}
                  onChange={(e) =>
                    setLights((prev) => prev.map((l) => (l.id === activeLight.id ? { ...l, radius: Number(e.target.value) } : l)))
                  }
                />
              </label>
            </div>
          )}

          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Ambient Shadow Fill</span>
              <strong>{Math.round(ambient * 100)}%</strong>
            </div>
            <input type="range" min={0.05} max={1.0} step={0.02} value={ambient} onChange={(e) => setAmbient(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Surface Relief Depth</span>
              <strong>{relief.toFixed(1)}×</strong>
            </div>
            <input type="range" min={0.4} max={4.5} step={0.1} value={relief} onChange={(e) => setRelief(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Specular Gloss</span>
              <strong>{Math.round(specular * 100)}%</strong>
            </div>
            <input type="range" min={0} max={1.0} step={0.05} value={specular} onChange={(e) => setSpecular(Number(e.target.value))} />
          </label>
        </div>
      </div>

      <div className="dialog-footer">
        {target.controls}
        {previewError && <span role="alert">{previewError}</span>}
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        {!target.newLayer && (
          <button type="button" className="btn-ghost" disabled={target.disabled || !!previewError} onClick={() => void handleCommit(false)}>
            {targetComponent === "mask" ? "Apply to Mask" : "Apply to Layer"}
          </button>
        )}
        {!target.editingMask && (
          <button type="button" className="btn-primary" disabled={target.disabled || !!previewError} onClick={() => void handleCommit(true)}>
            <Sparkle size={14} weight="fill" aria-hidden="true" />
            Commit as Relit Layer
          </button>
        )}
      </div>
    </dialog>
  );
};
