import { helpDialogOpen } from "./neuralHelp/useEditorGuide";
import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { clipboardTextAction, findLayerById, getPlatformCapabilities, getStartupOpenPaths } from "./protocol";
import { classifyEscapeTarget, isEditableField, isRangeInput } from "./canvas/keyboardGuards";
import { isGuidedTool, isRetouchTool } from "./canvas/selectionGuide";
import { isZoomInShortcut, isZoomOutShortcut, matchLetterShortcut } from "./canvas/shortcuts";
import { shortcutKey } from "./utils/keyBindings";
import { quickKeySlot } from "./utils/quickKeys";
import type { StudioWorkspace } from "./useStudioWorkspace";
import type { StudioCommands } from "./useStudioCommands";

export function useStudioShortcuts(workspace: StudioWorkspace, commands: StudioCommands) {
  const {
    toolSettings: {
      setTool, cropRect, draftPathPoints, setDraftPathPoints, brushColor, secondaryColor, setMixerFlow,
      swapColors, setEdgeSize, setBrushSize, setBrushHardness, setBrushOpacity, selectionMode, zoomMode,
      stabilizer, pressureCurve, symmetryMode, wrapAroundMode, cropAspect, setWrapAroundMode,
      setSymmetryMode,
    },
    paletteOpen, newDocOpen, compatOpen, exportOpen, canvasSizeOpen, keyboardHelpOpen, aboutOpen,
    mcpOpen, controllerRef, setPaletteOpen, manualOpen, setManualOpen, setKeyboardHelpOpen, announce,
    tabsRef, doc, switchActiveTab, setFocusMode, regionRefs, activeLayer, setBottomTab,
    setLayerRenameReq, inlineTextEditId, setInlineTextEditId, freshTextLayerIdRef, handleDeleteLayer,
    tool, maskEditor, setMaskEditor, contextMenu, layerContextMenu, radialPalettePos, colorPickerOpen,
    workspaceMenuOpen, adjMenuOpen, histogramOpen, closeAllPopovers, splitCompareActive,
    setSplitCompareActive, opacityGestureRef, cancelOpacityGesture, blurPreviewRef,
    handleAbortBlurPreview, activeStrokeIdRef, handleCancelCrop, handleSelectAction, activeTarget,
    handleClearLayerSelection, handleCommitBlurPreview, handleCommitCrop, handleCommitPath,
    handleRequestCloseDoc, handleRedo, handleCreateLayer, setDialogs, handleBrowseOpen,
    handleSaveProject, handleSaveCopy, handleStampVisible, handleMergeVisible, handleMergeSelected,
    setAgentMode, handleToggleVoiceStudio, setViewRotationDeg, setViewMirroredX, handleCopyPixels,
    handlePastePixels, handlePrintDocument, setShowRulers, blurPreview, handleStartEffectPreview,
    handleApplyInstantEffect, handleLayerViaCopy, handleToggleClipping, setInlineAiScope,
    setInlineAiOpen, handleUngroupLayer, handleGroupSelected, handleNewFromClipboard, setBanner,
    handleContentAwareFill, handleFillLayer, handleClearSelectedPixels, setAltHeld, spaceHeldRef,
    tempZoomUsedRef, setShiftHeld, handleUndo, stateRef, nudgeQueueRef, activeDocIdRef,
    handleMoveSelectionContent, handleToggleSplitCompare, setClippingOverlay, lastCursorClientRef,
    setRadialPalettePos, resetColorsBW, opacityDigitBufRef, handleQuickLayerOpacity,
    handleDuplicateLayer, translateActiveLayer, showRulers, clippingOverlay, hdrExposureEv,
    gamutWarning, prefs, setPlatformCaps, openPaths, viewRotationDeg, viewMirroredX, activeArtboards,
    handleRefreshHistogram, handlePlaceLinked, handleCaptureLayeredWindows, handleConvertMode,
    handleConvertPrecision, handleRotateImage90, handleFlipImage, handleAlignCenter, handleFlattenImage,
    handleRasterizeLayer, handleFlipLayer, handleRotateLayer90, handleExpandLayerToCanvas,
    handleAddMask, handleApplyMask, handleInvertMask, handleAddAlphaChannel, handleSelectLayerAlpha,
    handleStrokeSelection, handleMaskBackground, handleAddDropShadow, setMcpInitialTarget,
    setHistogramOpen, setGamutWarning, toggleLayerBoundary, setHdrHudDismissed, setHdrHudOpen,
    openBrushLibrary, importBrushPack, setChannelsStudioOpen, handleOcrDerasterizeText,
    handleExplodeToLayers, setProceduralStudioOpen, setAgentHubTab, setLiveSketch,
    setLayerStylesTargetId, setLutRangeOpen, handleFrequencySeparation, handleLocalVision,
    setColorStudioOpen, handleResetWorkspace, updatePrefs, setBackdrop, setShowTelemetry, openBugReport,
    workday, handleCheckForUpdates, setDragHover, setPendingDropPaths, handleCloseDoc,
  } = workspace;
  const {
    shortcutRef, runWorkflowCommand,
  } = commands;

  const held=useRef<{before:typeof tool;code:string;since:number;used:boolean} | null>(null);
  const returnFrame=useRef(0);
  useEffect(()=>()=>cancelAnimationFrame(returnFrame.current),[]);
  // Global keyboard shortcuts (Section 5 scopes)
  useEffect(() => {
    const hasOpenModal = () =>
      paletteOpen ||
      newDocOpen ||
      compatOpen ||
      exportOpen ||
      canvasSizeOpen ||
      keyboardHelpOpen ||
      aboutOpen ||
      mcpOpen || helpDialogOpen() ||
      Boolean(document.querySelector("dialog[open]"));

    const startEraser=(e:KeyboardEvent)=>{
      if(e.repeat || held.current || controllerRef.current?.isGestureActive())return;
      cancelAnimationFrame(returnFrame.current);
      if(tool!=="eraser")held.current={before:tool,code:e.code||e.key,since:performance.now(),used:false};
      setTool("eraser");
    };
    const trackStroke=(e:PointerEvent)=>{
      if(held.current && e.target instanceof HTMLCanvasElement)held.current.used=true;
    };
    const releaseEraser=(blur=false)=>{
      const last=held.current;
      held.current=null;
      if(!last || (!blur && !last.used && performance.now()-last.since<180))return;
      const restore=()=>{
        if(controllerRef.current?.isGestureActive()){
          returnFrame.current=requestAnimationFrame(restore);
          return;
        }
        setTool(current=>current==="eraser"?last.before:current);
      };
      restore();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;

      // Sync CapsLock precision crosshair state whenever any key event arrives
      if (typeof e.getModifierState === "function") {
        controllerRef.current?.setCapsLockPrecision(e.getModifierState("CapsLock"));
      }

      if (mod && matchLetterShortcut(e, "k")) {
        // Don't stack Command Palette over other open modal studios (only toggle palette itself)
        if (!paletteOpen && hasOpenModal()) return;
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      if (e.key === "F1") {
        if (!manualOpen && hasOpenModal()) return;
        e.preventDefault();
        setManualOpen((v) => !v);
        return;
      }

      if (e.key === "?" && !mod && !isEditableField(e.target)) {
        if (!keyboardHelpOpen && hasOpenModal()) return;
        e.preventDefault();
        setKeyboardHelpOpen((v) => !v);
        return;
      }

      if (hasOpenModal()) {
        return;
      }

      if(e.isComposing || e.defaultPrevented)return;
      if((e.key==="ContextMenu" || (e.key==="F10" && e.shiftKey)) && !isEditableField(e.target) && doc){
        e.preventDefault();
        controllerRef.current?.showLayersHere();
        return;
      }
      if (contextMenu && (e.key==="Tab" || e.key==="Enter" || e.code==="Space"))return;
      const custom=shortcutRef.current.remapped.get(shortcutKey(e));
      if(custom!==undefined && !isEditableField(e.target)){
        e.preventDefault();
        if(!custom || e.repeat || controllerRef.current?.isGestureActive())return;
        if(!custom.enabled)announce(custom.disabledReason || "Command unavailable here");
        else if(custom.id==="tool.eraser")startEraser(e);
        else custom.run();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e,"h") && !isEditableField(e.target)) {
        e.preventDefault(); runWorkflowCommand("view.edges"); return;
      }
      const slot = quickKeySlot(e);
      if (slot && !isEditableField(e.target) && !e.defaultPrevented) {
        const {quickKeys,commands} = shortcutRef.current;
        const id = quickKeys[slot];
        if (id) {
          e.preventDefault();
          if (controllerRef.current?.isGestureActive() || e.repeat) return;
          const command = commands.find(c => c.id === id);
          if (command?.enabled) command.run();
          else announce(command?.disabledReason || "This command is unavailable here");
          return;
        }
      }

      // Ctrl+Tab / Ctrl+Shift+Tab cycles open documents cleanly
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
        if (tabsRef.current.length > 1) {
          e.preventDefault();
          const list = tabsRef.current;
          const idx = list.findIndex((t) => t.snapshot.document === doc?.document);
          const step = e.shiftKey ? -1 : 1;
          const next = list[(Math.max(0, idx) + step + list.length) % list.length];
          if (next) switchActiveTab(next.snapshot.document);
        }
        return;
      }

      // Photoshop Tab: toggle Focus Mode (hide/show all floating studio panels!)
      if (e.key === "Tab" && !mod && !e.altKey && !e.shiftKey && !isEditableField(e.target)) {
        const inTree = e.target instanceof HTMLElement && e.target.closest(".layer-tree") !== null;
        if (!inTree && doc) {
          e.preventDefault();
          setFocusMode((v) => !v);
          return;
        }
      }

      if (e.key === "F6") {
        e.preventDefault();
        const regions = regionRefs.current.filter((r): r is HTMLElement => r !== null);
        if (regions.length > 0) {
          const active = document.activeElement;
          const curIdx = regions.findIndex((r) => r === active || r.contains(active));
          const step = e.shiftKey ? -1 : 1;
          const nextIdx = (curIdx + step + regions.length) % regions.length;
          regions[nextIdx].focus();
        }
        return;
      }

      // Global F2 renames the active layer cleanly
      if (e.key === "F2" && !mod && !e.altKey && !isEditableField(e.target)) {
        if (activeLayer) {
          e.preventDefault();
          setBottomTab("layers");
          setLayerRenameReq({ layerId: activeLayer.id, seq: Date.now() });
        }
        return;
      }

      if (e.key === "Escape") {
        const cancelInlineTextEdit = () => {
          if (!inlineTextEditId) return false;
          const cancelId = inlineTextEditId;
          setInlineTextEditId(null);
          if (freshTextLayerIdRef.current === cancelId) {
            freshTextLayerIdRef.current = null;
            void handleDeleteLayer(cancelId, true);
          }
          return true;
        };
        // Round 2 Blocking #5: Text inputs own Escape (e.g. layer rename field), whereas
        // <select>, <input type="number">, and <input type="color"> blur cleanly and still let Escape work!
        const escDisposition = classifyEscapeTarget(e.target);
        if (escDisposition === "block-text") {
          if (tool === "refine-edge" && !controllerRef.current?.isGestureActive()) {
          e.preventDefault();
          setTool("quick-select");
          return;
        }
        if (maskEditor && !controllerRef.current?.isGestureActive()) {
          e.preventDefault();
          setMaskEditor();
          return;
        }
        if (cancelInlineTextEdit()) {
            e.preventDefault();
          }
          return;
        }
        if (escDisposition === "blur-and-continue" && e.target instanceof HTMLElement) {
          e.target.blur();
        }
        // 1. Always close the top-most floating popover FIRST and STOP — never fall through
        //    to deselect selections, cancel crops, or clear active layer!
        if (
          contextMenu ||
          layerContextMenu ||
          radialPalettePos ||
          colorPickerOpen ||
          workspaceMenuOpen ||
          adjMenuOpen ||
          histogramOpen
        ) {
          e.preventDefault();
          closeAllPopovers();
          return;
        }
        if (cancelInlineTextEdit()) {
          e.preventDefault();
          return;
        }
        if (splitCompareActive) {
          e.preventDefault();
          setSplitCompareActive(false);
          controllerRef.current?.setSplitCompare(false);
          return;
        }
        if (controllerRef.current?.cancelActiveGesture()) {
          e.preventDefault();
          return;
        }
        if (opacityGestureRef.current) {
          e.preventDefault();
          void cancelOpacityGesture();
          return;
        }
        if (blurPreviewRef.current) {
          e.preventDefault();
          void handleAbortBlurPreview();
          return;
        }
        if (activeStrokeIdRef.current) {
          e.preventDefault();
          void controllerRef.current?.cancelActiveStroke();
          return;
        }
        if (cropRect && tool === "crop") {
          e.preventDefault();
          handleCancelCrop();
          return;
        }
        if (draftPathPoints.length > 0 && tool === "pen") {
          e.preventDefault();
          setDraftPathPoints([]);
          controllerRef.current?.setDraftPathPoints([]);
          return;
        }
        if (doc?.selection && !doc.selection.empty) {
          e.preventDefault();
          void handleSelectAction("select.clear");
          return;
        }
        if (activeTarget) {
          e.preventDefault();
          handleClearLayerSelection();
          return;
        }
      }

      // Enter commits active live effect preview when not typing in a field
      if (e.key === "Enter" && blurPreviewRef.current && !isEditableField(e.target)) {
        e.preventDefault();
        void handleCommitBlurPreview();
        return;
      }

      if (e.key === "Enter" && tool === "poly-lasso" && controllerRef.current?.hasDraftPolyLasso() && !isEditableField(e.target)) {
        e.preventDefault();
        controllerRef.current.commitPolyLasso();
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && tool === "poly-lasso" && controllerRef.current?.hasDraftPolyLasso() && !isEditableField(e.target)) {
        e.preventDefault();
        controllerRef.current.popPolyLassoPoint();
        return;
      }

      if (e.key === "Enter" && tool === "crop" && cropRect && !isEditableField(e.target)) {
        e.preventDefault();
        void handleCommitCrop();
        return;
      }
      if (e.key === "Enter" && tool === "pen" && draftPathPoints.length >= 2 && !isEditableField(e.target)) {
        e.preventDefault();
        void handleCommitPath(true);
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && tool === "pen" && draftPathPoints.length > 0 && !isEditableField(e.target)) {
        e.preventDefault();
        setDraftPathPoints((prev) => {
          const next = prev.slice(0, -1);
          controllerRef.current?.setDraftPathPoints(next);
          return next;
        });
        return;
      }

      if (isEditableField(e.target)) return;

      // Cmd/Ctrl+W webview close-tab fallback
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "w")) {
        if (doc) {
          e.preventDefault();
          handleRequestCloseDoc(doc.document);
        }
        return;
      }

      // Windows/Linux Ctrl+Y Redo support
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "y")) {
        e.preventDefault();
        void handleRedo();
        return;
      }

      if (mod && matchLetterShortcut(e, "n")) {
        e.preventDefault();
        if (e.shiftKey) {
          void handleCreateLayer("layer");
        } else {
          setDialogs({ newDocOpen: true });
        }
        return;
      }
      if (mod && matchLetterShortcut(e, "o")) {
        e.preventDefault();
        void handleBrowseOpen();
        return;
      }
      if (mod && !e.shiftKey && matchLetterShortcut(e, "s")) {
        e.preventDefault();
        void handleSaveProject();
        return;
      }
      if (mod && e.shiftKey && matchLetterShortcut(e, "s")) {
        e.preventDefault();
        if (e.altKey) void handleSaveCopy(); else runWorkflowCommand("file.saveAs");
        return;
      }
      if (mod && e.altKey && e.shiftKey && matchLetterShortcut(e, "w")) {
        e.preventDefault();
        if (doc) setDialogs({ exportOpen: true });
        return;
      }
      if (mod && e.altKey && e.shiftKey && matchLetterShortcut(e, "e")) {
        e.preventDefault();
        if (doc) void handleStampVisible();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "e")) {
        e.preventDefault();
        if (doc) void handleMergeVisible();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "e")) {
        e.preventDefault();
        if (doc) void handleMergeSelected();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "p")) {
        e.preventDefault();
        if (doc) setDialogs({ copilotOpen: true });
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "a")) {
        e.preventDefault();
        setAgentMode((v) => !v);
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "v")) {
        e.preventDefault();
        handleToggleVoiceStudio();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "x")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind !== "group") setDialogs({ liquifyOpen: true });
        return;
      }
      if (!mod && e.altKey && (e.code === "BracketLeft" || e.code === "BracketRight" || e.code === "Digit0")) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 15;
        if (e.code === "BracketLeft") setViewRotationDeg((d) => d - step);
        else if (e.code === "BracketRight") setViewRotationDeg((d) => d + step);
        else {
          setViewRotationDeg(0);
          setViewMirroredX(false);
        }
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "r")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind !== "group") setDialogs({ selectMaskOpen: true });
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "i")) {
        e.preventDefault();
        if (doc) setDialogs({ imageSizeOpen: true });
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "c")) {
        e.preventDefault();
        if (doc) setDialogs({ canvasSizeOpen: true });
        return;
      }
      if (mod && !e.altKey && matchLetterShortcut(e, "c")) {
        e.preventDefault();
        if (doc) void handleCopyPixels(e.shiftKey, false);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && matchLetterShortcut(e, "x")) {
        e.preventDefault();
        if (doc) void handleCopyPixels(false, true);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && matchLetterShortcut(e, "v")) {
        e.preventDefault();
        if (doc) void handlePastePixels();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "p")) {
        e.preventDefault();
        if (doc) void handlePrintDocument();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "r")) {
        e.preventDefault();
        if (doc) setShowRulers((v) => !v);
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "l")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          void handleStartEffectPreview(activeLayer.id, "gimp:levels", "Levels", { inLow: 0, inHigh: 1, outLow: 0, outHigh: 1 });
        }
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "m")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          void handleStartEffectPreview(activeLayer.id, "gimp:curves", "Curves", { channel: "value", points: [[0, 0], [0.5, 0.58], [1, 1]] });
        }
        return;
      }
      if (mod && !e.altKey && matchLetterShortcut(e, "u")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          if (e.shiftKey) {
            void handleApplyInstantEffect(activeLayer.id, "gegl:saturation", "Desaturate", { scale: 0 });
          } else {
            void handleStartEffectPreview(activeLayer.id, "gegl:hue-chroma", "Hue & Saturation", { hue: 0, chroma: 18, lightness: 0 });
          }
        }
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "i")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          void handleApplyInstantEffect(activeLayer.id, "gegl:invert-gamma", "Invert Colors", {});
        }
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "t")) {
        e.preventDefault();
        if (doc && activeLayer) {
          setTool("move");
          announce(`Free Transform ready on "${activeLayer.name}" — drag corner handles or edges`);
        }
        return;
      }
      if (mod && matchLetterShortcut(e, "a")) {
        e.preventDefault();
        void handleSelectAction("select.all");
        return;
      }
      if (mod && !e.altKey && e.shiftKey && matchLetterShortcut(e, "d")) {
        e.preventDefault();
        runWorkflowCommand("select.reselect");
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && matchLetterShortcut(e, "f")) {
        e.preventDefault();
        runWorkflowCommand("effect.repeat");
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "d")) {
        e.preventDefault();
        void handleSelectAction("select.clear");
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "i")) {
        e.preventDefault();
        void handleSelectAction("select.invert");
        return;
      }
      if (mod && matchLetterShortcut(e, "j")) {
        e.preventDefault();
        if (activeLayer) void handleLayerViaCopy(e.shiftKey);
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "g")) {
        e.preventDefault();
        if (activeLayer) {
          void handleToggleClipping(activeLayer.id, !activeLayer.clipped);
        }
        return;
      }
      if (mod && !e.altKey && e.key === "/") {
        e.preventDefault();
        if (doc) {
          setInlineAiScope(
            doc.selection && !doc.selection.empty ? "selection" : "canvas"
          );
          setInlineAiOpen((v) => !v);
        }
        return;
      }
      if (mod && !e.altKey && matchLetterShortcut(e, "g")) {
        e.preventDefault();
        if (e.shiftKey) {
          if (activeLayer?.kind === "group") {
            void handleUngroupLayer(activeLayer.id);
          } else if (doc) {
            setInlineAiScope(
              doc.selection && !doc.selection.empty ? "selection" : "canvas"
            );
            setInlineAiOpen((v) => !v);
          }
        } else {
          void handleGroupSelected();
        }
        return;
      }
      if (mod && e.altKey && matchLetterShortcut(e, "v") && !isEditableField(e.target)) {
        e.preventDefault();
        void handleNewFromClipboard();
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        if (maskEditor) {
          e.preventDefault();
          setBanner({ severity: "info", message: "Paint black to remove areas from the mask. Press Q to return to the artwork." });
          return;
        }
        const inLayerTree =
          e.target instanceof HTMLElement && e.target.closest(".layer-tree") !== null;
        const hasActiveSelection = Boolean(doc?.selection && !doc.selection.empty);
        const hasFillModifier = e.shiftKey || e.altKey || mod;
        // Fill shortcuts (⌥⌫ / ⌘⌫ / ⇧⌫) and Clear Selected Pixels ALWAYS win even if layer tree had focus!
        if (doc && activeLayer && (!inLayerTree || hasActiveSelection || hasFillModifier)) {
          if (e.shiftKey && !mod && !e.altKey) {
            e.preventDefault();
            void handleContentAwareFill();
            return;
          }
          if (e.altKey && !mod) {
            e.preventDefault();
            void handleFillLayer(brushColor);
            return;
          }
          if (mod && !e.altKey) {
            e.preventDefault();
            void handleFillLayer(secondaryColor);
            return;
          }
          if (!mod && !e.altKey && hasActiveSelection) {
            e.preventDefault();
            void handleClearSelectedPixels();
            return;
          }
        }
      }

      if (e.key === "Alt" && !e.repeat) {
        setAltHeld(true);
        controllerRef.current?.setAltMeasureHeld(true);
        if (spaceHeldRef.current && (e.metaKey || e.ctrlKey)) {
          tempZoomUsedRef.current = true;
          controllerRef.current?.setTempZoomMode("out");
        }
      }
      if (e.key === "Shift" && !e.repeat) {
        setShiftHeld(true);
        controllerRef.current?.setShiftHeld(true);
      }
      if ((e.key === "Meta" || e.key === "Control") && spaceHeldRef.current) {
        tempZoomUsedRef.current = true;
        controllerRef.current?.setTempZoomMode(e.altKey ? "out" : "in");
      }
      // Spacebar Pan works reliably even after clicking dock/topbar buttons!
      // Only genuine keyboard-focused interactive controls inside popovers/trees bypass it.
      if (e.code === "Space" && doc) {
        const targetEl = e.target as HTMLElement | null;
        const allowButtonActivate =
          targetEl instanceof HTMLButtonElement &&
          targetEl.matches(":focus-visible") &&
          !targetEl.closest(".floating-tool-island, .floating-top-chrome");
        if (!allowButtonActivate) {
          e.preventDefault();
          if (!e.repeat) {
            spaceHeldRef.current = true;
            if (e.metaKey || e.ctrlKey) {
              tempZoomUsedRef.current = true;
              controllerRef.current?.setTempZoomMode(e.altKey ? "out" : "in");
            } else {
              controllerRef.current?.setSpaceHeld(true);
            }
          }
          return;
        }
      }

      if (mod && matchLetterShortcut(e, "z")) {
        e.preventDefault();
        if (e.shiftKey) void handleRedo();
        else void handleUndo();
        return;
      }
      if (mod && !e.altKey && isZoomInShortcut(e)) {
        e.preventDefault();
        controllerRef.current?.stepZoom(1);
        return;
      }
      if (mod && !e.altKey && isZoomOutShortcut(e)) {
        e.preventDefault();
        controllerRef.current?.stepZoom(-1);
        return;
      }
      if (mod && e.key === "0") {
        e.preventDefault();
        controllerRef.current?.fitToViewport();
        return;
      }
      if (mod && e.key === "1") {
        e.preventDefault();
        controllerRef.current?.setActualPixels();
        return;
      }

      // Never hijack Arrow keys when user is adjusting an <input type="range"> slider!
      if (isRangeInput(e.target)) return;

      const inTree =
        e.target instanceof HTMLElement && e.target.closest(".layer-tree") !== null;
      const isArrow = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key);
      if (!inTree && !mod && !e.altKey && isArrow) {
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        const isSelTool =
          tool === "rect-select" ||
          tool === "ellipse-select" ||
          tool === "lasso" ||
          tool === "poly-lasso" ||
          tool === "wand" || (isGuidedTool(tool) && !isRetouchTool(tool));
        const enqueueNudge = (kind: "layer" | "selection") => {
          const curSnap = stateRef.current.doc;
          if (!curSnap) return;
          const pinnedLayerIds =
            kind === "layer"
              ? (stateRef.current.selectedIds.length > 1
                  ? stateRef.current.selectedIds.filter((id) => {
                      const l = findLayerById(curSnap.layers, id);
                      return l && l.kind !== "group";
                    })
                  : stateRef.current.activeTarget?.layerId
                  ? [stateRef.current.activeTarget.layerId]
                  : [])
              : [];
          const q = nudgeQueueRef.current;
          const tail = q.items[q.items.length - 1];
          if (
            tail &&
            tail.docId === curSnap.document &&
            tail.incarnation === curSnap.incarnation &&
            tail.kind === kind &&
            tail.layerIds.join(",") === pinnedLayerIds.join(",")
          ) {
            tail.dx += dx;
            tail.dy += dy;
          } else {
            q.items.push({
              docId: curSnap.document,
              incarnation: curSnap.incarnation,
              session: curSnap.session,
              kind,
              layerIds: pinnedLayerIds,
              dx,
              dy,
            });
          }
          if (q.inFlight) return;
          q.inFlight = true;
          void (async () => {
            try {
              while (q.items.length > 0) {
                const item = q.items.shift()!;
                if (item.dx === 0 && item.dy === 0) continue;
                if (activeDocIdRef.current !== item.docId) {
                  q.items = [];
                  break;
                }
                if (item.kind === "selection") {
                  await handleMoveSelectionContent(item.dx, item.dy, true, false);
                } else {
                  await stateRef.current.translateActiveLayer(item.dx, item.dy, undefined, {
                    docId: item.docId,
                    incarnation: item.incarnation,
                    session: item.session,
                    layerIds: item.layerIds,
                  });
                }
              }
            } finally {
              q.inFlight = false;
            }
          })();
        };
        if (isSelTool && doc?.selection && !doc.selection.empty) {
          e.preventDefault();
          enqueueNudge("selection");
          return;
        }
        if (tool === "move" && activeLayer) {
          e.preventDefault();
          enqueueNudge("layer");
          return;
        }
      }

      // Single-key tool & brush shortcuts: ignore while actively dragging/painting!
      // Uses matchLetterShortcut + e.code bracket fallbacks so Cyrillic/Greek/Hebrew/Arabic & ISO keyboards work!
      if (!mod && !e.altKey && !controllerRef.current?.isGestureActive()) {
        if (matchLetterShortcut(e, "v")) setTool("move");
        else if (matchLetterShortcut(e, "u")) setTool("shape");
        else if (matchLetterShortcut(e, "m")) {
          setTool((cur) => (cur === "rect-select" ? "ellipse-select" : "rect-select"));
        } else if (matchLetterShortcut(e, "l")) {
          setTool((cur) => cur === "lasso" ? "poly-lasso" : cur === "poly-lasso" ? "magnetic-lasso" : "lasso");
        } else if (matchLetterShortcut(e, "g")) {
          setTool((cur) => (cur === "bucket" ? "gradient" : "bucket"));
        } else if (matchLetterShortcut(e, "w")) {
          setTool(cur => !e.shiftKey ? "wand" : cur === "quick-select" ? "object-select" : cur === "object-select" ? "wand" : "quick-select");
        }
        else if (e.key === "\\" || e.code === "Backslash") handleToggleSplitCompare();
        else if (matchLetterShortcut(e, "c")) setTool("crop");
        else if (matchLetterShortcut(e, "b")) setTool("brush");
        else if (matchLetterShortcut(e, "e")) startEraser(e);
        else if (matchLetterShortcut(e, "p")) setTool("pencil");
        else if (matchLetterShortcut(e, "s")) setTool("clone");
        else if (matchLetterShortcut(e, "y")) runWorkflowCommand("tool.historyBrush");
        else if (matchLetterShortcut(e, "j")) {
          if (e.shiftKey) setClippingOverlay((v) => !v);
          else setTool("heal");
        } else if (matchLetterShortcut(e, "o")) {
          setTool((cur) => (cur === "dodge" ? "burn" : "dodge"));
        } else if (matchLetterShortcut(e, "r")) (setMixerFlow(0),setTool("smudge"));
        else if (matchLetterShortcut(e, "n")) setTool("pen");
        else if (matchLetterShortcut(e, "i")) setTool("eyedropper");
        else if (matchLetterShortcut(e, "t")) setTool("text");
        else if (matchLetterShortcut(e, "h")) setTool("hand");
        else if (matchLetterShortcut(e, "z")) setTool("zoom");
        else if (matchLetterShortcut(e, "q") && doc && !e.shiftKey) {
          e.preventDefault();
          if (!e.repeat) runWorkflowCommand("select.quickMask");
        } else if (matchLetterShortcut(e, "q") && doc && e.shiftKey) {
          const curPt = lastCursorClientRef.current;
          setRadialPalettePos((prev) =>
            prev
              ? null
              : {
                  x: curPt.x || window.innerWidth * 0.5,
                  y: curPt.y || window.innerHeight * 0.48,
                }
          );
        } else if (matchLetterShortcut(e, "x") && maskEditor) {
          if (!e.repeat) setMaskEditor({ ...maskEditor, white: !maskEditor.white });
        } else if (matchLetterShortcut(e, "x")) swapColors();
        else if (matchLetterShortcut(e, "d")) resetColorsBW();
        else if ((tool === "history-brush" || tool === "quick-select" || tool === "refine-edge") && (e.key === "[" || e.key === "]")) {
          setEdgeSize(s => Math.min(1000, Math.max(1, s + (e.key === "]" ? 1 : -1) * Math.max(1, Math.round(s / 8)))));
        }
        else if (e.key === "[" || (!e.shiftKey && e.code === "BracketLeft")) {
          setBrushSize((s) => {
            const step = s <= 10 ? 1 : s <= 30 ? 2 : s <= 100 ? 5 : Math.max(10, Math.round(s * 0.12));
            return Math.max(1, s - step);
          });
        } else if (e.key === "]" || (!e.shiftKey && e.code === "BracketRight")) {
          setBrushSize((s) => {
            const step = s < 10 ? 1 : s < 30 ? 2 : s < 100 ? 5 : Math.max(10, Math.round(s * 0.12));
            return Math.min(1000, s + step);
          });
        } else if (e.key === "{" || (e.shiftKey && e.code === "BracketLeft")) {
          setBrushHardness((h) => {
            const next = Math.max(0.0, Number((h - 0.1).toFixed(2)));
            controllerRef.current?.setBrushHardness(next, true);
            return next;
          });
        } else if (e.key === "}" || (e.shiftKey && e.code === "BracketRight")) {
          setBrushHardness((h) => {
            const next = Math.min(1.0, Number((h + 0.1).toFixed(2)));
            controllerRef.current?.setBrushHardness(next, true);
            return next;
          });
        } else if (/^[0-9]$/.test(e.key) && !e.shiftKey && !inTree) {
          // Photoshop 2-digit opacity typing buffer (e.g., "4"+"5" -> 45%, "0"+"0" -> 0%, single "0" -> 100%)
          const now = Date.now();
          const prev = opacityDigitBufRef.current;
          let pct: number;
          if (prev && now - prev.ts <= 550) {
            const twoDigit = Number(prev.digit + e.key);
            opacityDigitBufRef.current = null;
            pct = twoDigit / 100;
          } else {
            opacityDigitBufRef.current = { digit: e.key, ts: now };
            pct = e.key === "0" ? 1.0 : Number(e.key) / 10;
          }
          const isPaint =
            tool === "brush" ||
            tool === "eraser" ||
            tool === "pencil" ||
            tool === "clone" ||
            tool === "heal" ||
            tool === "dodge" ||
            tool === "burn" ||
            tool === "smudge";
          if (isPaint) {
            const clamped = Math.max(0.05, Math.min(1.0, pct));
            setBrushOpacity(clamped);
            announce(`Brush opacity ${Math.round(clamped * 100)}%`);
          } else if (activeLayer) {
            void handleQuickLayerOpacity(activeLayer, pct);
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if(held.current?.code===(e.code||e.key))releaseEraser();
      if (e.code === "Space") {
        spaceHeldRef.current = false;
        tempZoomUsedRef.current = false;
        controllerRef.current?.setSpaceHeld(false);
        controllerRef.current?.setTempZoomMode(null);
      }
      if (e.key === "Meta" || e.key === "Control") {
        controllerRef.current?.setTempZoomMode(null);
        // On macOS WKWebView, releasing Space while Cmd is held swallows Space's keyup event!
        // Clear spaceHeld when leaving a Space+Cmd temp-zoom chord so Hand never gets stuck.
        if (tempZoomUsedRef.current) {
          tempZoomUsedRef.current = false;
          spaceHeldRef.current = false;
          controllerRef.current?.setSpaceHeld(false);
        } else if (spaceHeldRef.current) {
          controllerRef.current?.setSpaceHeld(true);
        }
      }
      if (e.key === "Alt") {
        setAltHeld(false);
        controllerRef.current?.setAltMeasureHeld(false);
        if (spaceHeldRef.current && (e.metaKey || e.ctrlKey)) {
          controllerRef.current?.setTempZoomMode("in");
        }
      }
      if (e.key === "Shift") {
        setShiftHeld(false);
        controllerRef.current?.setShiftHeld(false);
      }
    };

    const clearHeldModifiers = () => {
      releaseEraser(true);
      spaceHeldRef.current = false;
      tempZoomUsedRef.current = false;
      setAltHeld(false);
      setShiftHeld(false);
      controllerRef.current?.setSpaceHeld(false);
      controllerRef.current?.setTempZoomMode(null);
      controllerRef.current?.setAltMeasureHeld(false);
      controllerRef.current?.setShiftHeld(false);
    };

    const onVisibilityChange = () => {
      if (document.hidden) clearHeldModifiers();
    };

    window.addEventListener("pointerdown", trackStroke, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearHeldModifiers);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pointerdown", trackStroke, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearHeldModifiers);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [
    activeDocIdRef,
    activeStrokeIdRef,
    blurPreviewRef,
    controllerRef,
    freshTextLayerIdRef,
    lastCursorClientRef,
    nudgeQueueRef,
    opacityDigitBufRef,
    opacityGestureRef,
    regionRefs,
    setAgentMode,
    setAltHeld,
    setBanner,
    setBottomTab,
    setBrushHardness,
    setBrushOpacity,
    setBrushSize,
    setClippingOverlay,
    setDraftPathPoints,
    setEdgeSize,
    setFocusMode,
    setInlineAiOpen,
    setInlineAiScope,
    setInlineTextEditId,
    setKeyboardHelpOpen,
    setLayerRenameReq,
    setManualOpen,
    setMixerFlow,
    setPaletteOpen,
    setRadialPalettePos,
    setShiftHeld,
    setShowRulers,
    setSplitCompareActive,
    setTool,
    setViewMirroredX,
    setViewRotationDeg,
    shortcutRef,
    spaceHeldRef,
    stateRef,
    tabsRef,
    tempZoomUsedRef,
    aboutOpen,
    activeLayer,
    activeTarget,
    adjMenuOpen,
    announce,
    blurPreview,
    brushColor,
    cancelOpacityGesture,
    canvasSizeOpen,
    closeAllPopovers,
    colorPickerOpen,
    compatOpen,
    contextMenu,
    cropRect,
    doc,
    draftPathPoints,
    exportOpen,
    handleAbortBlurPreview,
    handleApplyInstantEffect,
    handleBrowseOpen,
    handleCancelCrop,
    handleClearLayerSelection,
    handleClearSelectedPixels,
    handleCommitBlurPreview,
    handleCommitCrop,
    handleCommitPath,
    handleContentAwareFill,
    handleCopyPixels,
    handleCreateLayer,
    handleDuplicateLayer,
    handleFillLayer,
    handleGroupSelected,
    handleLayerViaCopy,
    handleMergeSelected,
    handleMergeVisible,
    handleMoveSelectionContent,
    handleNewFromClipboard,
    handlePastePixels,
    handlePrintDocument,
    handleQuickLayerOpacity,
    handleRedo,
    handleRequestCloseDoc,
    handleSaveCopy,
    handleStampVisible,
    handleStartEffectPreview,
    handleToggleVoiceStudio,
    handleUngroupLayer,
    histogramOpen,
    layerContextMenu,
    manualOpen,
    mcpOpen,
    handleSaveProject,
    handleSelectAction,
    handleToggleClipping,
    handleToggleSplitCompare,
    handleUndo,
    inlineTextEditId,
    keyboardHelpOpen,
    newDocOpen,
    paletteOpen,
    radialPalettePos,
    maskEditor,
    setMaskEditor,
    runWorkflowCommand,
    resetColorsBW,
    secondaryColor,
    splitCompareActive,
    swapColors,
    switchActiveTab,
    tool,
    translateActiveLayer,
    workspaceMenuOpen,
  ]);

  // Keep canvas selection boolean mode and zoom mode synchronized
  useEffect(() => {
    controllerRef.current?.setSelectionMode(selectionMode);
  }, [controllerRef, selectionMode]);

  useEffect(() => {
    controllerRef.current?.setZoomMode(zoomMode);
  }, [controllerRef, zoomMode]);

  // Keep canvas pixel rulers synchronized
  useEffect(() => {
    controllerRef.current?.setShowRulers(showRulers);
  }, [controllerRef, showRulers]);

  // Keep GPU shadow/highlight clipping warnings, HDR Display EV & CMYK gamut warning synchronized
  useEffect(() => {
    controllerRef.current?.setShowClippingOverlay(clippingOverlay);
  }, [controllerRef, clippingOverlay]);

  useEffect(() => {
    controllerRef.current?.setHdrExposureEv(hdrExposureEv);
  }, [controllerRef, hdrExposureEv]);

  useEffect(() => {
    controllerRef.current?.setGamutWarning(gamutWarning);
  }, [controllerRef, gamutWarning]);

  // Keep optional non-Move layer boundary overlay synchronized (Move keeps its solid box + handles)
  useEffect(() => {
    controllerRef.current?.setShowLayerBoundary(prefs.showLayerBoundary);
  }, [controllerRef, prefs.showLayerBoundary]);

  // Keep one subscription even when the active document changes.
  const openPathsRef = useRef(openPaths);
  useEffect(() => { openPathsRef.current = openPaths; }, [openPaths]);

  // Detect platform capabilities & handle OS "Open With -> NeuralChroma" / startup CLI paths
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    void getPlatformCapabilities()
      .then((c) => setPlatformCaps(c))
      .catch(() => {});
    // Rust queues every Opened event before signalling us. Subscribe first, then
    // drain that same queue on launch and on each signal so paths are never replayed.
    let disposed = false;
    let unlistenOpen: (() => void) | undefined;
    let pending = Promise.resolve();
    const drain = () => {
      pending = pending.then(async () => {
        if (disposed) return;
        const paths = await getStartupOpenPaths();
        if (paths.length) await openPathsRef.current(paths);
      }).catch((error) => console.error("Could not open requested files", error));
    };
    void listen("open-file-paths", drain).then((unlisten) => {
      if (disposed) unlisten();
      else {
        unlistenOpen = unlisten;
        drain();
      }
    }).catch(drain);
    return () => {
      disposed = true;
      unlistenOpen?.();
    };
  }, [setPlatformCaps]);

  // Keep GPU Viewport Rotation & Mirror View synchronized
  useEffect(() => {
    controllerRef.current?.setViewTransform(viewRotationDeg, viewMirroredX);
  }, [controllerRef, viewRotationDeg, viewMirroredX]);

  // Keep Krita Painting Engine (Stabilizer, Pressure Curve, Symmetry, Wrap-Around) synchronized
  useEffect(() => {
    controllerRef.current?.setPaintingEngine({
      stabilizer,
      pressureCurve,
      symmetryMode,
      wrapAroundMode,
    });
  }, [controllerRef, stabilizer, pressureCurve, symmetryMode, wrapAroundMode]);

  // Keep Multi-Artboards synchronized on Canvas
  useEffect(() => {
    controllerRef.current?.setArtboards(activeArtboards);
  }, [controllerRef, activeArtboards]);

  useEffect(() => {
    if (!blurPreview) {
      controllerRef.current?.setDirectHandle(null);
    }
  }, [controllerRef, blurPreview]);

  // Keep live Histogram HUD refreshed on document edits
  useEffect(() => {
    if (histogramOpen && doc) {
      void handleRefreshHistogram();
    }
  }, [histogramOpen, doc?.document, doc?.revision, handleRefreshHistogram]);

  // Keep canvas controller crop aspect synchronized
  const imageRatio=doc?doc.width/doc.height:null;
  useEffect(() => {
    const [x,y] = cropAspect.split(":").map(Number);
    const ratio = cropAspect === "original" ? imageRatio :
      x > 0 && y > 0 && Number.isFinite(x / y) ? x / y : null;
    if (tool === "crop") controllerRef.current?.setCropAspect(ratio);
  }, [controllerRef, cropAspect, imageRatio, doc?.document, tool]);

  useEffect(() => {
    controllerRef.current?.setShowEdges(workspace.toolSettings.showEdges);
  }, [controllerRef, workspace.toolSettings.showEdges, doc?.document]);

  // Native macOS Menu Bar bridge & Finder Drag-and-Drop opener
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;

    let disposed = false;
    let unlistenMenu: (() => void) | null = null;
    let unlistenDrop: (() => void) | null = null;

    void listen<string>("menu-action", (event) => {
      if (disposed) return;
      const id = event.payload;
      if (helpDialogOpen()) {
        if (id === "edit.copy" || id === "edit.cut") {
          void clipboardTextAction(id === "edit.cut").catch(() => {});
        }
        return;
      }
      // Native menu accelerators can consume the key before WebKit dispatches
      // keydown. Keep text selections (including those in dialogs) in WebKit.
      if ((id === "edit.copy" || id === "edit.cut") &&
          (isEditableField(document.activeElement) || window.getSelection?.()?.isCollapsed === false)) {
        void clipboardTextAction(id === "edit.cut").catch((error) =>
          setBanner({ severity: "error", message: String(error) }));
        return;
      }
      // Block menu actions behind open modal dialogs so dialogs never stack or mutate underneath
      const modalOpen = Boolean(document.querySelector("dialog[open]"));
      if (modalOpen) {
        if (id === "edit.palette" && paletteOpen) {
          setPaletteOpen(false);
        }
        return;
      }
      if (runWorkflowCommand(id)) return;
      if (id === "file.new") setDialogs({ newDocOpen: true });
      else if (id === "file.newFromClipboard") void handleNewFromClipboard();
      else if (id === "file.photoMerge") setDialogs({ photoMergeOpen: true });
      else if (id === "file.tether") setDialogs({ tetherOpen: true });
      else if (id === "file.animation" && doc) setDialogs({ animationOpen: true });
      else if (id === "file.open") void handleBrowseOpen();
      else if (id === "file.placeLinked") void handlePlaceLinked();
      else if (id === "file.adobeAssets") setDialogs({ adobeAssetsOpen: true });
      else if (id === "file.save") void handleSaveProject();
      else if (id === "file.saveCopy") void handleSaveCopy();
      else if (id === "file.export") {
        if (doc) setDialogs({ exportOpen: true });
      } else if (id === "file.recipes") {
        if (doc) setDialogs({ recipesOpen: true });
      } else if (id === "file.batch") setDialogs({ automationOpen: true });
      else if (id === "file.aiBatch") setDialogs({ aiBatchOpen: true });
      else if (id === "file.artboards" && doc) setDialogs({ artboardsOpen: true });
      else if (id === "file.captureWindows") void handleCaptureLayeredWindows();
      else if (id === "file.print") void handlePrintDocument();
      else if (id === "file.close") {
        if (doc) handleRequestCloseDoc(doc.document);
      } else if (id === "edit.undo") void handleUndo();
      else if (id === "edit.redo") void handleRedo();
      else if (id === "edit.copy" || id === "edit.cut") void handleCopyPixels(false, id === "edit.cut");
      else if (id === "edit.copyMerged") void handleCopyPixels(true, false);
      else if (id === "edit.clearPixels") void handleClearSelectedPixels();
      else if (id === "edit.contentAwareFill") void handleContentAwareFill();
      else if (id === "edit.fillFg") void handleFillLayer(brushColor);
      else if (id === "edit.fillBg") void handleFillLayer(secondaryColor);
      else if (id === "edit.freeTransform") setTool("move");
      else if (id === "edit.palette") setPaletteOpen((v) => !v);
      else if (id === "image.modeRgb") void handleConvertMode("rgb");
      else if (id === "image.modeCmyk") void handleConvertMode("cmyk-proof");
      else if (id === "image.modeGray") void handleConvertMode("grayscale");
      else if (id === "image.modeIndexed") void handleConvertMode("indexed");
      else if (id === "image.prec8") void handleConvertPrecision("u8");
      else if (id === "image.prec16") void handleConvertPrecision("u16");
      else if (id === "image.precF16") void handleConvertPrecision("f16");
      else if (id === "image.prec32") void handleConvertPrecision("f32");
      else if (id === "image.colorProfile") {
        if (doc) setDialogs({ colorProfileOpen: true });
      } else if (id === "image.imageSize") {
        if (doc) setDialogs({ imageSizeOpen: true });
      } else if (id === "image.canvasSize") {
        if (doc) setDialogs({ canvasSizeOpen: true });
      } else if (id === "image.cropTool") setTool("crop");
      else if (id === "image.rotateCW") void handleRotateImage90("cw");
      else if (id === "image.rotateCCW") void handleRotateImage90("ccw");
      else if (id === "image.rotate180") void handleRotateImage90("180");
      else if (id === "image.flipH") void handleFlipImage("horizontal");
      else if (id === "image.flipV") void handleFlipImage("vertical");
      else if (id === "image.alignCenter") void handleAlignCenter();
      else if (id === "layer.new") void handleCreateLayer("layer");
      else if (id === "layer.group") void handleGroupSelected();
      else if (id === "layer.ungroup" && activeLayer?.kind === "group") void handleUngroupLayer(activeLayer.id);
      else if (id === "layer.duplicate" && activeLayer) void handleLayerViaCopy(false);
      else if (id === "layer.viaCut" && activeLayer) void handleLayerViaCopy(true);
      else if (id === "layer.mergeDown") void handleMergeSelected();
      else if (id === "layer.mergeVisible") void handleMergeVisible();
      else if (id === "layer.stampVisible") void handleStampVisible();
      else if (id === "layer.flatten") void handleFlattenImage();
      else if (id === "layer.rasterize" && activeLayer) void handleRasterizeLayer(activeLayer.id);
      else if (id === "layer.flipH" && activeLayer) void handleFlipLayer(activeLayer.id, "horizontal");
      else if (id === "layer.flipV" && activeLayer) void handleFlipLayer(activeLayer.id, "vertical");
      else if (id === "layer.rotateCW" && activeLayer) void handleRotateLayer90(activeLayer.id, "cw");
      else if (id === "layer.rotateCCW" && activeLayer) void handleRotateLayer90(activeLayer.id, "ccw");
      else if (id === "layer.expandToCanvas" && activeLayer) void handleExpandLayerToCanvas(activeLayer.id);
      else if (id === "layer.addMask") void handleAddMask("white");
      else if (id === "layer.applyMask" && activeLayer) void handleApplyMask(activeLayer.id);
      else if (id === "layer.invertMask" && activeLayer) void handleInvertMask(activeLayer.id);
      else if (id === "layer.addAlpha" && activeLayer) void handleAddAlphaChannel(activeLayer.id);
      else if (id === "layer.delete" && activeLayer) void handleDeleteLayer(activeLayer.id);
      else if (id === "select.all") void handleSelectAction("select.all");
      else if (id === "select.clear") void handleSelectAction("select.clear");
      else if (id === "select.invert") void handleSelectAction("select.invert");
      else if (id === "select.fromAlpha" && activeLayer) void handleSelectLayerAlpha(activeLayer.id, "replace");
      else if (id === "select.liftToLayer") void handleMoveSelectionContent(0, 0, false, true);
      else if (id === "select.outline") void handleStrokeSelection();
      else if (id === "select.maskBackground") void handleMaskBackground();
      else if (id === "effect.inlineAi" && doc) {
        setInlineAiScope(doc.selection && !doc.selection.empty ? "selection" : "canvas");
        setInlineAiOpen(true);
      } else if (id === "effect.blur" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:gaussian-blur", "Gaussian Blur", { stdDevX: 4.5, stdDevY: 4.5 });
      } else if (id === "effect.dropshadow" && activeLayer) {
        void handleAddDropShadow();
      } else if (id === "effect.exposure" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:exposure", "Exposure", { exposure: 0.4, blackLevel: 0 });
      } else if (id === "effect.levels" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gimp:levels", "Levels", { inLow: 0, inHigh: 1, outLow: 0, outHigh: 1 });
      } else if (id === "effect.unsharp" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:unsharp-mask", "Sharpen", { stdDev: 3.0, scale: 0.8, threshold: 0 });
      } else if (id === "effect.curves" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gimp:curves", "Curves", { channel: "value", points: [[0, 0], [0.5, 0.58], [1, 1]] });
      } else if (id === "effect.hueSat" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:hue-chroma", "Hue & Saturation", { hue: 0, chroma: 18, lightness: 0 });
      } else if (id === "effect.brightness" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:brightness-contrast", "Brightness & Contrast", { brightness: 0.1, contrast: 1.15 });
      } else if (id === "effect.invert" && activeLayer) {
        void handleApplyInstantEffect(activeLayer.id, "gegl:invert-gamma", "Invert Colors", {});
      } else if (id === "effect.desaturate" && activeLayer) {
        void handleApplyInstantEffect(activeLayer.id, "gegl:saturation", "Desaturate", { scale: 0 });
      } else if (id === "effect.bw" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:mono-mixer", "Black & White", { red: 0.35, green: 0.5, blue: 0.15 });
      } else if (id === "effect.motionBlur" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:motion-blur-linear", "Motion Blur", { length: 16, angle: 0 });
      } else if (id === "effect.highPass" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:high-pass", "High Pass", { stdDev: 4, contrast: 1.2 });
      } else if (id === "effect.grain" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:noise-rgb", "Film Grain", { red: 0.08, green: 0.08, blue: 0.08, alpha: 0 });
      } else if (id === "effect.denoise" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:median-blur", "Denoise", { radius: 2, percentile: 50 });
      } else if (id === "effect.pixelate" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:pixelize", "Pixelate", { sizeX: 12, sizeY: 12 });
      } else if (id === "effect.assist") setDialogs({ assistOpen: true });
      else if (id === "effect.mcp") {
        setMcpInitialTarget(null);
        setDialogs({ mcpOpen: true });
      }
      else if (id === "view.fit") controllerRef.current?.fitToViewport();
      else if (id === "view.actual") controllerRef.current?.setActualPixels();
      else if (id === "view.rulers") setShowRulers((v) => !v);
      else if (id === "view.histogram") {
        setHistogramOpen((v) => {
          if (!v) void handleRefreshHistogram();
          return !v;
        });
      } else if (id === "view.clipping") setClippingOverlay((v) => !v);
      else if (id === "view.gamutWarn") setGamutWarning((v) => !v);
      else if (id === "view.layerBoundary") toggleLayerBoundary();
      else if (id === "view.hdrHud") {
        setHdrHudDismissed(false);
        setHdrHudOpen((v) => !v);
      }
      else if (id === "view.splitCompare") handleToggleSplitCompare();
      else if (id === "view.rotateCW") setViewRotationDeg((d) => d + 15);
      else if (id === "view.rotateCCW") setViewRotationDeg((d) => d - 15);
      else if (id === "view.resetRotation") {
        setViewRotationDeg(0);
        setViewMirroredX(false);
      } else if (id === "view.mirror") setViewMirroredX((m) => !m);
      else if (id === "view.wrapAround") setWrapAroundMode((w) => !w);
      else if (id === "paint.brushLibrary") openBrushLibrary();
      else if (id === "paint.importAbr") void importBrushPack();
      else if (id === "paint.radialPalette") {
        setRadialPalettePos({ x: window.innerWidth * 0.5, y: window.innerHeight * 0.48 });
      } else if (id === "paint.symmetryOff") setSymmetryMode("off");
      else if (id === "paint.symmetryVertical") setSymmetryMode("vertical");
      else if (id === "paint.symmetryQuad") setSymmetryMode("quad");
      else if (id === "paint.symmetryRadial8") setSymmetryMode("radial-8");
      else if (id === "effect.liquify" && activeLayer) setDialogs({ liquifyOpen: true });
      else if (id === "effect.meshWarp" && activeLayer) setDialogs({ meshWarpOpen: true });
      else if (id === "effect.depthStudio" && activeLayer) setDialogs({ depthStudioOpen: true });
      else if (id === "effect.developStudio" && activeLayer) setDialogs({ developStudioOpen: true });
      else if (id === "effect.channelsStudio" && activeLayer) setChannelsStudioOpen("channels");
      else if (id === "effect.portraitRetouch" && activeLayer) setDialogs({ portraitRetouchOpen: true });
      else if (id === "effect.ocrText" && activeLayer) void handleOcrDerasterizeText();
      else if (id === "effect.explodeLayers" && activeLayer) void handleExplodeToLayers();
      else if (id === "effect.proceduralStudio" && doc) setProceduralStudioOpen("mesh");
      else if (id === "effect.textWarp" && doc) setDialogs({ textWarpOpen: true });
      else if (id === "effect.relight3d" && activeLayer) setDialogs({ relightOpen: true });
      else if (id === "effect.nodeGraph" && activeLayer) setDialogs({ nodeGraphOpen: true });
      else if (id === "effect.vectorPathfinder" && doc) setDialogs({ vectorPathfinderOpen: true });
      else if (id === "effect.smartMockup" && doc) setDialogs({ smartMockupOpen: true });
      else if (id === "effect.brandKit") setDialogs({ brandKitOpen: true });
      else if (id === "effect.creativeFx" && activeLayer) setDialogs({ creativeFxOpen: true });
      else if (id === "effect.autoPolish" && doc) setDialogs({ autoPolishOpen: true });
      else if (id === "effect.copilot" && doc) setDialogs({ copilotOpen: true });
      else if (id === "effect.agentHub") {
        setAgentHubTab("mcp");
        setDialogs({ agentHubOpen: true });
      } else if (id === "effect.provenance") {
        setAgentHubTab("provenance");
        setDialogs({ agentHubOpen: true });
      } else if (id === "effect.variants" && doc) setDialogs({ variantSheetOpen: true });
      else if (id === "effect.voiceStudio") handleToggleVoiceStudio();
      else if (id === "view.agentMode") setAgentMode((v) => !v);
      else if (id === "effect.liveSketch" && activeLayer) {
        setLiveSketch((prev) =>
          prev?.enabled
            ? null
            : {
                enabled: true,
                layerId: activeLayer.id,
                prompt: "cinematic studio illustration, detailed lighting",
                autoRefresh: true,
              }
        );
      }
      else if (id === "layer.clippingMask" && activeLayer) void handleToggleClipping(activeLayer.id, !activeLayer.clipped);
      else if (id === "layer.styles" && activeLayer) setLayerStylesTargetId(activeLayer.id);
      else if (id === "effect.lut") setLutRangeOpen("lut");
      else if (id === "effect.freqSep") void handleFrequencySeparation();
      else if (id === "select.rangeMask") setLutRangeOpen("range");
      else if (id === "select.subject") void handleLocalVision("lift-subject", { invertMask: false });
      else if (id === "select.sky") void handleLocalVision("select-sky");
      else if (id === "select.refineEdge") setDialogs({ selectMaskOpen: true });
      else if (id === "effect.autoEnhance") void handleLocalVision("auto-enhance");
      else if (id === "effect.superRes") setColorStudioOpen("enhance");
      else if (id === "effect.colorWheels") setColorStudioOpen("wheels");
      else if (id === "effect.visualPresets") setColorStudioOpen("presets");
      else if (id === "view.clearGuides") {
        void shortcutRef.current.commands.find(c=>c.id==="view.clearGuides" && c.enabled)?.run();
        announce("Cleared all canvas guides");
      }
      else if (id === "view.resetWorkspace") handleResetWorkspace();
      else if (id === "view.toggleDensity") {
        updatePrefs((p) => ({
          ...p,
          density: p.density === "compact" ? "comfortable" : "compact",
        }));
      } else if (id === "view.focus") setFocusMode((v) => !v);
      else if (id === "view.backdrop") {
        setBackdrop((b) =>
          b === "checker" ? "white" : b === "white" ? "black" : b === "black" ? "garment" : "checker"
        );
      } else if (id === "view.theme") {
        updatePrefs((p) => ({
          ...p,
          theme: p.theme === "dark" ? "light" : p.theme === "light" ? "system" : "dark",
        }));
      } else if (id === "view.locale") {
        updatePrefs((p) => {
          const order: Array<"system" | "en" | "es" | "de"> = ["system", "en", "es", "de"];
          const idx = order.indexOf(p.locale ?? "system");
          return { ...p, locale: order[(idx + 1) % order.length] };
        });
      } else if (id === "view.metrics") setShowTelemetry((v) => !v);
      else if (id === "help.manual") setManualOpen(true);
      else if (id === "help.reportBug") openBugReport();
      else if (id === "help.checkUpdates") workday ? setDialogs({ aboutOpen: true }) : void handleCheckForUpdates(true);
      else if (id === "help.about") setDialogs({ aboutOpen: true });
      else if (id === "help.shortcuts") setKeyboardHelpOpen(true);
      else if (id === "help.diagnostics") setDialogs({ diagnosticsOpen: true });
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenMenu = fn;
      }
    });

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setDragHover(true);
        } else if (event.payload.type === "leave") {
          setDragHover(false);
        } else if (event.payload.type === "drop") {
          setDragHover(false);
          const supported = event.payload.paths.filter((p) =>
            /\.(xcf|psd|psb|hdr|exr|heic|heif|avif|png|jpe?g|webp|tiff?|gif|bmp|svg|pdf|dng|cr2|cr3|nef|arw|orf|raf)$/i.test(p)
          );
          if (supported.length === 0) return;
          const allProjects = supported.every((p) => /\.(xcf|psd|psb)$/i.test(p));
          if (!doc || allProjects) {
            void openPaths(supported);
          } else {
            setPendingDropPaths(supported);
          }
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenDrop = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlistenMenu?.();
      unlistenDrop?.();
    };
  }, [
    controllerRef,
    setAgentHubTab,
    setAgentMode,
    setBackdrop,
    setBanner,
    setChannelsStudioOpen,
    setClippingOverlay,
    setColorStudioOpen,
    setDragHover,
    setFocusMode,
    setGamutWarning,
    setHdrHudDismissed,
    setHdrHudOpen,
    setHistogramOpen,
    setInlineAiOpen,
    setInlineAiScope,
    setKeyboardHelpOpen,
    setLayerStylesTargetId,
    setLiveSketch,
    setLutRangeOpen,
    setManualOpen,
    setMcpInitialTarget,
    setPaletteOpen,
    setPendingDropPaths,
    setProceduralStudioOpen,
    setRadialPalettePos,
    setShowRulers,
    setShowTelemetry,
    setSymmetryMode,
    setTool,
    setViewMirroredX,
    setViewRotationDeg,
    setWrapAroundMode,
    workday,
    handleCheckForUpdates,
    aboutOpen,
    activeLayer,
    announce,
    brushColor,
    doc,
    handleAddAlphaChannel,
    handleAddMask,
    handleAlignCenter,
    handleApplyInstantEffect,
    handleApplyMask,
    handleBrowseOpen,
    handleClearSelectedPixels,
    handleCloseDoc,
    handleConvertMode,
    handleConvertPrecision,
    handleCopyPixels,
    handleCreateLayer,
    handleDeleteLayer,
    handleDuplicateLayer,
    handleFillLayer,
    handleFlattenImage,
    handleFlipImage,
    handleFlipLayer,
    handleGroupSelected,
    handleInvertMask,
    handleLayerViaCopy,
    handleMaskBackground,
    handleMergeSelected,
    handleMergeVisible,
    handlePlaceLinked,
    handlePrintDocument,
    handleRasterizeLayer,
    handleRedo,
    handleRotateImage90,
    handleRotateLayer90,
    handleSaveCopy,
    handleSelectLayerAlpha,
    handleStampVisible,
    handleUngroupLayer,
    mcpOpen,
    handleSaveProject,
    handleSelectAction,
    handleStartEffectPreview,
    handleUndo,
    openPaths,
    secondaryColor,
    toggleLayerBoundary,
    updatePrefs,
  ]);
}
