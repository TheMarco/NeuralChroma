import React, { useEffect, useRef, useState } from "react";
import { TargetComponent, readLayerThumbnail } from "../protocol";

interface LayerThumbnailCanvasProps {
  documentId: string;
  expectedSession: string;
  incarnation: number;
  revision: number;
  layerId: string;
  component: TargetComponent;
  fallbackGlyph: string;
}

const thumbnailCache = new Map<
  string,
  { width: number; height: number; pixels: Uint8ClampedArray }
>();
const MAX_THUMB_CACHE = 300;

export const LayerThumbnailCanvas: React.FC<LayerThumbnailCanvasProps> = ({
  documentId,
  expectedSession,
  incarnation,
  revision,
  layerId,
  component,
  fallbackGlyph,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  const cacheKey = `${expectedSession}:${documentId}:${incarnation}:${revision}:${layerId}:${component}`;

  useEffect(() => {
    let canceled = false;

    const paint = (entry: {
      width: number;
      height: number;
      pixels: Uint8ClampedArray;
    }) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = entry.width;
      canvas.height = entry.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const copy = new Uint8ClampedArray(entry.pixels.length);
      copy.set(entry.pixels);
      ctx.putImageData(new ImageData(copy, entry.width, entry.height), 0, 0);
      setLoaded(true);
    };

    const cached = thumbnailCache.get(cacheKey);
    if (cached) {
      paint(cached);
      return;
    }

    setLoaded(false);
    void readLayerThumbnail({
      document: documentId,
      expectedSession,
      incarnation,
      layerId,
      component,
      maxSize: 56,
    })
      .then((res) => {
        if (canceled || res.meta.width <= 0 || res.meta.height <= 0) return;
        const clamped = new Uint8ClampedArray(
          res.pixels.buffer,
          res.pixels.byteOffset,
          res.pixels.byteLength
        );
        const entry = {
          width: res.meta.width,
          height: res.meta.height,
          pixels: new Uint8ClampedArray(clamped),
        };
        if (thumbnailCache.size >= MAX_THUMB_CACHE) {
          const firstKey = thumbnailCache.keys().next().value;
          if (firstKey) thumbnailCache.delete(firstKey);
        }
        thumbnailCache.set(cacheKey, entry);
        paint(entry);
      })
      .catch(() => {
        // Fallback glyph remains visible if thumbnail is unavailable
      });

    return () => {
      canceled = true;
    };
  }, [cacheKey, component, documentId, expectedSession, incarnation, layerId]);

  return (
    <>
      <canvas
        ref={canvasRef}
        className={`thumb-canvas ${loaded ? "is-ready" : ""}`}
        aria-hidden="true"
      />
      {!loaded && <span className="thumb-glyph">{fallbackGlyph}</span>}
    </>
  );
};
