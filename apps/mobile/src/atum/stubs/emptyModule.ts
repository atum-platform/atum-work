// Atum Work graft: stands in for stripped development tooling (`expo-dev-client`, `expo-dev-menu`,
// `expo-dev-launcher`, `features/development/behavior-probe`). Nothing to import, nothing runs.
export const ATUM_STRIPPED_MODULE = true;

// Standalone address management and direct pairing are owned by the host.
export function EnvironmentRoutesSection() {
  return null;
}

export function WorkspaceTabDock() {
  return null;
}

// The host owns the launch screen.
export async function preventAutoHideAsync() {
  return false;
}
export function hide() {}
export async function hideAsync() {}
