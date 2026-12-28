import { isAtumGraftMode } from "../atum/peers.logic";

// The graft's runtime is retired on account change even in production. Reuse the exact same
// disposers as Fast Refresh, newest first (app services and startup subscriptions before storage).
const graftDisposers: Array<() => void | Promise<void>> = [];

export async function disposeGraftFoundation(): Promise<void> {
  const results = await Promise.allSettled(
    graftDisposers
      .splice(0)
      .reverse()
      .map(async (stop) => stop()),
  );
  if (results.some((result) => result.status === "rejected"))
    throw new Error("Incomplete graft teardown");
}

export interface FoundationHotModule {
  readonly accept: (callback?: () => void) => void;
  readonly dispose: (callback: () => void) => void;
}

export function disposeOnFoundationReplace(
  hotModule: FoundationHotModule | undefined,
  dispose: () => void | Promise<void>,
): void {
  if (isAtumGraftMode()) {
    graftDisposers.push(dispose);
    return;
  }
  if (hotModule === undefined || typeof __DEV__ === "undefined" || !__DEV__) return;

  hotModule.dispose(() => {
    try {
      void Promise.resolve(dispose()).catch((error: unknown) => {
        console.error("[fast-refresh] could not dispose replaced mobile foundation", error);
      });
    } catch (error) {
      console.error("[fast-refresh] could not dispose replaced mobile foundation", error);
    }
  });
}
