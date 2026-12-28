/**
 * Feeds T3's own connection failures into the peer engine's recovery policy (plan §3.3.5,
 * §3.3.6). T3's supervisor already names every failure (`ConnectionBlockedError.reason`,
 * `failureCause`, `hop`, `httpStatus`); this only translates its state into the engine's signal
 * and makes sure each failed attempt is reported once. Pure, so it is tested without a runtime.
 */
import type { AtumConnectionFailureSignal } from "./peers.logic";

interface FailureLike {
  readonly _tag: string;
  readonly reason?: string;
  readonly failureCause?: string;
  readonly httpStatus?: number;
  readonly hop?: string;
}

export interface SupervisorStateLike {
  readonly phase: string;
  readonly generation: number;
  readonly attempt: number;
  readonly lastFailure: FailureLike | null;
}

const BLOCKED_REASONS = new Set(["authentication", "configuration", "permission", "unsupported"]);
const HOPS = new Set(["device", "relay", "tunnel", "server"]);

/** The engine's signal for a failed attempt, or null when there is nothing to recover from. */
export function connectionFailureSignalOf(
  state: SupervisorStateLike,
): AtumConnectionFailureSignal | null {
  const failure = state.lastFailure;
  if (failure === null) return null;
  // Offline phones and live connections need no recovery; T3 reconnects on its own.
  if (state.phase !== "blocked" && state.phase !== "backoff") return null;
  const hop = HOPS.has(failure.hop ?? "")
    ? (failure.hop as AtumConnectionFailureSignal["hop"])
    : undefined;
  const common = {
    ...(failure.failureCause !== undefined ? { failureCause: failure.failureCause } : {}),
    ...(typeof failure.httpStatus === "number" ? { httpStatus: failure.httpStatus } : {}),
    ...(hop !== undefined ? { hop } : {}),
  };
  if (failure._tag === "ConnectionBlockedError" && BLOCKED_REASONS.has(failure.reason ?? "")) {
    return {
      errorTag: "ConnectionBlockedError",
      blockedReason: failure.reason as AtumConnectionFailureSignal["blockedReason"],
      ...common,
    };
  }
  if (failure._tag === "ConnectionTransientError") {
    // T3 is waiting for the host to approve this device; that is not a failure to recover.
    if (failure.reason === "approval-pending" || failure.reason === "session-pending") return null;
    return {
      errorTag: "ConnectionTransientError",
      ...(failure.reason !== undefined ? { transientReason: failure.reason } : {}),
      ...common,
    };
  }
  return null;
}

/**
 * Remembers the last reported attempt per environment, so a re-render or a repeated state
 * emission never reports (or exchanges for) the same failure twice.
 */
export function createConnectionFailureDeduper() {
  const reported = new Map<string, string>();
  return {
    shouldReport(environmentId: string, state: SupervisorStateLike): boolean {
      const key = `${state.generation}:${state.attempt}:${state.phase}`;
      if (reported.get(environmentId) === key) return false;
      reported.set(environmentId, key);
      return true;
    },
    forget(environmentId: string): void {
      reported.delete(environmentId);
    },
    clear(): void {
      reported.clear();
    },
  };
}
