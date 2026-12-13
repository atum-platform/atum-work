// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous UUID generation for process epoch.
import * as NodeCrypto from "node:crypto";

import type { ServerSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import type { ManagedSettings } from "../../policy/managedSettings.ts";

export interface VisibilityFilter {
  readonly hideTaggedThreads: boolean;
  readonly hiddenThreadTags: ReadonlyArray<string>;
}

export type WatchHealth = {
  readonly incarnation: number;
  readonly primary: "unregistered" | "registered" | "lost";
  readonly target: "none" | "registering" | "registered" | "lost";
};

export type VisibilityDataInvalidReason =
  | "parse-failed"
  | "invalid-visibility-fields"
  | "read-failed"
  | "reload-failed";

export type VisibilityDataState =
  | { readonly state: "none" }
  | { readonly state: "pending"; readonly since: number }
  | {
      readonly state: "valid";
      readonly loadedUnder: number;
      readonly filter: VisibilityFilter;
      readonly source: "file" | "absent";
    }
  | {
      readonly state: "invalid";
      readonly loadedUnder: number;
      readonly reason: VisibilityDataInvalidReason;
    };

export type VisibilityUnavailableReason =
  | "not-started"
  | "watch-unregistered"
  | "watch-lost"
  | "target-retargeting"
  | "read-pending"
  | VisibilityDataInvalidReason;

export type VisibilityAuthority =
  | {
      readonly state: "verified";
      readonly epoch: string;
      readonly generation: number;
      readonly filter: VisibilityFilter;
      readonly source: "file" | "absent";
      readonly lockedPaths: ReadonlyArray<string>;
    }
  | {
      readonly state: "unavailable";
      readonly epoch: string;
      readonly generation: number;
      readonly reason: VisibilityUnavailableReason;
    };

export interface VisibilityLoadToken {
  readonly incarnation: number;
  readonly loadToken: number;
}

export type VisibilityLoadOutcome =
  | {
      readonly state: "valid";
      readonly filter: VisibilityFilter;
      readonly source: "file" | "absent";
    }
  | {
      readonly state: "invalid";
      readonly reason: VisibilityDataInvalidReason;
    };

export const VISIBILITY_SETTING_PATHS = new Set<string>(["hideTaggedThreads", "hiddenThreadTags"]);

export function visibilityLockedPaths(
  lockedSettings: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (lockedSettings === undefined || lockedSettings.length === 0) return [];
  return lockedSettings.filter((path) => VISIBILITY_SETTING_PATHS.has(path));
}

export function extractVisibilityFilter(
  settings: Pick<ServerSettings, "hideTaggedThreads" | "hiddenThreadTags">,
): VisibilityFilter {
  return {
    hideTaggedThreads: settings.hideTaggedThreads === true,
    hiddenThreadTags: settings.hiddenThreadTags
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0),
  };
}

export type ReadVisibilityFieldsResult =
  | {
      readonly ok: true;
      readonly hideTaggedThreads?: boolean;
      readonly hiddenThreadTags?: ReadonlyArray<string>;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid-visibility-fields";
    };

/**
 * Pure raw validation of visibility fields before lossy schema decoding (§6.1 edit 5).
 * Value must be a plain JSON object; `hideTaggedThreads` absent or boolean;
 * `hiddenThreadTags` absent or an array whose every entry is a string non-empty after trim.
 */
export function readVisibilityFields(parsed: unknown): ReadVisibilityFieldsResult {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid-visibility-fields" };
  }
  const record = parsed as Record<string, unknown>;

  let hideTaggedThreads: boolean | undefined;
  if (Object.hasOwn(record, "hideTaggedThreads") && record.hideTaggedThreads !== undefined) {
    if (typeof record.hideTaggedThreads !== "boolean") {
      return { ok: false, reason: "invalid-visibility-fields" };
    }
    hideTaggedThreads = record.hideTaggedThreads;
  }

  let hiddenThreadTags: ReadonlyArray<string> | undefined;
  if (Object.hasOwn(record, "hiddenThreadTags") && record.hiddenThreadTags !== undefined) {
    if (!Array.isArray(record.hiddenThreadTags)) {
      return { ok: false, reason: "invalid-visibility-fields" };
    }
    const validated: Array<string> = [];
    for (const entry of record.hiddenThreadTags) {
      if (typeof entry !== "string") {
        return { ok: false, reason: "invalid-visibility-fields" };
      }
      const trimmed = entry.trim();
      if (trimmed.length === 0) {
        return { ok: false, reason: "invalid-visibility-fields" };
      }
      validated.push(trimmed);
    }
    hiddenThreadTags = validated;
  }

  return {
    ok: true,
    ...(hideTaggedThreads === undefined ? {} : { hideTaggedThreads }),
    ...(hiddenThreadTags === undefined ? {} : { hiddenThreadTags }),
  };
}

/**
 * Compute effective visibility filter for a validated parsed settings object or positively absent
 * file using the native managed policy path: `managed.applyLocks(managed.withDefaults(parsed))`
 * or `managed.applyLocks(managed.defaults)` (§6.1 edit 6).
 */
export function evaluateEffectiveVisibilityFilter(
  parsed: unknown,
  managed: ManagedSettings,
  source: "file" | "absent",
): VisibilityLoadOutcome {
  if (source === "absent") {
    return {
      state: "valid",
      filter: extractVisibilityFilter(managed.applyLocks(managed.defaults)),
      source: "absent",
    };
  }
  const validated = readVisibilityFields(parsed);
  if (!validated.ok) {
    return { state: "invalid", reason: validated.reason };
  }
  const withDefaults = managed.withDefaults(parsed);
  const defaultedRecord =
    withDefaults !== null && typeof withDefaults === "object" && !Array.isArray(withDefaults)
      ? (withDefaults as Record<string, unknown>)
      : {};
  const hideTaggedThreads =
    typeof defaultedRecord.hideTaggedThreads === "boolean"
      ? defaultedRecord.hideTaggedThreads
      : managed.defaults.hideTaggedThreads;
  const hiddenThreadTags = Array.isArray(defaultedRecord.hiddenThreadTags)
    ? defaultedRecord.hiddenThreadTags
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    : managed.defaults.hiddenThreadTags;
  const effective = managed.applyLocks({
    ...managed.defaults,
    hideTaggedThreads,
    hiddenThreadTags,
  });
  return {
    state: "valid",
    filter: extractVisibilityFilter(effective),
    source: "file",
  };
}

export interface VisibilityTrackerState {
  readonly epoch: string;
  readonly started: boolean;
  readonly generation: number;
  readonly loadToken: number;
  readonly watch: WatchHealth;
  readonly data: VisibilityDataState;
  readonly lockedPaths: ReadonlyArray<string>;
}

/**
 * Pure authority derivation (§6.1). Verified only when started, primary is registered, target is
 * none/registered, and valid data loaded under the current watch incarnation; watch reasons win.
 */
export function deriveVisibilityAuthority(state: VisibilityTrackerState): VisibilityAuthority {
  if (!state.started) {
    return {
      state: "unavailable",
      epoch: state.epoch,
      generation: state.generation,
      reason: "not-started",
    };
  }
  if (state.watch.primary === "lost" || state.watch.target === "lost") {
    return {
      state: "unavailable",
      epoch: state.epoch,
      generation: state.generation,
      reason: "watch-lost",
    };
  }
  if (state.watch.target === "registering") {
    return {
      state: "unavailable",
      epoch: state.epoch,
      generation: state.generation,
      reason: "target-retargeting",
    };
  }
  if (state.watch.primary === "unregistered") {
    return {
      state: "unavailable",
      epoch: state.epoch,
      generation: state.generation,
      reason: "watch-unregistered",
    };
  }
  if (state.data.state === "pending" || state.data.state === "none") {
    return {
      state: "unavailable",
      epoch: state.epoch,
      generation: state.generation,
      reason: "read-pending",
    };
  }
  if (state.data.state === "invalid") {
    return {
      state: "unavailable",
      epoch: state.epoch,
      generation: state.generation,
      reason: state.data.reason,
    };
  }
  if (state.data.loadedUnder !== state.watch.incarnation) {
    return {
      state: "unavailable",
      epoch: state.epoch,
      generation: state.generation,
      reason: "read-pending",
    };
  }
  return {
    state: "verified",
    epoch: state.epoch,
    generation: state.generation,
    filter: state.data.filter,
    source: state.data.source,
    lockedPaths: state.lockedPaths,
  };
}

export interface VisibilityAuthorityTracker {
  readonly current: () => VisibilityAuthority;
  readonly snapshotState: () => VisibilityTrackerState;
  readonly changes: Stream.Stream<VisibilityAuthority>;
  readonly subscribeListener: (listener: (authority: VisibilityAuthority) => void) => () => void;
  readonly markStarted: () => VisibilityAuthority;
  readonly onPrimaryRegistered: () => VisibilityAuthority;
  readonly onPrimaryLost: () => VisibilityAuthority;
  readonly onTargetNone: () => VisibilityAuthority;
  readonly onTargetRetargeting: () => VisibilityAuthority;
  readonly onTargetRegistered: () => VisibilityAuthority;
  readonly onTargetLost: () => VisibilityAuthority;
  readonly observeChange: (nowMs: number) => VisibilityAuthority;
  readonly beginLoad: () => VisibilityLoadToken;
  readonly completeLoad: (
    token: VisibilityLoadToken,
    outcome: VisibilityLoadOutcome,
  ) => { readonly applied: boolean; readonly authority: VisibilityAuthority };
  readonly recordNativeSave: (filter: VisibilityFilter) => VisibilityAuthority;
}

export const makeVisibilityAuthorityTracker = Effect.fn(
  "phoneVisibility.makeVisibilityAuthorityTracker",
)(function* (
  options: {
    readonly lockedPaths?: ReadonlyArray<string>;
    readonly epoch?: string;
  } = {},
): Effect.fn.Return<VisibilityAuthorityTracker> {
  const pubSub = yield* PubSub.unbounded<VisibilityAuthority>();
  const listeners = new Set<(authority: VisibilityAuthority) => void>();
  let state: VisibilityTrackerState = {
    epoch: options.epoch ?? NodeCrypto.randomUUID(),
    started: false,
    generation: 0,
    loadToken: 0,
    watch: {
      incarnation: 0,
      primary: "unregistered",
      target: "none",
    },
    data: { state: "none" },
    lockedPaths: options.lockedPaths ?? [],
  };

  const publish = (nextState: VisibilityTrackerState): VisibilityAuthority => {
    state = nextState;
    const authority = deriveVisibilityAuthority(state);
    PubSub.publishUnsafe(pubSub, authority);
    for (const listener of listeners) {
      listener(authority);
    }
    return authority;
  };

  return {
    current: () => deriveVisibilityAuthority(state),
    snapshotState: () => state,
    get changes() {
      return Stream.fromPubSub(pubSub);
    },
    subscribeListener: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    markStarted: () => {
      if (state.started) return deriveVisibilityAuthority(state);
      return publish({
        ...state,
        started: true,
        generation: state.generation + 1,
      });
    },
    onPrimaryRegistered: () =>
      publish({
        ...state,
        generation: state.generation + 1,
        watch: {
          ...state.watch,
          incarnation: state.watch.incarnation + 1,
          primary: "registered",
        },
      }),
    onPrimaryLost: () => {
      if (state.watch.primary === "lost") return deriveVisibilityAuthority(state);
      return publish({
        ...state,
        generation: state.generation + 1,
        watch: {
          ...state.watch,
          primary: "lost",
        },
      });
    },
    onTargetNone: () => {
      if (state.watch.target === "none") return deriveVisibilityAuthority(state);
      return publish({
        ...state,
        generation: state.generation + 1,
        watch: {
          ...state.watch,
          incarnation: state.watch.incarnation + 1,
          target: "none",
        },
      });
    },
    onTargetRetargeting: () =>
      publish({
        ...state,
        generation: state.generation + 1,
        watch: {
          ...state.watch,
          incarnation: state.watch.incarnation + 1,
          target: "registering",
        },
      }),
    onTargetRegistered: () =>
      publish({
        ...state,
        generation: state.generation + 1,
        watch: {
          ...state.watch,
          incarnation: state.watch.incarnation + 1,
          target: "registered",
        },
      }),
    onTargetLost: () => {
      if (state.watch.target === "lost") return deriveVisibilityAuthority(state);
      return publish({
        ...state,
        generation: state.generation + 1,
        watch: {
          ...state.watch,
          target: "lost",
        },
      });
    },
    observeChange: (nowMs) =>
      publish({
        ...state,
        generation: state.generation + 1,
        loadToken: state.loadToken + 1,
        data: { state: "pending", since: nowMs },
      }),
    beginLoad: () => {
      const nextToken = state.loadToken + 1;
      state = { ...state, loadToken: nextToken };
      return {
        incarnation: state.watch.incarnation,
        loadToken: nextToken,
      };
    },
    completeLoad: (token, outcome) => {
      if (token.incarnation !== state.watch.incarnation || token.loadToken !== state.loadToken) {
        return { applied: false, authority: deriveVisibilityAuthority(state) };
      }
      const nextData: VisibilityDataState =
        outcome.state === "valid"
          ? {
              state: "valid",
              loadedUnder: token.incarnation,
              filter: outcome.filter,
              source: outcome.source,
            }
          : {
              state: "invalid",
              loadedUnder: token.incarnation,
              reason: outcome.reason,
            };
      return {
        applied: true,
        authority: publish({
          ...state,
          generation: state.generation + 1,
          data: nextData,
        }),
      };
    },
    recordNativeSave: (filter) =>
      publish({
        ...state,
        generation: state.generation + 1,
        loadToken: state.loadToken + 1,
        // Never touches watch health: a lost watch stays watch-lost (§6.1 edit 7).
        data: {
          state: "valid",
          loadedUnder: state.watch.incarnation,
          filter,
          source: "file",
        },
      }),
  };
});

const FALLBACK_EPOCH = NodeCrypto.randomUUID();

/**
 * Safely read an optional field from an Effect service that may be backed by a `Layer.mock` Proxy.
 * `Layer.mock` intercepts `get` and `has`, but `Object.hasOwn` inspects the underlying target.
 */
export function readOptionalServiceField<T extends object, K extends keyof T>(
  service: T,
  key: K,
): T[K] | undefined {
  if (!Object.hasOwn(service, key)) return undefined;
  return service[key];
}

/** Fail-closed helper when reading authority from a service or partial mock. */
export function readVisibilityAuthority(service: {
  readonly visibilityAuthority?: Effect.Effect<VisibilityAuthority>;
}): Effect.Effect<VisibilityAuthority> {
  return (
    readOptionalServiceField(service, "visibilityAuthority") ??
    Effect.succeed<VisibilityAuthority>({
      state: "unavailable",
      epoch: FALLBACK_EPOCH,
      generation: 0,
      reason: "not-started",
    })
  );
}
