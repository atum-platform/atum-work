import { RunId, type TimestampFormat } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { usageLimitRecoveryBannerItem } from "../components/chat/UsageLimitRecoveryBanner";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
} from "../components/threadSidebarWidth";

const stoppedAt = new Date(2026, 9, 20, 12, 0);

function bannerItem(
  resetAt: Date,
  timestampFormat: TimestampFormat = "24-hour",
  errorCode: string | null = null,
) {
  return usageLimitRecoveryBannerItem({
    runId: RunId.make("run-1"),
    errorCode,
    resetAt: resetAt.toISOString(),
    stoppedAt: stoppedAt.toISOString(),
    settled: false,
    requestPending: false,
    snoozedUntil: null,
    recovery: null,
    timestampFormat,
    onChange: async () => {},
  });
}

describe("OpenRouter daily reset banner", () => {
  it("shows the OpenRouter daily reset in the viewer's local time", () => {
    const resetAt = new Date("2026-10-21T00:00:00Z");
    const localTime = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(resetAt);
    expect(bannerItem(resetAt, "12-hour", "openrouter_free_daily_limit").title).toBe(
      `You've used today's free OpenRouter requests. They reset at ${localTime}.`,
    );
  });
});

describe("Atum thread sidebar width", () => {
  it("defaults the standalone build to 256 and the Atum build to 268", () => {
    expect(resolveInitialThreadSidebarWidth(null, false)).toBe(256);
    expect(resolveInitialThreadSidebarWidth(null, true)).toBe(268);
    const width = resolveInitialThreadSidebarWidth(null, true);
    expect(clampThreadSidebarWidth(width, 208, resolveThreadSidebarMaximumWidth(1638))).toBe(268);
  });

  it("keeps a width the person dragged in either build", () => {
    expect(resolveInitialThreadSidebarWidth(300, true)).toBe(300);
    expect(resolveInitialThreadSidebarWidth(240, true)).toBe(240);
    expect(resolveInitialThreadSidebarWidth(300, false)).toBe(300);
    expect(resolveInitialThreadSidebarWidth(100, true)).toBe(208);
  });
});
