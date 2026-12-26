// oxlint-disable t3code/no-mock-soup-in-tests -- Existing browser test stubs search items to assert hosted label rendering.
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";
import { isFocusedProviderSetup } from "../../atum/hostSettings";
import { SidebarProvider } from "../ui/sidebar";
import { SettingsBreadcrumb } from "./SettingsBreadcrumb";
import { SettingsSidebarNav } from "./SettingsSidebarNav";
import { appearanceModeCopy } from "../../atum/appearanceModeCopy";
import { settingsNavGroups } from "./settingsSearch";

vi.mock("./useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
  useHasSecretProvidersEnvironment: () => false,
  useHasMcpGatewayEnvironment: () => false,
}));

/** The Atum build flag and host bridge for one test, undone when it ends. */
function atumHost(build: "0" | "1", bridge?: unknown): Disposable {
  vi.stubEnv("VITE_ATUM_WORK_BUILD", build);
  const stubbed = bridge === undefined ? null : stubGlobal("atumWork", bridge);
  return {
    [Symbol.dispose]() {
      stubbed?.[Symbol.dispose]();
      vi.unstubAllEnvs();
    },
  };
}

function host(build: "0" | "1", hostsSettingsFrame: boolean) {
  return atumHost(build, { hostsSettingsFrame });
}

function renderChrome(pathname: string) {
  return render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname={pathname} />
      <SettingsBreadcrumb pathname={pathname} />
    </SidebarProvider>,
    { router: pathname },
  );
}

describe("Work preferences, under Atum's frame", () => {
  it("names the pages Work preferences and keeps the searchable page list", async () => {
    using _host = host("1", true);
    await page.viewport(1280, 800);
    await using _screen = await renderChrome("/settings/providers");
    await expect
      .element(page.getByRole("combobox", { name: "Search Work preferences" }))
      .toBeVisible();
    const crumb = page.getByRole("navigation", { name: "Work preferences breadcrumb" });
    await expect.element(crumb).toBeInTheDocument();
    expect(crumb.element().textContent).toMatch(/Work preferences.*Providers/);
    await expect
      .element(page.getByRole("button", { name: "Providers" }).first())
      .toBeInTheDocument();
  });

  it.each([
    ["a standalone T3 build", "0", true],
    ["an older Atum host without the frame", "1", false],
  ] as const)("stays Settings in %s", async (_name, build, frame) => {
    using _host = host(build, frame);
    await page.viewport(1280, 800);
    await using _screen = await renderChrome("/settings/general");
    await expect.element(page.getByRole("combobox", { name: "Search settings" })).toBeVisible();
    const crumb = page.getByRole("navigation", { name: "Settings breadcrumb" });
    await expect.element(crumb).toBeInTheDocument();
    expect(crumb.element().textContent).toMatch(/Settings.*General/);
    expect(page.getByText("Work preferences").elements()).toHaveLength(0);
  });

  it("calls Work's connection pages Machines & access in the Atum build only", async () => {
    using _host = host("1", true);
    await page.viewport(1280, 800);
    {
      await using _screen = await renderChrome("/settings/general");
      await expect
        .element(page.getByRole("heading", { name: "Machines & access", level: 3 }))
        .toBeInTheDocument();
      expect(page.getByRole("heading", { name: "Connections" }).elements()).toHaveLength(0);
      // Every control under it stays.
      for (const name of ["Environments", "Sharing & access"]) {
        await expect.element(page.getByRole("button", { name })).toBeInTheDocument();
      }
    }
    {
      using _standalone = atumHost("0");
      expect(settingsNavGroups(true, false).map((group) => group.heading)).toContain("Connections");
    }
    expect(settingsNavGroups(true, false).map((group) => group.heading)).toContain(
      "Machines & access",
    );
    const workPaths = settingsNavGroups(true, false).flatMap((group) => group.paths);
    {
      using _standalone = atumHost("0");
      expect(workPaths).toEqual(settingsNavGroups(true, false).flatMap((group) => group.paths));
    }
  });
});

describe("Follow Atum", () => {
  const gt = ((strings: TemplateStringsArray) => strings[0] ?? "") as Parameters<
    typeof appearanceModeCopy
  >[1];
  it("labels Work's inherited light/dark Follow Atum in the Atum build, and leaves Light and Dark", () => {
    expect(appearanceModeCopy("system", gt, true)).toEqual({
      label: "Follow Atum",
      ariaLabel: "Follow Atum's appearance",
    });
    expect(appearanceModeCopy("light", gt, true).label).toBe("Light");
    expect(appearanceModeCopy("dark", gt, true).label).toBe("Dark");
  });

  it("keeps System in a standalone T3 build", () => {
    expect(appearanceModeCopy("system", gt, false)).toEqual({
      label: "System",
      ariaLabel: "Follow the system appearance",
    });
  });
});

describe("focused provider setup", () => {
  it("is inferred from the hosted Providers route with an explicit instance, no extra parameter", () => {
    expect(isFocusedProviderSetup(true, "/settings/providers", { instanceId: "codex" })).toBe(true);
    expect(isFocusedProviderSetup(true, "/settings/providers", {})).toBe(false);
    expect(isFocusedProviderSetup(false, "/settings/providers", { instanceId: "codex" })).toBe(
      false,
    );
    expect(isFocusedProviderSetup(true, "/settings/general", { instanceId: "codex" })).toBe(false);
  });
});
