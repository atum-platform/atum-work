export interface VisibilityPollingSchedulerTarget {
  readonly isHidden: () => boolean;
  readonly addVisibilityListener: (listener: () => void) => () => void;
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
}

/**
 * Runs a periodic hold poll while the tab/window is visible, pauses immediately when hidden,
 * polls once immediately and resumes when visibility returns, and cleans up on dispose.
 */
export function startVisibilityGatedHoldPoll(
  hooks: {
    readonly poll: () => void;
    readonly intervalMs: number;
  },
  target: VisibilityPollingSchedulerTarget,
): () => void {
  let timer: unknown = null;
  const stop = () => {
    if (timer !== null) {
      target.clearInterval(timer);
      timer = null;
    }
  };
  const start = () => {
    if (timer !== null) return;
    timer = target.setInterval(hooks.poll, hooks.intervalMs);
  };
  const onVisibilityChange = () => {
    if (target.isHidden()) {
      stop();
    } else {
      hooks.poll();
      start();
    }
  };
  if (!target.isHidden()) {
    start();
  }
  const removeVisibility = target.addVisibilityListener(onVisibilityChange);
  return () => {
    stop();
    removeVisibility();
  };
}
