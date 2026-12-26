import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  build: {
    rollupOptions: {
      output: {
        // Keep the desktop shell, rendering code and dialog families independently cacheable.
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (id.includes("/node_modules/@phosphor-icons/")) return "icons";
          if (id.includes("/node_modules/")) return "vendor";
          if (id.includes("/src/data/")) return "reference";
          if (/\/src\/(canvas|utils)\//.test(id) || id.endsWith("/src/protocol.ts")) return "editor";
          if (/\/src\/components\/(Mcp|Ai|InlineAi|Scenario|Agent)/.test(id)) return "assistant";
          if (/\/src\/components\/(?:PinWarpDialog|PathEditorDialog|TypeStylesDialog|DesignTools|TransformTools|BrushBuilder|LayoutTools|PrintTools|SmartPlacement)\.tsx$/.test(id)) return "studio";
          if (/\/src\/components\/.*Dialog\.tsx$/.test(id)) return "dialogs";
          if (id.includes("/src/components/")) return "controls";
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
