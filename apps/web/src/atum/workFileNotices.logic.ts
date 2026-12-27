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
    readonly poll: () => Promise<unknown> | void;
    readonly intervalMs: number;
  },
  target: VisibilityPollingSchedulerTarget,
): () => void {
  let timer: unknown = null;
  let disposed = false;
  let polling = false;
  const poll = () => {
    if (disposed || polling || target.isHidden()) return;
    const request = hooks.poll();
    if (request === undefined) return;
    polling = true;
    const finished = () => {
      polling = false;
    };
    void request.then(finished, finished);
  };
  const stop = () => {
    if (timer !== null) {
      target.clearInterval(timer);
      timer = null;
    }
  };
  const start = () => {
    if (timer !== null) return;
    timer = target.setInterval(poll, hooks.intervalMs);
  };
  const onVisibilityChange = () => {
    if (disposed) return;
    if (target.isHidden()) {
      stop();
    } else {
      poll();
      start();
    }
  };
  if (!target.isHidden()) {
    start();
  }
  const removeVisibility = target.addVisibilityListener(onVisibilityChange);
  return () => {
    disposed = true;
    stop();
    removeVisibility();
  };
}
