// Tier-3 seams: identity outside graft mode, Atum behaviour inside it, and the exact upstream call
// sites (docs/atum/mobile-graft.md "Upstream seams"). A new or moved call site fails here.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { setAtumGraftMode } from "./peers.logic";
import {
  ATUM_EXCLUDED_SETTINGS_TARGETS,
  atumPeerDisplayNamesAtom,
  atumSeams,
  presentAtumCatalogLabels,
} from "./seams";

const srcRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

afterEach(() => setAtumGraftMode(false));

class Target {
  constructor(
    readonly label: string,
    readonly httpBaseUrl: string,
  ) {}
  describe() {
    return `${this.label}@${this.httpBaseUrl}`;
  }
}

function catalog() {
  return {
    revision: 1,
    entries: new Map([
      [
        "env_a",
        { enabled: true, target: new Target("nm-macbook.local", "https://a.atumplatform.com") },
      ],
      ["env_b", { enabled: true, target: new Target("Home Mac", "https://b.atumplatform.com") }],
    ]),
  };
}

describe("tier-3 seams", () => {
  it("are identity outside graft mode", () => {
    setAtumGraftMode(false);
    expect(atumSeams.workspaceTabDock(true)).toBe(true);
    const sections = [{ rows: [{ id: "SettingsAppearance" }] }];
    expect(atumSeams.settingsSections(sections)).toBe(sections);
    const source = Atom.make(catalog());
    expect(atumSeams.presentedCatalogValueAtom(source)).toBe(source);
  });

  it("hide T3's tab dock and system tab bar in graft mode", () => {
    setAtumGraftMode(true);
    expect(atumSeams.workspaceTabDock(true)).toBe(false);
    expect(atumSeams.workspaceTabDock(false)).toBe(false);
  });

  it("drop excluded settings rows by id or target, and empty sections", () => {
    setAtumGraftMode(true);
    const sections = atumSeams.settingsSections([
      {
        title: "A",
        rows: [{ id: "SettingsAppearance" }, { id: "x", target: "SettingsNavigation" }],
      },
      {
        title: "B",
        rows: [{ id: "SettingsArchive" }, { id: "account" }, { id: "y", target: "SettingsAbout" }],
      },
    ]);
    expect(sections).toEqual([
      { title: "B", rows: [{ id: "SettingsArchive" }, { id: "y", target: "SettingsAbout" }] },
    ]);
    for (const page of [
      "SettingsAppearance",
      "SettingsNavigation",
      "SettingsVoice",
      "SettingsAuth",
    ])
      expect(ATUM_EXCLUDED_SETTINGS_TARGETS.has(page)).toBe(true);
  });

  it("relabel catalog entries with Atum display names, keeping the class and every other field", () => {
    const source = catalog();
    expect(presentAtumCatalogLabels(source, new Map())).toBe(source);
    expect(presentAtumCatalogLabels(source, new Map([["env_b", "Home Mac"]]))).toBe(source);
    const presented = presentAtumCatalogLabels(source, new Map([["env_a", "Studio Mac"]]));
    const target = presented.entries.get("env_a")!.target;
    expect(target).toBeInstanceOf(Target);
    expect(target.describe()).toBe("Studio Mac@https://a.atumplatform.com");
    expect(presented.entries.get("env_b")).toBe(source.entries.get("env_b"));
    expect(source.entries.get("env_a")!.target.label).toBe("nm-macbook.local");
  });

  it("never flashes an identifier or tunnel before discovery", () => {
    const raw = catalog();
    raw.entries.set("env_a", {
      enabled: true,
      target: new Target("mac.atumplatform.com", "https://a.atumplatform.com"),
    });
    expect(presentAtumCatalogLabels(raw, new Map()).entries.get("env_a")?.target.label).toBe(
      "Your Macs",
    );
  });

  it("derive the presented catalog atom from the display-name atom in graft mode", () => {
    setAtumGraftMode(true);
    const registry = AtomRegistry.make();
    const source = Atom.make(catalog());
    const presented = atumSeams.presentedCatalogValueAtom(source);
    expect(registry.get(presented).entries.get("env_a")!.target.label).toBe("nm-macbook.local");
    registry.set(atumPeerDisplayNamesAtom, new Map([["env_a", "Studio Mac"]]));
    expect(registry.get(presented).entries.get("env_a")!.target.label).toBe("Studio Mac");
  });

  it("are called from exactly the documented upstream lines", () => {
    const sites: Record<string, { pattern: RegExp; count: number }> = {
      "features/layout/workspace/useSystemWorkspaceTabBar.ts": {
        pattern: /atumSeams\.workspaceTabDock\(/g,
        count: 2,
      },
      "features/settings/SettingsRouteScreen.tsx": {
        pattern: /atumSeams\.settingsSections\(/g,
        count: 1,
      },
      "state/presentation.ts": {
        pattern:
          /atumSeams\.presentedCatalogValueAtom\(\s*environmentCatalog\.catalogValueAtom,?\s*\)/g,
        count: 1,
      },
    };
    for (const [file, { pattern, count }] of Object.entries(sites)) {
      const source = NodeFS.readFileSync(NodePath.join(srcRoot, file), "utf8");
      expect(source.match(pattern)?.length ?? 0, file).toBe(count);
    }
  });
});
