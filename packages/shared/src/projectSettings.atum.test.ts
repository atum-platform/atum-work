import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { clearProjectSettingsOverrides, resolveProjectSettings } from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";
import {
  applyAtumWorkSettingsPatch,
  DEFAULT_ATUM_WORK_SETTINGS,
  resolveAtumWorkProjectSettings,
} from "./workSettings.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");

it("keeps project speech vocabulary on its originating project and clears it to inherit", () => {
  const words = [{ term: "Effect", aliases: ["a fact"] }];
  const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    projectSettingsOverrides: { [projectId]: { speechProjectCustomWords: words } },
  });
  expect(resolveProjectSettings(settings, projectId).settings.speechProjectCustomWords).toEqual(
    words,
  );
  expect(
    resolveProjectSettings(settings, otherProjectId).settings.speechProjectCustomWords,
  ).toEqual([]);
  const cleared = clearProjectSettingsOverrides(settings, projectId, ["speechProjectCustomWords"]);
  const restored = applyServerSettingsPatch(settings, {
    projectSettingsOverrides: { [projectId]: cleared },
  });
  expect(resolveProjectSettings(restored, projectId).settings.speechProjectCustomWords).toEqual([]);
});

it("inherits surface mode and preserves each project's override", () => {
  const settings = {
    ...DEFAULT_ATUM_WORK_SETTINGS,
    projectSettingsOverrides: { [projectId]: { atumSurfaceMode: "code" as const } },
  };
  expect(resolveAtumWorkProjectSettings(settings, projectId).atumSurfaceMode).toBe("code");
  expect(resolveAtumWorkProjectSettings(settings, otherProjectId).atumSurfaceMode).toBe("work");
  const changed = applyAtumWorkSettingsPatch(settings, {
    projectSettingsOverrides: { [otherProjectId]: { atumSurfaceMode: "code" } },
  });
  expect(resolveAtumWorkProjectSettings(changed, projectId).atumSurfaceMode).toBe("code");
  expect(resolveAtumWorkProjectSettings(changed, otherProjectId).atumSurfaceMode).toBe("code");
});
