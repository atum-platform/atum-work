import { RunId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
} from "../components/threadSidebarWidth";
import { openRouterDailyLimitBannerItem } from "./openRouterLimitBanner";

describe("OpenRouter daily reset banner", () => {
  it("shows the OpenRouter daily reset in the viewer's local time", () => {
    const resetAt = new Date("2026-10-21T00:00:00Z");
    const localTime = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(resetAt);
    expect(
      openRouterDailyLimitBannerItem({
        runId: RunId.make("run-1"),
        errorCode: "openrouter_free_daily_limit",
        resetAt: resetAt.toISOString(),
      })?.title,
    ).toBe(`You've used today's free OpenRouter requests. They reset at ${localTime}.`);
  });
});

describe("Atum thread sidebar width", () => {
  it("defaults the standalone build to 256 and the Atum build to 268", () => {
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "0");
    try {
      expect(resolveInitialThreadSidebarWidth(null)).toBe(256);
    } finally {
      vi.unstubAllEnvs();
    }
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
    try {
      expect(resolveInitialThreadSidebarWidth(null)).toBe(268);
      const width = resolveInitialThreadSidebarWidth(null);
      expect(clampThreadSidebarWidth(width, 208, resolveThreadSidebarMaximumWidth(1638))).toBe(268);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a width the person dragged in either build", () => {
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
    try {
      expect(resolveInitialThreadSidebarWidth(300)).toBe(300);
      expect(resolveInitialThreadSidebarWidth(240)).toBe(240);
      expect(resolveInitialThreadSidebarWidth(100)).toBe(208);
    } finally {
      vi.unstubAllEnvs();
    }
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "0");
    try {
      expect(resolveInitialThreadSidebarWidth(300)).toBe(300);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
