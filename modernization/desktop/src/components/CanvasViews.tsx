import { useEffect, useRef, useState } from "react";
import {
  docCommand,
  readProjectionTile,
  type DocumentSnapshot,
  type ColorSampleResult,
} from "../protocol";
import { boundDocument, checkpointKey } from "../utils/documentEdits";
import { ToolDialog } from "./ToolDialog";
import type { ToolsProps } from "./EverydayDialogs";

type Point = { x: number; y: number };
type Area = Point & { width: number; height: number; scale: number };
function overview(doc: DocumentSnapshot): Area {
  const scale = Math.max(1 / 16, Math.min(1, 640 / Math.max(doc.width, doc.height)));
  return {
    x: 0,
    y: 0,
    width: Math.ceil(doc.width * scale),
    height: Math.ceil(doc.height * scale),
    scale,
  };
}

// Read only visible pixels for the detail pane. Limit overview requests to
// native tile dimensions, and retire reads belonging to previous revisions.
function useProjection(doc: DocumentSnapshot, area: Area) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [error, status] = useState("");
  const { x, y, width, height, scale } = area;
  const { session, incarnation, document: documentId, revision } = doc;
  useEffect(() => {
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const dest = ref.current;
        if (!dest) return;
        const ctx = dest.getContext("2d");
        if (!ctx) return;
        for (let yy = 0; yy < height; yy += 1024)
          for (let xx = 0; xx < width; xx += 1024) {
            const tile = await readProjectionTile({
              expectedSession: session ?? "",
              document: documentId,
              incarnation,
              x: x + xx,
              y: y + yy,
              width: Math.min(1024, width - xx),
              height: Math.min(1024, height - yy),
              scale,
            });
            if (stopped) return;
            const data = new ImageData(
              new Uint8ClampedArray(tile.pixels),
              tile.meta.width,
              tile.meta.height,
            );
            ctx.putImageData(data, xx, yy);
          }
        status("");
      } catch (e) {
        if (!stopped) status(String(e));
      }
    }, 55);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [x, y, width, height, scale, session, documentId, incarnation, revision]);
  return { ref, error };
}

function Overview({ w, doc }: { w: ToolsProps["w"]; doc: DocumentSnapshot }) {
  const size = overview(doc);
  const { ref, error } = useProjection(doc, size);
  const corners = w.controllerRef.current?.getVisibleCorners() ?? [];
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * doc.width;
    const y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)) * doc.height;
    w.controllerRef.current?.focusPoint(x, y);
  };
  return (
    <>
      <div
        className="nc-map"
        style={{
          width: "min(100%, " + (310 * doc.width) / doc.height + "px)",
          aspectRatio: doc.width + "/" + doc.height,
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          move(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
        }}
      >
        <canvas ref={ref} width={size.width} height={size.height} />
        <svg viewBox={"0 0 " + doc.width + " " + doc.height} preserveAspectRatio="none">
          <polygon
            points={corners.map((p) => p.x + "," + p.y).join(" ")}
            fill="#00aeff20"
            stroke="#f44"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      {error && <small>{error}</small>}
      <div className="everyday-row">
        <button onClick={() => w.controllerRef.current?.fitToViewport()}>Fit</button>
        <input
          type="range"
          aria-label="Canvas zoom"
          min={-4.32}
          max={4}
          step={0.02}
          value={Math.log2(w.viewport.zoom)}
          onChange={(e) => w.controllerRef.current?.zoomToLevel(2 ** +e.target.value)}
        />
        <button onClick={() => w.controllerRef.current?.setActualPixels()}>
          {Math.round(w.viewport.zoom * 100)}%
        </button>
      </div>
    </>
  );
}
function Detail({ doc }: { doc: DocumentSnapshot }) {
  const [zoom, setZoom] = useState(1),
    [center, setCenter] = useState({ x: doc.width / 2, y: doc.height / 2 });
  const drag = useRef<Point | undefined>(undefined);
  const scale = Math.min(1, zoom),
    factor = zoom / scale;
  const width = Math.min(Math.ceil(doc.width * scale), Math.ceil(320 / factor));
  const height = Math.min(Math.ceil(doc.height * scale), Math.ceil(260 / factor));
  const x = Math.max(
    0,
    Math.min(Math.ceil(doc.width * scale) - width, Math.round(center.x * scale - width / 2)),
  );
  const y = Math.max(
    0,
    Math.min(Math.ceil(doc.height * scale) - height, Math.round(center.y * scale - height / 2)),
  );
  const { ref, error } = useProjection(doc, { x, y, width, height, scale });
  return (
    <>
      <canvas
        ref={ref}
        width={width}
        height={height}
        style={{
          width: width * factor,
          height: height * factor,
          maxWidth: "100%",
          touchAction: "none",
          cursor: "grab",
          imageRendering: "pixelated",
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !drag.current) return;
          setCenter({
            x: (x + width / 2) / scale + (drag.current.x - e.clientX) / zoom,
            y: (y + height / 2) / scale + (drag.current.y - e.clientY) / zoom,
          });
          drag.current = { x: e.clientX, y: e.clientY };
        }}
      />
      {error && <small>{error}</small>}
      <div className="everyday-row">
        Drag to pan
        <select aria-label="Second view zoom" value={zoom} onChange={(e) => setZoom(+e.target.value)}>
          {[0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8, 16].map((v) => (
            <option key={v} value={v}>
              {v * 100}%
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

function Reference({ w }: { w: ToolsProps["w"] }) {
  const [zoom, setZoom] = useState(1);
  const ref = useRef<HTMLCanvasElement>(null);
  const [error, status] = useState("");
  const [size, resize] = useState(0);
  const current = useRef(0);
  return (
    <>
      <input
        type="file"
        aria-label="Reference image file"
        accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const generation = ++current.current;
          try {
            const image = await createImageBitmap(f);
            try {
              const c = ref.current;
              if (!c || generation !== current.current) return;
              const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
              c.width = Math.max(1, Math.round(image.width * scale));
              c.height = Math.max(1, Math.round(image.height * scale));
              c.getContext("2d")!.drawImage(image, 0, 0, c.width, c.height);
              resize(c.width);
              setZoom(1);
              status("");
            } finally {
              image.close();
            }
          } catch {
            status("Choose a supported image file.");
          }
        }}
      />
      <div style={{ overflow: "auto", maxHeight: 340 }}>
        <canvas
          ref={ref}
          hidden={!size}
          style={{ width: 100 * zoom + "%", cursor: "crosshair", display: size ? "block" : "none" }}
          onClick={(e) => {
            const c = e.currentTarget,
              r = c.getBoundingClientRect();
            const data = c
              .getContext("2d")!
              .getImageData(
                Math.floor(((e.clientX - r.left) * c.width) / r.width),
                Math.floor(((e.clientY - r.top) * c.height) / r.height),
                1,
                1,
              ).data;
            if (data[3])
              w.toolSettings.selectBrushColor(
                "#" +
                  Array.from(data.slice(0, 3))
                    .map((v) => v.toString(16).padStart(2, "0"))
                    .join(""),
              );
          }}
        />
      </div>
      {size > 0 && (
        <label>
          Zoom{" "}
          <input
            aria-label="Reference zoom"
            type="range"
            min={1}
            max={8}
            step={0.1}
            value={zoom}
            onChange={(e) => setZoom(+e.target.value)}
          />
        </label>
      )}
      <small>{error || "Click a color to sample it. The reference stays outside the document."}</small>
    </>
  );
}

function Samplers({ w, b, doc }: { w: ToolsProps["w"]; b: ToolsProps["b"]; doc: DocumentSnapshot }) {
  const { pins, updatePins } = b.everyday;
  const [values, setValues] = useState<ColorSampleResult[]>([]);
  const radius = w.toolSettings.sampling.radius;
  useEffect(() => {
    let valid = true;
    if (!pins.length) return;
    void Promise.all(
      pins.map((p) =>
        docCommand<ColorSampleResult>("color.sample", {
          ...boundDocument(doc),
          arguments: { x: p.x, y: p.y, radius, scope: "merged" },
        }),
      ),
    )
      .then((items) => {
        if (!valid) return;
        setValues(items.map((i) => i.data!));
        if (items.some((item, i) => item.data && !pins[i].initial))
          updatePins(pins.map((p, i) => ({ ...p, initial: p.initial ?? items[i].data?.srgbHex })));
      })
      .catch(() => {
        if (valid) setValues([]);
      });
    return () => {
      valid = false;
    };
  }, [doc, pins, radius, updatePins]);
  return (
    <>
      <small>
        Shift-click with the eyedropper to pin up to eight points. Readings show initial and current sRGB,
        then document RGBA.
      </small>
      {pins.map((p, i) => (
        <div key={i}>
          <div className="everyday-row">
            <strong>
              {i + 1} · {p.x},{p.y}
            </strong>
            <span>{p.initial} →</span>
            <span title={values[i]?.documentRgba.join(", ")}>{values[i]?.srgbHex ?? "—"}</span>
            <span style={{ background: values[i]?.srgbHex, width: 14, height: 14 }} />
            <button
              aria-label={"Remove point " + (i + 1)}
              onClick={() => updatePins(pins.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </div>
          <small>{values[i]?.documentRgba.map((v) => Number(v.toFixed(4))).join(" · ")}</small>
        </div>
      ))}
      <div className="everyday-row">
        <button onClick={() => w.toolSettings.setTool("eyedropper")}>Eyedropper</button>
        <button onClick={() => updatePins([])}>Clear points</button>
      </div>
    </>
  );
}

export function CanvasViews({ w, b }: Omit<ToolsProps, "close">) {
  const { panel, setPanel } = b.everyday;
  const doc = w.doc;
  if (!panel || !doc || w.focusMode) return null;
  return (
    <aside className="nc-view-panel" aria-label="Canvas tools">
      <div className="everyday-row">
        <select aria-label="Canvas tool panel" value={panel} onChange={(e) => setPanel(e.target.value)}>
          <option value="navigator">Navigator</option>
          <option value="second">Second View</option>
          <option value="samples">Color Samplers</option>
          <option value="reference">Reference Image</option>
        </select>
        <button aria-label="Close panel" onClick={() => setPanel("")}>
          ×
        </button>
      </div>
      {panel === "navigator" && <Overview w={w} doc={doc} />}
      {panel === "second" && <Detail key={checkpointKey(doc)} doc={doc} />}
      {panel === "samples" && <Samplers key={checkpointKey(doc)} w={w} b={b} doc={doc} />}
      <div hidden={panel !== "reference"}>
        <Reference w={w} />
      </div>
    </aside>
  );
}

export function Straighten({ w, b, close }: ToolsProps) {
  const doc = w.doc!;
  const size = overview(doc);
  const { ref, error } = useProjection(doc, size);
  const [angle, setAngle] = useState(0);
  const [line, setLine] = useState<{ a: Point; b: Point }>();
  const point = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * size.width,
      y: ((e.clientY - r.top) / r.height) * size.height,
    };
  };
  return (
    <ToolDialog title="Straighten" close={close}>
      <small>
        Trace the horizon or a vertical edge. Applies to unlocked raster artwork. The canvas keeps its
        dimensions and clips rotated edges.
      </small>
      <div
        className="nc-map"
        style={{
          width: "min(100%, " + (45 * size.width) / size.height + "vh)",
          maxHeight: "none",
          aspectRatio: size.width + "/" + size.height,
          cursor: "crosshair",
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = point(e);
          setLine({ a: p, b: p });
        }}
        onPointerMove={(e) => {
          if (line && e.currentTarget.hasPointerCapture(e.pointerId)) setLine({ ...line, b: point(e) });
        }}
        onPointerUp={(e) => {
          if (line) {
            const q = point(e),
              dx = q.x - line.a.x,
              dy = q.y - line.a.y;
            const degrees = (Math.atan2(dy, dx) * 180) / Math.PI;
            if (Math.hypot(dx, dy) > 2)
              setAngle(
                Math.round(
                  100 * Math.max(-45, Math.min(45, angle - degrees + 90 * Math.round(degrees / 90))),
                ) / 100,
              );
          }
          setLine(undefined);
        }}
        onPointerCancel={() => setLine(undefined)}
      >
        <canvas
          style={{ transform: "rotate(" + angle + "deg)" }}
          ref={ref}
          width={size.width}
          height={size.height}
        />
        <svg viewBox={"0 0 " + size.width + " " + size.height}>
          {[1, 2, 3].map((i) => (
            <path
              stroke="#ffffff80"
              key={i}
              vectorEffect="non-scaling-stroke"
              d={
                "M0 " +
                (size.height * i) / 4 +
                "h" +
                size.width +
                " M" +
                (size.width * i) / 4 +
                " 0v" +
                size.height
              }
            />
          ))}
          {line && (
            <line
              x1={line.a.x}
              x2={line.b.x}
              y1={line.a.y}
              y2={line.b.y}
              stroke="#20ccff"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      </div>
      {error && <small>{error}</small>}
      <div className="everyday-row">
        <input
          type="range"
          aria-label="Angle"
          min={-45}
          max={45}
          step={0.01}
          value={angle}
          onChange={(e) => setAngle(+e.target.value)}
        />
        <label>
          <input
            type="number"
            min={-45}
            max={45}
            step={0.01}
            value={angle}
            onChange={(e) => setAngle(+e.target.value)}
          />
          °
        </label>
        <button
          className="btn btn-primary"
          disabled={w.busyCmd || !angle || Math.abs(angle) > 45 || !!error}
          onClick={() => {
            close();
            void b.runWorkflowEdit("image.straighten", { angle }).catch(b.workflowError);
          }}
        >
          Straighten
        </button>
      </div>
    </ToolDialog>
  );
}
