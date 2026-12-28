import { useCallback, useState } from "react";
import type { ColorSampleResult } from "./protocol";
import type {
  ActiveTool, CropRect, DraftPathPoint, MoveTargetMode, SelectionMode, ShapeDraftConfig, ZoomToolMode,
} from "./canvas/TileCanvasController";
import type { PressureCurveMode, SymmetryMode } from "./components/RadialPaletteHud";

export function useToolSettings() {
  const [chosenTool, setTool] = useState<ActiveTool>("move");

  const [moveTargetMode, setMoveTargetMode] = useState<MoveTargetMode>("auto");
  const [shapeConfig, setShapeConfig] = useState<ShapeDraftConfig>({
    kind: "rounded-rect",
    fillEnabled: true,
    fillHex: "#5ea3ff",
    strokeEnabled: false,
    strokeHex: "#ffffff",
    strokeWidth: 4,
    cornerRadius: 18,
  });

  const [garmentHex, setGarmentHex] = useState("#2d4a3e");
  const [patchAdaptation, setPatchAdaptation] = useState(0.75);
  const [historyMerged, setHistoryMerged] = useState(false);
  const [edgeSize, setEdgeSize] = useState(36);
  const [edgeRadius, setEdgeRadius] = useState(12);
  const [edgeTolerance, setEdgeTolerance] = useState(24);

  const [wandThreshold, setWandThreshold] = useState(18);
  const [wandSampleMerged, setWandSampleMerged] = useState(false);
  const [sampleScope, setSampleScope] = useState<"merged" | "layer">("merged");
  const [sampledColor, setSampledColor] = useState<ColorSampleResult | null>(null);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [cropDeletePixels, setCropDeletePixels] = useState(false);
  const [cloneSource, setCloneSource] = useState<{ x: number; y: number } | null>(null);
  const [cloneAligned, setCloneAligned] = useState(true);
  const [dodgeRange, setDodgeRange] = useState<"shadows" | "midtones" | "highlights">("midtones");
  const [dodgeExposure, setDodgeExposure] = useState(50);
  const [mixerLoad, setMixerLoad] = useState(0);
  const [rgbChannel, setRgbChannel] = useState("rgb");
  const [mixerFlow, setMixerFlow] = useState(0);
  const [smudgeRate, setSmudgeRate] = useState(50);
  const [draftPathPoints, setDraftPathPoints] = useState<DraftPathPoint[]>([]);

  const [selectionMode, setSelectionMode] = useState<SelectionMode>("replace");
  const [zoomMode, setZoomMode] = useState<ZoomToolMode>("in");

  const [bucketTolerance, setBucketTolerance] = useState(24);
  const [bucketSampleMerged, setBucketSampleMerged] = useState(false);
  const [gradientShape, setGradientShape] = useState<"linear" | "radial" | "bilinear" | "conical">("linear");
  const [gradientMode, setGradientMode] = useState<"fg-bg" | "fg-transparent">("fg-bg");
  const [gradientReverse, setGradientReverse] = useState(false);

  const [brushOpacity, setBrushOpacity] = useState(1.0);
  const [stabilizer, setStabilizer] = useState(0);
  const [symmetryMode, setSymmetryMode] = useState<SymmetryMode>("off");
  const [wrapAroundMode, setWrapAroundMode] = useState(false);
  const [pressureCurve, setPressureCurve] = useState<PressureCurveMode>("linear");

  const [activeBrushPresetId, setActiveBrushPresetId] = useState("soft-round");

  const [brushSize, setBrushSize] = useState(28);
  const [brushHardness, setBrushHardness] = useState(0.6);
  const [pressureToOpacity, setPressureToOpacity] = useState(true);
  const [brushColor, setBrushColor] = useState("#ffffff");
  const [secondaryColor, setSecondaryColor] = useState("#000000");
  const [recentColors, setRecentColors] = useState<string[]>([
    "#5ea3ff",
    "#f06449",
    "#38c172",
    "#f5c249",
  ]);

  const [cropAspect, setCropAspect] = useState("free");
  const [sampling, setSampling] = useState({ radius: 0, merged: false, global: false, gap: 0, grow: 0 });
  const [marquee,setMarquee]=useState<{mode:"free"|"ratio"|"size";w:number;h:number}>({mode:"free",w:64,h:64});
  const [showEdges, setShowEdges] = useState(true);

  const selectBrushColor = useCallback((hex: string) => {
    const clean = hex.toLowerCase();
    setBrushColor(clean);
    setRecentColors((prev) => [clean, ...prev.filter((c) => c !== clean)].slice(0, 8));
  }, []);

  const swapColors = useCallback(() => {
    setBrushColor((fg) => {
      setSecondaryColor(fg);
      return secondaryColor;
    });
  }, [secondaryColor]);

  return {
    marquee,setMarquee,sampling, setSampling, showEdges, setShowEdges, chosenTool, setTool, moveTargetMode, setMoveTargetMode, shapeConfig, setShapeConfig, garmentHex,
    setGarmentHex, patchAdaptation, setPatchAdaptation, historyMerged, setHistoryMerged, edgeSize,
    setEdgeSize, edgeRadius, setEdgeRadius, edgeTolerance, setEdgeTolerance, wandThreshold,
    setWandThreshold, wandSampleMerged, setWandSampleMerged, sampleScope, setSampleScope, sampledColor,
    setSampledColor, cropRect, setCropRect, cropDeletePixels, setCropDeletePixels, cloneSource,
    setCloneSource, cloneAligned, setCloneAligned, dodgeRange, setDodgeRange, dodgeExposure,
    setDodgeExposure, mixerLoad, setMixerLoad, rgbChannel, setRgbChannel, mixerFlow, setMixerFlow,
    smudgeRate, setSmudgeRate, draftPathPoints, setDraftPathPoints, selectionMode, setSelectionMode,
    zoomMode, setZoomMode, bucketTolerance, setBucketTolerance, bucketSampleMerged,
    setBucketSampleMerged, gradientShape, setGradientShape, gradientMode, setGradientMode,
    gradientReverse, setGradientReverse, brushOpacity, setBrushOpacity, stabilizer, setStabilizer,
    symmetryMode, setSymmetryMode, wrapAroundMode, setWrapAroundMode, pressureCurve, setPressureCurve,
    activeBrushPresetId, setActiveBrushPresetId, brushSize, setBrushSize, brushHardness,
    setBrushHardness, pressureToOpacity, setPressureToOpacity, brushColor, setBrushColor,
    secondaryColor, setSecondaryColor, recentColors, setRecentColors, cropAspect, setCropAspect,
    selectBrushColor, swapColors,
  };
}
