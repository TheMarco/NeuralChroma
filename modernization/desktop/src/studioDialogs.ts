// Independent visibility flags allow a child dialog to close without dismissing
// its parent. Dialog payloads stay with the owning workflow.
export const closedDialogs = {
  recipesOpen: false,
  assistOpen: false,
  mcpOpen: false,
  imageSizeOpen: false,
  colorProfileOpen: false,
  selectMaskOpen: false,
  liquifyOpen: false,
  meshWarpOpen: false,
  brushLibraryOpen: false,
  artboardsOpen: false,
  depthStudioOpen: false,
  developStudioOpen: false,
  adobeAssetsOpen: false,
  portraitRetouchOpen: false,
  textWarpOpen: false,
  aiBatchOpen: false,
  relightOpen: false,
  autoPolishOpen: false,
  nodeGraphOpen: false,
  vectorPathfinderOpen: false,
  smartMockupOpen: false,
  brandKitOpen: false,
  animationOpen: false,
  photoMergeOpen: false,
  tetherOpen: false,
  creativeFxOpen: false,
  copilotOpen: false,
  agentHubOpen: false,
  variantSheetOpen: false,
  automationOpen: false,
  diagnosticsOpen: false,
  aboutOpen: false,
  newDocOpen: false,
  exportOpen: false,
  canvasSizeOpen: false,
  compatOpen: false,
};

type Visibility = typeof closedDialogs;

export function updateDialogs(state: Visibility, change: Partial<Visibility>): Visibility {
  for (const name of Object.keys(change) as (keyof Visibility)[]) {
    if (change[name] !== state[name]) return { ...state, ...change };
  }
  return state;
}
