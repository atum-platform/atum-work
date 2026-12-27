import { describe, expect, it, vi } from "vite-plus/test";

import { startVisibilityGatedHoldPoll } from "./workFileNotices.logic";

describe("startVisibilityGatedHoldPoll", () => {
  it("pauses hold polling while hidden and immediately polls + resumes on visibility return", () => {
    vi.useFakeTimers();
    try {
      let hidden = false;
      const listeners = new Set<() => void>();
      const poll = vi.fn();

      const stop = startVisibilityGatedHoldPoll(
        { poll, intervalMs: 10_000 },
        {
          isHidden: () => hidden,
          addVisibilityListener: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          setInterval: (cb, ms) => globalThis.setInterval(cb, ms),
          clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
        },
      );

      // Visible: polls every 10s
      vi.advanceTimersByTime(10_000);
      expect(poll).toHaveBeenCalledTimes(1);

      // Hidden: clears interval immediately; no polls while hidden
      hidden = true;
      for (const listener of listeners) listener();
      vi.advanceTimersByTime(60_000);
      expect(poll).toHaveBeenCalledTimes(1);

      // Visible again: polls immediately once, then resumes 10s interval
      hidden = false;
      for (const listener of listeners) listener();
      expect(poll).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(10_000);
      expect(poll).toHaveBeenCalledTimes(3);

      // Disposed: stops polling and removes listener
      stop();
      expect(listeners.size).toBe(0);
      vi.advanceTimersByTime(30_000);
      expect(poll).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces visibility changes and ticks while a poll is outstanding", async () => {
    const request = Promise.withResolvers<void>();
    const poll = vi.fn(() => request.promise);
    let hidden = false;
    let change = () => {};
    let tick = () => {};
    const stop = startVisibilityGatedHoldPoll(
      { poll, intervalMs: 10_000 },
      {
        isHidden: () => hidden,
        addVisibilityListener: (listener) => {
          change = listener;
          return () => {};
        },
        setInterval: (callback) => {
          tick = callback;
          return 1;
        },
        clearInterval: () => {},
      },
    );
    tick();
    hidden = true;
    change();
    hidden = false;
    change();
    tick();
    expect(poll).toHaveBeenCalledTimes(1);
    request.resolve();
    await request.promise;
    tick();
    expect(poll).toHaveBeenCalledTimes(2);
    stop();
    change();
    tick();
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it("does not arm an interval when mounted while already hidden", () => {
    vi.useFakeTimers();
    try {
      let hidden = true;
      const listeners = new Set<() => void>();
      const poll = vi.fn();

      const stop = startVisibilityGatedHoldPoll(
        { poll, intervalMs: 10_000 },
        {
          isHidden: () => hidden,
          addVisibilityListener: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          setInterval: (cb, ms) => globalThis.setInterval(cb, ms),
          clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
        },
      );

      vi.advanceTimersByTime(60_000);
      expect(poll).toHaveBeenCalledTimes(0);

      hidden = false;
      for (const listener of listeners) listener();
      expect(poll).toHaveBeenCalledTimes(1);

      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
