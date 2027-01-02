import { useMemo } from "react";
import { Microphone, Sparkle, StopCircle, X } from "@phosphor-icons/react";
import {
  ActiveTarget,
  ImportedGradient,
  ImportedPattern,
  SavedAgentSkill,
  pluginsRunPipeline,
  runInteractiveActionPipeline,
  deleteExportRecipe,
  findLayerById,
  findLayerLocation,
  flattenLayers,
  listAssistJobs,
  pickDefaultLayer,
  confirmAppExit,
  saveExportRecipe,
} from "./protocol";
import { makeRecoveryKey, checkpointKey, needsSave } from "./utils/documentEdits";
import { LayerContextMenu } from "./components/LayerContextMenu";
import { ImageSizeDialog } from "./components/ImageSizeDialog";
import { ColorProfileDialog } from "./components/ColorProfileDialog";
import { ColorTableDialog } from "./components/ColorTableDialog";
import { SelectionOptionsDialog } from "./components/SelectionOptionsDialog";
import { SaveForWebDialog } from "./components/SaveForWebDialog";
import { PathTypeDialog, BoardDialog } from "./components/LayoutTools";
import { PrintPlates, MixTool } from "./components/PrintTools";
import { SmartPlacement, SmartLink } from "./components/SmartPlacement";
import { TransformTools } from "./components/TransformTools";
import { BrushBuilder } from "./components/BrushBuilder";
import { Movie, Slices, PhotoshopHandoff } from "./components/DeliveryTools";
import { PathEdit, FilterStacks, ExportComps } from "./components/DesignTools";
import { TypeStylesDialog } from "./components/TypeStylesDialog";
import { WorkflowDialog } from "./components/WorkflowDialog";
import { IndexedColorDialog } from "./components/IndexedColorDialog";
import { HistogramHud } from "./components/HistogramHud";
import { SelectionChannelsDialog } from "./components/SelectionChannelsDialog";
import { LayerStylesDialog } from "./components/LayerStylesDialog";
import { LutAndRangeDialog } from "./components/LutAndRangePopover";
import { SelectAndMaskDialog } from "./components/SelectAndMaskDialog";
import { ColorWheelsAndPresetsDialog } from "./components/ColorWheelsAndPresetsDialog";
import { LiquifyStudioDialog } from "./components/LiquifyStudioDialog";
import { MeshWarpDialog } from "./components/MeshWarpDialog";
import { RadialPaletteHud } from "./components/RadialPaletteHud";
import { BrushLibraryDialog } from "./components/BrushLibraryDialog";
import { ArtboardsDialog } from "./components/ArtboardsDialog";
import { DepthStudioDialog } from "./components/DepthStudioDialog";
import { DevelopStudioDialog } from "./components/DevelopStudioDialog";
import { AdobeEcosystemDialog } from "./components/AdobeEcosystemDialog";
import { ChannelsStudioDialog } from "./components/ChannelsStudioDialog";
import { PortraitRetouchDialog } from "./components/PortraitAndAiToolsDialog";
import { ProceduralStudioDialog } from "./components/ProceduralStudioDialog";
import { TextWarpDialog } from "./components/TextWarpDialog";
import { AiBatchFolderDialog } from "./components/AiBatchFolderDialog";
import { RelightStudioDialog } from "./components/RelightStudioDialog";
import { AutoPolishDialog } from "./components/AutoPolishDialog";
import { NodeGraphDialog } from "./components/NodeGraphDialog";
import { VectorPathfinderDialog } from "./components/VectorPathfinderDialog";
import { SmartMockupDialog } from "./components/SmartMockupDialog";
import { BrandKitDialog } from "./components/BrandKitDialog";
import { AnimationStudioDialog } from "./components/AnimationStudioDialog";
import { PhotoMergeDialog } from "./components/PhotoMergeDialog";
import { TetherStudioDialog } from "./components/TetherStudioDialog";
import { CreativeFxPluginDialog } from "./components/CreativeFxPluginDialog";
import { UpdateCheckDialog } from "./components/UpdateCheckDialog";
import { BugReportDialog } from "./components/BugReportDialog";
import { AiCopilotDialog } from "./components/AiCopilotDialog";
import { useAgentServer } from "./useAgentServer";
import { AgentHubDialog } from "./components/AgentHubDialog";
import { VariantContactSheetDialog } from "./components/VariantContactSheetDialog";
import { ChannelBlendDialog } from "./components/ChannelBlendDialog";
import { FillLayerDialog, bytesToB64 } from "./components/FillLayerDialog";
import { ContentScaleDialog } from "./components/ContentScaleDialog";
import { ExportDialog } from "./components/ExportDialog";
import { ExportRecipesDialog } from "./components/ExportRecipesDialog";
import { CanvasSizeDialog } from "./components/CanvasSizeDialog";
import { CompatibilityDialog } from "./components/CompatibilityDialog";
import { DiagnosticsDialog } from "./components/DiagnosticsDialog";
import { AboutDialog } from "./components/AboutDialog";
import { AssistDialog } from "./components/AssistDialog";
import { McpStudioDialog } from "./components/McpStudioDialog";
import { AutomationDialog } from "./components/AutomationDialog";
import { saveQuickKeys } from "./utils/quickKeys";
import { DescribeEdit } from "./components/DescribeEdit";
import { LocalVersions, AssetLibrary } from "./components/ProjectTools";
import { KeyboardHelpDialog } from "./components/KeyboardHelpDialog";
import { ManualDialog } from "./components/ManualDialog";
import { CommandPalette } from "./components/CommandPalette";
import { CloseDocumentDialog } from "./components/CloseDocumentDialog";
import { NewDocumentDialog } from "./components/NewDocumentDialog";
import { exportRecordKey, dirtySmartContents, OpenTab } from "./studioDocuments";
import type { StudioWorkspace } from "./useStudioWorkspace";
import type { StudioCommands } from "./useStudioCommands";

export function StudioDialogHost({ workspace, commands }: { workspace: StudioWorkspace; commands: StudioCommands }) {
  const {
    toolSettings: {
      brushColor, brushSize, brushOpacity, stabilizer, symmetryMode, wrapAroundMode, pressureCurve,
      activeBrushPresetId, setBrushColor, setBrushSize, setBrushOpacity, setStabilizer, setSymmetryMode,
      setWrapAroundMode, setPressureCurve,
    },
    doc, activeLayer, pendingCloseKey, tabs, exportRecords, pendingAppExitRef, setPendingCloseKey,
    tabsRef, handleSaveProject, handleCloseDoc, restartingWorkerRef, switchActiveTab, activeDocId,
    setDialogs, paletteOpen, setPaletteOpen, handleRunCliScript, newDocOpen, prefs, readClipboardSize,
    handleCreateDocument, exportOpen, platformCaps, handleExportImage, handleEstimateExportSize,
    handleOverwriteOriginal, recipesOpen, recipes, busyCmd, setRecipes, announce, handleRunRecipe,
    layerContextMenu, selectedIds, setLayerContextMenu, handleCreateLayer, handleDuplicateLayer,
    handleGroupSelected, handleUngroupLayer, handleMergeDown, handleMergeSelected, handleMergeVisible,
    handleStampVisible, handleFlattenImage, handleRasterizeLayer, handleSelectLayerAlpha,
    handleSoloLayer, handleFlipLayer, handleRotateLayer90, handleExpandLayerToCanvas,
    handleSelectTarget, handleAddMask, handleApplyMask, handleInvertMask, handleToggleDisableMask,
    handleDeleteMask, handleAddAlphaChannel, handleSetLockContent, handleToggleClipping,
    setLayerStylesTargetId, setLutRangeOpen, handleFrequencySeparation, setLayerRenameReq,
    handleDeleteLayer, imageSizeOpen, handleScaleImage, histogramOpen, histogram, clippingOverlay,
    splitCompareActive, setClippingOverlay, handleToggleSplitCompare, controllerRef, setHistogramOpen,
    channelsDialog, setChannelsDialog, editMask, layerStylesTargetId, handleApplyLayerStyles,
    lutRangeOpen, activeTarget, handleApplyLut, handleApplyRangeMask, selectMaskOpen, handleLocalVision,
    handleLocalRefineMask, colorStudioOpen, setColorStudioOpen, handleLocalMatchColor,
    handleCommitColorWheels, liquifyOpen, handleCommitWebglLayerPixels, meshWarpOpen, studioTool,
    currentBrush, abrTips, closeStudio, addBrushes, openBrushLibrary, brushLibraryOpen, setStudioTool,
    selectRadialBrush, tool, brushLibraryNotice, brushLibraryBusy, importBrushPack, chooseLibraryBrush,
    removeLibraryBrush, radialPalettePos, setRadialPalettePos, artboardsOpen, activeArtboards,
    handleChangeArtboards, handleBatchExportArtboards, liveSketch, setLiveSketch, setInlineAiScope,
    setInlineAiOpen, depthStudioOpen, developStudioOpen, pendingXmpPreset, setPendingXmpPreset,
    adobeAssetsOpen, applySnapshot, channelsStudioOpen, setChannelsStudioOpen, portraitRetouchOpen,
    handlePortraitRetouch, proceduralStudioOpen, setProceduralStudioOpen, textWarpOpen, aiBatchOpen,
    relightOpen, autoPolishOpen, handleProtocolFailure, nodeGraphOpen, vectorPathfinderOpen,
    smartMockupOpen, brandKitOpen, setBrandStyleLockPrompt, animationOpen, photoMergeOpen,
    latestSnapshotByDocRef, setTabs, checkpointTab, tetherOpen, handlePlacePathAsLayer, openAnyPath,
    creativeFxOpen, slowWorkerReq, handleRestartWorker, creativePipelineRef, setBusyCmd,
    brandStyleLockPrompt, hdrHudDismissed, hdrHudOpen, hdrExposureEv, gamutWarning, setHdrExposureEv,
    setGamutWarning, setHdrHudOpen, setHdrHudDismissed, pendingDropPaths, setPendingDropPaths,
    openPaths, isRecordingSkill, recordedSteps, setIsRecordingSkill, setAgentHubTab, voiceListening,
    voiceTranscript, setVoiceTranscript, handleVoicePhrase, handleToggleVoiceStudio, copilotOpen,
    handleRunCopilotPlan, agentHubOpen, agentHubTab, worker, updatePrefs, setRecordedSteps,
    variantSheetOpen, handlePromoteVariant, channelBlend, setChannelBlend, availableFonts, fillDialog,
    setFillDialog, indexedOpen, setIndexedTarget, handleConvertMode, colorProfileOpen,
    handleConvertPrecision, handleColorProfileAction, printBlobUrl, canvasSizeOpen,
    handleApplyCanvasAndResolution, compatOpen, handleSaveCopy, diagnosticsOpen, aboutOpen,
    setKeyboardHelpOpen, setManualOpen, appVersion, workday, handleCheckForUpdates, openBugReport,
    bugReportOpen, bugReportSeed, reducedGlass, setBugReportOpen, updateDialogOpen, updateChecking,
    updateResult, updateError, updateInstall, installOnQuit, cancelPending, setUpdateDialogOpen,
    manualOpen, automationOpen, quickKeys, setQuickKeys, setBanner, keyboardHelpOpen, activeLocale,
    assistOpen, assistConfig, assistJobs, setAssistConfig, setAssistJobs, handleAcceptAssistCandidate,
    mcpOpen, mcpServers, mcpInitialTarget, setMcpServers, handleInsertMcpAssetAsLayer,
    handleOpenMcpAssetAsDocument, restartConfirmRef, restartCancelOnlyRef, setRestartConfirmOpen,
    restartReason,
  } = workspace;
  const {
    shortcutCommands, hasSelection, runWorkflowEdit, activateGuidedTool, refineHair, toolProps, isIndexed,
    createFill, initialFill, workflowError, canRetouch, workflowAction, closeWorkflow, previewWeb,
    paletteColors, retargetLayer, destinations, applyWorkflow,
  } = commands;

  // Context-sensitive "Suggested Next" actions for the ⌘K Command Palette
  const suggestedPaletteIds = useMemo(() => {
    const out: string[] = [];
    if (!doc) {
      return ["file.new", "file.open", "workspace.design", "workspace.photography"];
    }
    if (doc.selection && !doc.selection.empty) {
      out.push("select.liftToLayer", "select.maskBackground", "select.outline", "select.clear");
    } else if (activeLayer?.kind === "text") {
      out.push("effect.dropshadow", "layer.alignCenter", "tool.shape");
    } else {
      if (
        activeLayer &&
        activeLayer.kind === "layer" &&
        (activeLayer.width < doc.width || activeLayer.height < doc.height)
      ) {
        out.push("layer.expandToCanvas");
      }
      if (activeLayer && activeLayer.kind === "layer" && activeLayer.hasAlpha === false) {
        out.push("layer.enableTransparency");
      }
      out.push("tool.shape", "effect.dropshadow", "file.export");
    }
    return out.slice(0, 4);
  }, [activeLayer, doc]);

  // These dialogs are siblings. Sharing a key can leave an orphaned native
  // modal blocking the editor when React reconciles a workspace update.
  const documentKey = doc ? checkpointKey(doc) : worker?.session ?? "";
  const agentServer = useAgentServer(prefs.autoStartAgentMcp ?? false, prefs.agentMcpPort);

  const pendingCloseTab = useMemo(
    () => (pendingCloseKey ? tabs.find((x) => checkpointKey(x.snapshot) === pendingCloseKey) ?? null : null),
    [pendingCloseKey, tabs]
  );
  return (
    <>
      <CloseDocumentDialog
        open={pendingCloseTab !== null}
        doc={pendingCloseTab?.snapshot ?? null}
        filterMask={pendingCloseTab?.smartParent?.mask}
        smartParent={pendingCloseTab?.smartParent && tabs.find((tab) =>
          checkpointKey(tab.snapshot) === pendingCloseTab.smartParent?.key)?.snapshot.name}
        exportRecord={
          pendingCloseTab
            ? exportRecords[exportRecordKey(pendingCloseTab.snapshot)] ?? null
            : null
        }
        onCancel={() => {
          pendingAppExitRef.current = false;
          setPendingCloseKey(null);
        }}
        onSaveProjectAndClose={() => {
          const targetId = pendingCloseTab?.snapshot.document;
          setPendingCloseKey(null);
          if (!targetId || !pendingCloseTab) { pendingAppExitRef.current = false; return; }
          const origKey = checkpointKey(pendingCloseTab.snapshot);
          if (!tabsRef.current.some((t) => checkpointKey(t.snapshot) === origKey)) {
            pendingAppExitRef.current = false;
            return;
          }
          // D2 / B2 fix: save exact closing tab and guard document.close with the saved session+revision!
          void handleSaveProject(targetId).then(async (saved) => {
            if (!saved.ok) {
              pendingAppExitRef.current = false;
              return;
            }
            const closedOk = await handleCloseDoc(targetId, {
              origKey, expectedSession: saved.session,
              baseRevision: saved.revision,
            });
            if (!closedOk || restartingWorkerRef.current || tabsRef.current.some((t) => t.snapshot.document === targetId)) {
              pendingAppExitRef.current = false;
              return;
            }
            if (pendingAppExitRef.current) {
              const nextDirty = dirtySmartContents(tabsRef.current) ?? tabsRef.current.find(
                (t) =>
                  checkpointKey(t.snapshot) !== origKey &&
                  (t.snapshot.dirty || t.recoveredFromCheckpoint || t.uncertainDirty)
              );
              if (nextDirty) {
                switchActiveTab(nextDirty.snapshot.document);
                setPendingCloseKey(checkpointKey(nextDirty.snapshot));
              } else {
                void confirmAppExit();
              }
            }
          });
        }}
        onExportInstead={() => {
          const targetId = pendingCloseTab?.snapshot.document;
          pendingAppExitRef.current = false;
          setPendingCloseKey(null);
          if (targetId && targetId !== activeDocId) {
            switchActiveTab(targetId);
          }
          setDialogs({ exportOpen: true });
        }}
        onCloseWithoutSaving={() => {
          const targetId = pendingCloseTab?.snapshot.document;
          setPendingCloseKey(null);
          if (!targetId || !pendingCloseTab) { pendingAppExitRef.current = false; return; }
          const origKey = checkpointKey(pendingCloseTab.snapshot);
          if (!tabsRef.current.some((t) => checkpointKey(t.snapshot) === origKey)) {
            pendingAppExitRef.current = false;
            return;
          }
          void handleCloseDoc(targetId, { forceDiscard: true, origKey }).then((closedOk) => {
            if (!closedOk || restartingWorkerRef.current || tabsRef.current.some((t) => t.snapshot.document === targetId)) {
              pendingAppExitRef.current = false;
              return;
            }
            if (pendingAppExitRef.current) {
              const nextDirty = dirtySmartContents(tabsRef.current) ?? tabsRef.current.find(
                (t) =>
                  checkpointKey(t.snapshot) !== origKey &&
                  (t.snapshot.dirty || t.recoveredFromCheckpoint || t.uncertainDirty)
              );
              if (nextDirty) {
                switchActiveTab(nextDirty.snapshot.document);
                setPendingCloseKey(checkpointKey(nextDirty.snapshot));
              } else {
                void confirmAppExit();
              }
            }
          });
        }}
      />

      <CommandPalette
        open={paletteOpen}
        commands={shortcutCommands}
        suggestedIds={suggestedPaletteIds}
        onClose={() => setPaletteOpen(false)}
        onRunScriptLine={handleRunCliScript}
      />

      <NewDocumentDialog
        open={newDocOpen}
        defaults={prefs.lastNewDoc}
        readClipboardSize={readClipboardSize}
        onClose={() => setDialogs({ newDocOpen: false })}
        onCreate={(req) => void handleCreateDocument(req)}
      />

      {doc && (
        <ExportDialog
          open={exportOpen}
          doc={doc}
          platformCaps={platformCaps}
          onClose={() => setDialogs({ exportOpen: false })}
          onExport={(req) => handleExportImage(req)}
          onEstimateSize={handleEstimateExportSize}
          onOverwriteOriginal={(req) => handleOverwriteOriginal(req)}
        />
      )}

      {doc && (
        <ExportRecipesDialog
          open={recipesOpen}
          doc={doc}
          recipes={recipes}
          busy={busyCmd}
          onClose={() => setDialogs({ recipesOpen: false })}
          onSaveRecipe={async (rec) => {
            const next = await saveExportRecipe(rec);
            setRecipes(next);
            announce(`Saved export recipe ${rec.name}`);
          }}
          onDeleteRecipe={async (id) => {
            const next = await deleteExportRecipe(id);
            setRecipes(next);
            announce("Deleted export recipe");
          }}
          onRunRecipe={handleRunRecipe}
        />
      )}

      {doc && (
        <LayerContextMenu onUtility={commands.everyday.forLayer} canPaste={commands.everyday.canPaste}
          menu={layerContextMenu}
          layer={
            layerContextMenu
              ? findLayerById(doc.layers, layerContextMenu.layerId)
              : null
          }
          selectedCount={selectedIds.length}
          canMergeDown={(() => {
            if (!layerContextMenu) return false;
            const loc = findLayerLocation(doc.layers, layerContextMenu.layerId);
            return Boolean(loc && loc.index < loc.siblings.length - 1);
          })()}
          onClose={() => setLayerContextMenu(null)}
          onNewLayer={() => void handleCreateLayer("layer")}
          onDuplicateLayer={(id) => void handleDuplicateLayer(id)}
          onGroupSelected={() => void handleGroupSelected()}
          onUngroupLayer={(id) => void handleUngroupLayer(id)}
          onMergeDown={(id) => void handleMergeDown(id)}
          onMergeSelected={() => void handleMergeSelected()}
          onMergeVisible={() => void handleMergeVisible()}
          onStampVisible={() => void handleStampVisible()}
          onFlattenImage={() => void handleFlattenImage()}
          onRasterizeLayer={(id) => void handleRasterizeLayer(id)}
          onSelectTransparency={(id) => void handleSelectLayerAlpha(id, "replace")}
          onSoloLayer={(id) => void handleSoloLayer(id)}
          onFlipLayer={(id, dir) => void handleFlipLayer(id, dir)}
          onRotateLayer90={(id, dir) => void handleRotateLayer90(id, dir)}
          onExpandToCanvas={(id) => void handleExpandLayerToCanvas(id)}
          onAddMask={(id, init) => {
            handleSelectTarget({ layerId: id, component: "layer" });
            void handleAddMask(init, id);
          }}
          onApplyMask={(id) => void handleApplyMask(id)}
          onInvertMask={(id) => void handleInvertMask(id)}
          onToggleMaskDisabled={(id, dis) => void handleToggleDisableMask(id, dis)}
          onDeleteMask={(id) => void handleDeleteMask(id, false)}
          onEnableTransparency={(id) => void handleAddAlphaChannel(id)}
          onToggleLock={(id, locked) => void handleSetLockContent(id, "layer", locked)}
          onToggleClipping={(id, clipped) => void handleToggleClipping(id, clipped)}
          onOpenLayerStyles={(id) => setLayerStylesTargetId(id)}
          onOpenLutDialog={() => setLutRangeOpen("lut")}
          onOpenRangeMaskDialog={() => setLutRangeOpen("range")}
          onFrequencySeparation={(id) => void handleFrequencySeparation(id)}
          onStartRename={(id) =>
            setLayerRenameReq((prev) => ({ layerId: id, seq: (prev?.seq ?? 0) + 1 }))
          }
          onDeleteLayer={(id) => void handleDeleteLayer(id)}
        />
      )}

      {doc && (
        <ImageSizeDialog
          open={imageSizeOpen}
          doc={doc}
          busy={busyCmd}
          onClose={() => setDialogs({ imageSizeOpen: false })}
          onApply={handleScaleImage}
        />
      )}

      {doc && (
        <HistogramHud
          visible={histogramOpen}
          histogram={histogram}
          clippingOverlay={clippingOverlay}
          splitCompare={splitCompareActive}
          onToggleClipping={() => setClippingOverlay((v) => !v)}
          onToggleSplitCompare={handleToggleSplitCompare}
          onCaptureBefore={() => {
            controllerRef.current?.captureBeforeSnapshot();
            announce("Captured current canvas as Before comparison reference");
          }}
          onClose={() => setHistogramOpen(false)}
        />
      )}

      {doc && channelsDialog?.key === checkpointKey(doc) && (
        <SelectionChannelsDialog
          key={`selection-channels:${documentKey}`}
          mode={channelsDialog.mode}
          channels={doc.alphaChannels ?? []}
          hasSelection={hasSelection}
          busy={busyCmd}
          onClose={() => setChannelsDialog(null)}
          onRun={runWorkflowEdit}
          onEdit={editMask}
        />
      )}

      {doc && (
        <LayerStylesDialog
          open={layerStylesTargetId !== null}
          layer={layerStylesTargetId ? findLayerById(doc.layers, layerStylesTargetId) : null}
          busy={busyCmd}
          onClose={() => setLayerStylesTargetId(null)}
          onApply={handleApplyLayerStyles}
        />
      )}

      {doc && (
        <LutAndRangeDialog
          open={lutRangeOpen !== false}
          initialTab={lutRangeOpen === "range" ? "range" : "lut"}
          busy={busyCmd}
          hasActiveLayer={!!activeLayer}
          activeLayerIsGroup={activeLayer?.kind === "group"}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          onClose={() => setLutRangeOpen(false)}
          onApplyLut={handleApplyLut}
          onApplyRangeMask={handleApplyRangeMask}
        />
      )}

      {doc?.session && (
        <SelectAndMaskDialog
          deep={!doc.precision.startsWith("u8")}
          key={`select-and-mask:${documentKey}`}
          workerSession={doc.session}
          open={selectMaskOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          docRevision={doc.revision}
          layer={activeLayer}
          busy={busyCmd}
          onClose={() => setDialogs({ selectMaskOpen: false })}
          onLiftSubject={(inv) => handleLocalVision("lift-subject", { invertMask: inv })}
          onSelectSky={() => handleLocalVision("select-sky")}
          hasSelection={hasSelection}
          onRefineEdge={() => { setDialogs({ selectMaskOpen: false }); activateGuidedTool("refine-edge"); }}
          onRefineHair={() => { setDialogs({ selectMaskOpen: false }); refineHair(); }}
          onApplyRefinedMask={handleLocalRefineMask}
        />
      )}

      {doc?.session && (
        <ColorWheelsAndPresetsDialog
          key={`color-wheels-and-presets:${documentKey}`}
          workerSession={doc.session}
          open={colorStudioOpen !== false}
          initialTab={colorStudioOpen || "presets"}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setColorStudioOpen(false)}
          onApplyPresetLut={(preset, meta) => handleApplyLut({ preset, strength: 0.9, asNewLayer: true }, meta)}
          onAutoEnhance={() => handleLocalVision("auto-enhance", undefined, true)}
          onSuperResolution={(scale, denoise) => handleLocalVision("super-res", { scale, denoise }, true)}
          onMatchColor={handleLocalMatchColor}
          onApplyColorWheels={handleCommitColorWheels}
        />
      )}

      {doc?.session && (
        <LiquifyStudioDialog
          key={`liquify-studio:${documentKey}`}
          workerSession={doc.session}
          open={liquifyOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ liquifyOpen: false })}
          onCommit={(rgba, w, h, meta) => handleCommitWebglLayerPixels(rgba, w, h, "Liquify", undefined, meta)}
        />
      )}

      {doc?.session && (
        <MeshWarpDialog
          key={`mesh-warp:${documentKey}`}
          workerSession={doc.session}
          open={meshWarpOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ meshWarpOpen: false })}
          onCommit={(rgba, w, h, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "Perspective / Mesh Warp", undefined, meta)
          }
        />
      )}

      {toolProps && activeLayer && ["effect.pin","effect.plane","effect.face","layer.autoAlign"].includes(studioTool) &&
        <TransformTools {...toolProps} mode={studioTool} layer={activeLayer} commit={handleCommitWebglLayerPixels} />}
      {doc && studioTool==="paint.define" && <BrushBuilder doc={doc} active={currentBrush} tips={abrTips} close={closeStudio}
        add={async(tips,path)=>{await addBrushes(tips,path);openBrushLibrary()}}/>}
      {brushLibraryOpen && (
        <BrushLibraryDialog onDefine={doc?()=>{setDialogs({ brushLibraryOpen: false });setStudioTool("paint.define")}:undefined} onRound={() => {
          selectRadialBrush({ id: "soft-round", label: "Soft Round", tool: tool === "eraser" ? "eraser" : "brush", size: 36, hardness: 0.25, opacity: 0.85 });
          setDialogs({ brushLibraryOpen: false });
        }} brushes={abrTips} activeId={currentBrush?.id ?? null} notice={brushLibraryNotice}
          busy={brushLibraryBusy} onClose={() => setDialogs({ brushLibraryOpen: false })} onImport={importBrushPack}
          onSelect={chooseLibraryBrush} onRemove={removeLibraryBrush} />
      )}

      {doc && (
        <RadialPaletteHud
          pos={radialPalettePos}
          brushColor={brushColor}
          brushSize={brushSize}
          brushOpacity={brushOpacity}
          stabilizer={stabilizer}
          symmetry={symmetryMode}
          wrapAround={wrapAroundMode}
          pressureCurve={pressureCurve}
          activePresetId={activeBrushPresetId}
          abrTips={abrTips}
          onClose={() => setRadialPalettePos(null)}
          onChangeColor={(hex) => setBrushColor(hex)}
          onSelectPreset={selectRadialBrush}
          onChangeSize={setBrushSize}
          onChangeOpacity={setBrushOpacity}
          onChangeStabilizer={setStabilizer}
          onChangeSymmetry={setSymmetryMode}
          onToggleWrapAround={() => setWrapAroundMode((w) => !w)}
          onChangePressureCurve={setPressureCurve}
          onLibrary={openBrushLibrary}
        />
      )}

      {doc && (
        <ArtboardsDialog
          open={artboardsOpen}
          artboards={activeArtboards}
          docWidth={doc.width}
          docHeight={doc.height}
          busy={busyCmd}
          onClose={() => setDialogs({ artboardsOpen: false })}
          onChangeArtboards={handleChangeArtboards}
          onBatchExportArtboards={handleBatchExportArtboards}
        />
      )}

      {doc && liveSketch?.enabled && (
        <div className="live-sketch-hud glass-island" role="region" aria-label="Live AI Sketch ControlNet Bar">
          <Sparkle size={14} weight="fill" color="#C084FC" aria-hidden="true" />
          <span style={{ fontSize: 11.5, fontWeight: 600, whiteSpace: "nowrap" }}>Live AI Sketch</span>
          <input
            type="text"
            className="text-input"
            style={{ width: 220, height: 24, fontSize: 11.5 }}
            aria-label="Live AI Sketch target prompt"
            value={liveSketch.prompt}
            onChange={(e) => setLiveSketch((p) => (p ? { ...p, prompt: e.target.value } : p))}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, whiteSpace: "nowrap" }}>
            <input
              type="checkbox"
              checked={liveSketch.autoRefresh}
              onChange={(e) => setLiveSketch((p) => (p ? { ...p, autoRefresh: e.target.checked } : p))}
            />
            Auto
          </label>
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              setInlineAiScope("layer");
              setInlineAiOpen(true);
            }}
          >
            Render Now
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Exit Live AI Sketch mode"
            onClick={() => setLiveSketch(null)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {doc?.session && (
        <DepthStudioDialog
          key={`depth-studio:${documentKey}`}
          workerSession={doc.session}
          open={depthStudioOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          precision={doc.precision}
          layer={activeLayer}
          targetComponent="layer"
          busy={busyCmd}
          onClose={() => setDialogs({ depthStudioOpen: false })}
          onCommit={(rgba, w, h, name, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "3D Depth FX", name, meta)
          }
        />
      )}

      {doc?.session && (
        <DevelopStudioDialog
          key={`develop-studio:${documentKey}`}
          workerSession={doc.session}
          open={developStudioOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          initialXmpPreset={pendingXmpPreset}
          busy={busyCmd}
          onClose={() => {
            setDialogs({ developStudioOpen: false });
            setPendingXmpPreset(null);
          }}
          onCommit={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "Develop Studio", asNewLayerName, meta)
          }
        />
      )}

      <AdobeEcosystemDialog
        onOpenHubImage={(path) => openAnyPath(path, { fromClipboard: true })}
        open={adobeAssetsOpen}
        activeLayer={activeLayer}
        busy={busyCmd}
        onClose={() => setDialogs({ adobeAssetsOpen: false })}
        onAnnounce={announce}
        onAddSwatchesToPicker={(hexes, label) => {
          try {
            const raw = localStorage.getItem("neuralchroma-saved-swatches-v1");
            const prev: string[] = raw ? JSON.parse(raw) : [];
            const merged = Array.from(new Set([...hexes.map((h) => h.toLowerCase()), ...prev])).slice(0, 64);
            localStorage.setItem("neuralchroma-saved-swatches-v1", JSON.stringify(merged));
          } catch {
            // ignore storage errors
          }
          announce(`Added ${hexes.length} swatch colors from "${label}" to Color Studio`);
        }}
        onApplyXmpInDevelop={(preset) => {
          setPendingXmpPreset(preset);
          setDialogs({ developStudioOpen: true });
        }}
        onAddBrushes={addBrushes}
        onOpenBrushLibrary={() => { setDialogs({ adobeAssetsOpen: false }); openBrushLibrary(); }}
        onApplyStyleToActiveLayer={async (st, label) => {
          if (!activeLayer) return;
          await handleApplyLayerStyles(activeLayer.id, st);
          announce(`Applied Photoshop Layer Style "${label}"`);
        }}
        onApplyPatternLayer={async (pat: ImportedPattern) => {
          if (!doc) return;
          const img = new Image();
          await new Promise<void>((res, rej) => {
            img.onload = () => res();
            img.onerror = () => rej(new Error("Failed decoding pattern image"));
            img.src = pat.dataUrl;
          });
          if (!isIndexed && img.width <= 512 && img.height <= 512) {
            const tile = document.createElement("canvas");
            tile.width = img.width;
            tile.height = img.height;
            const ctx = tile.getContext("2d");
            if (!ctx) throw new Error("Could not read pattern pixels.");
            ctx.drawImage(img,0,0);
            await createFill({...initialFill("pattern"),pattern:"image",tile:{
              name:pat.name, width:tile.width, height:tile.height,
              rgba:bytesToB64(ctx.getImageData(0,0,tile.width,tile.height).data),
            }},hasSelection,"Pattern · " + pat.name).catch(workflowError);
            return;
          }
          const c = document.createElement("canvas");
          c.width = doc.width;
          c.height = doc.height;
          const ctx = c.getContext("2d");
          if (!ctx) return;
          const ptn = ctx.createPattern(img, "repeat");
          if (ptn) {
            ctx.fillStyle = ptn;
            ctx.fillRect(0, 0, doc.width, doc.height);
          }
          const rgba = new Uint8Array(ctx.getImageData(0, 0, doc.width, doc.height).data);
          await handleCommitWebglLayerPixels(rgba, doc.width, doc.height, "Pattern Fill", `Pattern: ${pat.name}`, {
            placeAtOrigin: true,
          });
        }}
        onApplyGradientFill={async (grad: ImportedGradient) => {
          if (!doc) return;
          if (!isIndexed && grad.stops.length >= 2 && grad.stops.length <= 32 &&
              grad.stops.every(s => /^#[0-9a-f]{6}$/i.test(s.hex))) {
            const stops = grad.stops.map(s => ({hex:s.hex, position:Math.max(0,Math.min(1,s.position))}))
              .sort((a,b) => a.position - b.position);
            await createFill({...initialFill("gradient"), color:stops[0].hex,
              color2:stops[stops.length-1].hex, stops},hasSelection,"Gradient · " + grad.name).catch(workflowError);
            return;
          }
          const c = document.createElement("canvas");
          c.width = doc.width;
          c.height = doc.height;
          const ctx = c.getContext("2d");
          if (!ctx) return;
          const lg = ctx.createLinearGradient(0, 0, doc.width, 0);
          for (const st of grad.stops) {
            lg.addColorStop(Math.max(0, Math.min(1, st.position)), st.hex);
          }
          ctx.fillStyle = lg;
          ctx.fillRect(0, 0, doc.width, doc.height);
          const rgba = new Uint8Array(ctx.getImageData(0, 0, doc.width, doc.height).data);
          await handleCommitWebglLayerPixels(rgba, doc.width, doc.height, "Gradient Fill", `Gradient: ${grad.name}`, {
            placeAtOrigin: true,
          });
        }}
        onRunCompiledSkill={async (skill: SavedAgentSkill) => {
          if (!doc?.session || !activeLayer) return;
          const boundSteps = skill.steps.map((st) => ({
            ...st,
            arguments: Object.fromEntries(
              Object.entries(st.arguments ?? {}).map(([k, v]) => [
                k,
                v === "$activeLayer" ? activeLayer.id : v,
              ])
            ),
          }));
          const out = await runInteractiveActionPipeline({
            document: doc.document,
            incarnation: doc.incarnation,
            expectedSession: doc.session,
            name: skill.name,
            permissions: ["document:filter", "layer:write", "document:write"],
            steps: boundSteps,
          });
          if (out?.snapshot) applySnapshot(out.snapshot);
          const modeLabel = out?.atomic === false ? "sandboxed steps" : "atomic sandboxed steps";
          announce(`Executed Photoshop Action "${skill.name}" (${boundSteps.length} ${modeLabel})`);
        }}
      />

      {doc?.session && (
        <ChannelsStudioDialog
          key={`channels-studio:${documentKey}`}
          workerSession={doc.session}
          open={channelsStudioOpen !== false}
          initialTab={channelsStudioOpen === "blendif" ? "blendif" : "channels"}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setChannelsStudioOpen(false)}
          onApplyRgbaToLayer={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "Channels / Blend-If", asNewLayerName, meta)
          }
        />
      )}

      <PortraitRetouchDialog
        open={portraitRetouchOpen}
        busy={busyCmd}
        caps={platformCaps}
        onClose={() => setDialogs({ portraitRetouchOpen: false })}
        onApply={handlePortraitRetouch}
      />

      {doc?.session && (
        <ProceduralStudioDialog
          key={`procedural-studio:${documentKey}`}
          workerSession={doc.session}
          open={proceduralStudioOpen !== false}
          initialTab={proceduralStudioOpen === "halftone" ? "halftone" : "mesh"}
          documentId={doc.document}
          incarnation={doc.incarnation}
          docWidth={doc.width}
          docHeight={doc.height}
          layer={activeLayer}
          busy={busyCmd}
          onClose={() => setProceduralStudioOpen(false)}
          onCommitLayer={(rgba, w, h, layerName) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, { placeAtOrigin: true })
          }
        />
      )}

      {doc && (
        <TextWarpDialog
          open={textWarpOpen}
          docWidth={doc.width}
          docHeight={doc.height}
          busy={busyCmd}
          onClose={() => setDialogs({ textWarpOpen: false })}
          onCommitLayer={(rgba, w, h, layerName) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, { placeAtOrigin: true })
          }
        />
      )}

      <AiBatchFolderDialog
        open={aiBatchOpen}
        caps={platformCaps}
        onClose={() => setDialogs({ aiBatchOpen: false })}
      />

      {doc?.session && (
        <RelightStudioDialog
          key={`relight-studio:${documentKey}`}
          workerSession={doc.session}
          open={relightOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ relightOpen: false })}
          onCommit={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "3D Relight Rig", asNewLayerName, meta)
          }
        />
      )}

      {doc?.session && (
        <AutoPolishDialog
          key={`auto-polish:${documentKey}`}
          workerSession={doc.session}
          open={autoPolishOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          onClose={() => setDialogs({ autoPolishOpen: false })}
          onSnapshotUpdated={(snap) =>
            applySnapshot(snap, [{ x: 0, y: 0, width: snap.width, height: snap.height }])
          }
        />
      )}

      {doc?.session && (
        <NodeGraphDialog
          onProtocolFailure={handleProtocolFailure}
          key={`node-graph:${documentKey}`}
          workerSession={doc.session}
          open={nodeGraphOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          layer={activeLayer}
          onClose={() => setDialogs({ nodeGraphOpen: false })}
          onSnapshotUpdated={(snap, dirty) =>
            applySnapshot(snap, dirty ?? [{ x: 0, y: 0, width: snap.width, height: snap.height }])
          }
        />
      )}

      {doc && (
        <VectorPathfinderDialog
          open={vectorPathfinderOpen}
          docWidth={doc.width}
          docHeight={doc.height}
          busy={busyCmd}
          onClose={() => setDialogs({ vectorPathfinderOpen: false })}
          onCommitLayer={(rgba, w, h, layerName) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, { placeAtOrigin: true })
          }
        />
      )}

      {doc?.session && (
        <SmartMockupDialog
          key={`smart-mockup:${documentKey}`}
          workerSession={doc.session}
          open={smartMockupOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          docWidth={doc.width}
          docHeight={doc.height}
          layer={activeLayer}
          busy={busyCmd}
          onClose={() => setDialogs({ smartMockupOpen: false })}
          onCommitLayer={(rgba, w, h, layerName, blendMode) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, {
              placeAtOrigin: true,
              blendMode,
            })
          }
        />
      )}

      <BrandKitDialog
        open={brandKitOpen}
        onClose={() => setDialogs({ brandKitOpen: false })}
        onPickBrushColor={(hex) => {
          setBrushColor(hex);
          announce(`Active brush color set to Brand Swatch ${hex}`);
        }}
        onStyleLockChanged={setBrandStyleLockPrompt}
      />

      {doc && (
        <AnimationStudioDialog
          key={`animation-studio:${documentKey}`}
          open={animationOpen}
          doc={doc}
          activeLayer={activeLayer}
          onClose={() => setDialogs({ animationOpen: false })}
        />
      )}

      <PhotoMergeDialog
        open={photoMergeOpen}
        onClose={() => setDialogs({ photoMergeOpen: false })}
        onMergedDocument={(snap) => {
          const defLayer = pickDefaultLayer(snap.layers);
          const initialTarget: ActiveTarget | null = defLayer
            ? { layerId: defLayer.id, component: "layer" }
            : null;
          const merged: OpenTab = {
            snapshot: snap,
            target: initialTarget,
            selectedIds: initialTarget ? [initialTarget.layerId] : [],
            selectedFilterId: null,
            recoveryKey: makeRecoveryKey(),
          };
          latestSnapshotByDocRef.current.set(snap.document, snap);
          setTabs((prev) => [...prev.filter((t) => t.snapshot.document !== snap.document), merged]);
          checkpointTab(merged);
          switchActiveTab(snap.document);
          announce(`Opened Photo Merge document (${snap.width}×${snap.height})`);
        }}
      />

      <TetherStudioDialog
        open={tetherOpen}
        hasActiveDoc={!!doc}
        onClose={() => setDialogs({ tetherOpen: false })}
        onIncomingFile={(path, mode) => {
          if (mode === "layer" && doc) void handlePlacePathAsLayer(path);
          else void openAnyPath(path);
        }}
      />

      {doc?.session && (
        <CreativeFxPluginDialog
          key={`creative-fx-plugin:${documentKey}`}
          workerSession={doc.session}
          open={creativeFxOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ creativeFxOpen: false })}
          onRecover={slowWorkerReq ? () => void handleRestartWorker(false, true, slowWorkerReq.operationId) : undefined}
          onCommit={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, asNewLayerName ?? "Pro Creative FX", asNewLayerName, meta)
          }
          onRunPipelineSteps={async (name, steps, permissions, pluginId, paramValues) => {
            if (!doc?.session || !activeLayer || creativePipelineRef.current) return;
            const run = Symbol();
            creativePipelineRef.current = run;
            setBusyCmd(true);
            try {
              const boundSteps = steps.map((st) => ({
                ...st,
                arguments: Object.fromEntries(
                  Object.entries(st.arguments ?? {}).map(([k, v]) => [
                    k,
                    v === "$activeLayer" ? activeLayer.id : v,
                  ])
                ),
              }));
              // H8: Installed plugins call plugins_run_pipeline (strictly disk manifest);
              // unsaved interactive tests call the separate run_interactive_action_pipeline.
              const out = pluginId
                ? await pluginsRunPipeline({
                    pluginId,
                    document: doc.document,
                    incarnation: doc.incarnation,
                    workerSession: doc.session,
                    name,
                    paramValues,
                    targetLayerId: activeLayer.id,
                  })
                : await runInteractiveActionPipeline({
                    document: doc.document,
                    incarnation: doc.incarnation,
                    expectedSession: doc.session,
                    name,
                    permissions,
                    steps: boundSteps,
                  });
              if (creativePipelineRef.current !== run) return;
              if (out?.snapshot) applySnapshot(out.snapshot);
              const stepMode = out?.atomic === false ? "steps" : "atomic steps";
              announce(`Executed Sandboxed Plugin Pipeline "${name}" (${out?.executed ?? boundSteps.length} ${stepMode})`);
            } finally {
              if (creativePipelineRef.current === run) {
                creativePipelineRef.current = null;
                setBusyCmd(false);
              }
            }
          }}
        />
      )}

      {brandStyleLockPrompt && (
        <button
          type="button"
          className="glass-island brand-lock-pill"
          onClick={() => setDialogs({ brandKitOpen: true })}
          title={`Brand AI Style Lock Active: ${brandStyleLockPrompt}`}
        >
          🔒 Brand Style Lock ON
        </button>
      )}

      {doc &&
        !hdrHudDismissed &&
        (hdrHudOpen ||
          doc.precision.startsWith("half-") ||
          doc.precision.startsWith("float-") ||
          Math.abs(hdrExposureEv) > 0.01 ||
          gamutWarning) && (
          <div
            className="glass-island hdr-ev-hud"
            role="region"
            aria-label="HDR Exposure & CMYK Gamut HUD"
          >
            <span className="hdr-ev-label">HDR EV</span>
            <input
              type="range"
              min={-4}
              max={4}
              step={0.1}
              value={hdrExposureEv}
              aria-label="HDR Display Exposure EV"
              onChange={(e) => setHdrExposureEv(Number(e.target.value))}
              style={{ width: 110 }}
            />
            <span className="tabular" style={{ minWidth: 44 }}>
              {hdrExposureEv > 0 ? `+${hdrExposureEv.toFixed(1)}` : hdrExposureEv.toFixed(1)} EV
            </span>
            {Math.abs(hdrExposureEv) > 0.01 && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setHdrExposureEv(0)}
              >
                0 EV
              </button>
            )}
            <button
              type="button"
              className={`btn btn-xs ${gamutWarning ? "btn-primary" : "btn-ghost"}`}
              onClick={() => setGamutWarning((v) => !v)}
            >
              {gamutWarning ? "CMYK Gamut: ON" : "CMYK Gamut"}
            </button>
            <button
              type="button"
              className="icon-btn mini-btn"
              aria-label="Close HDR HUD"
              onClick={() => {
                setHdrHudOpen(false);
                setHdrHudDismissed(true);
                setHdrExposureEv(0);
                setGamutWarning(false);
              }}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )}

      {pendingDropPaths && pendingDropPaths.length > 0 && (
        <div
          className="glass-island"
          role="dialog"
          aria-label="Choose how to open dropped image"
          style={{
            position: "fixed",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 90,
            padding: 18,
            borderRadius: 14,
            width: 390,
            display: "flex",
            flexDirection: "column",
            gap: 12,
            boxShadow: "0 24px 60px rgba(0,0,0,0.65)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 14 }}>
              Dropped {pendingDropPaths.length} Image{pendingDropPaths.length === 1 ? "" : "s"}
            </strong>
            <button
              type="button"
              className="icon-btn"
              aria-label="Cancel dropped file choice"
              onClick={() => setPendingDropPaths(null)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            Place into the active document as a smart linked layer, or open in a separate tab?
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => {
                const paths = pendingDropPaths;
                setPendingDropPaths(null);
                void (async () => {
                  for (const p of paths) await handlePlacePathAsLayer(p);
                })();
              }}
            >
              Place as New Layer
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ flex: 1 }}
              onClick={() => {
                const paths = pendingDropPaths;
                setPendingDropPaths(null);
                void openPaths(paths);
              }}
            >
              Open as New Tab
            </button>
          </div>
        </div>
      )}

      {slowWorkerReq && !creativeFxOpen && (
        <div
          className="skill-rec-pill glass-island"
          role="status"
          aria-label="Long-running engine operation"
          style={{ bottom: isRecordingSkill ? 66 : 20 }}
        >
          <span className="agent-dot is-rec" />
          <span className="tabular">
            Engine busy ({slowWorkerReq.command} · {Math.round(slowWorkerReq.elapsedMs / 1000)}s)
          </span>
          <button
            type="button"
            className="btn btn-danger btn-xs"
            onClick={() => void handleRestartWorker(false, true, slowWorkerReq.operationId)}
          >
            Cancel &amp; Recover
          </button>
        </div>
      )}

      {isRecordingSkill && (
        <div className="skill-rec-pill glass-island" role="status" aria-label="Recording Macro Skill">
          <span className="agent-dot is-rec" />
          <span>REC Skill · {recordedSteps.length} step{recordedSteps.length === 1 ? "" : "s"}</span>
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              setIsRecordingSkill(false);
              setAgentHubTab("skills");
              setDialogs({ agentHubOpen: true });
            }}
          >
            <StopCircle size={12} weight="fill" aria-hidden="true" /> Save Skill
          </button>
        </div>
      )}

      {voiceListening && (
        <div className="voice-studio-pill glass-island" role="region" aria-label="Push-to-Talk Voice Studio">
          <Microphone size={15} weight="fill" color="#38BDF8" aria-hidden="true" />
          <input
            type="text"
            className="voice-pill-input"
            aria-label="Voice command transcript"
            value={voiceTranscript ?? ""}
            placeholder='Say or type "brush size 60", "remove background", "zoom fit"…'
            onChange={(e) => setVoiceTranscript(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && voiceTranscript?.trim()) {
                e.preventDefault();
                void handleVoicePhrase(voiceTranscript);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              if (voiceTranscript?.trim()) void handleVoicePhrase(voiceTranscript);
            }}
          >
            Run
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Stop Voice Studio"
            onClick={handleToggleVoiceStudio}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {doc?.session && (
        <AiCopilotDialog
          workerSession={doc.session}
          open={copilotOpen}
          busy={busyCmd}
          documentId={doc.document}
          incarnation={doc.incarnation}
          activeLayerId={activeLayer?.id ?? null}
          onClose={() => setDialogs({ copilotOpen: false })}
          onRunPlan={handleRunCopilotPlan}
          onSnapshotUpdated={(snap) => {
            applySnapshot(snap, [{ x: 0, y: 0, width: snap.width, height: snap.height }]);
          }}
        />
      )}

      <AgentHubDialog
        open={agentHubOpen}
        server={agentServer}
        onPortStarted={(port) => {
          if (port !== agentServer.preferredPort) updatePrefs(p => ({ ...p, agentMcpPort: port }));
        }}
        initialTab={agentHubTab}
        key={`agent-hub:${documentKey}`}
        workerSession={doc?.session ?? worker?.session ?? ""}
        documentId={doc?.document ?? null}
        incarnation={doc?.incarnation ?? null}
        autoStartMcp={prefs.autoStartAgentMcp ?? false}
        onToggleAutoStartMcp={(enabled) => {
          updatePrefs((p) => ({ ...p, autoStartAgentMcp: enabled }));
        }}
        isRecordingSkill={isRecordingSkill}
        recordedSteps={recordedSteps}
        onToggleRecording={() => setIsRecordingSkill((v) => !v)}
        onClearRecordedSteps={() => setRecordedSteps([])}
        onClose={() => setDialogs({ agentHubOpen: false })}
        onSnapshotUpdated={(snap) => {
          applySnapshot(snap, [{ x: 0, y: 0, width: snap.width, height: snap.height }]);
        }}
      />

      {doc?.session && (
        <VariantContactSheetDialog
          key={`variant-contact-sheet:${documentKey}`}
          workerSession={doc.session}
          open={variantSheetOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          activeLayerId={activeLayer?.id ?? null}
          onClose={() => setDialogs({ variantSheetOpen: false })}
          onPromoteVariant={handlePromoteVariant}
        />
      )}

      {doc && channelBlend && channelBlend.key === checkpointKey(doc) && (
        <ChannelBlendDialog mode={channelBlend.mode} activeId={doc.document} layerId={activeLayer?.id}
          canPaint={canRetouch} targetMask={activeTarget?.component === "mask"}
          documents={tabs.filter(({snapshot:s}) => s.session === doc.session && s.width === doc.width && s.height === doc.height)
            .map(({snapshot:s}) => ({...s, layers:flattenLayers(s.layers).map(({layer}) => layer)}))}
          busy={busyCmd} onClose={() => setChannelBlend(null)}
          onApply={async args => {
            await runWorkflowEdit(channelBlend.mode === "apply" ? "image.applyImage" : "image.calculations",args);
            setChannelBlend(null);
            if (args.target === "new") announce("Created alpha channel " + args.name + ". Open Select → Alpha Channels to use it.");
          }} />
      )}
      {toolProps && studioTool==="image.plates" && <PrintPlates {...toolProps} paint={editMask}/>}
      {toolProps && ["layer.mixer","layer.selective"].includes(studioTool) && <MixTool {...toolProps} kind={studioTool==="layer.mixer"?"channel-mixer":"selective-color"}/>}
      {toolProps && activeLayer?.smartObject && studioTool==="layer.smartLink" && <SmartLink {...toolProps} source={activeLayer.smartObject}/>}
      {toolProps && activeLayer && studioTool==="layer.placement" && <SmartPlacement {...toolProps} layer={activeLayer}/>}
      {studioTool==="file.versions"&&<LocalVersions doc={doc} close={closeStudio} busy={busyCmd}
        restore={(path,versionLabel)=>openAnyPath(path,{versionLabel})}/>}
      {toolProps && studioTool==="file.assets"&&<AssetLibrary key={`assets:${checkpointKey(toolProps.doc)}`} {...toolProps}/>}
      {toolProps && studioTool==="file.webSlices" && <Slices {...toolProps}/>}
      {toolProps && studioTool==="file.photoshop" && <PhotoshopHandoff {...toolProps} openPaths={openPaths}/>}
      {toolProps && studioTool==="file.movie" && <Movie {...toolProps}/>}
      {toolProps && studioTool==="layer.pathType" && <PathTypeDialog {...toolProps} fonts={availableFonts}/>}
      {toolProps && studioTool==="layer.board" && <BoardDialog {...toolProps} frames={activeArtboards}/>}
      {toolProps && studioTool.startsWith("path:") && <PathEdit {...toolProps} pathId={studioTool.slice(5)} />}
      {toolProps?.layer && studioTool==="effect.describe" && <DescribeEdit {...toolProps} layer={toolProps.layer}/>}
      {toolProps && studioTool==="effect.stacks" && <FilterStacks {...toolProps} />}
      {toolProps && studioTool==="file.exportComps" && <ExportComps {...toolProps} />}
      {doc && studioTool==="layer.typeStyles" && <TypeStylesDialog styles={doc.typeStyles??[]} busy={busyCmd}
        active={activeLayer?.text?{...activeLayer.text,name:activeLayer.name,id:activeLayer.id,styleId:activeLayer.typeStyleId}:undefined}
        onClose={closeStudio} onRun={args=>runWorkflowEdit("text.style",args)}/>}
      {doc && fillDialog && fillDialog.key === checkpointKey(doc) && (
        <FillLayerDialog initial={fillDialog.initial} editing={!!fillDialog.layerId} hasSelection={hasSelection}
          busy={busyCmd} onClose={() => setFillDialog(null)} onApply={async (config, useSelection) => {
            if (doc.revision !== fillDialog.revision) throw new Error("The document changed. Reopen the fill editor.");
            if (fillDialog.layerId) {
              await runWorkflowEdit("layer.fillSource", { action:"edit", layerId:fillDialog.layerId, config });
            } else await createFill(config,useSelection);
            setFillDialog(null);
          }} />
      )}
      {doc && workflowAction === "web" && (
        <SaveForWebDialog key={`save-for-web:${documentKey}/${doc.revision}`} documentColors={paletteColors?.length ?? 0}
          busy={busyCmd} onClose={closeWorkflow} onPreview={previewWeb}
          onExport={async (web) => {
            if (await handleExportImage({ format: "png8", quality: 90, matteHex: web.matteHex, bitDepth: 8, web })) closeWorkflow();
          }} />
      )}
      {doc && workflowAction === "table" && paletteColors && (
        <ColorTableDialog colors={paletteColors} busy={busyCmd} onClose={closeWorkflow}
          onApply={(colors) => runWorkflowEdit("image.setColorTable", { colors })} />
      )}
      {doc && activeLayer && workflowAction === "contentScale" && (
        <ContentScaleDialog key={`content-scale:${documentKey}/${activeLayer.id}`} doc={doc} layer={activeLayer}
          busy={busyCmd} onClose={closeWorkflow} onApply={args => retargetLayer("scale", args)} />
      )}
      {doc && workflowAction && workflowAction !== "contentScale" && workflowAction !== "table" && workflowAction !== "web" && (
        workflowAction === "trim" || workflowAction === "copyLayers" || workflowAction === "revert"
          ? <WorkflowDialog action={workflowAction} documentName={doc.name} busy={busyCmd}
              destinations={destinations.map(({ snapshot }, i) => ({
                id: checkpointKey(snapshot), name: (i+1) + ". " + snapshot.name + " · " + snapshot.width + "×" + snapshot.height,
              }))} onClose={closeWorkflow} onApply={applyWorkflow} />
          : doc.selection && <SelectionOptionsDialog initial={workflowAction} selection={doc.selection}
              busy={busyCmd} onClose={closeWorkflow} onApply={(params) => runWorkflowEdit("select.refine", { ...params })} />
      )}

      {doc && indexedOpen && (
        <IndexedColorDialog
          key={`indexed-color:${documentKey}`}
          doc={doc}
          busy={busyCmd}
          onClose={() => setIndexedTarget(null)}
          onOpenProfiles={() => { setIndexedTarget(null); setDialogs({ colorProfileOpen: true }); }}
          onApply={(options) => handleConvertMode("indexed", options)}
        />
      )}

      {doc && (
        <ColorProfileDialog
          open={colorProfileOpen && !indexedOpen}
          doc={doc}
          busy={busyCmd}
          onClose={() => setDialogs({ colorProfileOpen: false })}
          onConvertMode={handleConvertMode}
          onConvertPrecision={handleConvertPrecision}
          onColorProfileAction={handleColorProfileAction}
        />
      )}

      {printBlobUrl && (
        <div className="neuralchroma-print-sheet" aria-hidden="true">
          <img src={printBlobUrl} alt="" />
        </div>
      )}

      {doc && (
        <CanvasSizeDialog
          open={canvasSizeOpen}
          doc={doc}
          onClose={() => setDialogs({ canvasSizeOpen: false })}
          onApply={handleApplyCanvasAndResolution}
        />
      )}

      {doc && (
        <CompatibilityDialog
          open={compatOpen}
          documentName={doc.name}
          documentPath={doc.path}
          warnings={doc.warnings}
          compatibility={doc.compatibility}
          onClose={() => setDialogs({ compatOpen: false })}
          onCloseDocument={() => void handleCloseDoc(doc.document)}
          onSaveConvertedCopy={() => void handleSaveCopy()}
          onJumpToLayer={(layerId) =>
            handleSelectTarget({ layerId, component: "layer" })
          }
        />
      )}

      <DiagnosticsDialog
        open={diagnosticsOpen}
        doc={doc}
        onClose={() => setDialogs({ diagnosticsOpen: false })}
      />

      <AboutDialog
        open={aboutOpen}
        gimpVersion={worker?.gimpVersion ?? "3.2.8"}
        onClose={() => setDialogs({ aboutOpen: false })}
        onOpenDiagnostics={() => setDialogs({ diagnosticsOpen: true })}
        onOpenShortcuts={() => setKeyboardHelpOpen(true)}
        onOpenManual={() => setManualOpen(true)}
        appVersion={appVersion}
        onCheckUpdates={workday ? undefined : () => void handleCheckForUpdates(true)}
        onReportBug={() => openBugReport()}
      />

      <BugReportDialog
        open={bugReportOpen}
        initialCategory={bugReportSeed.category}
        initialTitle={bugReportSeed.title}
        initialSummary={bugReportSeed.summary}
        diagnosticsContext={{
          appVersion,
          osLabel: platformCaps?.os,
          archLabel: platformCaps?.arch,
          reducedGlass,
          theme: prefs.theme ?? "dark",
          workerRunning: worker?.running ?? false,
          docSummary: doc
            ? `${doc.width}×${doc.height} px · ${doc.precision ?? "u8"} · ${doc.colorProfile?.name ?? "sRGB"} · ${doc.layers.length} layer(s)`
            : null,
        }}
        onClose={() => setBugReportOpen(false)}
      />

      <UpdateCheckDialog
        open={!workday && updateDialogOpen}
        checking={updateChecking}
        result={updateResult}
        error={updateError}
        install={updateInstall}
        onInstall={installOnQuit}
        autoInstallEnabled={prefs.autoInstallUpdates !== false}
        skipped={prefs.skippedUpdateVersion === updateResult?.latestVersion}
        autoCheckEnabled={prefs.autoCheckUpdates !== false}
        onToggleAutoCheck={(enabled) => {
          if (!enabled) cancelPending();
          updatePrefs((p) => ({ ...p, autoCheckUpdates: enabled }));
        }}
        onToggleAutoInstall={(enabled) => {
          if (!enabled) cancelPending();
          updatePrefs((p) => ({ ...p, autoInstallUpdates: enabled }));
        }}
        onRecheck={() => void handleCheckForUpdates(true)}
        onSkipVersion={(ver) => {
          if (ver) cancelPending();
          updatePrefs((p) => ({ ...p, skippedUpdateVersion: ver }));
        }}
        onClose={() => setUpdateDialogOpen(false)}
      />

      <ManualDialog
        appVersion={appVersion}
        open={manualOpen}
        onClose={() => setManualOpen(false)}
      />

      <AutomationDialog
        open={automationOpen}
        onClose={() => setDialogs({ automationOpen: false })}
      />

      <KeyboardHelpDialog editor={commands.shortcutEditor}
        bindings={quickKeys} commands={shortcutCommands}
        onBindingsChange={bindings=>{
          setQuickKeys(bindings);
          if (!saveQuickKeys(bindings)) setBanner({severity:"warning",message:"Shortcuts apply for this session only. Local storage is unavailable."});
        }}
        open={keyboardHelpOpen}
        locale={activeLocale}
        onClose={() => setKeyboardHelpOpen(false)}
      />

      <AssistDialog
        open={assistOpen}
        doc={doc}
        activeLayer={activeLayer}
        config={assistConfig}
        jobs={assistJobs}
        onClose={() => setDialogs({ assistOpen: false })}
        onConfigUpdated={(cfg) => setAssistConfig(cfg)}
        onJobsChanged={() => {
          void listAssistJobs().then(setAssistJobs).catch(() => {});
        }}
        onAcceptCandidate={handleAcceptAssistCandidate}
      />

      <McpStudioDialog
        onProtocolFailure={handleProtocolFailure}
        open={mcpOpen}
        doc={doc}
        activeLayer={activeLayer}
        servers={mcpServers}
        initialServerId={mcpInitialTarget?.serverId}
        initialToolName={mcpInitialTarget?.toolName}
        onClose={() => setDialogs({ mcpOpen: false })}
        onServersChanged={setMcpServers}
        onInsertAssetAsLayer={(job, asset, masked, recipeHint) =>
          handleInsertMcpAssetAsLayer(job, asset, masked, recipeHint)
        }
        onApplySnapshot={applySnapshot}
        onOpenAssetAsDocument={(asset) => void handleOpenMcpAssetAsDocument(asset)}
        onOpenLocalComfy={() => setDialogs({ assistOpen: true })}
      />

      <dialog
        ref={restartConfirmRef}
        className="native-dialog"
        style={{ width: 460, maxWidth: "calc(100vw - 32px)" }}
        aria-labelledby="restart-confirm-title"
        onCancel={(e) => {
          e.preventDefault();
          restartCancelOnlyRef.current = false;
          setRestartConfirmOpen(false);
        }}
      >
        <div className="dialog-header">
          <h2 id="restart-confirm-title">Restart Engine with Unsaved Documents?</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Cancel engine restart"
            onClick={() => {
              restartCancelOnlyRef.current = false;
              setRestartConfirmOpen(false);
            }}
          >
            ✕
          </button>
        </div>
        <div className="dialog-body" style={{ display: "grid", gap: 10 }}>
          {restartReason && <p role="alert" style={{ margin: 0 }}>{restartReason}</p>}
          <p style={{ margin: 0, lineHeight: 1.5 }}>
            You currently have{" "}
            <strong>
              {tabs.filter(needsSave).length} unsaved document(s)
            </strong>{" "}
            open. Restarting stops the current operation. Unsaved edits since the last verified checkpoint will be lost. Unsaved tabs without a checkpoint or source file cannot be reopened.
          </p>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, opacity: 0.85 }}>
            {tabs
              .filter(needsSave)
              .map((t) => (
                <li key={t.snapshot.document}>{t.snapshot.name}</li>
              ))}
          </ul>
        </div>
        <div className="dialog-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              restartCancelOnlyRef.current = false;
              setRestartConfirmOpen(false);
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void handleRestartWorker(true)}
          >
            Restart Engine &amp; Recover Checkpoints
          </button>
        </div>
      </dialog>
    </>
  );
}
