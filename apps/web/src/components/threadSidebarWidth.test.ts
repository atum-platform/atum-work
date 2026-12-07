import { describe, expect, it } from "vite-plus/test";

import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
} from "./threadSidebarWidth";

function renderedWidth(sidebarWidth: number, viewportWidth: number): number {
  const minimumWidth = resolveThreadSidebarMinimumWidth(0);
  return clampThreadSidebarWidth(
    sidebarWidth,
    minimumWidth,
    resolveThreadSidebarMaximumWidth(viewportWidth, minimumWidth),
  );
}

describe("thread sidebar width", () => {
  it("restores the stored width when the viewport widens after a narrow startup", () => {
    const sidebarWidth = resolveInitialThreadSidebarWidth(350);
    expect(renderedWidth(sidebarWidth, 840)).toBe(208);
    expect(renderedWidth(sidebarWidth, 1638)).toBe(350);
  });

  it("restores the default width when the viewport widens after a narrow startup", () => {
    const sidebarWidth = resolveInitialThreadSidebarWidth(null);
    expect(renderedWidth(sidebarWidth, 840)).toBe(208);
    expect(renderedWidth(sidebarWidth, 1638)).toBe(sidebarWidth);
  });

  it("defaults the standalone build to 256 and the Atum build to 268 (Chats' 260px card)", () => {
    expect(resolveInitialThreadSidebarWidth(null, false)).toBe(256);
    expect(resolveInitialThreadSidebarWidth(null, true)).toBe(268);
    expect(renderedWidth(resolveInitialThreadSidebarWidth(null, true), 1638)).toBe(268);
  });

  it("keeps a width the person dragged in either build", () => {
    expect(resolveInitialThreadSidebarWidth(300, true)).toBe(300);
    expect(resolveInitialThreadSidebarWidth(240, true)).toBe(240);
    expect(resolveInitialThreadSidebarWidth(300, false)).toBe(300);
    expect(resolveInitialThreadSidebarWidth(100, true)).toBe(208);
  });
});
