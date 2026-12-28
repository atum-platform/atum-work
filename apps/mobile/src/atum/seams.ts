/**
 * Tier-3 seams (plan §3.1): identity-default extension points called from one line in an upstream
 * file. Outside graft mode every seam returns its fallback unchanged, so standalone T3, Desktop
 * and upstream tests behave exactly as before. Each call site is listed in docs/atum/mobile-graft.md
 * and pinned by `seams.test.ts`.
 */
import { Atom } from "effect/reactivity";

import { macDisplayName } from "./peerPresentation";
import { isAtumGraftMode } from "./peers.logic";

/**
 * Settings pages Atum owns, or that have nothing to set inside the graft: appearance and language
 * follow Atum (§3.5), Atum's tab bar replaces T3's navigation tabs (§3.6.3), voice is compiled out
 * (§3.6.7), notifications and the T3 account belong to the standalone app, and usage is stripped.
 */
export const ATUM_EXCLUDED_SETTINGS_TARGETS: ReadonlySet<string> = new Set([
  "SettingsAppearance",
  "SettingsNavigation",
  "SettingsLanguage",
  "SettingsVoice",
  "SettingsNotifications",
  "SettingsAuth",
  "SettingsUsage",
  "account",
  "usage",
]);

interface LabelledCatalog<K> {
  readonly entries: ReadonlyMap<K, { readonly target: { readonly label: string } }>;
}

/**
 * `environmentId → Atum display name`, fed only from validated `atum.work.peers/1` snapshots by
 * the graft runtime (§3.3.2 "Display names"). Never written into T3's registry.
 */
export const atumPeerDisplayNamesAtom = Atom.make<ReadonlyMap<string, string>>(
  new Map<string, string>(),
).pipe(Atom.keepAlive, Atom.withLabel("atum:peer-display-names"));

/** Same prototype (Schema class), same fields, Atum label: presentation only. */
function relabel<T extends { readonly label: string }>(target: T, label: string): T {
  return Object.assign(Object.create(Object.getPrototypeOf(target) as object) as T, target, {
    label,
  });
}

/** Maps catalog labels to Atum display names; returns the same object when nothing changes. */
export function presentAtumCatalogLabels<K, C extends LabelledCatalog<K>>(
  catalog: C,
  names: ReadonlyMap<string, string>,
): C {
  let entries: Map<K, unknown> | null = null;
  for (const [environmentId, entry] of catalog.entries) {
    const name = macDisplayName(
      names.get(String(environmentId)) ?? entry.target.label,
      String(environmentId),
    );
    if (name === entry.target.label) continue;
    entries ??= new Map(catalog.entries);
    entries.set(environmentId, { ...entry, target: relabel(entry.target, name) });
  }
  return entries === null ? catalog : { ...catalog, entries };
}

export const atumSeams = {
  /**
   * `features/layout/workspace/useSystemWorkspaceTabBar.ts`: T3's floating workspace tab dock and
   * its system tab bar. Atum owns the one bottom bar (§3.6.3); without them T3 puts compose back
   * in its own header.
   */
  workspaceTabDock(fallback: boolean): boolean {
    return isAtumGraftMode() ? false : fallback;
  },

  /** `features/settings/SettingsRouteScreen.tsx`: drop the rows of excluded settings pages. */
  settingsSections<
    S extends {
      readonly rows: ReadonlyArray<{ readonly id: string; readonly target?: string | undefined }>;
    },
  >(sections: S[]): S[] {
    if (!isAtumGraftMode()) return sections;
    return sections
      .map((section) => ({
        ...section,
        rows: section.rows.filter(
          (row) =>
            !ATUM_EXCLUDED_SETTINGS_TARGETS.has(row.id) &&
            (row.target === undefined || !ATUM_EXCLUDED_SETTINGS_TARGETS.has(row.target)),
        ),
      }))
      .filter((section) => section.rows.length > 0);
  },

  /**
   * `state/presentation.ts`: the catalog every environment label, picker and header reads. In
   * graft mode each known Mac shows its Atum display name, never a server label or tunnel host.
   */
  presentedCatalogValueAtom<A extends Atom.Atom<LabelledCatalog<unknown>>>(source: A): A {
    if (!isAtumGraftMode()) return source;
    return Atom.make((get) =>
      presentAtumCatalogLabels(get(source), get(atumPeerDisplayNamesAtom)),
    ).pipe(Atom.withLabel("atum:presented-environment-catalog")) as unknown as A;
  },
};
