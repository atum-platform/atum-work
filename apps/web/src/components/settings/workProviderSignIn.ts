import { msg } from "gt-react";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";

export async function prepareWorkCodexSignIn(): Promise<boolean> {
  // ChatGPT custody was retired. T3's native auth flow owns sign-in;
  // current Work hosts no longer expose the old custody-preflight bridge.
  return true;
}

export async function openProviderSignIn(provider: string, url: string): Promise<void> {
  const bridge = window.atumWork;
  if (
    bridge &&
    (provider === "codex" || provider === "claudeAgent" || provider === "antigravity")
  ) {
    if ((await bridge.openProviderSignIn?.(provider, url)) !== true) {
      throw new Error("Work could not open provider sign-in.");
    }
    return;
  }
  await ensureLocalApi().shell.openExternal(url);
}

export async function copyProviderSignIn(provider: string, url: string): Promise<void> {
  const bridge = window.atumWork;
  // The embedded Work session denies browser clipboard permission. The host can copy
  // an Antigravity authorization link after validating it, without enabling general writes.
  const copied =
    provider === "antigravity" && bridge?.copyAntigravitySignIn
      ? await bridge.copyAntigravitySignIn(url)
      : await writeTextToClipboard(url, {
          target: "Provider sign-in link",
          unavailableMessage: msg(
            "Clipboard API is unavailable while copying Provider sign-in link.",
          ),
          failureMessage: msg("Failed to copy Provider sign-in link to the clipboard."),
        });
  if (!copied) throw new Error("Work could not copy provider sign-in.");
}
