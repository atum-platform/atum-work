// Graft stand-in for the read-aloud modules (§3.6): upstream's controller with a player that always
// refuses, so nothing reaches expo-audio or expo-speech. Controls render nothing.
import { createReadAloudController } from "@t3tools/client-runtime/read-aloud";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts";

import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";

export const readAloudController = createReadAloudController(() =>
  Promise.reject(new Error("Read aloud is not available in Atum Work.")),
);

export function warmReadAloud(..._args: ReadonlyArray<unknown>): void {}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useReadAloudSettings() {
  return DEFAULT_READ_ALOUD_SETTINGS;
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useReadAloudHighlight(_id: string): null {
  return null;
}

export function alertReadAloudError(_id: string, _title: string): void {}

export function ReadAloudButton(_props: unknown) {
  return null;
}

export function ReadAloudBar(_props: unknown) {
  return null;
}

export function ReadAloudMarkdownText(
  props: SelectableMarkdownTextProps & { readonly readAloud: unknown },
) {
  const { readAloud: _readAloud, ...markdownProps } = props;
  return <SelectableMarkdownText {...markdownProps} />;
}
