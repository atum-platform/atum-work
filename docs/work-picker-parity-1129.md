# Work picker parity (2026-11-29): built, not live

Owner, 2026-11-29: "'AT' overlay on Atum provider in picker, what is that? And don't just put
everything in the provider list; only those enabled/auto detected. Atum provider should be at the
top of the list by default (below the favorite star of course)." The owner also asked whether "Quick
/ Balanced" is Atum's own filtering. The rail change is Atum builds only (`VITE_ATUM_WORK_BUILD`);
the badge rule is shared code but matches only Atum's instance ids. Work and Code mode share this
one picker (`ProviderModelPicker` → `ModelPickerContent`).

## What changed

- **Rail lists what this machine has.** `apps/web/src/atum/pickerRail.logic.ts` drops an instance
  only when T3's own provider check reported it missing (`installed: false` with status `error`,
  for example a local ACP command not on PATH). A check still running reports `warning`, so a
  provider doesn't flicker out while it is checked. An installed but signed-out provider keeps T3's
  Not ready state and its setup panel. The selected instance always stays. Atum's desktop seeds
  Copilot, Kiro and OpenRouter Free as `enabled: true` into every Work home
  (atum-desktop `electron/work/plan-providers.ts`), so `enabled` alone listed every one of them.
- **Atum first.** The same function puts `atum-managed` straight after Favorites, then T3's order.
  The 11-24 rail order (`atumPickerRailOrder`) was dropped by accident in 5d1433b8ae.
- **No "AT" badge.** T3 badges an instance with its initials when two enabled instances share a
  driver's icon. Atum (`atum-managed`) and GitHub Copilot are both local `acpRegistry` agents with
  no registry agent id, so T3 counted them as two of one kind and badged both (AT, GC). Atum draws
  its own mark, so `shouldShowInstanceBadge` (client-runtime) now neither badges it nor counts it.
  OpenCode and OpenRouter Free keep OC/OF: both use the OpenCode logo, which is the case T3's badge
  is for.
- **T3's thinking labels.** The Atum relabel layer (`pickerLabels.logic.ts`, wired into
  `getProviderModelCapabilities`) is removed. Work now shows each provider's own level labels, as
  upstream does. `providerModels.ts` is back to byte-identical with v0.1.11. Reason: the Atum words
  were a display rewrite over T3's descriptors in Atum builds only, not something a provider or T3
  supplies, and it made the Atum build fail T3's own effort test. The one-picker parity now runs the
  other way: atum-desktop's agent picker should adopt T3's labels (follow-up in atum-desktop).
  `atum-work/model-picker-labels.json` stays byte-identical with the desktop copy, and
  `modelPickerCopies.test.ts` still checks the digests, until the desktop drops it.

## Verification

Unit: `src/atum/pickerRail.logic.test.ts`, `src/atum/modelPickerCopies.test.ts`, client-runtime
`providerInstanceDisplay.test.ts` (the new Atum case fails on the base). Browser: the four
`ProviderModelPicker*`/`ComposerModelEffort` browser files pass, and with `VITE_ATUM_WORK_BUILD=1`
`ComposerModelEffort.browser.test.tsx` now passes too. Web and client-runtime typecheck 0, lint and
fmt clean on touched files, brand map unchanged, `brand.mjs --check` 0.

## Follow-ups

- **Done in atum-desktop (`fix/agent-picker-parity-1129`):** the agent picker uses the provider's
  own level words, and its rail drops plans the account never linked. The `thinking` block left
  `model-picker-labels.json`; this branch carries the same bytes and digest
  (`feat/picker-package-1129`). Only `lineup`, `taglines` and `suggested` remain.
- **Copilot's icon needs a Work change, not a desktop seed.** T3 drops `agentId` for a
  `source: "local"` ACP instance (`applyProviderInstanceBranding` in `providerInstances.ts`, and the
  server sets no icon URL for local sources). Switching the seed to `source: "registry"` would turn
  off T3's native Copilot browser login (`usesCopilotBrowserLogin` requires the local
  `copilot --acp` command). The fix: map the local `copilot` command to the `github-copilot-cli`
  registry icon, the way the ACP adapter already detects Copilot by its command name.
- **One component for both pickers:** atum-desktop `docs/agent-picker-parity-1129.md` (step 2)
  has the measured import closure and the plan.
