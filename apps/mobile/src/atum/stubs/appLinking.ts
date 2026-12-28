// Graft stand-in for `lib/appLinking` (§3.1): no URL intake. The pure navigation helpers are
// extracted by metro.config.atum.js. TypeScript still sees upstream signatures.
export {
  FILE_PATH_LINK_PARAM,
  findLinkedRoute,
  findStackRoute,
  restoreDraftLinkState,
  updateLinkedRoute,
} from "../../lib/appLinking";

export function shouldHandleAppLink(_url: string, _cloudConfigured: boolean): boolean {
  return false;
}

export async function consumeInitialAppURL(_input: unknown): Promise<string | null> {
  return null;
}

// App.tsx creates an internal navigation prefix at module evaluation. The real expo-linking
// throws in Release without a registered scheme. This prefix has no native URL handler.
export function createURL(path: string) {
  return "https://work.invalid/" + path.replace(/^\/+/, "");
}
export async function getInitialURL() {
  return null;
}
export function clearInitialURL() {}
