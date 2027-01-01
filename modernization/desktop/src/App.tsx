import { useChromaGuide } from "./useChromaGuide";
import { CanvasViews } from "./components/CanvasViews";
import { CropRatio, EverydayTools } from "./components/EverydayTools";
import React, { useMemo } from "react";
import {
  AlignBottomSimple,
  AlignCenterHorizontalSimple,
  AlignCenterVerticalSimple,
  AlignLeftSimple,
  AlignRightSimple,
  AlignTopSimple,
  ArrowUUpLeft,
  ArrowUUpRight,
  ArrowUpRight,
  ArrowsHorizontal,
  ArrowsOut,
  ArrowsVertical,
  Bandaids,
  BookOpenText,
  ChartBar,
  Checkerboard,
  Circle,
  CircleHalf,
  Copy,
  CornersIn,
  CornersOut,
  Crop,
  Cursor,
  Desktop,
  DotsThree,
  Drop,
  Eraser,
  Export,
  Eye,
  EyeSlash,
  Eyedropper,
  Fingerprint,
  FloppyDisk,
  FolderSimplePlus,
  GitMerge,
  Gradient,
  Hand,
  Info,
  Lasso,
  Layout,
  LineSegment,
  LockSimple,
  LockSimpleOpen,
  MagicWand,
  MagnifyingGlass,
  Microphone,
  Minus,
  Moon,
  PaintBrush,
  PaintBucket,
  PenNib,
  PencilSimple,
  PlugsConnected,
  Plus,
  Question,
  Rectangle,
  Robot,
  Selection,
  Shapes,
  Sliders,
  Sparkle,
  SplitHorizontal,
  SquareHalf,
  SquaresFour,
  Stamp,
  Sun,
  TextT,
  Trash,
  X,
} from "@phosphor-icons/react";
import appIconUrl from "./assets/app-icon.png";
import {
  BLEND_MODES,
  ShapeKind,
  UiDensity,
  discardRecovery,
  findLayerById,
  flattenLayers,
  getAssistConfig,
  getWorkspacePrefs,
  listAssistJobs,
  listRecoverable,
  localVisionResolveConflict,
  resetSafeMode,
} from "./protocol";
import { allowGroupModes, checkpointKey } from "./utils/documentEdits";
import { t } from "./i18n";
import { ActiveTool } from "./canvas/TileCanvasController";
import { resolveEffectiveSelectionOp, resolveEffectiveZoomMode } from "./canvas/cursors";
import { LayerTree,layerTags } from "./components/LayerTree";
import { SmartFilterControls } from "./components/SmartFilterControls";
import { EffectsInspector } from "./components/EffectsInspector";
import { SmartObjectInspector } from "./components/SmartObjectInspector";
import { LinkLayerInspector } from "./components/LinkLayerInspector";
import { TextInspector } from "./components/TextInspector";
import { ShapeInspector } from "./components/ShapeInspector";
import { LayerComps } from "./components/LayerComps";
import { HistorySnapshots } from "./components/HistorySnapshots";
import { HistoryTimeline } from "./components/HistoryTimeline";
import { BlendModePicker } from "./components/BlendModePicker";
import { CanvasTextEditor } from "./components/CanvasTextEditor";
import { InlineAiBar } from "./components/InlineAiBar";
import { AiLayerInspectorCard } from "./components/AiLayerInspectorCard";
import { SavedLayouts, layoutPrefs } from "./components/SavedLayouts";
import { SelectionToolOptions } from "./components/SelectionToolOptions";
import { StudioSlider } from "./components/StudioSlider";
import { ColorPickerPopover } from "./components/ColorPickerPopover";
import { WelcomeStudio } from "./components/WelcomeStudio";
import { TelemetryStrip } from "./components/TelemetryStrip";
import { CanvasUnstuckBanner } from "./components/CanvasUnstuckBanner";
import { LayerThumbnailCanvas } from "./components/LayerThumbnailCanvas";
import { CanvasContextMenu } from "./components/CanvasContextMenu";
import { WorkspacePopover } from "./components/WorkspacePopover";
import { ToolDockTooltip } from "./components/ToolDockTooltip";
import { useStudioWorkspace } from "./useStudioWorkspace";
import { useStudioCommands } from "./useStudioCommands";
import { useStudioShortcuts } from "./useStudioShortcuts";
import { StudioDialogHost } from "./StudioDialogHost";

export const App: React.FC = () => {
  const workspace = useStudioWorkspace();
  const { ask, setEffect: setGuideEffect } = useChromaGuide(workspace);
  const commands = useStudioCommands(workspace);
  useStudioShortcuts(workspace, commands);
  const {
    toolSettings: {
      setTool, garmentHex, setGarmentHex, chosenTool, setMixerFlow, secondaryColor, swapColors,
      brushColor, recentColors, setBrushColor, selectBrushColor, selectionMode, zoomMode, cloneSource,
      rgbChannel, setRgbChannel, brushSize, setBrushSize, brushHardness, setBrushHardness, brushOpacity,
      setBrushOpacity, dodgeRange, setDodgeRange, dodgeExposure, setDodgeExposure, smudgeRate,
      setSmudgeRate, mixerFlow, mixerLoad, setMixerLoad, cloneAligned, setCloneAligned,
      pressureToOpacity, setPressureToOpacity, moveTargetMode, setMoveTargetMode, shapeConfig,
      setShapeConfig, patchAdaptation, setPatchAdaptation, historyMerged, setHistoryMerged, edgeSize,
      setEdgeSize, setSelectionMode, edgeRadius, setEdgeRadius, edgeTolerance, setEdgeTolerance,
      marquee, setMarquee, sampling, setSampling, showEdges, wandThreshold, setWandThreshold, wandSampleMerged, setWandSampleMerged, cropAspect, setCropAspect,
      cropDeletePixels, setCropDeletePixels, cropRect, draftPathPoints, setDraftPathPoints, sampleScope,
      setSampleScope, sampledColor, bucketTolerance, setBucketTolerance, bucketSampleMerged,
      setBucketSampleMerged, gradientShape, setGradientShape, gradientMode, setGradientMode,
      gradientReverse, setGradientReverse, setZoomMode,
    },
    opacityDraft, activeLayer, activeTarget, isMultiSelect, selectedLayers, setHoveredTool, doc,
    agentMode, politeAnnouncement, dragHover, showRulers, regionRefs, canvasHostRef, glCanvasRef,
    overlayCanvasRef, maskEditor, focusMode, panelVisibility, prefs, setMaskEditor, tool,
    inlineTextEditId, controllerRef, viewport, freshTextLayerIdRef, setInlineTextEditId,
    handleDeleteLayer, handleUpdateText, inlineAiProgress, activeLocale, busyCmd, fixtures, recoverable,
    handleCreateDocument, setDialogs, handleBrowseOpen, openAnyPath, setRecoverable, setBanner,
    setMcpInitialTarget, mcpServers, setKeyboardHelpOpen, setManualOpen, openBugReport, appVersion,
    tabs, updateResult, setUpdateDialogOpen, updateInstall, activeDocId, switchActiveTab,
    handleRequestCloseDoc, handleUndo, handleRedo, histogramOpen, closeAllPopovers, setHistogramOpen,
    handleRefreshHistogram, handleSaveProject, activeTab, backdrop, setBackdrop, mcpOpen, agentHubOpen,
    isRecordingSkill, setAgentHubTab, variantSheetOpen, setAgentMode, voiceListening,
    handleToggleVoiceStudio, workspaceTriggerRef, workspaceMenuOpen, setWorkspaceMenuOpen, reducedGlass,
    handleSelectWorkspacePreset, updatePrefs, setReducedGlass, setPanelVisibility, bottomTab,
    showTelemetry, setFocusMode, setBottomTab, setShowTelemetry, announce, handleResetWorkspace,
    setPaletteOpen, safeMode, setSafeMode, setPrefs, setAssistConfig, banner,
    handleResolveVisionConflict, handleInsertMcpAssetAsLayer, handleSetLockContent,
    handleAddAlphaChannel, handleSaveCopy, handleRestartWorker, setTabs, colorTriggerRef,
    setColorPickerOpen, colorPickerOpen, resetColorsBW, hoveredTool, unstuckNotice, handleSelectTarget,
    handleToggleShowMask, handleSelectAction, handleStrokeSelection, handleMoveSelectionContent,
    setUnstuckNotice, shiftHeld, altHeld, inlineAiOpen, setInlineAiScope, setInlineAiOpen,
    handleMaskBackground, assistConfig, setAssistJobs, openBrushLibrary, currentBrush,
    handleAlignLayers, selectedIds, guideStatus, handleOfflineGenerativeExpand, handleCommitCrop,
    handleCancelCrop, handleCommitPath, viewRotationDeg, viewMirroredX, setViewRotationDeg,
    setViewMirroredX, inlineAiScope, handleToggleVisibility, handleOpenMcpAssetAsDocument,
    setInlineAiProgress, lastCheckpointNote, checkpointsRef, blurPreview, splitCompareActive,
    handleToggleSplitCompare, handleCommitBlurPreview, handleAbortBlurPreview, startInspectorResize,
    inspectorDockRef, contentsParent, mixedMode, handleSetBlendMode, handleBlendModeHover, mixedOpacity,
    handleOpacityChange, commitOpacityGesture, cancelOpacityGesture, handleAlignCenter,
    handleExpandLayerToCanvas, handleToggleDisableMask, handleDeleteMask, activeAiLayerRecipe,
    handleRegenerateAiLayer, handleSelectAiVariation, setStudioTool, availableFonts,
    handleAddDropShadow, handleUpdateShape, handleSetTransform, handleRepairLink, selectedFilter,
    histogram, handleStartEffectPreview, handleUpdateEffectPreview, handleReviseFilter,
    startVerticalSplitResize, handleClearLayerSelection, handleRenameLayer, handleReorderLayer,
    handleMoveLayerTo, handleDuplicateLayer, handleToggleFilterVisible, handleRemoveFilter,
    setLayerContextMenu, handleSelectLayerAlpha, handleSoloLayer, handleToggleClipping,
    setLayerStylesTargetId, layerRenameReq, docAiLayerIds, historyTimeline, handleHistoryJump,
    handlePathToSelection, handleStrokePath, handleDeletePath, adjMenuOpen, adjMenuRef,
    handleAddAdjustmentLayer, setAdjMenuOpen, setLutRangeOpen, handleCreateLayer, adjTriggerRef,
    handleAddMask, handleGroupSelected, handleMergeSelected, telemetry, worker, contextMenu,
    setContextMenu,
  } = workspace;
  const {
    runWorkflowCommand, openWorkflow, hasSelection, sourceId, chooseSnapshot, snapshots, showSnapshots,
    refineHair, destinations, runWorkflowEdit, workflowError, openSmartContents, smartAction, startFill,
    canRetouch, manageSnapshot, activateGuidedTool, duplicateDocument, adjustmentTypes,
  } = commands;

  const displayedOpacity =
    opacityDraft !== null ? opacityDraft : activeLayer?.opacity ?? 1;
  const isTargetMask = activeTarget?.component === "mask";
  const isActiveLocked = activeLayer
    ? isTargetMask
      ? activeLayer.maskLockContent
      : activeLayer.lockContent
    : false;
  const targetBreadcrumb = isMultiSelect
    ? `${selectedLayers.length} layers selected (${activeLayer?.name ?? "—"} primary)`
    : activeLayer
    ? isTargetMask
      ? `${activeLayer.name} / Mask · White reveals`
      : `${activeLayer.name} / ${activeLayer.smartObject ? "Smart Object" : "Pixels"}`
    : "No target";

  const availableBlendModes = useMemo(() => {
    const allGroups = allowGroupModes(activeLayer, selectedLayers);
    return BLEND_MODES.filter((m) => !m.groupOnly || allGroups);
  }, [activeLayer, selectedLayers]);
  const hoverToolProps = (id: ActiveTool) => ({
    onMouseDown: (e: React.MouseEvent<HTMLButtonElement>) => {
      // Prevent pointer clicks on dock buttons from stealing keyboard focus away from canvas
      // (so holding Space right after picking a tool pans instead of re-clicking the button!),
      // while preserving full Tab keyboard navigation.
      e.preventDefault();
      setHoveredTool(null);
    },
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      setHoveredTool({ tool: id, topPx: rect.top - 8 });
    },
    onMouseLeave: () => setHoveredTool((cur) => (cur?.tool === id ? null : cur)),
  });

  const activeLayerSmaller =
    !!doc &&
    !!activeLayer &&
    activeLayer.kind === "layer" &&
    (activeLayer.width < doc.width ||
      activeLayer.height < doc.height ||
      activeLayer.offsetX !== 0 ||
      activeLayer.offsetY !== 0);

  return (
    <div className={`workbench studio-shell ${agentMode ? "agent-mode" : ""}`}>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {politeAnnouncement}
      </div>

      {/* Full-Bleed Edge-to-Edge Studio Canvas + Floating Islands */}
      <div
        className={`workbench-body studio-stage-root ${dragHover ? "is-drag-hover" : ""} ${
          showRulers && doc ? "has-rulers" : ""
        }`}
      >
        {/* Full-bleed WebGL2 Canvas Viewport (100% of window) */}
        <main
          ref={(el) => {
            regionRefs.current[2] = el;
          }}
          tabIndex={-1}
          className="canvas-column"
          aria-label="Document workspace"
        >
          <div data-guide="canvas" className="canvas-stage" ref={canvasHostRef} tabIndex={-1}>
            <canvas
              ref={glCanvasRef}
              className="gl-canvas"
              aria-label={doc ? `Canvas for ${doc.name}` : "Empty canvas"}
            />
            <canvas
              ref={overlayCanvasRef}
              className="overlay-canvas"
              aria-hidden="true"
            />

            {doc && maskEditor && (
              <div className="mask-editor-anchor"
                style={{ left: !focusMode && panelVisibility.toolDock ? 80 : 12,
                  right: !focusMode && panelVisibility.inspector ? prefs.inspectorWidth + 28 : 12 }}>
                <div className="glass-island mask-editor-bar" role="group" aria-label="Edit mask">
                  <strong>{maskEditor.channelId === "selection" ? "Quick Mask" :
                    doc.alphaChannels?.find(c => c.id === maskEditor.channelId)?.name}</strong>
                  <div className="segmented-mini" aria-label="Mask brush color">
                    {[true, false].map(white => (
                      <button type="button" key={String(white)} aria-pressed={white === maskEditor.white}
                        title={white ? "Paint white to select (X)" : "Paint black to hide (X)"}
                        onClick={() => {
                          setMaskEditor({ ...maskEditor, white });
                          if (tool !== "pencil") setTool("brush");
                        }}>
                        <span className="mask-ink" style={{ background: white ? "white" : "black" }} />
                        {white ? "Select" : "Hide"}
                      </button>
                    ))}
                  </div>
                  <button type="button" className="pill-toggle" aria-pressed={maskEditor.grayscale}
                    onClick={() => setMaskEditor({ ...maskEditor, grayscale: !maskEditor.grayscale })}>
                    Grayscale
                  </button>
                  {!maskEditor.grayscale && <label className="mask-tint">
                    <input type="range" min="0" max="100" step="5" value={Math.round(maskEditor.opacity * 100)}
                      aria-label="Red overlay opacity" onChange={e => setMaskEditor({ ...maskEditor, opacity: +e.target.value / 100 })} />
                    {Math.round(maskEditor.opacity * 100)}%
                  </label>}
                  <button type="button" className="studio-pill-btn is-accent" title="Exit mask editing (Q)"
                    onClick={() => setMaskEditor()}>Done</button>
                </div>
              </div>
            )}

            {doc &&
              inlineTextEditId &&
              (() => {
                const textLayer = findLayerById(doc.layers, inlineTextEditId);
                if (!textLayer || textLayer.kind !== "text" || !controllerRef.current) {
                  return null;
                }
                const rect = controllerRef.current.docToScreenRect({
                  x: textLayer.offsetX,
                  y: textLayer.offsetY,
                  width: textLayer.width,
                  height: textLayer.height,
                });
                return (
                  <CanvasTextEditor
                    layer={textLayer}
                    screenRect={rect}
                    zoom={viewport.zoom}
                    onCommit={(nextContent) => {
                      const wasFresh = freshTextLayerIdRef.current === textLayer.id;
                      freshTextLayerIdRef.current = null;
                      setInlineTextEditId(null);
                      if (wasFresh && !nextContent.trim()) {
                        void handleDeleteLayer(textLayer.id, true);
                        return;
                      }
                      void handleUpdateText({
                        layerId: textLayer.id,
                        content: nextContent,
                      });
                    }}
                    onCancel={() => {
                      const wasFresh = freshTextLayerIdRef.current === textLayer.id;
                      freshTextLayerIdRef.current = null;
                      setInlineTextEditId(null);
                      if (wasFresh) {
                        void handleDeleteLayer(textLayer.id, true);
                      }
                    }}
                  />
                );
              })()}

            {doc &&
              inlineAiProgress &&
              inlineAiProgress.bounds &&
              (() => {
                const screenRect = controllerRef.current
                  ? controllerRef.current.docToScreenRect(inlineAiProgress.bounds)
                  : {
                      left: 160,
                      top: 140,
                      width: 640,
                      height: 360,
                    };
                const clampedW = Math.max(24, screenRect.width);
                const clampedH = Math.max(24, screenRect.height);
                return (
                  <div
                    className="canvas-ai-shimmer-region"
                    style={{
                      left: `${screenRect.left}px`,
                      top: `${screenRect.top}px`,
                      width: `${clampedW}px`,
                      height: `${clampedH}px`,
                    }}
                    aria-hidden="true"
                  >
                    <div className="canvas-ai-shimmer-veil" />
                  </div>
                );
              })()}

            {!doc && (
              <WelcomeStudio
                locale={activeLocale}
                busy={busyCmd}
                fixtures={fixtures}
                recentFiles={prefs.recentFiles}
                recoverable={recoverable}
                onQuickCreate={(req) => void handleCreateDocument(req)}
                onOpenNewDialog={() => setDialogs({ newDocOpen: true })}
                onBrowseOpen={() => void handleBrowseOpen()}
                onOpenPath={(p) => void openAnyPath(p)}
                onOpenRecovery={(rec, alsoSource) => {
                  // D5 fix: open recovery checkpoint flagged as recoveredFromCheckpoint so Cmd+S triggers Save As to rec.sourcePath!
                  const openRec = async () => {
                    if (alsoSource && rec.sourcePath) {
                      await openAnyPath(rec.sourcePath);
                    }
                    await openAnyPath(rec.checkpointPath, { recovery: { entry: rec } });
                  };
                  void openRec();
                }}
                onDiscardRecovery={(entry) =>
                  void discardRecovery(entry.docKey, entry)
                    .then(listRecoverable)
                    .then(setRecoverable)
                    .catch((err) =>
                      setBanner({
                        severity: "warning",
                        message: `Could not discard recovery checkpoint: ${String(err)}`,
                      })
                    )
                }
                onOpenBatch={() => setDialogs({ automationOpen: true })}
                onOpenMcpStudio={() => {
                  setMcpInitialTarget(null);
                  setDialogs({ mcpOpen: true });
                }}
                mcpServerCount={mcpServers.filter((s) => s.cachedTools.length > 0).length}
                onOpenShortcuts={() => setKeyboardHelpOpen(true)}
                onOpenManual={() => setManualOpen(true)}
                onOpenAbout={() => setDialogs({ aboutOpen: true })}
                onReportBug={() => openBugReport()}
              />
            )}

            {dragHover && (
              <div className="drop-overlay" aria-hidden="true">
                <div className="drop-overlay-pill">
                  Drop XCF or image to open in NeuralChroma
                </div>
              </div>
            )}

            {/* Floating Top Header Islands (No full-width gray toolbar bar!) */}
            <header
              ref={(el) => {
                regionRefs.current[0] = el;
              }}
              tabIndex={-1}
              className="floating-top-chrome"
              aria-label="Document tabs and studio actions"
            >
              {/* Top-Left Glass Island: Brand + Document Pill Tabs */}
              <div className="glass-island island-tl">
                <button
                  type="button"
                  className="brand-lockup brand-lockup-btn"
                  title={`About NeuralChroma — The AI-Age Image Studio (v${appVersion} · GPL-3.0-or-later)`}
                  aria-label="About NeuralChroma"
                  onClick={() => setDialogs({ aboutOpen: true })}
                >
                  <img src={appIconUrl} alt="" className="brand-icon" width={22} height={22} />
                  {tabs.length === 0 && <span className="brand-mark">NeuralChroma</span>}
                </button>

                {ask && (
                  <button type="button" className="studio-pill-btn ask-chroma" data-guide="help"
                    title="Ask NeuralChroma" aria-label="Ask NeuralChroma" onClick={ask}>Ask</button>
                )}
                {updateResult?.updateAvailable &&
                  updateResult.latestVersion !== (prefs.skippedUpdateVersion ?? "") && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      style={{
                        borderRadius: 999,
                        padding: "3px 9px",
                        fontSize: 11,
                        marginRight: 4,
                        whiteSpace: "nowrap",
                      }}
                      title={`View release notes and update status for NeuralChroma v${updateResult.latestVersion}`}
                      onClick={() => setUpdateDialogOpen(true)}
                    >
                      {updateInstall.phase === "ready" ? "Update on quit" :
                        updateInstall.phase === "downloading" ? `Update ${updateInstall.percent}%` :
                        updateInstall.phase === "failed" ? "Update failed" : `✦ Update v${updateResult.latestVersion}`}
                    </button>
                  )}

                <div
                  className={`floating-tab-strip ${tabs.length === 0 ? "is-empty" : ""}`}
                  role="tablist"
                  aria-label="Open documents"
                >
                  {tabs.map((tab) => {
                    const isSelected = tab.snapshot.document === activeDocId;
                    return (
                      <div
                        key={tab.snapshot.document}
                        role="tab"
                        aria-selected={isSelected}
                        className={`doc-tab-pill ${isSelected ? "is-active" : ""}`}
                        onContextMenu={e=>{
                          if(tabs.length<2 || busyCmd || blurPreview)return;
                          e.preventDefault();
                          commands.everyday.setKeepTab(tab.snapshot.document);
                          commands.setUtility("closeOthers");
                        }}
                        onClick={() => switchActiveTab(tab.snapshot.document)}
                      >
                        <span className="tab-name">{tab.snapshot.name}</span>
                        {tab.smartParent && (
                          <span className="imported-pill" title="Save to update the parent document">{tab.smartParent.mask ? "Filter Mask" : "Contents"}</span>
                        )}
                        {!tab.smartParent && tab.snapshot.imported && (
                          <span
                            className="imported-pill"
                            title="Imported raster — Save Copy creates an XCF without altering the source image"
                          >
                            Imported
                          </span>
                        )}
                        {tab.snapshot.compatibility?.protectedOpen && (
                          <span
                            className="protected-pill"
                            title="Protected open — ordinary Save disabled"
                          >
                            Protected
                          </span>
                        )}
                        {tab.snapshot.dirty && (
                          <span
                            className="dirty-dot"
                            title="Unsaved changes"
                            aria-label="unsaved changes"
                          />
                        )}
                        {tab.snapshot.warnings.length > 0 && (
                          <button
                            type="button"
                            className="warn-pill"
                            title="View compatibility warnings"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              switchActiveTab(tab.snapshot.document);
                              setDialogs({ compatOpen: true });
                            }}
                          >
                            {tab.snapshot.warnings.length} warn
                          </button>
                        )}
                        <button
                          type="button"
                          className="tab-close-btn"
                          aria-label={`Close ${tab.snapshot.name}`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            handleRequestCloseDoc(tab.snapshot.document);
                          }}
                        >
                          <X size={11} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    className="icon-btn header-icon-btn"
                    data-guide={doc ? "new" : undefined}
                    aria-label="New Document"
                    title="New Document (⌘N)"
                    onClick={() => setDialogs({ newDocOpen: true })}
                  >
                    <Plus size={14} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Top-Right Glass Island: History, Save/Export, Search, Studio Settings */}
              <div className="glass-island island-tr">
                {doc && (
                  <>
                    <button
                      type="button"
                      className="icon-btn header-icon-btn"
                      disabled={!doc.history.canUndo}
                      aria-label={
                        doc.history.undoLabel ? `Undo ${doc.history.undoLabel}` : "Undo"
                      }
                      title={
                        doc.history.undoLabel
                          ? `Undo ${doc.history.undoLabel} (⌘Z)`
                          : "Nothing to undo"
                      }
                      data-guide="undo" onClick={() => void handleUndo()}
                    >
                      <ArrowUUpLeft size={16} weight="regular" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn header-icon-btn"
                      disabled={!doc.history.canRedo}
                      aria-label={
                        doc.history.redoLabel ? `Redo ${doc.history.redoLabel}` : "Redo"
                      }
                      title={
                        doc.history.redoLabel
                          ? `Redo ${doc.history.redoLabel} (⇧⌘Z)`
                          : "Nothing to redo"
                      }
                      data-guide="redo" onClick={() => void handleRedo()}
                    >
                      <ArrowUUpRight size={16} weight="regular" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className={`icon-btn header-icon-btn ${histogramOpen ? "is-active" : ""}`}
                      aria-label="Toggle Live RGB Histogram & Scopes"
                      aria-pressed={histogramOpen}
                      title="Live RGB Histogram, Clipping (⇧J) & Split Wipe (\)"
                      onClick={() => {
                        closeAllPopovers("histogram");
                        setHistogramOpen((v) => {
                          if (!v) void handleRefreshHistogram();
                          return !v;
                        });
                      }}
                    >
                      <ChartBar size={16} weight={histogramOpen ? "fill" : "regular"} aria-hidden="true" />
                    </button>

                    <span className="island-sep" aria-hidden="true" />

                    <button
                      type="button"
                      className="icon-btn header-icon-btn"
                      disabled={busyCmd}
                      data-guide="save" aria-label={t(activeLocale, "app.save")}
                      onClick={() => void handleSaveProject()}
                      title={
                        doc.compatibility?.protectedOpen
                          ? "Protected document — Save Copy instead"
                          : activeTab?.smartParent?.mask ? "Update filter mask in parent (⌘S)"
                          : activeTab?.smartParent ? "Update Smart Object in parent (⌘S)" : "Save project (⌘S)"
                      }
                    >
                      <FloppyDisk size={16} weight="regular" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="studio-pill-btn is-accent"
                      disabled={busyCmd}
                      onClick={() => setDialogs({ exportOpen: true })}
                      data-guide="export" title="Export PNG, TIFF, JPEG, or WebP (⌥⇧⌘W)"
                    >
                      <Export size={14} weight="bold" aria-hidden="true" />
                      <span>{t(activeLocale, "app.export")}</span>
                    </button>

                    <span className="island-sep" aria-hidden="true" />

                    <button
                      type="button"
                      className={`icon-btn header-icon-btn ${backdrop !== "checker" ? "is-active" : ""}`}
                      aria-label={`Inspection backdrop: ${backdrop}`}
                      onClick={() =>
                        setBackdrop((b) =>
                          b === "checker"
                            ? "white"
                            : b === "white"
                            ? "black"
                            : b === "black"
                            ? "garment"
                            : "checker"
                        )
                      }
                      title={`Inspection backdrop: ${backdrop} (click to cycle)`}
                    >
                      <Checkerboard size={16} weight="regular" aria-hidden="true" />
                    </button>
                    {backdrop === "garment" && (
                      <input
                        type="color"
                        className="color-well"
                        aria-label="Garment inspection color"
                        value={garmentHex}
                        onChange={(e) => setGarmentHex(e.target.value)}
                      />
                    )}
                  </>
                )}

                <button
                  type="button"
                  className={`ai-mcp-trigger ${mcpOpen ? "is-active" : ""}`}
                  onClick={() => {
                    setMcpInitialTarget(null);
                    setDialogs({ mcpOpen: true });
                  }}
                  title="AI & MCP Studio — Connect Hedra, Magnific, Higgsfield, Scenario, or any MCP server"
                >
                  <Sparkle size={14} weight="duotone" aria-hidden="true" />
                  <span>AI / MCP</span>
                  {mcpServers.filter((s) => s.cachedTools.length > 0).length > 0 && (
                    <span className="mcp-count tabular">
                      {mcpServers.filter((s) => s.cachedTools.length > 0).length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${agentHubOpen || isRecordingSkill ? "is-active" : ""}`}
                  aria-label="Open Agent Hub (Local MCP Server, Macro Skills & Provenance)"
                  title="Agent Hub · Local MCP Server, Macro Skill Recorder & C2PA Provenance"
                  onClick={() => {
                    setAgentHubTab("mcp");
                    setDialogs({ agentHubOpen: true });
                  }}
                >
                  <PlugsConnected size={16} weight={isRecordingSkill ? "fill" : "regular"} color={isRecordingSkill ? "#F87171" : undefined} aria-hidden="true" />
                </button>

                {doc && (
                  <button
                    type="button"
                    className={`icon-btn header-icon-btn ${variantSheetOpen ? "is-active" : ""}`}
                    aria-label="Open A/B Visual Variant Contact Sheet"
                    title="A/B Visual Variant Contact Sheet (4-Way Look Branching)"
                    onClick={() => setDialogs({ variantSheetOpen: true })}
                  >
                    <SquaresFour size={16} weight={variantSheetOpen ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                )}

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${agentMode ? "is-active" : ""}`}
                  aria-label="Toggle Computer-Use Agent Mode (Set-of-Mark, ⇧⌘A)"
                  title="Computer-Use Agent Mode · Set-of-Mark Tags & Deterministic UI (⇧⌘A)"
                  onClick={() => setAgentMode((v) => !v)}
                >
                  <Robot size={16} weight={agentMode ? "fill" : "regular"} color={agentMode ? "#FACC15" : undefined} aria-hidden="true" />
                </button>

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${voiceListening ? "is-active" : ""}`}
                  aria-label="Toggle Push-to-Talk Voice Studio (⇧⌘V)"
                  title="Push-to-Talk Voice Studio (⇧⌘V)"
                  onClick={handleToggleVoiceStudio}
                >
                  <Microphone size={16} weight={voiceListening ? "fill" : "regular"} color={voiceListening ? "#38BDF8" : undefined} aria-hidden="true" />
                </button>

                <div className="workspace-trigger-wrap">
                  <button
                    ref={workspaceTriggerRef}
                    type="button"
                    className={`studio-pill-btn ws-trigger-btn ${workspaceMenuOpen ? "is-active" : ""}`}
                    aria-expanded={workspaceMenuOpen}
                    onClick={() => {
                      closeAllPopovers("workspace");
                      setWorkspaceMenuOpen((o) => !o);
                    }}
                    title="Switch curated workspace, Compact Pro mode, or reset panels"
                  >
                    <Layout size={14} weight="regular" aria-hidden="true" />
                    <span className="ws-trigger-label">
                      {(prefs.workspacePreset ?? "essentials") === "design"
                        ? "Design"
                        : (prefs.workspacePreset ?? "essentials").charAt(0).toUpperCase() +
                          (prefs.workspacePreset ?? "essentials").slice(1)}
                    </span>
                  </button>
                  <WorkspacePopover
                    open={workspaceMenuOpen}
                    preset={prefs.workspacePreset ?? "essentials"}
                    density={prefs.density ?? "comfortable"}
                    layoutLocked={prefs.layoutLocked ?? false}
                    autoExpandLayer={prefs.autoExpandLayer ?? true}
                    reducedGlass={reducedGlass}
                    panels={panelVisibility}
                    triggerRef={workspaceTriggerRef}
                    onClose={() => setWorkspaceMenuOpen(false)}
                    onSelectPreset={handleSelectWorkspacePreset}
                    onChangeDensity={(density: UiDensity) =>
                      updatePrefs((p) => ({ ...p, density }))
                    }
                    onToggleLayoutLocked={() =>
                      updatePrefs((p) => ({ ...p, layoutLocked: !p.layoutLocked }))
                    }
                    onToggleAutoExpand={() =>
                      updatePrefs((p) => ({
                        ...p,
                        autoExpandLayer: p.autoExpandLayer === false,
                      }))
                    }
                    onToggleReducedGlass={() => setReducedGlass((v) => !v)}
                    onReportGpuBug={() => openBugReport({ category: "gpu" })}
                    onTogglePanel={(key) =>
                      setPanelVisibility((prev) => ({ ...prev, [key]: !prev[key] }))
                    }
                    savedLayouts={<SavedLayouts layout={{panel:panelVisibility,tool:chosenTool,bottom:bottomTab,telemetry:showTelemetry,settings:layoutPrefs(prefs)}}
                      apply={layout=>{
                        setFocusMode(false);
                        setPanelVisibility(layout.panel);
                        setTool(layout.tool);
                        setBottomTab(layout.bottom);
                        setShowTelemetry(layout.telemetry);
                        updatePrefs(p=>({...p,...layoutPrefs(layout.settings)}));
                        setWorkspaceMenuOpen(false);
                        announce("Workspace restored");
                      }}/>}
                    onResetWorkspace={handleResetWorkspace}
                  />
                </div>

                <button
                  type="button"
                  data-guide="commands" className="search-pill-btn"
                  onClick={() => setPaletteOpen(true)}
                  title="Find any command, tool, or effect (⌘K)"
                >
                  <MagnifyingGlass size={13} weight="regular" aria-hidden="true" />
                  <span>Search</span>
                  <kbd>⌘K</kbd>
                </button>

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${focusMode ? "is-active" : ""}`}
                  aria-label="Toggle Focus Mode"
                  aria-pressed={focusMode}
                  onClick={() => setFocusMode((v) => !v)}
                  title="Toggle Focus Mode (hide/show docks)"
                >
                  {focusMode ? (
                    <CornersIn size={16} weight="regular" aria-hidden="true" />
                  ) : (
                    <CornersOut size={16} weight="regular" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label={`Appearance theme: ${prefs.theme}`}
                  onClick={() =>
                    updatePrefs((p) => ({
                      ...p,
                      theme:
                        p.theme === "dark"
                          ? "light"
                          : p.theme === "light"
                          ? "system"
                          : "dark",
                    }))
                  }
                  title={`Theme: ${prefs.theme} (click to cycle)`}
                >
                  {prefs.theme === "dark" ? (
                    <Moon size={16} weight="regular" aria-hidden="true" />
                  ) : prefs.theme === "light" ? (
                    <Sun size={16} weight="regular" aria-hidden="true" />
                  ) : (
                    <Desktop size={16} weight="regular" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${showTelemetry ? "is-active" : ""}`}
                  aria-label="Toggle performance telemetry"
                  aria-pressed={showTelemetry}
                  onClick={() => setShowTelemetry((v) => !v)}
                  title="Live WebGL & Worker Telemetry"
                >
                  <Sliders size={16} weight="regular" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label="Open NeuralChroma Complete Manual"
                  onClick={() => setManualOpen(true)}
                  title="NeuralChroma Complete Manual and A–Z Index (F1)"
                >
                  <BookOpenText size={16} weight="duotone" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label={t(activeLocale, "app.shortcuts")}
                  onClick={() => setKeyboardHelpOpen(true)}
                  title={`${t(activeLocale, "app.shortcuts")} (?)`}
                >
                  <Question size={16} weight="regular" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label="Diagnostics and Engine Inventory"
                  onClick={() => setDialogs({ diagnosticsOpen: true })}
                  title="Diagnostics, Engine Inventory & Commands"
                >
                  <Info size={16} weight="regular" aria-hidden="true" />
                </button>
              </div>
            </header>

            {/* Floating Safe Mode & Action Notifications */}
            {safeMode?.active && (
              <div className="floating-alert-stack">
                <div className="safe-mode-banner floating-pill-banner" role="status">
                  <div>
                    <strong>{t(activeLocale, "app.safeModeTitle")}</strong>{" "}
                    <span>{t(activeLocale, "app.safeModeBody")}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      void resetSafeMode()
                        .then((sm) => {
                          setSafeMode(sm);
                          void getWorkspacePrefs().then(setPrefs).catch(() => {});
                          void getAssistConfig().then(setAssistConfig).catch(() => {});
                          announce("Exited Safe Mode and restored saved workspace preferences");
                        })
                        .catch(() => {});
                    }}
                  >
                    {t(activeLocale, "app.exitSafeMode")}
                  </button>
                </div>
              </div>
            )}

            {banner && (
              <div
                className="floating-alert-stack"
                role="region"
                aria-label="Notifications"
              >
                <div
                  role={banner.severity === "error" ? "alert" : "status"}
                  className={`action-banner floating-pill-banner is-${banner.severity}`}
                >
                  <span className="banner-msg" title={banner.details}>{banner.message}</span>
                  <div className="banner-actions">
                    {banner.visionConflict && (
                      <>
                        {!banner.visionConflict.sourceClosed ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() =>
                                void handleResolveVisionConflict(
                                  "place-as-layer",
                                  banner.visionConflict!
                                )
                              }
                            >
                              Place as New Layer
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              onClick={() =>
                                void handleResolveVisionConflict(
                                  "rerun",
                                  banner.visionConflict!
                                )
                              }
                            >
                              Re-run on Latest
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() =>
                              void handleResolveVisionConflict(
                                "open-as-document",
                                banner.visionConflict!
                              )
                            }
                          >
                            Open as New Document
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() =>
                            void handleResolveVisionConflict(
                              "discard",
                              banner.visionConflict!
                            )
                          }
                        >
                          Discard
                        </button>
                      </>
                    )}
                    {banner.mcpStalePlacement && (
                      <>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            const pending = banner.mcpStalePlacement!;
                            setBanner(null);
                            void handleInsertMcpAssetAsLayer(
                              pending.job,
                              pending.asset,
                              pending.masked,
                              pending.recipeHint,
                              true
                            );
                          }}
                        >
                          Place on Latest Anyway
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => {
                            setBanner(null);
                            announce("Discarded stale AI placement");
                          }}
                        >
                          Discard
                        </button>
                      </>
                    )}
                    {banner.openDocId && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                          const id = banner.openDocId!;
                          setBanner(null);
                          switchActiveTab(id);
                        }}
                      >
                        Switch to Tab
                      </button>
                    )}
                    {banner.unlockTarget && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() =>
                          void handleSetLockContent(
                            banner.unlockTarget!.layerId,
                            banner.unlockTarget!.component,
                            false
                          )
                        }
                      >
                        Unlock {banner.unlockTarget.label}
                      </button>
                    )}
                    {banner.addAlphaLayerId && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() =>
                          void handleAddAlphaChannel(banner.addAlphaLayerId!)
                        }
                      >
                        Enable Transparency
                      </button>
                    )}
                    {banner.offerSaveCopy && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleSaveCopy()}
                      >
                        Save Converted Copy…
                      </button>
                    )}
                    {banner.code === "ENGINE_EXITED" && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleRestartWorker()}
                      >
                        Restart Engine
                      </button>
                    )}
                    {(banner.severity === "error" || banner.code === "ENGINE_EXITED") && (
                      <button
                        type="button"
                        className="btn btn-secondary banner-report-btn"
                        title="Report this error with anonymized system & GPU diagnostics"
                        onClick={() =>
                          openBugReport({
                            category: banner.code === "ENGINE_EXITED" ? "crash" : "ux",
                            title: banner.message.slice(0, 72),
                            summary: `Encountered error in NeuralChroma:\n\n> ${banner.message}`,
                          })
                        }
                      >
                        Report…
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn mini-btn"
                      aria-label="Dismiss notification"
                      onClick={() => {
                        setTabs((tabs) => tabs.map((tab) =>
                          tab.importWarning && (tab.importWarning === banner || banner.importWarnings?.includes(tab.importWarning))
                            ? { ...tab, importWarning: undefined } : tab
                        ));
                        if (banner.visionConflict) {
                          void localVisionResolveConflict({
                            resolution: "discard",
                            document: banner.visionConflict.document,
                            incarnation: banner.visionConflict.incarnation,
                            expectedSession: banner.visionConflict.session,
                            layerId: banner.visionConflict.layerId,
                            action: banner.visionConflict.action,
                            candidatePath: banner.visionConflict.candidatePath,
                            invertMask: banner.visionConflict.invertMask,
                          }).catch(() => {});
                        }
                        setBanner(null);
                      }}
                    >
                      <X size={13} weight="bold" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Floating Left Studio Tool Island (hidden on Welcome screen, Focus Mode, or when toggled off) */}
            {doc && !focusMode && panelVisibility.toolDock && (
              <nav
                ref={(el) => {
                  regionRefs.current[1] = el;
                }}
                tabIndex={-1}
                role="toolbar"
                aria-orientation="vertical"
                className="tool-rail floating-tool-island"
                aria-label="Editing tools"
              >
                <div className="tool-cluster is-group-select" role="group" aria-label="Select, transform, and shapes">
                  <button
                    type="button"
                    data-som="T1"
                    className={`tool-btn ${tool === "move" ? "is-active" : ""}`}
                    aria-label="Select and Transform tool (V)"
                    aria-pressed={tool === "move"}
                    onClick={() => setTool("move")}
                    {...hoverToolProps("move")}
                  >
                    <Cursor size={18} weight={tool === "move" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T2"
                    className={`tool-btn ${tool === "shape" ? "is-active" : ""}`}
                    aria-label="Shapes and Arrows tool (U)"
                    aria-pressed={tool === "shape"}
                    onClick={() => setTool("shape")}
                    {...hoverToolProps("shape")}
                  >
                    <Shapes size={18} weight={tool === "shape" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T3"
                    className={`tool-btn ${tool === "crop" ? "is-active" : ""}`}
                    data-guide="crop" aria-label="Crop tool (C)"
                    aria-pressed={tool === "crop"}
                    onClick={() => setTool("crop")}
                    {...hoverToolProps("crop")}
                  >
                    <Crop size={18} weight={tool === "crop" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-select" role="group" aria-label="Selections">
                  <button
                    type="button"
                    data-som="T4"
                    className={`tool-btn ${tool === "rect-select" || tool === "ellipse-select" ? "is-active" : ""}`}
                    aria-label="Marquee Select — Rectangle / Ellipse (M)"
                    aria-pressed={tool === "rect-select" || tool === "ellipse-select"}
                    onClick={() =>
                      setTool((cur) => (cur === "rect-select" ? "ellipse-select" : "rect-select"))
                    }
                    {...hoverToolProps(tool === "ellipse-select" ? "ellipse-select" : "rect-select")}
                  >
                    {tool === "ellipse-select" ? (
                      <Circle size={18} weight="bold" aria-hidden="true" />
                    ) : (
                      <Selection size={18} weight={tool === "rect-select" ? "bold" : "regular"} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    data-som="T5"
                    className={`tool-btn ${tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso" ? "is-active" : ""}`}
                    data-guide="lasso" aria-label="Lasso Select — Freehand / Polygonal (L)"
                    aria-pressed={tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso"}
                    onClick={() =>
                      setTool(cur => cur === "lasso" ? "poly-lasso" : cur === "poly-lasso" ? "magnetic-lasso" : "lasso")
                    }
                    {...hoverToolProps(tool === "poly-lasso" || tool === "magnetic-lasso" ? tool : "lasso")}
                  >
                    <Lasso size={18} weight={tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T6"
                    className={`tool-btn ${(tool === "wand" || tool === "object-select" || tool === "quick-select" || tool === "refine-edge") ? "is-active" : ""}`}
                    aria-label="Magic Wand, Quick Selection and Object Selection (W, Shift+W)"
                    aria-pressed={(tool === "wand" || tool === "object-select" || tool === "quick-select" || tool === "refine-edge")}
                    onClick={() => setTool(cur => cur === "wand" ? "quick-select" : cur === "quick-select" ? "object-select" : "wand")}
                    {...hoverToolProps(tool === "quick-select" || tool === "object-select" || tool === "refine-edge" ? tool : "wand")}
                  >
                    <MagicWand size={18} weight={(tool === "wand" || tool === "object-select" || tool === "quick-select" || tool === "refine-edge") ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-paint" role="group" aria-label="Paint and retouch">
                  <button
                    type="button"
                    data-som="T7"
                    className={`tool-btn ${tool === "brush" ? "is-active" : ""}`}
                    data-guide="brush" aria-label="Paintbrush tool (B)"
                    aria-pressed={tool === "brush"}
                    onClick={() => setTool("brush")}
                    {...hoverToolProps("brush")}
                  >
                    <PaintBrush size={18} weight={tool === "brush" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T8"
                    className={`tool-btn ${tool === "eraser" ? "is-active" : ""}`}
                    aria-label="Eraser tool (E)"
                    aria-pressed={tool === "eraser"}
                    onClick={() => setTool("eraser")}
                    {...hoverToolProps("eraser")}
                  >
                    <Eraser size={18} weight={tool === "eraser" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T9"
                    className={`tool-btn ${tool === "pencil" ? "is-active" : ""}`}
                    aria-label="Pencil tool (P)"
                    aria-pressed={tool === "pencil"}
                    onClick={() => setTool("pencil")}
                    {...hoverToolProps("pencil")}
                  >
                    <PencilSimple size={18} weight={tool === "pencil" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T10"
                    className={`tool-btn ${tool === "clone" ? "is-active" : ""}`}
                    aria-label="Clone Stamp tool (S)"
                    aria-pressed={tool === "clone"}
                    onClick={() => setTool("clone")}
                    {...hoverToolProps("clone")}
                  >
                    <Stamp size={18} weight={tool === "clone" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T11"
                    className={`tool-btn ${tool === "heal" ? "is-active" : ""}`}
                    aria-label="Healing Brush tool (J)"
                    aria-pressed={tool === "heal"}
                    onClick={() => setTool("heal")}
                    {...hoverToolProps("heal")}
                  >
                    <Bandaids size={18} weight={tool === "heal" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T12"
                    className={`tool-btn ${tool === "dodge" || tool === "burn" ? "is-active" : ""}`}
                    aria-label="Dodge & Burn tool (O)"
                    aria-pressed={tool === "dodge" || tool === "burn"}
                    onClick={() =>
                      setTool((cur) => (cur === "dodge" ? "burn" : "dodge"))
                    }
                    {...hoverToolProps(tool === "burn" ? "burn" : "dodge")}
                  >
                    <Drop size={18} weight={tool === "dodge" || tool === "burn" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T13"
                    className={`tool-btn ${tool === "smudge" ? "is-active" : ""}`}
                    aria-label="Smudge tool (R)"
                    aria-pressed={tool === "smudge"}
                    onClick={() => (setMixerFlow(0),setTool("smudge"))}
                    {...hoverToolProps("smudge")}
                  >
                    <Fingerprint size={18} weight={tool === "smudge" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T14"
                    data-guide="gradient"
                    className={`tool-btn ${tool === "bucket" || tool === "gradient" ? "is-active" : ""}`}
                    aria-label="Paint Bucket & Gradient tool (G)"
                    aria-pressed={tool === "bucket" || tool === "gradient"}
                    onClick={() =>
                      setTool((cur) => (cur === "bucket" ? "gradient" : "bucket"))
                    }
                    {...hoverToolProps(tool === "gradient" ? "gradient" : "bucket")}
                  >
                    {tool === "gradient" ? (
                      <Gradient size={18} weight="fill" aria-hidden="true" />
                    ) : (
                      <PaintBucket size={18} weight={tool === "bucket" ? "fill" : "regular"} aria-hidden="true" />
                    )}
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-vector" role="group" aria-label="Vector, type, and color">
                  <button
                    type="button"
                    data-som="T15"
                    className={`tool-btn ${tool === "pen" ? "is-active" : ""}`}
                    aria-label="Pen Vector Path tool (N)"
                    aria-pressed={tool === "pen"}
                    onClick={() => setTool("pen")}
                    {...hoverToolProps("pen")}
                  >
                    <PenNib size={18} weight={tool === "pen" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T16"
                    className={`tool-btn ${tool === "text" ? "is-active" : ""}`}
                    data-guide="text" aria-label="Live Type tool (T)"
                    aria-pressed={tool === "text"}
                    onClick={() => setTool("text")}
                    {...hoverToolProps("text")}
                  >
                    <TextT size={18} weight={tool === "text" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T17"
                    className={`tool-btn ${tool === "eyedropper" ? "is-active" : ""}`}
                    aria-label="Eyedropper tool (I)"
                    aria-pressed={tool === "eyedropper"}
                    onClick={() => setTool("eyedropper")}
                    {...hoverToolProps("eyedropper")}
                  >
                    <Eyedropper size={18} weight={tool === "eyedropper" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-view" role="group" aria-label="Viewport navigation">
                  <button
                    type="button"
                    data-som="T18"
                    className={`tool-btn ${tool === "hand" ? "is-active" : ""}`}
                    data-guide="hand" aria-label="Hand pan tool (H) — double-click to Fit canvas"
                    aria-pressed={tool === "hand"}
                    onClick={() => setTool("hand")}
                    onDoubleClick={() => {
                      controllerRef.current?.fitToViewport();
                      announce("Fit canvas to window");
                    }}
                    {...hoverToolProps("hand")}
                  >
                    <Hand size={18} weight={tool === "hand" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T19"
                    className={`tool-btn ${tool === "zoom" ? "is-active" : ""}`}
                    data-guide="zoom" aria-label="Zoom tool (Z) — double-click for 100% actual pixels"
                    aria-pressed={tool === "zoom"}
                    onClick={() => setTool("zoom")}
                    onDoubleClick={() => {
                      controllerRef.current?.setActualPixels();
                      announce("Zoom 100% actual pixels");
                    }}
                    {...hoverToolProps("zoom")}
                  >
                    <MagnifyingGlass size={18} weight={tool === "zoom" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                {/* Overlapping Foreground / Background Swatch Well */}
                <div className="rail-swatch-well">
                  <button
                    type="button"
                    className="rail-bg-swatch"
                    style={{ backgroundColor: secondaryColor }}
                    aria-label={`Swap with background color ${secondaryColor} (X)`}
                    title="Swap Foreground / Background (X)"
                    onClick={swapColors}
                  />
                  <button
                    ref={colorTriggerRef}
                    type="button"
                    className="rail-fg-swatch"
                    style={{ backgroundColor: brushColor }}
                    data-guide="foreground" aria-label={`Open Color Studio (foreground ${brushColor})`}
                    title={`Foreground ${brushColor} · Click for Color Studio`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      closeAllPopovers("color");
                      setHoveredTool(null);
                      setColorPickerOpen((v) => !v);
                    }}
                  />
                </div>
              </nav>
            )}

            {/* Hoisted Color Studio Popover (escapes tool-island z-index: 30 stacking context!) */}
            {doc && (
              <ColorPickerPopover
                open={colorPickerOpen}
                color={brushColor}
                secondaryColor={secondaryColor}
                isMaskTarget={isTargetMask}
                recentColors={recentColors}
                triggerRef={colorTriggerRef}
                onPreview={(hex) => setBrushColor(hex.toLowerCase())}
                onChange={selectBrushColor}
                onSwap={swapColors}
                onResetBW={resetColorsBW}
                onActivateEyedropper={() => setTool("eyedropper")}
                onClose={() => setColorPickerOpen(false)}
              />
            )}

            {/* Visual Demonstration Tooltip for Left Tool Dock */}
            {doc && !focusMode && panelVisibility.toolDock && !colorPickerOpen && (
              <ToolDockTooltip overrides={commands.shortcutEditor.overrides}
                tool={hoveredTool?.tool ?? null}
                topPx={hoveredTool?.topPx ?? 80}
              />
            )}

            {/* Actionable On-Canvas Unstuck Coach + Mask & Selection State Pills */}
            {doc && (
              <CanvasUnstuckBanner
                notice={unstuckNotice}
                maskState={
                  isTargetMask && activeLayer
                    ? {
                        layerName: activeLayer.name,
                        showingMask: !!activeLayer.showMask,
                        onSwitchToPixels: () =>
                          handleSelectTarget({
                            layerId: activeLayer.id,
                            component: "layer",
                          }),
                        onTogglePreviewMask: () =>
                          void handleToggleShowMask(
                            activeLayer.id,
                            !activeLayer.showMask
                          ),
                      }
                    : null
                }
                selectionState={
                  doc.selection && !doc.selection.empty
                    ? {
                        width: doc.selection.width,
                        height: doc.selection.height,
                        onDeselect: () => void handleSelectAction("select.clear"),
                        onInvert: () => void handleSelectAction("select.invert"),
                        onOutline: () => void handleStrokeSelection(),
                        onLiftToLayer: () =>
                          void handleMoveSelectionContent(0, 0, false, true),
                      }
                    : null
                }
                onDismissNotice={() => setUnstuckNotice(null)}
              />
            )}

            {/* Floating Bottom-Center Single Contextual Task Bar */}
            {doc && panelVisibility.toolHud && (() => {
              const hasActiveSelection = Boolean(doc.selection && !doc.selection.empty);
              const effectiveSelectionMode = resolveEffectiveSelectionOp(
                selectionMode,
                shiftHeld,
                altHeld,
                hasActiveSelection
              );
              const selectionModOverridden = effectiveSelectionMode !== selectionMode;
              const effectiveZoomMode = resolveEffectiveZoomMode(zoomMode, altHeld);
              const zoomModOverridden = effectiveZoomMode !== zoomMode;
              return (
              <div
                className={`bottom-tool-hud ${inlineAiOpen ? "has-inline-ai" : ""} ${
                  !inlineAiOpen && !maskEditor && hasActiveSelection ? "has-selection-stack" : ""
                } ${!focusMode && panelVisibility.inspector ? "with-inspector" : ""}`}
                role="region"
                aria-label="Active tool options"
              >
                {!inlineAiOpen && !maskEditor && hasActiveSelection && (
                  <div className="glass-island context-pill is-selection-pill">
                    {activeLayer && activeLayer.kind!=="group" && <button type="button" className="pill-toggle"
                      disabled={busyCmd} onClick={()=>setDialogs({ selectMaskOpen: true })} title="Preview this selection as a layer mask">Select and Mask…</button>}
                    {tool !== "refine-edge" && <button type="button" className="pill-toggle" disabled={busyCmd}
                      onClick={() => runWorkflowCommand("tool.refineEdge")}>Refine Edge Brush</button>}
                    <button type="button" className="pill-toggle" disabled={busyCmd}
                      onClick={() => runWorkflowCommand("select.quickMask")} title="Paint the selection (Q)">Quick Mask</button>
                    <button type="button" className="pill-toggle" disabled={busyCmd}
                      onClick={() => runWorkflowCommand("select.save")}>Save Selection…</button>
                    <button
                      type="button"
                      className="studio-pill-btn ai-mcp-trigger"
                      disabled={busyCmd}
                      onClick={() => {
                        setInlineAiScope("selection");
                        setInlineAiOpen(true);
                      }}
                      title="Generative Fill or Edit inside this selection using your connected MCP (⌘/)"
                    >
                      <Sparkle size={13} weight="fill" aria-hidden="true" />
                      <span>Generative Fill</span>
                    </button>
                    <button
                      type="button"
                      className="studio-pill-btn is-accent"
                      disabled={!activeLayer || activeLayer.hasMask || busyCmd}
                      onClick={() => void handleMaskBackground()}
                    >
                      Mask Background
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      title="Feather selection…"
                      onClick={() => openWorkflow("feather")}
                    >
                      Feather
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      title="Expand selection…"
                      onClick={() => openWorkflow("grow")}
                    >
                      Grow
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      title="Contract selection…"
                      onClick={() => openWorkflow("shrink")}
                    >
                      Shrink
                    </button>
                    {assistConfig.enabled && (
                      <button
                        type="button"
                        className="studio-pill-btn"
                        disabled={busyCmd}
                        onClick={() => {
                          void listAssistJobs().then(setAssistJobs).catch(() => {});
                          setDialogs({ assistOpen: true });
                        }}
                      >
                        Repair…
                      </button>
                    )}
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      onClick={() => void handleSelectAction("select.clear")}
                    >
                      Deselect
                    </button>
                  </div>
                )}

                <div className="bottom-tool-hud-row">
                {!inlineAiOpen && (
                  <>
                {(tool === "brush" ||
                  tool === "eraser" ||
                  tool === "pencil" ||
                  tool === "clone" ||
                  tool === "heal" ||
                  tool === "dodge" ||
                  tool === "burn" ||
                  tool === "smudge") && (
                  <div className="glass-island context-pill">
                    {tool === "dodge" || tool === "burn" ? (
                      <div className="segmented-mini" role="group" aria-label="Dodge or Burn mode">
                        <button
                          type="button"
                          className={tool === "dodge" ? "is-active" : ""}
                          onClick={() => setTool("dodge")}
                        >
                          Dodge
                        </button>
                        <button
                          type="button"
                          className={tool === "burn" ? "is-active" : ""}
                          onClick={() => setTool("burn")}
                        >
                          Burn
                        </button>
                      </div>
                    ) : (
                      <span className="context-tool-name">
                        {tool === "eraser"
                          ? "Eraser"
                          : tool === "pencil"
                          ? "Pencil"
                          : tool === "smudge"
                          ? "Smudge"
                          : tool === "clone"
                          ? cloneSource
                            ? `Clone (${cloneSource.x}, ${cloneSource.y})`
                            : "Clone · ⌥Click"
                          : tool === "heal"
                          ? cloneSource
                            ? `Heal (${cloneSource.x}, ${cloneSource.y})`
                            : "Heal · ⌥Click"
                          : "Brush"}
                      </span>
                    )}
                    {(tool === "brush" || tool === "eraser") && (
                      <button type="button" className="pill-toggle brush-library-trigger" onClick={openBrushLibrary}
                        title={currentBrush ? currentBrush.pack + " · " + currentBrush.name : "Brush Library · import Photoshop brushes"}>
                        {currentBrush && <img src={currentBrush.dataUrl} alt="" width={20} height={20} />}
                        <span>{currentBrush?.name || "Brush Library…"}</span>
                      </button>
                    )}
                    {(tool === "brush" || tool === "pencil") && !maskEditor && !isTargetMask && doc?.colorProfile?.isRgb &&
                      <select aria-label="Paint channel" className="pill-toggle" value={rgbChannel}
                        title="Paint all channels or only the selected component of existing pixels. Choose white to increase, black to decrease."
                        style={{ width: 72, color: rgbChannel === "rgb" ? undefined : "var(--ink-warning)" }}
                        onChange={event => setRgbChannel(event.target.value)}>
                        <option value="rgb">RGB</option>
                        <option value="red">Red</option>
                        <option value="green">Green</option>
                        <option value="blue">Blue</option>
                      </select>}
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-brush-size"
                        label="Size"
                        min={1}
                        max={1000}
                        step={1}
                        defaultValue={28}
                        unit=" px"
                        compact
                        value={brushSize}
                        onChange={(v) => setBrushSize(Math.round(v))}
                      />
                    </div>
                    {tool !== "pencil" && !(currentBrush?.sampled && (tool === "brush" || tool === "eraser")) && (
                      <div className="context-slider-slot">
                        <StudioSlider
                          id="opt-hardness"
                          label="Hard"
                          min={0.05}
                          max={1}
                          step={0.05}
                          defaultValue={0.6}
                          compact
                          value={brushHardness}
                          formatValue={(v) => `${Math.round(v * 100)}%`}
                          onChange={setBrushHardness}
                        />
                      </div>
                    )}
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-brush-opacity"
                        label="Opacity"
                        min={0.01}
                        max={1}
                        step={0.01}
                        defaultValue={1}
                        compact
                        value={brushOpacity}
                        formatValue={(v) => `${Math.round(v * 100)}%`}
                        onChange={setBrushOpacity}
                      />
                    </div>
                    {(tool === "dodge" || tool === "burn") && (
                      <>
                        <div className="segmented-mini" role="group" aria-label="Tonal range">
                          {(
                            [
                              ["shadows", "Shad"],
                              ["midtones", "Mid"],
                              ["highlights", "High"],
                            ] as const
                          ).map(([r, lbl]) => (
                            <button
                              key={r}
                              type="button"
                              className={dodgeRange === r ? "is-active" : ""}
                              onClick={() => setDodgeRange(r)}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                        <div className="context-slider-slot is-narrow">
                          <StudioSlider
                            id="opt-dodge-exp"
                            label="Exp"
                            min={1}
                            max={100}
                            step={1}
                            defaultValue={50}
                            unit="%"
                            compact
                            value={dodgeExposure}
                            onChange={(v) => setDodgeExposure(Math.round(v))}
                          />
                        </div>
                      </>
                    )}
                    {tool === "smudge" && (
                      <div style={{display:"flex", gap:12, alignItems:"center"}}><div className="context-slider-slot is-narrow">
                        <StudioSlider
                          id="opt-smudge-rate"
                          label="Wet"
                          min={1}
                          max={100}
                          step={1}
                          defaultValue={50}
                          unit="%"
                          compact
                          value={smudgeRate}
                          onChange={(v) => setSmudgeRate(Math.round(v))}
                        />
                        </div><div className="context-slider-slot is-narrow">
                        <StudioSlider id="mixer-flow" label="Paint mix" min={0} max={100} step={1}
                          defaultValue={0} unit="%" compact value={mixerFlow} onChange={setMixerFlow}/>
                        </div><div className="context-slider-slot is-narrow" title="Distance until the brush runs out of fresh color. Set to zero for continuous paint.">
                        <StudioSlider id="mixer-load" label="Load" min={0} max={2000} step={10}
                          defaultValue={0} unit="px" compact value={mixerLoad} onChange={setMixerLoad}/>
                      </div></div>
                    )}
                    {tool === "heal" && <div className="segmented-mini" role="group" aria-label="Repair tools">
                      <button type="button" onClick={() => runWorkflowCommand("tool.patch")}>Patch</button>
                      <button type="button" onClick={() => runWorkflowCommand("tool.contentMove")}>Content-Aware Move</button>
                    </div>}
                    {(tool === "clone" || tool === "heal") && <>
                      <select aria-label="Retouch source" value={sampling.merged?"all":"current"}
                        onChange={e=>setSampling({...sampling,merged:e.target.value==="all"})}>
                        <option value="current">Current Layer</option><option value="all">All Visible</option>
                      </select>
                      <button className="pill-toggle" disabled={busyCmd} onClick={()=>{setSampling({...sampling,merged:true}); void workspace.handleCreateLayer("layer")}}>New Retouch Layer</button>
                    </>}
                    {(tool === "clone" || tool === "heal") && (
                      <button
                        type="button"
                        className={`pill-toggle ${cloneAligned ? "is-active" : ""}`}
                        aria-pressed={cloneAligned}
                        onClick={() => setCloneAligned((v) => !v)}
                        title="Keep clone/heal offset aligned across strokes"
                      >
                        Aligned
                      </button>
                    )}
                    <button
                      type="button"
                      className={`pill-toggle ${pressureToOpacity ? "is-active" : ""}`}
                      aria-pressed={pressureToOpacity}
                      onClick={() => setPressureToOpacity((v) => !v)}
                      title="Map pen pressure to stroke opacity"
                    >
                      Pressure
                    </button>
                    {(tool === "brush" || tool === "pencil") && (
                      <button
                        type="button"
                        className="color-pill-trigger"
                        onClick={() => {
                          closeAllPopovers("color");
                          setColorPickerOpen((v) => !v);
                        }}
                        aria-label={`Open color studio (current ${brushColor})`}
                      >
                        <span
                          className="color-pill-dot"
                          style={{ backgroundColor: brushColor }}
                        />
                        <span className="tabular">{brushColor.toUpperCase()}</span>
                      </button>
                    )}
                  </div>
                )}

                {tool === "move" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Select</span>
                    <div className="segmented-mini" role="group" aria-label="Targeting mode">
                      <button
                        type="button"
                        className={moveTargetMode === "auto" ? "is-active" : ""}
                        title="Click any layer to select and move (drag inside selection to move pixels)"
                        onClick={() => setMoveTargetMode("auto")}
                      >
                        Auto
                      </button>
                      <button
                        type="button"
                        className={moveTargetMode === "active-layer" ? "is-active" : ""}
                        title="Always move the currently active layer"
                        onClick={() => setMoveTargetMode("active-layer")}
                      >
                        Layer
                      </button>
                      {doc.selection && !doc.selection.empty && (
                        <>
                          <button
                            type="button"
                            className={moveTargetMode === "selection-pixels" ? "is-active" : ""}
                            title="Drag inside selection to move selected pixels"
                            onClick={() => setMoveTargetMode("selection-pixels")}
                          >
                            Pixels
                          </button>
                          <button
                            type="button"
                            className={moveTargetMode === "selection-outline" ? "is-active" : ""}
                            title="Move only the dashed selection outline"
                            onClick={() => setMoveTargetMode("selection-outline")}
                          >
                            Outline
                          </button>
                        </>
                      )}
                    </div>
                    <span className="island-sep" aria-hidden="true" />
                    <div className="align-btn-bar" role="group" aria-label="Align and distribute">
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Left"
                        aria-label="Align Left"
                        onClick={() => void handleAlignLayers("left")}
                      >
                        <AlignLeftSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Horizontal Center"
                        aria-label="Align Horizontal Center"
                        onClick={() => void handleAlignLayers("centerH")}
                      >
                        <AlignCenterHorizontalSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Right"
                        aria-label="Align Right"
                        onClick={() => void handleAlignLayers("right")}
                      >
                        <AlignRightSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Top"
                        aria-label="Align Top"
                        onClick={() => void handleAlignLayers("top")}
                      >
                        <AlignTopSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Vertical Center"
                        aria-label="Align Vertical Center"
                        onClick={() => void handleAlignLayers("centerV")}
                      >
                        <AlignCenterVerticalSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Bottom"
                        aria-label="Align Bottom"
                        onClick={() => void handleAlignLayers("bottom")}
                      >
                        <AlignBottomSimple size={14} aria-hidden="true" />
                      </button>
                      {selectedIds.length >= 3 && (
                        <>
                          <button
                            type="button"
                            className="icon-btn mini-btn"
                            disabled={busyCmd}
                            title="Distribute Horizontally"
                            aria-label="Distribute Horizontally"
                            onClick={() => void handleAlignLayers("distributeH")}
                          >
                            <ArrowsHorizontal size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn mini-btn"
                            disabled={busyCmd}
                            title="Distribute Vertically"
                            aria-label="Distribute Vertically"
                            onClick={() => void handleAlignLayers("distributeV")}
                          >
                            <ArrowsVertical size={14} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {tool === "shape" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Shape</span>
                    <div className="segmented-mini" role="group" aria-label="Shape type">
                      {(
                        [
                          ["rect", "Rectangle", <Rectangle key="r" size={13} />],
                          ["rounded-rect", "Rounded Rectangle", <SquareHalf key="rr" size={13} />],
                          ["ellipse", "Ellipse", <Circle key="e" size={13} />],
                          ["line", "Line", <LineSegment key="l" size={13} />],
                          ["arrow", "Arrow", <ArrowUpRight key="a" size={13} />],
                        ] as Array<[ShapeKind, string, React.ReactNode]>
                      ).map(([k, title, icon]) => (
                        <button
                          key={k}
                          type="button"
                          className={shapeConfig.kind === k ? "is-active" : ""}
                          title={title}
                          aria-label={title}
                          onClick={() =>
                            setShapeConfig((prev) => ({
                              ...prev,
                              kind: k,
                              fillEnabled: k !== "line" && k !== "arrow",
                              strokeEnabled: k === "line" || k === "arrow" ? true : prev.strokeEnabled,
                            }))
                          }
                        >
                          {icon}
                        </button>
                      ))}
                    </div>
                    {shapeConfig.kind !== "line" && shapeConfig.kind !== "arrow" && (
                      <label className="shape-color-chip" title="Shape fill">
                        <input
                          type="checkbox"
                          checked={shapeConfig.fillEnabled}
                          disabled={shapeConfig.fillEnabled && !shapeConfig.strokeEnabled}
                          onChange={(e) =>
                            setShapeConfig((p) => {
                              const nextFill = e.target.checked;
                              if (!nextFill && !p.strokeEnabled) {
                                return { ...p, fillEnabled: false, strokeEnabled: true };
                              }
                              return { ...p, fillEnabled: nextFill };
                            })
                          }
                        />
                        <span>Fill</span>
                        <input
                          type="color"
                          className="color-well"
                          value={shapeConfig.fillHex}
                          onChange={(e) =>
                            setShapeConfig((p) => ({ ...p, fillHex: e.target.value }))
                          }
                        />
                      </label>
                    )}
                    <label className="shape-color-chip" title="Shape outline stroke">
                      <input
                        type="checkbox"
                        checked={shapeConfig.strokeEnabled}
                        disabled={
                          shapeConfig.strokeEnabled &&
                          (shapeConfig.kind === "line" ||
                            shapeConfig.kind === "arrow" ||
                            !shapeConfig.fillEnabled)
                        }
                        onChange={(e) =>
                          setShapeConfig((p) => {
                            const nextStroke = e.target.checked;
                            if (!nextStroke && !p.fillEnabled) {
                              return { ...p, strokeEnabled: false, fillEnabled: true };
                            }
                            return { ...p, strokeEnabled: nextStroke };
                          })
                        }
                      />
                      <span>Stroke</span>
                      <input
                        type="color"
                        className="color-well"
                        value={shapeConfig.strokeHex}
                        onChange={(e) =>
                          setShapeConfig((p) => ({ ...p, strokeHex: e.target.value }))
                        }
                      />
                    </label>
                    {shapeConfig.strokeEnabled && (
                      <div className="context-slider-slot is-narrow">
                        <StudioSlider
                          id="shape-stroke-w"
                          label="Width"
                          min={1}
                          max={40}
                          step={1}
                          defaultValue={4}
                          unit=" px"
                          compact
                          value={shapeConfig.strokeWidth}
                          onChange={(v) =>
                            setShapeConfig((p) => ({ ...p, strokeWidth: v }))
                          }
                        />
                      </div>
                    )}
                    {shapeConfig.kind === "rounded-rect" && (
                      <div className="context-slider-slot is-narrow">
                        <StudioSlider
                          id="shape-radius"
                          label="Radius"
                          min={0}
                          max={120}
                          step={1}
                          defaultValue={18}
                          unit=" px"
                          compact
                          value={shapeConfig.cornerRadius}
                          onChange={(v) =>
                            setShapeConfig((p) => ({ ...p, cornerRadius: v }))
                          }
                        />
                      </div>
                    )}
                  </div>
                )}

                {(tool === "patch" || tool === "content-move") && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Repair tool">
                      <button type="button" onClick={() => setTool("heal")}>Heal</button>
                      <button type="button" aria-pressed={tool === "patch"} onClick={() => setTool("patch")}>Patch</button>
                      <button type="button" aria-pressed={tool === "content-move"} onClick={() => setTool("content-move")}>Content-Aware Move</button>
                    </div>
                    {tool === "patch" && <div className="context-slider-slot">
                      <StudioSlider id="patch-adaptation" label="Match tone" min={0} max={100} step={1} defaultValue={75}
                        value={Math.round(patchAdaptation*100)} onChange={v => setPatchAdaptation(v/100)} unit="%" compact />
                    </div>}
                    <span className="inline-label">{!hasSelection ? "Trace an area to select it" :
                      tool === "patch" ? "Drag the selection onto clean texture" : "Drag the selection to its new position"}</span>
                  </div>
                )}
                {tool === "history-brush" && (
                  <div className="glass-island context-pill">
                    {sourceId ? <>
                      <select aria-label="History Brush source" className="text-input" style={{maxWidth: 150}}
                        value={sourceId} onChange={e => chooseSnapshot(e.target.value)}>
                        {snapshots.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                      <label className="inline-label"><input type="checkbox" checked={historyMerged}
                        onChange={e => setHistoryMerged(e.target.checked)} /> Merged</label>
                      <div className="context-slider-slot"><StudioSlider id="history-size" label="Size" min={1} max={1000} step={1}
                        defaultValue={36} value={edgeSize} onChange={setEdgeSize} unit="px" compact /></div>
                      <div className="context-slider-slot"><StudioSlider id="history-hardness" label="Hardness" min={0} max={100} step={1}
                        defaultValue={60} value={Math.round(brushHardness*100)} onChange={v => setBrushHardness(v/100)} unit="%" compact /></div>
                      <div className="context-slider-slot"><StudioSlider id="history-opacity" label="Opacity" min={1} max={100} step={1}
                        defaultValue={100} value={Math.round(brushOpacity*100)} onChange={v => setBrushOpacity(v/100)} unit="%" compact /></div>
                    </> : <button type="button" className="pill-toggle" onClick={() => showSnapshots(true)}>Save a snapshot to paint from…</button>}
                  </div>
                )}
                {(tool === "quick-select" || tool === "object-select" || tool === "refine-edge") && (
                  <SelectionToolOptions tool={tool} onTool={setTool} operation={effectiveSelectionMode}
                    onOperation={setSelectionMode} size={edgeSize} setSize={setEdgeSize}
                    radius={edgeRadius} setRadius={setEdgeRadius} tolerance={edgeTolerance}
                    setTolerance={setEdgeTolerance} guide={guideStatus} hasSelection={hasSelection}
                    refineHair={refineHair} busy={busyCmd} />
                )}
                {tool === "wand" && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Selection tool">
                      <button type="button" aria-pressed="true">Wand</button>
                      <button type="button" onClick={() => setTool("quick-select")}>Quick Selection</button>
                      <button type="button" onClick={() => setTool("object-select")}>Object</button>
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Selection boolean mode">
                      {(["replace", "add", "subtract", "intersect"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={effectiveSelectionMode === m}
                          className={`${effectiveSelectionMode === m ? "is-active" : ""} ${
                            selectionModOverridden && effectiveSelectionMode === m ? "is-mod-override" : ""
                          }`}
                          title={
                            m === "replace"
                              ? "New selection"
                              : m === "add"
                              ? "Add to selection (⇧)"
                              : m === "subtract"
                              ? "Subtract from selection (⌥)"
                              : "Intersect selection (⇧⌥)"
                          }
                          onClick={() => setSelectionMode(m)}
                        >
                          {m === "replace" ? "New" : m === "add" ? "+ Add" : m === "subtract" ? "− Sub" : "∩ Int"}
                        </button>
                      ))}
                    </div>
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-wand-thresh"
                        label="Tolerance"
                        min={0}
                        max={120}
                        step={1}
                        defaultValue={24}
                        compact
                        value={wandThreshold}
                        onChange={(v) => setWandThreshold(Math.round(v))}
                      />
                    </div>
                    <button
                      type="button"
                      className={`pill-toggle ${wandSampleMerged ? "is-active" : ""}`}
                      aria-pressed={wandSampleMerged}
                      onClick={() => setWandSampleMerged((v) => !v)}
                    >
                      Sample Merged
                    </button>
                    <button className="pill-toggle" aria-pressed={!sampling.global} onClick={()=>setSampling({...sampling,global:!sampling.global})}>{sampling.global?"All Matching":"Contiguous"}</button>
                  </div>
                )}

                {tool === "crop" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Crop</span>
                    <button className="pill-toggle" onClick={()=>runWorkflowCommand("image.straighten")}>Straighten…</button>
                    <CropRatio value={cropAspect} onChange={setCropAspect} width={doc.width} height={doc.height}/>
                    <button
                      type="button"
                      className={`pill-toggle ${cropDeletePixels ? "is-warn-active" : ""}`}
                      aria-pressed={cropDeletePixels}
                      onClick={() => setCropDeletePixels((v) => !v)}
                    >
                      {cropDeletePixels ? "Trim Pixels" : "Non-Destructive"}
                    </button>
                    {cropRect && (() => {
                      const isExp =
                        cropRect.x < 0 ||
                        cropRect.y < 0 ||
                        cropRect.x + cropRect.width > doc.width ||
                        cropRect.y + cropRect.height > doc.height;
                      return (
                        <>
                          {isExp ? (
                            <>
                              <button
                                type="button"
                                className="studio-pill-btn is-accent"
                                disabled={busyCmd}
                                onClick={() => void handleOfflineGenerativeExpand()}
                                title="Instantly outpaint expanded borders offline with pure-Rust PatchMatch"
                              >
                                Expand Offline (Rust)
                              </button>
                              <button
                                type="button"
                                className="studio-pill-btn"
                                disabled={busyCmd}
                                onClick={() => void handleCommitCrop()}
                                title="Expand canvas and open Inline MCP Generative Fill for prompt-guided outpainting"
                              >
                                Expand + MCP AI…
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="studio-pill-btn is-accent"
                              disabled={busyCmd}
                              onClick={() => void handleCommitCrop()}
                            >
                              Apply
                            </button>
                          )}
                          <button
                            type="button"
                            className="pill-toggle"
                            onClick={handleCancelCrop}
                          >
                            Cancel
                          </button>
                        </>
                      );
                    })()}
                  </div>
                )}

                {tool === "pen" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name tabular">
                      Pen · {draftPathPoints.length} pts
                    </span>
                    {draftPathPoints.length >= 2 && (
                      <>
                        <button
                          type="button"
                          className="studio-pill-btn is-accent"
                          disabled={busyCmd}
                          onClick={() => void handleCommitPath(true)}
                        >
                          Closed Path
                        </button>
                        <button
                          type="button"
                          className="studio-pill-btn"
                          disabled={busyCmd}
                          onClick={() => void handleCommitPath(false)}
                        >
                          Open Path
                        </button>
                      </>
                    )}
                    {draftPathPoints.length > 0 && (
                      <button
                        type="button"
                        className="pill-toggle"
                        onClick={() => {
                          setDraftPathPoints([]);
                          controllerRef.current?.setDraftPathPoints([]);
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}

                {tool === "eyedropper" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Eyedropper</span>
                    <div className="segmented-mini" role="group" aria-label="Sample scope">
                      <button
                        type="button"
                        className={sampleScope === "merged" ? "is-active" : ""}
                        onClick={() => setSampleScope("merged")}
                      >
                        Merged
                      </button>
                      <button
                        type="button"
                        className={sampleScope === "layer" ? "is-active" : ""}
                        onClick={() => setSampleScope("layer")}
                      >
                        Layer
                      </button>
                    </div>
                    <button className="pill-toggle" title="Shift-click on the image to pin a sample" onClick={()=>runWorkflowCommand("view.samples")}>Samplers</button>
                    <select aria-label="Sample area" value={sampling.radius}
                      onChange={e=>setSampling({...sampling,radius:+e.target.value})}>
                      {[0,1,2,5,10].map(r=><option key={r} value={r}>{r ? (2*r+1)+" × "+(2*r+1) : "Point"}</option>)}
                    </select>
                    {sampledColor ? (
                      <div className="sample-chip tabular">
                        <span
                          className="sample-swatch"
                          style={{ backgroundColor: sampledColor.srgbHex }}
                        />
                        <span>{sampledColor.srgbHex.toUpperCase()}</span>
                        {sampledColor.outOfGamut && (
                          <span className="gamut-warn">Out of sRGB</span>
                        )}
                      </div>
                    ) : (
                      <span className="inline-label">Click canvas to sample</span>
                    )}
                  </div>
                )}

                {(tool === "rect-select" || tool === "ellipse-select") && (
                  <div className="glass-island context-pill">
                    <select aria-label="Selection constraint" value={marquee.mode} onChange={e=>setMarquee({...marquee,mode:e.target.value as typeof marquee.mode})}>
                      <option value="free">Free</option><option value="size">Fixed Size</option><option value="ratio">Fixed Ratio</option></select>
                    {marquee.mode!=="free"&&(["w","h"] as const).map(key=><label className="inline-label" key={key}>{key.toUpperCase()}
                      <input className="mini-number" type="number" min={1} max={32768} value={marquee[key]}
                        onChange={e=>setMarquee({...marquee,[key]:Math.min(32768,Math.max(1,Math.round(+e.target.value)))})}/></label>)}
                    <span className="context-tool-name">Marquee</span>
                    <div className="segmented-mini" role="group" aria-label="Marquee shape">
                      <button
                        type="button"
                        className={tool === "rect-select" ? "is-active" : ""}
                        onClick={() => setTool("rect-select")}
                      >
                        Rect
                      </button>
                      <button
                        type="button"
                        className={tool === "ellipse-select" ? "is-active" : ""}
                        onClick={() => setTool("ellipse-select")}
                      >
                        Ellipse
                      </button>
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Selection boolean mode">
                      {(["replace", "add", "subtract", "intersect"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={effectiveSelectionMode === m}
                          className={`${effectiveSelectionMode === m ? "is-active" : ""} ${
                            selectionModOverridden && effectiveSelectionMode === m ? "is-mod-override" : ""
                          }`}
                          title={
                            m === "replace"
                              ? "New selection"
                              : m === "add"
                              ? "Add to selection (⇧)"
                              : m === "subtract"
                              ? "Subtract from selection (⌥)"
                              : "Intersect selection (⇧⌥)"
                          }
                          onClick={() => setSelectionMode(m)}
                        >
                          {m === "replace" ? "New" : m === "add" ? "+ Add" : m === "subtract" ? "− Sub" : "∩ Int"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso") && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Lasso</span>
                    <div className="segmented-mini" role="group" aria-label="Lasso style">
                      <button
                        type="button"
                        aria-pressed={tool === "lasso"}
                        className={tool === "lasso" ? "is-active" : ""}
                        onClick={() => setTool("lasso")}
                      >
                        Freehand
                      </button>
                      <button
                        type="button"
                        aria-pressed={tool === "poly-lasso"}
                        className={tool === "poly-lasso" ? "is-active" : ""}
                        onClick={() => setTool("poly-lasso")}
                      >
                        Polygonal
                      </button>
                      <button type="button" aria-pressed={tool === "magnetic-lasso"}
                        onClick={() => setTool("magnetic-lasso")}>Magnetic</button>
                    </div>
                    {tool === "magnetic-lasso" && <>
                      <div className="context-slider-slot">
                        <StudioSlider id="opt-magnetic-radius" label="Width" min={1} max={48} step={1}
                          defaultValue={12} unit="px" compact value={Math.min(48, edgeRadius)}
                          onChange={v => setEdgeRadius(Math.round(v))} />
                      </div>
                      <span className="inline-label" role="status">{guideStatus === "ready" ?
                        "Trace an edge · Release to close" : guideStatus === "loading" ? "Reading edges…" : "Edges unavailable"}</span>
                    </>}
                    <div className="segmented-mini" role="group" aria-label="Selection boolean mode">
                      {(["replace", "add", "subtract", "intersect"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={effectiveSelectionMode === m}
                          className={`${effectiveSelectionMode === m ? "is-active" : ""} ${
                            selectionModOverridden && effectiveSelectionMode === m ? "is-mod-override" : ""
                          }`}
                          title={
                            m === "replace"
                              ? "New selection"
                              : m === "add"
                              ? "Add to selection (⇧)"
                              : m === "subtract"
                              ? "Subtract from selection (⌥)"
                              : "Intersect selection (⇧⌥)"
                          }
                          onClick={() => setSelectionMode(m)}
                        >
                          {m === "replace" ? "New" : m === "add" ? "+ Add" : m === "subtract" ? "− Sub" : "∩ Int"}
                        </button>
                      ))}
                    </div>
                    {tool === "poly-lasso" && (
                      <span className="inline-label">Click vertices · Enter or double-click closes</span>
                    )}
                  </div>
                )}

                {tool === "bucket" && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Fill tool mode">
                      <button type="button" className="is-active" onClick={() => setTool("bucket")}>
                        Bucket
                      </button>
                      <button type="button" onClick={() => setTool("gradient")}>
                        Gradient
                      </button>
                    </div>
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-bucket-tolerance"
                        label="Tol"
                        min={0}
                        max={200}
                        step={1}
                        defaultValue={24}
                        compact
                        value={bucketTolerance}
                        onChange={(v) => setBucketTolerance(Math.round(v))}
                      />
                    </div>
                    <button
                      type="button"
                      className={`pill-toggle ${bucketSampleMerged ? "is-active" : ""}`}
                      aria-pressed={bucketSampleMerged}
                      onClick={() => setBucketSampleMerged((v) => !v)}
                    >
                      All Layers
                    </button>
                    {(["gap","grow"] as const).map(key=><label className="inline-label" key={key}>{key==="gap"?"Close Gap":"Grow"}
                      <input className="mini-number" type="number" min={0} max={32} value={sampling[key]}
                        onChange={e=>setSampling({...sampling,[key]:Math.min(32,Math.max(0,Math.round(+e.target.value)))})}/></label>)}
                    <button
                      type="button"
                      className="color-pill-trigger"
                      onClick={() => {
                        closeAllPopovers("color");
                        setColorPickerOpen((v) => !v);
                      }}
                      aria-label={`Fill color ${brushColor}`}
                    >
                      <span className="color-pill-dot" style={{ backgroundColor: brushColor }} />
                      <span className="tabular">{brushColor.toUpperCase()}</span>
                    </button>
                  </div>
                )}

                {tool === "gradient" && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Fill tool mode">
                      <button type="button" onClick={() => setTool("bucket")}>
                        Bucket
                      </button>
                      <button type="button" className="is-active" onClick={() => setTool("gradient")}>
                        Gradient
                      </button>
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Gradient shape">
                      {(["linear", "radial", "bilinear", "conical"] as const).map((sh) => (
                        <button
                          key={sh}
                          type="button"
                          className={gradientShape === sh ? "is-active" : ""}
                          onClick={() => setGradientShape(sh)}
                        >
                          {sh === "linear" ? "Linear" : sh === "radial" ? "Radial" : sh === "bilinear" ? "Mirror" : "Angle"}
                        </button>
                      ))}
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Gradient stops">
                      <button
                        type="button"
                        className={gradientMode === "fg-bg" ? "is-active" : ""}
                        onClick={() => setGradientMode("fg-bg")}
                      >
                        FG→BG
                      </button>
                      <button
                        type="button"
                        className={gradientMode === "fg-transparent" ? "is-active" : ""}
                        onClick={() => setGradientMode("fg-transparent")}
                      >
                        FG→Clear
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`pill-toggle ${gradientReverse ? "is-active" : ""}`}
                      aria-pressed={gradientReverse}
                      onClick={() => setGradientReverse((v) => !v)}
                    >
                      Rev
                    </button>
                  </div>
                )}

                {tool === "text" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Type</span>
                    <span className="inline-label">Click canvas to place · double-click any text to edit live</span>
                  </div>
                )}

                {tool === "zoom" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Zoom</span>
                    <div className="segmented-mini" role="group" aria-label="Zoom click direction">
                      <button
                        type="button"
                        aria-pressed={effectiveZoomMode === "in"}
                        className={`${effectiveZoomMode === "in" ? "is-active" : ""} ${
                          zoomModOverridden && effectiveZoomMode === "in" ? "is-mod-override" : ""
                        }`}
                        title="Zoom In on click (hold ⌥ to flip)"
                        onClick={() => setZoomMode("in")}
                      >
                        + In
                      </button>
                      <button
                        type="button"
                        aria-pressed={effectiveZoomMode === "out"}
                        className={`${effectiveZoomMode === "out" ? "is-active" : ""} ${
                          zoomModOverridden && effectiveZoomMode === "out" ? "is-mod-override" : ""
                        }`}
                        title="Zoom Out on click (hold ⌥ to flip)"
                        onClick={() => setZoomMode("out")}
                      >
                        − Out
                      </button>
                    </div>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Fit canvas to window (⌘0)"
                      onClick={() => controllerRef.current?.fitToViewport()}
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Actual 100% pixels (⌘1)"
                      onClick={() => controllerRef.current?.setActualPixels()}
                    >
                      100%
                    </button>
                    <span className="inline-label">Drag L/R to scrub · ⌥ flips +/−</span>
                  </div>
                )}

                {tool === "hand" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Hand</span>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Fit canvas to window (⌘0)"
                      onClick={() => controllerRef.current?.fitToViewport()}
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Actual 100% pixels (⌘1)"
                      onClick={() => controllerRef.current?.setActualPixels()}
                    >
                      100%
                    </button>
                    {(viewRotationDeg !== 0 || viewMirroredX) && (
                      <button
                        type="button"
                        className="pill-toggle is-active"
                        title="Reset canvas rotation and mirror (⌥0)"
                        onClick={() => {
                          setViewRotationDeg(0);
                          setViewMirroredX(false);
                        }}
                      >
                        Reset View
                      </button>
                    )}
                    <span className="inline-label">Drag to pan · ⌥+Scroll zooms</span>
                  </div>
                )}
                  </>
                )}
                  {/* Inline On-Canvas AI Generative Bar (keyed per document so previews cannot leak across tabs!) */}
                  <InlineAiBar
                    key={doc?.document ?? "none"}
                    open={inlineAiOpen}
                    hideCollapsedLauncher={hasActiveSelection}
                    doc={doc}
                    activeLayer={activeLayer}
                    servers={mcpServers}
                    initialScope={inlineAiScope}
                    onToggleOpen={(next) => {
                      if (!next) setInlineAiScope(null);
                      setInlineAiOpen(next);
                    }}
                    onOpenFullStudio={(srvId) => {
                      setMcpInitialTarget(srvId ? { serverId: srvId } : null);
                      setDialogs({ mcpOpen: true });
                    }}
                    onInsertAssetAsLayer={handleInsertMcpAssetAsLayer}
                    onDiscardLayer={(id) => handleDeleteLayer(id, true)}
                    onClearSelection={() => {
                      if (hasActiveSelection) return handleSelectAction("select.clear");
                    }}
                    onTogglePreviewVisibility={(layerId, visible) =>
                      handleToggleVisibility(layerId, visible)
                    }
                    onOpenAssetAsDocument={(asset) => void handleOpenMcpAssetAsDocument(asset)}
                    onLiveProgressChange={setInlineAiProgress}
                  />
                </div>
              </div>
              );
            })()}

            {/* Floating Bottom-Left Zoom & Specs Pill */}
            {doc && panelVisibility.zoomPill && (
              <div className="canvas-zoom-hud" role="group" aria-label="Canvas zoom and specs">
                <button
                  type="button"
                  className="icon-btn zoom-hud-btn"
                  aria-label="Zoom out"
                  title="Zoom out"
                  onClick={() => controllerRef.current?.stepZoom(-1)}
                >
                  <Minus size={13} weight="bold" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="zoom-hud-pct tabular"
                  title="Reset to 100% actual pixels (⌘1)"
                  onClick={() => controllerRef.current?.setActualPixels()}
                >
                  {Math.round(viewport.zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="icon-btn zoom-hud-btn"
                  aria-label="Zoom in"
                  title="Zoom in"
                  onClick={() => controllerRef.current?.stepZoom(1)}
                >
                  <Plus size={13} weight="bold" aria-hidden="true" />
                </button>
                <span className="zoom-hud-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="zoom-hud-fit"
                  title="Fit document to window (⌘0)"
                  onClick={() => controllerRef.current?.fitToViewport()}
                >
                  Fit
                </button>
                <button
                  type="button"
                  className={`zoom-hud-fit ${viewMirroredX ? "is-active-chip" : ""}`}
                  title="Mirror Canvas View Horizontally (View-Only)"
                  onClick={() => setViewMirroredX((m) => !m)}
                >
                  ⇄
                </button>
                {(viewRotationDeg !== 0 || viewMirroredX) && (
                  <button
                    type="button"
                    className="zoom-hud-fit is-active-chip tabular"
                    title="Reset Canvas View Rotation & Mirror (⌥0)"
                    onClick={() => {
                      setViewRotationDeg(0);
                      setViewMirroredX(false);
                    }}
                  >
                    {viewRotationDeg !== 0 ? `${Math.round(viewRotationDeg)}°` : "Mirrored"}
                  </button>
                )}
                <span className="zoom-hud-sep" aria-hidden="true" />
                <span className="zoom-hud-meta tabular" title={lastCheckpointNote ?? undefined}>
                  {doc.width}×{doc.height} ·{" "}
                  {doc.precision.startsWith("half")
                    ? "16f HDR"
                    : doc.precision.startsWith("float")
                    ? "32f HDR"
                    : doc.precision.startsWith("u32")
                    ? "32-bit"
                    : doc.precision.startsWith("u16")
                    ? "16-bit"
                    : "8-bit"}
                  {checkpointsRef.current.written.get(checkpointKey(doc))?.revision === doc.revision && doc.dirty ? " · Backed up" : ""}
                </span>
              </div>
            )}

            {doc &&
              (blurPreview ||
                activeLayer?.showMask ||
                backdrop !== "checker" ||
                doc.warnings.length > 0 ||
                focusMode) && (
                <div className="viewport-badge-stack">
                  {backdrop !== "checker" && (
                    <button
                      type="button"
                      className="view-pill"
                      onClick={() => setBackdrop("checker")}
                    >
                      Inspect edges ({backdrop}) — view-only · Reset
                    </button>
                  )}
                  {focusMode && (
                    <button
                      type="button"
                      className="view-pill"
                      onClick={() => setFocusMode(false)}
                    >
                      Focus Mode · {targetBreadcrumb} (Show Docks)
                    </button>
                  )}
                  {blurPreview && (
                    <div className="view-pill is-accent inline-pill-actions">
                      <span>Live Effect Preview</span>
                      <button
                        type="button"
                        className={`btn btn-ghost btn-xs ${splitCompareActive ? "is-active-chip" : ""}`}
                        onClick={handleToggleSplitCompare}
                        title="Toggle Before/After Split Wipe (\)"
                      >
                        <SplitHorizontal size={12} aria-hidden="true" />
                        Split
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleCommitBlurPreview()}
                      >
                        Apply
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void handleAbortBlurPreview()}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {activeLayer?.showMask && (
                    <button
                      type="button"
                      className="view-pill is-accent"
                      onClick={() =>
                        void handleToggleShowMask(activeLayer.id, false)
                      }
                    >
                      Mask-only view ({activeLayer.name}) · Exit
                    </button>
                  )}
                  {doc.warnings.length > 0 && (
                    <button
                      type="button"
                      className="view-pill is-warning"
                      onClick={() => setDialogs({ compatOpen: true })}
                    >
                      Compatibility ({doc.warnings.length} warning
                      {doc.warnings.length === 1 ? "" : "s"})
                    </button>
                  )}
                </div>
              )}

            {/* Floating Right Glass Inspector Island (when document open & not Focus Mode) */}
            {!focusMode && doc && panelVisibility.inspector && (
              <div
                className="floating-inspector-shell"
                style={{ width: `${prefs.inspectorWidth}px` }}
              >
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize inspector dock"
                  aria-valuemin={260}
                  aria-valuemax={480}
                  aria-valuenow={prefs.inspectorWidth}
                  tabIndex={0}
                  className="splitter-v floating-splitter-v"
                  onPointerDown={startInspectorResize}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      updatePrefs((p) => ({
                        ...p,
                        inspectorWidth: Math.min(480, p.inspectorWidth + 16),
                      }));
                    } else if (e.key === "ArrowRight") {
                      e.preventDefault();
                      updatePrefs((p) => ({
                        ...p,
                        inspectorWidth: Math.max(260, p.inspectorWidth - 16),
                      }));
                    }
                  }}
                />

                <aside
                  ref={inspectorDockRef}
                  className="inspector-dock floating-inspector-island"
                  aria-label="Properties and Layers"
                >
                  <div
                    ref={(el) => {
                      regionRefs.current[3] = el;
                    }}
                    tabIndex={-1}
                    className="inspector-top scroller"
                    style={{ flexBasis: `${prefs.propertiesSplitPct}%` }}
                  >
                    {activeTab?.smartParent && (
                      <section className="inspector-section" aria-label={activeTab.smartParent.mask ? "Editing filter mask" : "Editing Smart Object contents"}>
                        <strong>{activeTab.smartParent.mask ? "Filter Mask" : "Smart Object Contents"}</strong>
                        <div className="meta-dim" style={{ margin: "6px 0" }}>
                          {contentsParent && activeTab.smartParent.mask
                            ? `Paint black to hide filters and white to reveal them. Save to update “${contentsParent.snapshot.name}”.`
                            : contentsParent ? `Save to update shared instances in “${contentsParent.snapshot.name}”.`
                            : "The parent is closed. Save these contents as a separate project."}
                        </div>
                        <div className="blur-actions">
                          <button type="button" className="btn btn-primary" disabled={busyCmd} onClick={() => void handleSaveProject()}>
                            {contentsParent ? "Update Parent" : "Save Project…"}
                          </button>
                          {contentsParent && (
                            <button type="button" className="btn btn-secondary"
                              onClick={() => switchActiveTab(contentsParent.snapshot.document)}>View Parent</button>
                          )}
                        </div>
                      </section>
                    )}
                    <section className="inspector-section" aria-label="Target properties">
                      <div className="section-header">
                        <h2 className="section-title">
                          {activeLayer ? "Properties" : "Canvas"}
                        </h2>
                        {activeLayer ? (
                          <span
                            className={`target-chip ${isTargetMask ? "is-mask" : ""}`}
                          >
                            {isMultiSelect
                              ? `${selectedLayers.length} items`
                              : isTargetMask
                              ? "Mask"
                              : activeLayer.kind === "group"
                              ? "Group"
                              : "Pixels"}
                          </span>
                        ) : (
                          <span className="target-chip">Nothing selected</span>
                        )}
                      </div>

                      {activeLayer ? (
                        <div className="breadcrumb-box" aria-live="polite">
                          {targetBreadcrumb}
                        </div>
                      ) : (
                        <div className="canvas-empty-props">
                          <div className="breadcrumb-box tabular">
                            {doc.width} × {doc.height} px · {Math.round(doc.resolutionX ?? 300)} ppi
                          </div>
                          <p className="field-hint" style={{ margin: "4px 0 8px" }}>
                            {doc.colorProfile?.name ?? "sRGB"} · Click a layer on canvas or in
                            Layers to edit, or press <kbd>Esc</kbd> anytime to clear selection.
                          </p>
                          <button
                            type="button"
                            className="pill-toggle"
                            onClick={() => setDialogs({ canvasSizeOpen: true })}
                          >
                            Canvas Size &amp; Resolution…
                          </button>
                        </div>
                      )}

                      {activeLayer && (
                        <>
                          <div className="control-row">
                            <fieldset className="layer-control-strip" disabled={busyCmd || !!blurPreview}>
                              <button title="Lock transparent pixels" disabled={!activeLayer.hasAlpha} aria-pressed={!!activeLayer.lockAlpha} onClick={()=>runWorkflowCommand("layer.alphaLock")}>Alpha</button>
                              <button title="Lock position" aria-pressed={!!activeLayer.lockPosition} onClick={()=>runWorkflowCommand("layer.positionLock")}>Position</button>
                              <select aria-label="Layer color label" value={activeLayer.colorTag??0} onChange={e=>commands.everyday.property("tag",+e.target.value)}>
                                {layerTags.map((t,i)=><option key={t} value={i}>{i?t:"No tag"}</option>)}
                              </select>
                              {activeLayer.hasMask&&<button title="Density and feather" onClick={()=>runWorkflowCommand("mask.settings")}>Mask…</button>}
                            </fieldset>
                          </div>
                          <div className="control-row">
                            <label htmlFor="prop-blend" className="field-label">
                              Blend
                            </label>
                            <BlendModePicker
                              id="prop-blend"
                              value={activeLayer.mode ?? "normal"}
                              mixed={mixedMode}
                              options={availableBlendModes}
                              disabled={busyCmd}
                              onSelect={(mode) => void handleSetBlendMode(mode)}
                              onHoverPreview={handleBlendModeHover}
                            />
                          </div>

                          <StudioSlider
                            id="prop-opacity"
                            label="Opacity"
                            min={0}
                            max={1}
                            step={0.01}
                            defaultValue={1}
                            value={displayedOpacity}
                            formatValue={(v) =>
                              mixedOpacity && opacityDraft === null
                                ? "—"
                                : `${Math.round(v * 100)}%`
                            }
                            disabled={busyCmd}
                            requireDrag={selectedIds.length > 1}
                            onChange={(v) => void handleOpacityChange(v)}
                            onEnd={() => void commitOpacityGesture()}
                            onCancel={() => void cancelOpacityGesture()}
                          />

                          {opacityDraft !== null && (
                            <div className="scrub-hint">
                              Scrubbing live · Release to commit or <kbd>Esc</kbd> to cancel
                            </div>
                          )}

                          {/* Icon-Led Quick Property Actions (replaces raw checkboxes!) */}
                          <div className="prop-quick-strip">
                            <button
                              type="button"
                              className={`pill-toggle ${isActiveLocked ? "is-active" : ""}`}
                              aria-pressed={isActiveLocked}
                              disabled={busyCmd || (!!activeLayer.smartObject && !isTargetMask)}
                              onClick={() =>
                                void handleSetLockContent(
                                  activeLayer.id,
                                  isTargetMask ? "mask" : "layer",
                                  !isActiveLocked
                                )
                              }
                              title={`Lock ${isTargetMask ? "mask" : "layer"} pixels`}
                            >
                              {isActiveLocked ? (
                                <LockSimple size={13} weight="fill" aria-hidden="true" />
                              ) : (
                                <LockSimpleOpen size={13} weight="regular" aria-hidden="true" />
                              )}
                              <span>{isActiveLocked ? "Locked" : "Lock"}</span>
                            </button>
                            <button
                              type="button"
                              className="pill-toggle"
                              disabled={busyCmd}
                              onClick={() => void handleAlignCenter()}
                              title="Center active layer on canvas"
                            >
                              <AlignCenterHorizontalSimple size={13} weight="regular" aria-hidden="true" />
                              <span>Center</span>
                            </button>
                            <span className="prop-bounds-tag tabular">
                              {activeLayer.width}×{activeLayer.height}
                            </span>
                          </div>

                          {(activeLayerSmaller ||
                            (activeLayer.kind === "layer" &&
                              activeLayer.hasAlpha === false)) && (
                            <div className="prop-helper-strip">
                              {activeLayerSmaller && (
                                <button
                                  type="button"
                                  className="pill-toggle"
                                  disabled={busyCmd}
                                  onClick={() =>
                                    void handleExpandLayerToCanvas(activeLayer.id)
                                  }
                                  title="Expand layer boundaries to match the full canvas"
                                >
                                  <ArrowsOut size={12} aria-hidden="true" />
                                  <span>Expand to Canvas</span>
                                </button>
                              )}
                              {activeLayer.kind === "layer" &&
                                activeLayer.hasAlpha === false && (
                                  <button
                                    type="button"
                                    className="pill-toggle"
                                    disabled={busyCmd}
                                    onClick={() =>
                                      void handleAddAlphaChannel(activeLayer.id)
                                    }
                                    title="Allow transparent pixels on this layer"
                                  >
                                    <Checkerboard size={12} aria-hidden="true" />
                                    <span>Enable Transparency</span>
                                  </button>
                                )}
                            </div>
                          )}

                          {activeLayer.hasMask && (
                            <div className="mask-controls">
                              <button
                                type="button"
                                className={`pill-toggle ${activeLayer.showMask ? "is-active" : ""}`}
                                disabled={busyCmd}
                                onClick={() =>
                                  void handleToggleShowMask(
                                    activeLayer.id,
                                    !activeLayer.showMask
                                  )
                                }
                              >
                                <Eye size={13} weight="regular" aria-hidden="true" />
                                <span>{activeLayer.showMask ? "Exit Mask" : "Inspect"}</span>
                              </button>
                              <button
                                type="button"
                                className={`pill-toggle ${activeLayer.maskApplied === false ? "is-warn-active" : ""}`}
                                disabled={busyCmd}
                                onClick={() =>
                                  void handleToggleDisableMask(
                                    activeLayer.id,
                                    activeLayer.maskApplied !== false
                                  )
                                }
                              >
                                <EyeSlash size={13} weight="regular" aria-hidden="true" />
                                <span>{activeLayer.maskApplied === false ? "Enable" : "Mute"}</span>
                              </button>
                              <button
                                type="button"
                                className="icon-btn mini-btn"
                                aria-label="Discard layer mask"
                                title="Discard mask without applying"
                                disabled={busyCmd}
                                onClick={() =>
                                  void handleDeleteMask(activeLayer.id, false)
                                }
                              >
                                <Trash size={13} weight="regular" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </section>

                    {activeLayer && activeAiLayerRecipe && (
                      <AiLayerInspectorCard
                        layer={activeLayer}
                        recipe={activeAiLayerRecipe}
                        servers={mcpServers}
                        busy={busyCmd}
                        onRegenerate={handleRegenerateAiLayer}
                        onSelectVariation={handleSelectAiVariation}
                        onOpenInStudio={(srvId, toolName) => {
                          setMcpInitialTarget({ serverId: srvId, toolName });
                          setDialogs({ mcpOpen: true });
                        }}
                      />
                    )}

                    {activeLayer?.kind === "text" && (
                      <><button className="pill-toggle" onClick={()=>setStudioTool("layer.typeStyles")}>Character &amp; paragraph styles…</button>
                      <TextInspector
                        layer={activeLayer}
                        availableFonts={availableFonts}
                        busy={busyCmd}
                        onUpdateText={(params) => void handleUpdateText(params)}
                        onAddDropShadow={() => void handleAddDropShadow()}
                      /></>
                    )}

                    {activeLayer?.shape && (
                      <ShapeInspector
                        layer={activeLayer}
                        shape={activeLayer.shape}
                        busy={busyCmd}
                        onUpdateShape={(patch) =>
                          void handleUpdateShape(activeLayer.id, patch)
                        }
                        onAddDropShadow={() => void handleAddDropShadow()}
                      />
                    )}

                    {activeLayer?.smartObject && doc && (
                      <SmartObjectInspector
                        key={activeLayer.id}
                        layer={activeLayer}
                        busy={busyCmd || !!blurPreview}
                        replacements={destinations.filter((tab) => !tab.smartParent && !tab.snapshot.compatibility?.protectedOpen)
                          .map(({ snapshot }) => ({ key: checkpointKey(snapshot), name: snapshot.name }))}
                        onReplace={(key) => {
                          const from = destinations.find((tab) => checkpointKey(tab.snapshot) === key)?.snapshot;
                          const object = activeLayer.smartObject;
                          if (from && object) void runWorkflowEdit("smart.apply", {
                            objectId: object.id, version: object.version, sourceDocument: from.document,
                            sourceIncarnation: from.incarnation, sourceRevision: from.revision, replace: true,
                          }).catch(workflowError);
                        }}
                        count={flattenLayers(doc.layers).filter(({ layer }) => layer.smartObject?.id === activeLayer.smartObject?.id).length}
                        onEdit={() => void openSmartContents(activeLayer).catch(workflowError)}
                        onCopy={(independent) => smartAction(independent ? "smart.copy" : "layer.duplicate")}
                        onResize={(width, height) => void runWorkflowEdit("smart.resize", {
                          layerId: activeLayer.id, width, height,
                        }).catch(workflowError)}
                        onRasterize={() => smartAction("smart.rasterize")}
                      />
                    )}

                    {activeLayer?.fillSource && (
                      <div className="comp-panel">
                        <strong>{activeLayer.fillSource.kind === "solid" ? "Solid Color" :
                          activeLayer.fillSource.kind === "gradient" ? "Gradient Fill" : "Pattern Fill"}</strong>
                        <div className="btn-group">
                          <button type="button" className="btn btn-secondary" disabled={busyCmd}
                            onClick={() => runWorkflowCommand("fill.edit")}>Edit fill…</button>
                          <button type="button" className="text-btn" disabled={busyCmd}
                            onClick={() => runWorkflowCommand("fill.rasterize")}>Rasterize</button>
                        </div>
                      </div>
                    )}
                    {activeLayer && !activeLayer.fillSource && !activeLayer.smartObject && (activeLayer.kind === "link" || activeLayer.kind === "layer") && !activeLayer.shape && (
                      <LinkLayerInspector
                        layer={activeLayer}
                        busy={busyCmd}
                        onSetTransform={(id, sx, sy, resample) =>
                          void handleSetTransform(id, sx, sy, resample)
                        }
                        onRepairLink={(id) => void handleRepairLink(id)}
                      />
                    )}

                    {activeLayer && (
                      <SmartFilterControls
                        layer={activeLayer}
                        selected={selectedFilter}
                        busy={busyCmd || !!blurPreview}
                        hasSelection={hasSelection}
                        onSelect={(id) => setTabs((prev) => prev.map((tab) => tab.snapshot.document === doc.document
                          ? { ...tab, selectedFilterId: id } : tab))}
                        onEditMask={() => void openSmartContents(activeLayer, true).catch(workflowError)}
                        onEdit={(command, args) => void runWorkflowEdit(command, args).catch(workflowError)}
                      />
                    )}
                    <EffectsInspector
                      onGuideEffect={setGuideEffect}
                      layer={activeLayer}
                      selectedFilter={selectedFilter}
                      activePreviewId={blurPreview?.previewId ?? null}
                      previewLayerId={blurPreview?.layerId ?? null}
                      previewLayerName={
                        blurPreview
                          ? findLayerById(doc.layers, blurPreview.layerId)?.name ?? null
                          : null
                      }
                      previewOperation={blurPreview?.operation ?? null}
                      previewProperties={blurPreview?.properties ?? null}
                      splitCompareActive={splitCompareActive}
                      histogram={histogram}
                      busy={busyCmd}
                      onRefreshHistogram={() => void handleRefreshHistogram()}
                      onToggleSplitCompare={handleToggleSplitCompare}
                      onStartPreview={(layerId, op, name, props) =>
                        void handleStartEffectPreview(layerId, op, name, props)
                      }
                      onUpdatePreview={handleUpdateEffectPreview}
                      onCommitPreview={() => void handleCommitBlurPreview()}
                      onAbortPreview={() => void handleAbortBlurPreview()}
                      onReviseFilter={(layerId, filterId, props) =>
                        void handleReviseFilter(layerId, filterId, props)
                      }
                      onClearSelectedFilter={() => {
                        if (!doc) return;
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.snapshot.document === doc.document
                              ? { ...t, selectedFilterId: null }
                              : t
                          )
                        );
                      }}
                    />
                  </div>

                  {/* Accessible Horizontal Properties / Layers Splitter */}
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label="Resize properties and layers split"
                    aria-valuemin={22}
                    aria-valuemax={72}
                    aria-valuenow={prefs.propertiesSplitPct}
                    tabIndex={0}
                    className="splitter-h"
                    onPointerDown={startVerticalSplitResize}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        updatePrefs((p) => ({
                          ...p,
                          propertiesSplitPct: Math.max(22, p.propertiesSplitPct - 4),
                        }));
                      } else if (e.key === "ArrowDown") {
                        e.preventDefault();
                        updatePrefs((p) => ({
                          ...p,
                          propertiesSplitPct: Math.min(72, p.propertiesSplitPct + 4),
                        }));
                      }
                    }}
                  />

                  <div
                    ref={(el) => {
                      regionRefs.current[4] = el;
                    }}
                    tabIndex={-1}
                    data-guide="layers" className="inspector-bottom"
                  >
                    <div className="layers-header">
                      <div className="segmented-mini" role="tablist" aria-label="Inspector bottom panels">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={bottomTab === "layers"}
                          className={bottomTab === "layers" ? "is-active" : ""}
                          onClick={() => setBottomTab("layers")}
                        >
                          Layers
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={bottomTab === "paths"}
                          className={bottomTab === "paths" ? "is-active" : ""}
                          onClick={() => setBottomTab("paths")}
                        >
                          Paths ({doc?.paths?.length ?? 0})
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={bottomTab === "history"}
                          className={bottomTab === "history" ? "is-active" : ""}
                          onClick={() => setBottomTab("history")}
                        >
                          History
                        </button>
                        <button type="button" role="tab" aria-selected={bottomTab === "comps"}
                          title="Layer Comps" className={bottomTab === "comps" ? "comp-tab is-active" : "comp-tab"}
                          onClick={() => setBottomTab("comps")}>Comps</button>
                      </div>
                      {prefs.inspectorWidth >= 335 && <span className="meta-dim tabular">Rev {doc.revision}</span>}
                    </div>
                    <div
                      className="layers-scroll scroller"
                      onClick={(e) => {
                        if (e.target === e.currentTarget) {
                          handleClearLayerSelection();
                        }
                      }}
                    >
                      {bottomTab === "layers" ? (
                        <LayerTree
                          onEditFill={layer => { if (layer.fillSource) void startFill(layer.fillSource.kind, layer).catch(workflowError); }}
                          onEditSmartObject={(layer) => void openSmartContents(layer).catch(workflowError)}
                          expectedSession={doc?.session ?? ""}
                          documentId={doc?.document ?? null}
                          incarnation={doc?.incarnation ?? 0}
                          revision={doc?.revision ?? 0}
                          docWidth={doc?.width}
                          docHeight={doc?.height}
                          layers={doc?.layers ?? []}
                          target={activeTarget}
                          selectedIds={selectedIds}
                          selectedFilterId={activeTab?.selectedFilterId ?? null}
                          disabled={busyCmd}
                          onTransferMask={commands.everyday.transferMask}
                          onSelectTarget={handleSelectTarget}
                          onToggleVisibility={(id, vis) =>
                            void handleToggleVisibility(id, vis)
                          }
                          onRenameLayer={(id, next) => void handleRenameLayer(id, next)}
                          onReorderLayer={(id, dir) => void handleReorderLayer(id, dir)}
                          onMoveLayerTo={(id, parentId, idx) =>
                            void handleMoveLayerTo(id, parentId, idx)
                          }
                          onDuplicateLayer={(id) => void handleDuplicateLayer(id)}
                          onDeleteLayer={(id) => void handleDeleteLayer(id)}
                          onExpandLayerToCanvas={(id) =>
                            void handleExpandLayerToCanvas(id)
                          }
                          onToggleFilterVisible={(layerId, filterId, vis) =>
                            void handleToggleFilterVisible(layerId, filterId, vis)
                          }
                          onRemoveFilter={(layerId, filterId) =>
                            void handleRemoveFilter(layerId, filterId)
                          }
                          onSelectFilter={(layerId, fx) => {
                            if (!doc) return;
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.snapshot.document === doc.document
                                  ? {
                                      ...t,
                                      target: { layerId, component: "layer" },
                                      selectedIds: [layerId],
                                      selectedFilterId: fx.id,
                                    }
                                  : t
                              )
                            );
                          }}
                          onOpenContextMenu={(clientX, clientY, layerId) => {
                            closeAllPopovers("layerMenu");
                            setLayerContextMenu({ clientX, clientY, layerId });
                          }}
                          onSelectLayerAlpha={(layerId, mode, fromMask) =>
                            void handleSelectLayerAlpha(layerId, mode, fromMask)
                          }
                          onToggleShowMask={(layerId, show) =>
                            void handleToggleShowMask(layerId, show)
                          }
                          onToggleDisableMask={(layerId, disabled) =>
                            void handleToggleDisableMask(layerId, disabled)
                          }
                          onDeleteMask={(layerId) => void handleDeleteMask(layerId, false)}
                          onSoloLayer={(layerId) => void handleSoloLayer(layerId)}
                          onToggleClipping={(layerId, clipped) =>
                            void handleToggleClipping(layerId, clipped)
                          }
                          onOpenLayerStyles={(layerId) => setLayerStylesTargetId(layerId)}
                          renameRequest={layerRenameReq}
                          aiLayerIds={docAiLayerIds}
                          hasSelection={Boolean(doc?.selection && !doc.selection.empty)}
                        />
                      ) : bottomTab === "comps" ? (
                        <LayerComps key={checkpointKey(doc)} comps={[...(doc.layerComps ?? [])].reverse()}
                          onExport={()=>setStudioTool("file.exportComps")}
                          busy={busyCmd || !!blurPreview} onRun={args => runWorkflowEdit("document.layerComp",args)} />
                      ) : bottomTab === "history" ? (
                        <div style={{display: "flex", flexDirection: "column", height: "100%", minWidth: 0}}>
                          {doc && <div style={{maxHeight: "65%", overflowY: "auto", flexShrink: 0}}>
                            <HistorySnapshots key={checkpointKey(doc)} snapshots={snapshots} sourceId={sourceId}
                              busy={busyCmd || !!blurPreview} canPaint={canRetouch} onChoose={chooseSnapshot}
                              onManage={manageSnapshot} onBrush={() => activateGuidedTool("history-brush")}
                              onRestore={() => { if (activeLayer && sourceId) {
                                if (maskEditor) setMaskEditor();
                                void runWorkflowEdit("layer.retouch", { kind: "restore", layerId: activeLayer.id, snapshotId: sourceId }).catch(workflowError);
                              } }}
                              onOpenCopy={() => { if (sourceId) void duplicateDocument(sourceId).catch(workflowError); }} />
                          </div>}
                          <div style={{overflowY: "auto", minHeight: 0}}>
                            <HistoryTimeline timeline={historyTimeline} busy={busyCmd}
                              onJump={(dir, steps) => void handleHistoryJump(dir, steps)} />
                          </div>
                        </div>
                      ) : (
                        <div className="paths-panel">
                          {!doc || !doc.paths || doc.paths.length === 0 ? (
                            <p className="empty-hint">
                              No vector paths yet. Use the Pen tool (N) to place points.
                            </p>
                          ) : (
                            <ul className="path-list">
                              {doc.paths.map((pth) => (
                                <li key={pth.id} className="path-row">
                                  <div>
                                    <strong>{pth.name}</strong>
                                    <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                                      <button className="pill-toggle" disabled={busyCmd||pth.strokeCount!==1} onClick={()=>setStudioTool("path:"+pth.id)}>Edit…</button>
                                      {activeLayer && <button className="pill-toggle" disabled={busyCmd||pth.strokeCount!==1}
                                        onClick={()=>void runWorkflowEdit("path.vectorMask",{action:activeLayer.vectorPathId===pth.id?"unlink":activeLayer.hasMask?"wrap":"link",layerId:activeLayer.id,pathId:pth.id}).catch(workflowError)}>
                                        {activeLayer.vectorPathId===pth.id?"Unlink mask":activeLayer.hasMask?"Add group mask":"Vector mask"}</button>}
                                      {activeLayer?.vectorPathId&&activeLayer.vectorPathId!==pth.id&&
                                        (activeLayer.vectorParts?.some(p=>p.pathId===pth.id)?
                                          <span className="meta-dim">In mask · {activeLayer.vectorParts.find(p=>p.pathId===pth.id)?.op}</span>:
                                          <select className="text-input" aria-label="Combine with vector mask" value="" disabled={busyCmd||pth.strokeCount!==1}
                                            onChange={e=>void runWorkflowEdit("path.vectorMask",{action:"combine",layerId:activeLayer.id,pathId:pth.id,operation:e.target.value}).catch(workflowError)}>
                                            <option value="" disabled>Combine…</option><option value="add">Add</option>
                                            <option value="subtract">Subtract</option><option value="intersect">Intersect</option>
                                          </select>)}
                                    </div>
                                    <div className="meta-dim tabular">
                                      {pth.strokeCount} stroke · {pth.anchorCount} anchors
                                    </div>
                                  </div>
                                  <div className="btn-group">
                                    <button
                                      type="button"
                                      className="pill-toggle"
                                      disabled={busyCmd}
                                      onClick={() => void handlePathToSelection(pth.id)}
                                    >
                                      Select
                                    </button>
                                    <button
                                      type="button"
                                      className="pill-toggle"
                                      disabled={busyCmd || !activeLayer || activeLayer.kind === "group"}
                                      onClick={() => void handleStrokePath(pth.id)}
                                    >
                                      Stroke
                                    </button>
                                    <button
                                      type="button"
                                      className="icon-btn mini-btn"
                                      aria-label={`Delete path ${pth.name}`}
                                      disabled={busyCmd}
                                      onClick={() => void handleDeletePath(pth.id)}
                                    >
                                      <Trash size={12} weight="regular" aria-hidden="true" />
                                    </button>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Icon-Led Layer Stack Action Footer */}
                    <div className="layers-footer studio-icon-footer" style={{ position: "relative" }}>
                      {adjMenuOpen && (
                        <div
                          ref={adjMenuRef}
                          className="adj-layer-popover canvas-context-menu"
                          role="menu"
                          aria-label="New Adjustment Layer"
                        >
                          <div className="ctx-label">New Adjustment Layer</div>
                          {adjustmentTypes.map(([, k, label]) => (
                            <button
                              key={k}
                              type="button"
                              className="ctx-item"
                              role="menuitem"
                              onClick={() => void handleAddAdjustmentLayer(k, false)}
                            >
                              <span>{label}</span>
                            </button>
                          ))}
                          <div className="ctx-sep" />
                          <button
                            type="button"
                            className="ctx-item is-accent"
                            role="menuitem"
                            onClick={() => {
                              setAdjMenuOpen(false);
                              setLutRangeOpen("lut");
                            }}
                          >
                            <span>3D LUT Grade (.cube)…</span>
                          </button>
                          <button
                            type="button"
                            className="ctx-item"
                            role="menuitem"
                            onClick={() => {
                              setAdjMenuOpen(false);
                              setLutRangeOpen("range");
                            }}
                          >
                            <span>Luminosity / Hue Range Mask…</span>
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        data-guide="new-layer" aria-label="New Layer (⇧⌘N)"
                        title="New Layer (⇧⌘N)"
                        disabled={busyCmd}
                        onClick={() => void handleCreateLayer("layer")}
                      >
                        <Plus size={15} weight="bold" aria-hidden="true" />
                      </button>
                      <button
                        ref={adjTriggerRef}
                        type="button"
                        className={`icon-btn footer-icon-btn ${adjMenuOpen ? "is-active" : ""}`}
                        aria-label="New Adjustment Layer or 3D LUT"
                        title="New Adjustment Layer (Curves, Levels, 3D LUT, Range Mask)"
                        disabled={busyCmd}
                        onClick={() => {
                          closeAllPopovers("adj");
                          setAdjMenuOpen((v) => !v);
                        }}
                      >
                        <CircleHalf size={15} weight="duotone" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Layer Styles (fx)"
                        title="Layer Styles (fx): Stroke, Glow, Drop Shadow, Bevel, Overlay"
                        disabled={!activeLayer || activeLayer.kind === "group" || busyCmd}
                        onClick={() => activeLayer && setLayerStylesTargetId(activeLayer.id)}
                      >
                        <Sparkle size={15} weight="duotone" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Add Layer Mask (Option-click for Black hide-all mask)"
                        title="Add Layer Mask (Click: Reveal All · ⌥Click: Hide All)"
                        disabled={!activeLayer || activeLayer.hasMask || busyCmd}
                        onClick={(e) => void handleAddMask(e.altKey ? "black" : "white")}
                      >
                        <SquareHalf size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label={
                          selectedIds.length >= 2
                            ? `Group ${selectedIds.length} Selected Layers (⌘G)`
                            : "New Layer Group (⌘G)"
                        }
                        title={
                          selectedIds.length >= 2
                            ? `Group ${selectedIds.length} Selected Layers (⌘G)`
                            : "New Layer Group (⌘G)"
                        }
                        disabled={busyCmd}
                        onClick={() => void handleGroupSelected()}
                      >
                        <FolderSimplePlus size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label={
                          selectedIds.length > 1
                            ? `Merge ${selectedIds.length} Selected Layers (⌘E)`
                            : "Merge Layer Down (⌘E)"
                        }
                        title={
                          selectedIds.length > 1
                            ? `Merge ${selectedIds.length} Selected Layers (⌘E)`
                            : "Merge Down / Merge Group (⌘E)"
                        }
                        disabled={!activeLayer || busyCmd}
                        onClick={() => void handleMergeSelected()}
                      >
                        <GitMerge size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Layer options menu (Merge, Flatten, Rasterize, Mask)"
                        title="Layer Menu — Merge Down, Merge Visible, Stamp Visible, Flatten…"
                        disabled={!activeLayer || busyCmd}
                        onClick={(ev) => {
                          if (!activeLayer) return;
                          closeAllPopovers("layerMenu");
                          const rect = ev.currentTarget.getBoundingClientRect();
                          setLayerContextMenu({
                            clientX: rect.left - 180,
                            clientY: rect.top - 420,
                            layerId: activeLayer.id,
                          });
                        }}
                      >
                        <DotsThree size={16} weight="bold" aria-hidden="true" />
                      </button>
                      <div className="footer-spacer" />
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        data-guide="duplicate" aria-label="Duplicate active layer (⌘J)"
                        title="Duplicate Layer (⌘J)"
                        disabled={!activeLayer || busyCmd}
                        onClick={() => activeLayer && void handleDuplicateLayer(activeLayer.id)}
                      >
                        <Copy size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Delete active layer"
                        title="Delete Layer"
                        disabled={!activeLayer || busyCmd}
                        onClick={() => activeLayer && void handleDeleteLayer(activeLayer.id)}
                      >
                        <Trash size={15} weight="regular" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </aside>
              </div>
            )}
          </div>
        </main>
      </div>

      {showTelemetry && <TelemetryStrip stats={telemetry} worker={worker} />}

      {doc && (
        <CanvasContextMenu
          menu={contextMenu}
          underPointer={contextMenu?.layerIds?.map(id=>{
            const path=(nodes:typeof doc.layers):string=>{for(const n of nodes){if(n.id===id)return n.name;const child=path(n.children);if(child)return n.name+" / "+child}return ""};
            return {id,name:path(doc.layers),thumbnail:<span className="layers-here-thumb">
              <LayerThumbnailCanvas documentId={doc.document} expectedSession={doc.session??""}
                incarnation={doc.incarnation} revision={doc.revision} layerId={id} component="layer" fallbackGlyph="L"/>
            </span>};
          })}
          hitLayer={
            contextMenu?.hitLayerId
              ? findLayerById(doc.layers, contextMenu.hitLayerId)
              : null
          }
          activeLayer={activeLayer}
          docWidth={doc.width}
          docHeight={doc.height}
          hasSelection={!!doc.selection && !doc.selection.empty}
          editingMask={activeTarget?.component === "mask"}
          onClose={() => setContextMenu(null)}
          onSelectLayer={(id) =>
            handleSelectTarget({ layerId: id, component: "layer" })
          }
          onCenterLayer={() => void handleAlignCenter()}
          onExpandLayerToCanvas={() =>
            activeLayer && void handleExpandLayerToCanvas(activeLayer.id)
          }
          onEnableTransparency={() =>
            activeLayer && void handleAddAlphaChannel(activeLayer.id)
          }
          onDuplicateLayer={() =>
            activeLayer && void handleDuplicateLayer(activeLayer.id)
          }
          onAddMask={() => void handleAddMask("white")}
          onAddDropShadow={() => void handleAddDropShadow()}
          onToggleLock={() =>
            activeLayer &&
            void handleSetLockContent(
              activeLayer.id,
              isTargetMask ? "mask" : "layer",
              !isActiveLocked
            )
          }
          onDeleteLayer={() =>
            activeLayer && void handleDeleteLayer(activeLayer.id)
          }
          onOutlineSelection={() => void handleStrokeSelection()}
          onLiftSelectionToLayer={() =>
            void handleMoveSelectionContent(0, 0, false, true)
          }
          onInvertSelection={() => void handleSelectAction("select.invert")}
          onDeselect={() => void handleSelectAction("select.clear")}
          onFitView={() => controllerRef.current?.fitToViewport()}
          onActualSize={() => controllerRef.current?.setActualPixels()}
          onOpenInlineAi={(sc) => {
            setInlineAiScope(sc);
            setInlineAiOpen(true);
          }}
        />
      )}
      {!showEdges && doc?.selection && !doc.selection.empty && <button className="btn btn-secondary" style={{position:"absolute",bottom:54,left:"45%",zIndex:30}} onClick={()=>workspace.toolSettings.setShowEdges(true)}>Selection active · edges hidden</button>}
      <CanvasViews w={workspace} b={commands}/>
      <EverydayTools workspace={workspace} commands={commands}/>
      <StudioDialogHost workspace={workspace} commands={commands} />
    </div>
  );
};
