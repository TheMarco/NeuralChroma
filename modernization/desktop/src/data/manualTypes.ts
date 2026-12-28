import img01Welcome from "../assets/manual/01-welcome-studio.jpg";
import img02Workspace from "../assets/manual/02-main-workspace.jpg";
import img03Selection from "../assets/manual/03-selection-marching-ants.jpg";
import img04Palette from "../assets/manual/04-command-palette.jpg";
import img05ColorHdr from "../assets/manual/05-color-modes-hdr.jpg";
import img06Develop from "../assets/manual/06-develop-studio.jpg";
import img07Channels from "../assets/manual/07-channels-cmyk-prepress.jpg";
import img08Mesh from "../assets/manual/08-mesh-gradient.jpg";
import img09Halftone from "../assets/manual/09-halftone-risograph.jpg";
import img10TextWarp from "../assets/manual/10-text-warp-studio.jpg";
import img11Mcp from "../assets/manual/11-mcp-studio.jpg";
import img12Som from "../assets/manual/12-set-of-mark-agent.jpg";
import img13AgentHub from "../assets/manual/13-agent-hub-mcp-server.jpg";
import img14Copilot from "../assets/manual/14-vision-llm-copilot.jpg";
import img15Export from "../assets/manual/15-export-studio.jpg";
import img16AiBatch from "../assets/manual/16-ai-batch-folder.jpg";
import img17About from "../assets/manual/17-about-origin-story.jpg";
import img18Shortcuts from "../assets/manual/18-keyboard-shortcuts.jpg";
import img19Relight from "../assets/manual/19-relight-3d-rig.jpg";
import img20NodeGraph from "../assets/manual/20-node-graph-compositor.jpg";
import img21AutoPolish from "../assets/manual/21-auto-polish-loop.jpg";
import img22Vector from "../assets/manual/22-vector-pathfinder.jpg";
import img23Mockup from "../assets/manual/23-smart-mockup.jpg";
import img24BrandKit from "../assets/manual/24-brand-kit-tokens.jpg";
import img25Animation from "../assets/manual/25-animation-timeline.jpg";
import img26PhotoMerge from "../assets/manual/26-photo-merge-studio.jpg";
import img27CreativeFx from "../assets/manual/27-creative-fx-plugins.jpg";

export type ManualImageKey =
  | "01-welcome-studio"
  | "02-main-workspace"
  | "03-selection-marching-ants"
  | "04-command-palette"
  | "05-color-modes-hdr"
  | "06-develop-studio"
  | "07-channels-cmyk-prepress"
  | "08-mesh-gradient"
  | "09-halftone-risograph"
  | "10-text-warp-studio"
  | "11-mcp-studio"
  | "12-set-of-mark-agent"
  | "13-agent-hub-mcp-server"
  | "14-vision-llm-copilot"
  | "15-export-studio"
  | "16-ai-batch-folder"
  | "17-about-origin-story"
  | "18-keyboard-shortcuts"
  | "19-relight-3d-rig"
  | "20-node-graph-compositor"
  | "21-auto-polish-loop"
  | "22-vector-pathfinder"
  | "23-smart-mockup"
  | "24-brand-kit-tokens"
  | "25-animation-timeline"
  | "26-photo-merge-studio"
  | "27-creative-fx-plugins";

export const MANUAL_IMAGES: Record<ManualImageKey, string> = {
  "01-welcome-studio": img01Welcome,
  "02-main-workspace": img02Workspace,
  "03-selection-marching-ants": img03Selection,
  "04-command-palette": img04Palette,
  "05-color-modes-hdr": img05ColorHdr,
  "06-develop-studio": img06Develop,
  "07-channels-cmyk-prepress": img07Channels,
  "08-mesh-gradient": img08Mesh,
  "09-halftone-risograph": img09Halftone,
  "10-text-warp-studio": img10TextWarp,
  "11-mcp-studio": img11Mcp,
  "12-set-of-mark-agent": img12Som,
  "13-agent-hub-mcp-server": img13AgentHub,
  "14-vision-llm-copilot": img14Copilot,
  "15-export-studio": img15Export,
  "16-ai-batch-folder": img16AiBatch,
  "17-about-origin-story": img17About,
  "18-keyboard-shortcuts": img18Shortcuts,
  "19-relight-3d-rig": img19Relight,
  "20-node-graph-compositor": img20NodeGraph,
  "21-auto-polish-loop": img21AutoPolish,
  "22-vector-pathfinder": img22Vector,
  "23-smart-mockup": img23Mockup,
  "24-brand-kit-tokens": img24BrandKit,
  "25-animation-timeline": img25Animation,
  "26-photo-merge-studio": img26PhotoMerge,
  "27-creative-fx-plugins": img27CreativeFx,
};

export interface ManualFigure {
  image: ManualImageKey;
  caption: string;
  alt: string;
}

export interface ManualCallout {
  kind: "tip" | "photoshop" | "platform" | "agent" | "warning";
  title: string;
  body: string;
}

export interface ManualTable {
  headers: string[];
  rows: string[][];
}

export interface ManualCodeBlock {
  title: string;
  lang: string;
  code: string;
}

export interface ManualSection {
  id: string;
  title: string;
  summary: string;
  menuPath?: string;
  shortcut?: string;
  keywords: string[];
  paragraphs: string[];
  steps?: string[];
  related?: { chapterId: string; id: string; title: string }[];
  figure?: ManualFigure;
  callout?: ManualCallout;
  table?: ManualTable;
  codeBlock?: ManualCodeBlock;
}

export type EverydayTopic = ManualSection & {
  chapterId: string;
  group: "everyday-files" | "everyday-retouch" | "everyday-layers" | "everyday-view";
};

export interface ManualChapter {
  id: string;
  number: number;
  title: string;
  subtitle: string;
  badge: string;
  sections: ManualSection[];
}

export interface ManualIndexEntry {
  term: string;
  chapterId: string;
  sectionId: string;
  description: string;
  shortcut?: string;
  aliases?: string[];
}
