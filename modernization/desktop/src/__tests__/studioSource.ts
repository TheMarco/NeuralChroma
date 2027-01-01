// Existing source-level assertions span the controller, shortcuts and UI.
import tools from "../useToolSettings.ts?raw";
import documents from "../studioDocuments.ts?raw";
import workspace from "../useStudioWorkspace.tsx?raw";
import commands from "../useStudioCommands.tsx?raw";
import shortcuts from "../useStudioShortcuts.ts?raw";
import view from "../App.tsx?raw";
import dialogs from "../StudioDialogHost.tsx?raw";

export default [documents, tools, workspace, commands, shortcuts, view, dialogs].join("\n").replaceAll("\r\n", "\n");
