// Browser-only Showcase Bridge used exclusively when `?showcase=1` is present
// outside of Tauri, allowing real WebGL2 canvas + dialog screenshots to be captured
// deterministically at 1440x900 for the NeuralChroma Complete Manual.

function packBinaryFrame(meta: Record<string, unknown>, pixels: Uint8Array): ArrayBuffer {
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + metaBytes.length + pixels.length);
  new DataView(out.buffer).setUint32(0, metaBytes.length, true);
  out.set(metaBytes, 4);
  out.set(pixels, 4 + metaBytes.length);
  return out.buffer;
}

export async function installShowcaseBridgeIfRequested(): Promise<void> {
  if (typeof window === "undefined") return;
  if ("__TAURI_INTERNALS__" in window) return;
  const params = new URLSearchParams(window.location.search);
  if (params.get("showcase") !== "1") return;

  const DOC_W = 1280;
  const DOC_H = 720;

  // Load our high-res Iceland Pavilion editorial demo photograph onto an offscreen canvas
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((resolve) => {
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = "/showcase-hero.jpg";
  });

  const baseCanvas = document.createElement("canvas");
  baseCanvas.width = DOC_W;
  baseCanvas.height = DOC_H;
  const bctx = baseCanvas.getContext("2d")!;
  if (img.naturalWidth > 0) {
    bctx.drawImage(img, 0, 0, DOC_W, DOC_H);
  } else {
    const g = bctx.createLinearGradient(0, 0, DOC_W, DOC_H);
    g.addColorStop(0, "#0b1a36");
    g.addColorStop(0.5, "#1f3c68");
    g.addColorStop(1, "#090d16");
    bctx.fillStyle = g;
    bctx.fillRect(0, 0, DOC_W, DOC_H);
  }
  const fullRgba = bctx.getImageData(0, 0, DOC_W, DOC_H).data;
  const fullPngBlob = await new Promise<Blob | null>((res) =>
    baseCanvas.toBlob((b) => res(b), "image/png")
  );
  const fullPngBytes = fullPngBlob
    ? Array.from(new Uint8Array(await fullPngBlob.arrayBuffer()))
    : [];

  // Precompute real RGB histogram from the demo photo
  const histV = new Array<number>(256).fill(0);
  const histR = new Array<number>(256).fill(0);
  const histG = new Array<number>(256).fill(0);
  const histB = new Array<number>(256).fill(0);
  for (let i = 0; i < fullRgba.length; i += 16) {
    const r = fullRgba[i];
    const g = fullRgba[i + 1];
    const b = fullRgba[i + 2];
    const v = Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b));
    histR[r]++;
    histG[g]++;
    histB[b]++;
    histV[v]++;
  }

  let hasSelection = params.get("sel") === "1";
  let selBox = { x: 215, y: 345, width: 540, height: 220 };
  let precision = params.get("hdr") === "1" ? "float-linear" : "u16-non-linear";
  let cmykProof = params.get("cmyk") === "1";
  let rev = 14;
  let startupPathsDrained = false;

  const buildSnapshot = () => ({
    session: "neuralchroma-showcase",
    document: "doc-showcase-1",
    incarnation: 1,
    revision: rev,
    path: "/Users/marco/Studio/iceland-pavilion-editorial.xcf",
    name: "iceland-pavilion-editorial.xcf",
    width: DOC_W,
    height: DOC_H,
    resolutionX: 300,
    resolutionY: 300,
    precision,
    colorProfile: {
      name: cmykProof
        ? "Display P3 (Proof: Coated FOGRA39 CMYK)"
        : precision === "float-linear"
        ? "ACEScg 32-bit Linear HDR"
        : "Display P3 (Wide Gamut)",
      baseType: "rgb",
      isRgb: true,
      isLinear: precision === "float-linear",
      isBuiltin: false,
      simulationName: cmykProof ? "Coated FOGRA39 (ISO 12647-2 CMYK)" : undefined,
      isCmykProof: cmykProof,
    },
    selection: hasSelection
      ? {
          empty: false,
          x: selBox.x,
          y: selBox.y,
          width: selBox.width,
          height: selBox.height,
          contours: [
            [
              selBox.x,
              selBox.y,
              selBox.x + selBox.width,
              selBox.y,
              selBox.x + selBox.width,
              selBox.y + selBox.height,
              selBox.x,
              selBox.y + selBox.height,
            ],
          ],
        }
      : { empty: true, x: 0, y: 0, width: 0, height: 0 },
    dirty: true,
    dirtyCount: 3,
    warnings: [],
    history: {
      canUndo: true,
      undoLabel: "Live Curves & Aurora Grade",
      canRedo: false,
      redoLabel: null,
      undoDepth: 7,
      redoDepth: 0,
    },
    layers: [
      {
        id: "layer-text-1",
        name: "NORDIC TWILIGHT",
        kind: "text",
        mode: "normal",
        offsetX: 64,
        offsetY: 48,
        width: 480,
        height: 82,
        opacity: 0.96,
        visible: true,
        lockContent: false,
        hasAlpha: true,
        hasMask: false,
        maskId: null,
        maskLockContent: false,
        text: {
          content: "NORDIC TWILIGHT",
          font: "Inter Bold",
          size: 48,
          unit: "px",
          colorHex: "#F8FAFC",
          letterSpacing: 3.5,
          lineSpacing: 1.15,
          justification: "left",
        },
        filters: [
          {
            id: "fx-shadow-1",
            name: "Drop Shadow",
            operation: "gegl:dropshadow",
            visible: true,
            editable: true,
            properties: { x: 0, y: 6, radius: 18, opacity: 0.52 },
          },
        ],
        children: [],
      },
      {
        id: "layer-aurora-2",
        name: "Aurora Rim Glow",
        kind: "layer",
        mode: "screen",
        offsetX: 310,
        offsetY: 0,
        width: 720,
        height: 310,
        opacity: 0.82,
        visible: true,
        lockContent: false,
        hasAlpha: true,
        hasMask: false,
        maskId: null,
        maskLockContent: false,
        filters: [
          {
            id: "fx-blur-1",
            name: "Gaussian Blur",
            operation: "gegl:gaussian-blur",
            visible: true,
            editable: true,
            properties: { stdDevX: 12, stdDevY: 12 },
          },
        ],
        children: [],
      },
      {
        id: "layer-car-3",
        name: "Cobalt GT Coupe (Subject Mask)",
        kind: "layer",
        mode: "normal",
        offsetX: 210,
        offsetY: 340,
        width: 550,
        height: 230,
        opacity: 1,
        visible: true,
        lockContent: false,
        hasAlpha: true,
        hasMask: true,
        maskId: "mask-car-3",
        maskLockContent: false,
        filters: [
          {
            id: "fx-sharp-1",
            name: "Unsharp Mask",
            operation: "gegl:unsharp-mask",
            visible: true,
            editable: true,
            properties: { stdDev: 2.2, scale: 0.65, threshold: 0 },
          },
        ],
        children: [],
      },
      {
        id: "layer-bg-4",
        name: "Iceland Pavilion — RAW Master",
        kind: "layer",
        mode: "normal",
        offsetX: 0,
        offsetY: 0,
        width: DOC_W,
        height: DOC_H,
        opacity: 1,
        visible: true,
        lockContent: false,
        hasAlpha: true,
        hasMask: false,
        maskId: null,
        maskLockContent: false,
        filters: [
          {
            id: "fx-exp-1",
            name: "Exposure Grade",
            operation: "gegl:exposure",
            visible: true,
            editable: true,
            properties: { exposure: 0.25, blackLevel: 0.01 },
          },
        ],
        children: [],
      },
    ],
    paths: [],
  });

  const callbacks = new Map<number, (payload: unknown) => void>();
  const eventListeners = new Map<string, Set<number>>();
  let nextCbId = 1;

  const emitEvent = (event: string, payload: unknown) => {
    const ids = eventListeners.get(event);
    if (!ids) return;
    for (const id of ids) {
      callbacks.get(id)?.({ event, id, payload });
    }
  };

  (window as unknown as Record<string, unknown>).__NeuralChroma_EMIT_MENU__ = (menuId: string) => {
    emitEvent("menu-action", menuId);
  };
  (window as unknown as Record<string, unknown>).__NeuralChroma_SET_SHOWCASE_STATE__ = (patch: {
    sel?: boolean;
    hdr?: boolean;
    cmyk?: boolean;
  }) => {
    if (patch.sel !== undefined) hasSelection = patch.sel;
    if (patch.hdr !== undefined) precision = patch.hdr ? "float-linear" : "u16-non-linear";
    if (patch.cmyk !== undefined) cmykProof = patch.cmyk;
    rev += 1;
  };

  const renderTile = (x: number, y: number, w: number, h: number, scale: number) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d")!;
    const sx = x / scale;
    const sy = y / scale;
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(baseCanvas, sx, sy, sw, sh, 0, 0, w, h);
    const px = new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer);
    return packBinaryFrame(
      {
        document: "doc-showcase-1",
        incarnation: 1,
        revision: rev,
        x,
        y,
        width: w,
        height: h,
        scale,
        stride: w * 4,
        format: "rgba8",
        workerMs: 1.4,
        hostMs: 0.6,
        bytes: px.length,
      },
      px
    );
  };

  const renderThumb = (layerId: string, component: string, maxSize: number) => {
    const w = maxSize;
    const h = Math.max(16, Math.round((DOC_H / DOC_W) * maxSize));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d")!;
    if (component === "mask") {
      ctx.fillStyle = "#090b10";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.ellipse(w * 0.45, h * 0.65, w * 0.3, h * 0.22, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (layerId === "layer-text-1") {
      ctx.fillStyle = "#161b26";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 18px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Aa", w / 2, h / 2);
    } else if (layerId === "layer-aurora-2") {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, "#06b6d4");
      g.addColorStop(0.6, "#34d399");
      g.addColorStop(1, "#0f172a");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    } else {
      ctx.drawImage(baseCanvas, 0, 0, w, h);
    }
    const px = new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer);
    return packBinaryFrame(
      {
        layerId,
        component,
        width: w,
        height: h,
        stride: w * 4,
        format: "rgba8",
        revision: rev,
        workerMs: 0.8,
        hostMs: 0.3,
        bytes: px.length,
      },
      px
    );
  };

  const mcpServers = [
    {
      id: "mcp-scenario",
      name: "Scenario Studio",
      providerHint: "scenario",
      transport: "http",
      enabled: true,
      command: "",
      args: [],
      env: {},
      url: "https://mcp.scenario.com/mcp",
      headers: {},
      oauth: { connected: true, accountLabel: "marco@ai-created.com" },
      timeoutSeconds: 180,
      cachedTools: [
        {
          name: "model_run",
          description: "Generate or inpaint studio imagery via Flux Pro, GPT Image, or custom trained LoRAs",
          inputSchema: {
            type: "object",
            properties: {
              prompt: { type: "string", description: "Visual prompt" },
              image: { type: "string", description: "Input reference image" },
            },
            required: ["prompt"],
          },
          imageFields: ["image"],
          promptField: "prompt",
        },
        {
          name: "remove_background",
          description: "Studio cutout & alpha matte extraction",
          inputSchema: { type: "object", properties: { image: { type: "string" } } },
          imageFields: ["image"],
        },
      ],
      lastConnectedMs: Date.now() - 12000,
      lastServerInfo: "Scenario MCP v2.4 · 28 tools ready",
      lastError: null,
    },
    {
      id: "mcp-magnific",
      name: "Magnific Creative Upscaler",
      providerHint: "magnific",
      transport: "http",
      enabled: true,
      command: "",
      args: [],
      env: {},
      url: "https://mcp.magnific.ai/v1",
      headers: {},
      timeoutSeconds: 180,
      cachedTools: [
        {
          name: "upscale_creative",
          description: "4x creative relight & micro-detail upscaling",
          inputSchema: { type: "object", properties: { prompt: { type: "string" } } },
          imageFields: [],
          promptField: "prompt",
        },
      ],
      lastConnectedMs: Date.now() - 45000,
      lastServerInfo: "Magnific MCP · Connected",
      lastError: null,
    },
    {
      id: "mcp-hedra",
      name: "Hedra & Higgsfield Studio",
      providerHint: "hedra",
      transport: "http",
      enabled: true,
      command: "",
      args: [],
      env: {},
      url: "https://mcp.hedra.com/mcp",
      headers: {},
      timeoutSeconds: 180,
      cachedTools: [],
      lastConnectedMs: null,
      lastServerInfo: "OAuth 2.1 ready",
      lastError: null,
    },
  ];

  const savedSkills = [
    {
      id: "skill-nordic-grade",
      name: "Editorial Twilight Print Prep",
      description: "Enhance highlights, add subtle micro-sharpen, and verify FOGRA39 CMYK proof",
      createdAtMs: Date.now() - 3600000,
      steps: [
        { command: "vision.autoEnhance", arguments: { layerId: "layer-bg-4" }, label: "ML Auto-Enhance" },
        { command: "filter.commitLive", arguments: { operation: "gegl:unsharp-mask", stdDev: 1.8, scale: 0.6 }, label: "Micro-Sharpen" },
        { command: "image.setColorProfile", arguments: { preset: "cmyk-fogra39", action: "soft-proof" }, label: "CMYK Proof" },
      ],
    },
    {
      id: "skill-ecom-cutout",
      name: "E-Commerce Product Cutout + Drop Shadow",
      description: "Lift foreground subject, center on canvas, add studio floor shadow",
      createdAtMs: Date.now() - 86400000,
      steps: [
        { command: "vision.liftSubject", arguments: { layerId: "layer-bg-4" }, label: "Lift Subject" },
        { command: "filter.commitLive", arguments: { operation: "gegl:dropshadow", radius: 22, opacity: 0.45 }, label: "Floor Shadow" },
      ],
    },
  ];

  const provenance = [
    {
      timestampMs: Date.now() - 180000,
      documentId: "doc-showcase-1",
      actor: "human",
      action: "document.open",
      detail: "Opened iceland-pavilion-editorial.xcf (1280×720, Display P3)",
      layerId: "layer-bg-4",
    },
    {
      timestampMs: Date.now() - 120000,
      documentId: "doc-showcase-1",
      actor: "apple-vision",
      action: "vision.liftSubject",
      detail: "Created subject alpha mask for Cobalt GT Coupe",
      layerId: "layer-car-3",
    },
    {
      timestampMs: Date.now() - 45000,
      documentId: "doc-showcase-1",
      actor: "vision-llm:gemini-2.5-pro",
      action: "filter.commitLive",
      detail: "Applied +0.25 EV Exposure Grade & Unsharp Mask",
      layerId: "layer-bg-4",
    },
  ];

  const tauriInternals = {
    transformCallback(cb: (payload: unknown) => void) {
      const id = nextCbId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
    async invoke(cmd: string, args: Record<string, unknown> = {}) {
      if (cmd === "plugin:event|listen") {
        const ev = String(args.event ?? "");
        const h = Number(args.handler ?? 0);
        if (!eventListeners.has(ev)) eventListeners.set(ev, new Set());
        eventListeners.get(ev)!.add(h);
        return h;
      }
      if (cmd === "plugin:event|unlisten") {
        const ev = String(args.event ?? "");
        const id = Number(args.eventId ?? 0);
        eventListeners.get(ev)?.delete(id);
        return null;
      }
      if (cmd === "get_safe_mode_status") {
        return { active: false, reason: null, consecutiveUncleanStartups: 0, channel: "stable", assistSuppressed: false };
      }
      if (cmd === "mark_startup_healthy" || cmd === "agent_set_active_doc" || cmd === "save_workspace_prefs") {
        return null;
      }
      if (cmd === "recovery_save_checkpoint") {
        const req = (args.req ?? args) as Record<string, unknown>;
        return {
          docKey: String(req.docKey ?? "showcase"),
          displayName: String(req.displayName ?? "iceland-pavilion-editorial.xcf"),
          sourcePath: String(req.sourcePath ?? ""),
          checkpointPath: "/tmp/showcase-checkpoint.xcf",
          revision: Number(req.revision ?? rev),
          width: DOC_W,
          height: DOC_H,
          savedAtMs: Date.now(),
          sha256: "showcase",
          sourceModifiedMs: null,
        };
      }
      if (cmd === "get_workspace_prefs") {
        return {
          schemaVersion: 1,
          theme: "dark",
          locale: "en",
          workspacePreset: "essentials",
          density: "comfortable",
          layoutLocked: false,
          autoExpandLayer: true,
          inspectorWidth: 320,
          propertiesSplitPct: 56,
          recentEnabled: true,
          recentFiles: [
            { path: "/Users/marco/Studio/iceland-pavilion-editorial.xcf", name: "iceland-pavilion-editorial.xcf", lastOpenedMs: Date.now() - 60000 },
            { path: "/Users/marco/Studio/magazine-cover-cmyk.psd", name: "magazine-cover-cmyk.psd", lastOpenedMs: Date.now() - 7200000 },
            { path: "/Users/marco/Studio/product-hero-hdr32.hdr", name: "product-hero-hdr32.hdr", lastOpenedMs: Date.now() - 18400000 },
          ],
          lastNewDoc: { width: 1920, height: 1080, unit: "px", resolution: 300, precision: "u16-non-linear", background: "white" },
        };
      }
      if (cmd === "get_platform_capabilities") {
        return {
          os: "macos",
          arch: "aarch64",
          hasMacosHelper: true,
          hasSips: true,
          hasTesseract: false,
          engineLabel: "Apple Vision + CoreImage Metal + Rust",
          layeredWindowCaptureAvailable: true,
          notes: [],
        };
      }
      if (cmd === "get_startup_open_paths") {
        if (startupPathsDrained) return [];
        startupPathsDrained = true;
        return params.get("autoOpen") === "1"
          ? ["/Users/marco/Studio/iceland-pavilion-editorial.xcf"]
          : [];
      }
      if (cmd === "worker_status") {
        return {
          running: true,
          crashed: false,
          pid: 48210,
          session: "neuralchroma-showcase",
          gimpVersion: "3.2.8",
          workerPath: "NeuralChroma.app/Contents/MacOS/gimp-next-worker",
          spawnCount: 1,
          lastExitNote: null,
          recentStderr: [],
        };
      }
      if (cmd === "get_default_fixtures") {
        return {
          repoRoot: "/Users/marco/NeuralChroma",
          f0Path: "/Users/marco/Studio/iceland-pavilion-editorial.xcf",
          f0MissingOpPath: "",
          defaultSaveDir: "/Users/marco/Studio",
        };
      }
      if (cmd === "recovery_list" || cmd === "recipes_list" || cmd === "assist_list_jobs" || cmd === "mcp_list_jobs" || cmd === "plugins_list") {
        return [];
      }
      if (cmd === "assist_get_config") {
        return { enabled: false, endpointUrl: "http://127.0.0.1:8188", workflowTemplate: "inpaint", maxOutputCount: 4, timeoutSeconds: 120, maxBytes: 25000000 };
      }
      if (cmd === "mcp_list_servers") return mcpServers;
      if (cmd === "mcp_scan_local_apps") {
        return [
          {
            sourceApp: "Claude Desktop",
            configPath: "~/Library/Application Support/Claude/claude_desktop_config.json",
            serverId: "scenario",
            name: "Scenario Studio",
            providerHint: "scenario",
            transport: "http",
            endpointPreview: "https://mcp.scenario.com/mcp",
            alreadyConfigured: true,
          },
          {
            sourceApp: "Cursor",
            configPath: "~/.cursor/mcp.json",
            serverId: "replicate-flux",
            name: "Replicate Flux Pro",
            providerHint: "replicate",
            transport: "http",
            endpointPreview: "https://mcp.replicate.com/v1",
            alreadyConfigured: false,
          },
        ];
      }
      if (cmd === "mcp_oauth_status") return null;
      if (cmd === "agent_server_status") {
        return {
          running: true,
          endpoint: "http://127.0.0.1:47321/mcp",
          port: 47321,
          authToken: "neuralchroma-demo-token-9f3c7e2b",
          requestCount: 18,
          skillCount: savedSkills.length,
          activeDocument: "doc-showcase-1",
        };
      }
      if (cmd === "agent_list_skills") return savedSkills;
      if (cmd === "agent_list_provenance") return provenance;
      if (cmd === "llm_get_config") {
        return {
          provider: "gemini",
          model: "gemini-2.5-pro",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          hasApiKey: true,
          apiKeyHint: "AIza••••••••4f9K",
          temperature: 0.2,
        };
      }
      if (cmd === "projection_tile") {
        return renderTile(
          Number(args.x ?? 0),
          Number(args.y ?? 0),
          Number(args.width ?? 256),
          Number(args.height ?? 256),
          Number(args.scale ?? 1)
        );
      }
      if (cmd === "layer_thumbnail") {
        return renderThumb(
          String(args.layerId ?? "layer-bg-4"),
          String(args.component ?? "layer"),
          Number(args.maxSize ?? 56)
        );
      }
      if (cmd === "layer_export_png_bytes") {
        return packBinaryFrame(
          {
            width: DOC_W,
            height: DOC_H,
            offsetX: 0,
            offsetY: 0,
          },
          new Uint8Array(fullPngBytes)
        );
      }
      if (cmd === "layer_export_studio_buffer") {
        const px = new Uint8Array(
          baseCanvas.getContext("2d")!.getImageData(0, 0, DOC_W, DOC_H).data.buffer
        );
        return packBinaryFrame(
          {
            width: DOC_W,
            height: DOC_H,
            offsetX: 0,
            offsetY: 0,
            bitDepth: 8,
          },
          px
        );
      }
      if (cmd === "mcp_fit_candidate_info") {
        return {
          path: String(args.assetPath ?? ""),
          width: Number(args.width ?? DOC_W),
          height: Number(args.height ?? DOC_H),
        };
      }
      if (cmd === "doc_command") {
        const command = String(args.command ?? "");
        if (command === "image.histogram") {
          return {
            protocol: 1,
            requestId: "req-hist",
            ok: true,
            workerMs: 2.1,
            hostMs: 0.4,
            data: {
              scope: "merged",
              bins: 256,
              pixelCount: DOC_W * DOC_H,
              value: histV,
              red: histR,
              green: histG,
              blue: histB,
              precision,
            },
          };
        }
        if (command === "history.list") {
          return {
            protocol: 1,
            requestId: "req-h",
            ok: true,
            workerMs: 0.8,
            data: {
              undo: [
                { steps: 1, label: "Exposure Grade (+0.25 EV)" },
                { steps: 2, label: "Unsharp Mask (Cobalt Coupe)" },
                { steps: 3, label: "Subject Alpha Mask" },
                { steps: 4, label: "Aurora Rim Glow (Screen)" },
                { steps: 5, label: "Headline: NORDIC TWILIGHT" },
              ],
              redo: [],
            },
          };
        }
        if (command === "export.estimateSize") {
          return { protocol: 1, requestId: "req-est", ok: true, workerMs: 1.0, data: { bytes: 1842600 } };
        }
        if (command === "text.listFonts") {
          return {
            protocol: 1,
            requestId: "req-f",
            ok: true,
            workerMs: 1.0,
            data: { fonts: ["Inter", "SF Pro Display", "Avenir Next", "Georgia", "Helvetica Neue", "SF Mono"] },
          };
        }
        if (command === "select.clear") {
          hasSelection = false;
          rev += 1;
        } else if (command === "select.all") {
          hasSelection = true;
          selBox = { x: 0, y: 0, width: DOC_W, height: DOC_H };
          rev += 1;
        } else if (command === "select.rect" || command === "select.ellipse") {
          const cmdArgs = (args.arguments ?? {}) as Record<string, unknown>;
          const mode = String(cmdArgs.mode ?? "replace");
          const rx = Math.max(0, Math.round(Number(cmdArgs.x ?? 0)));
          const ry = Math.max(0, Math.round(Number(cmdArgs.y ?? 0)));
          const rw = Math.max(1, Math.round(Number(cmdArgs.width ?? 100)));
          const rh = Math.max(1, Math.round(Number(cmdArgs.height ?? 100)));
          if (mode === "add" && hasSelection) {
            const x0 = Math.min(selBox.x, rx);
            const y0 = Math.min(selBox.y, ry);
            const x1 = Math.max(selBox.x + selBox.width, rx + rw);
            const y1 = Math.max(selBox.y + selBox.height, ry + rh);
            selBox = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
          } else if (mode === "subtract" && hasSelection) {
            // Shrink bounding box if subtracting across an edge
            if (rx <= selBox.x && rx + rw >= selBox.x + selBox.width && ry <= selBox.y && ry + rh >= selBox.y + selBox.height) {
              hasSelection = false;
            }
          } else {
            hasSelection = true;
            selBox = { x: rx, y: ry, width: rw, height: rh };
          }
          rev += 1;
        } else if (command === "select.moveContent") {
          const cmdArgs = (args.arguments ?? {}) as Record<string, unknown>;
          const dx = Math.round(Number(cmdArgs.dx ?? 0));
          const dy = Math.round(Number(cmdArgs.dy ?? 0));
          selBox = { ...selBox, x: selBox.x + dx, y: selBox.y + dy };
          rev += 1;
        }
        return {
          protocol: 1,
          requestId: `req-${Date.now()}`,
          ok: true,
          workerMs: 1.5,
          hostMs: 0.5,
          data: {
            snapshot: buildSnapshot(),
            dirtyRegions: [{ x: 0, y: 0, width: DOC_W, height: DOC_H }],
          },
        };
      }
      return null;
    },
  };

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = tauriInternals;
  (window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(ev: string, id: number) {
      eventListeners.get(ev)?.delete(id);
    },
  };
}
