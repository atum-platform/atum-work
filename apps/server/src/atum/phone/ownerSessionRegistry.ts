import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { SAFE_ID_RE } from "./protocol.ts";

export interface RegisteredOwnerSession {
  readonly sessionId: string;
  readonly childId: string | null;
}

export interface PhoneOwnerSessionRegistryShape {
  readonly register: (input: {
    readonly sessionId: string;
    readonly childId?: string | undefined;
  }) => Effect.Effect<boolean>;
  readonly clear: (filter?: {
    readonly sessionId?: string | undefined;
    readonly childId?: string | undefined;
  }) => Effect.Effect<boolean>;
  readonly isRegistered: (sessionId: string) => Effect.Effect<boolean>;
  readonly current: Effect.Effect<RegisteredOwnerSession | null>;
  readonly onSessionRevoked: (sessionId: string) => Effect.Effect<void>;
  readonly onOtherSessionsRevoked: (keptSessionId: string) => Effect.Effect<void>;
}

export class PhoneOwnerSessionRegistry extends Context.Service<
  PhoneOwnerSessionRegistry,
  PhoneOwnerSessionRegistryShape
>()("t3/atum/phone/ownerSessionRegistry/PhoneOwnerSessionRegistry") {}

type RevocationHook = {
  readonly onRevoked: (sessionId: string) => void;
  readonly onRevokedExcept: (keptSessionId: string) => void;
};

const activeRevocationHooks = new Set<RevocationHook>();

/** Notify all active owner-session registries when EnvironmentAuth revokes a session (§6.7 A-7). */
export function notifyOwnerSessionRevoked(sessionId: string): void {
  for (const hook of activeRevocationHooks) {
    hook.onRevoked(sessionId);
  }
}

/** Notify all active owner-session registries when EnvironmentAuth revokes all other sessions (§6.7 A-7). */
export function notifyOtherOwnerSessionsRevoked(keptSessionId: string): void {
  for (const hook of activeRevocationHooks) {
    hook.onRevokedExcept(keptSessionId);
  }
}

function createRegistryState(): {
  readonly service: PhoneOwnerSessionRegistryShape;
  readonly hook: RevocationHook;
} {
  let registered: RegisteredOwnerSession | null = null;

  const isValidId = (value: string | undefined): value is string =>
    typeof value === "string" && SAFE_ID_RE.test(value);

  const registerSync = (input: {
    readonly sessionId: string;
    readonly childId?: string | undefined;
  }): boolean => {
    if (!isValidId(input.sessionId)) return false;
    if (input.childId !== undefined && !isValidId(input.childId)) return false;
    registered = {
      sessionId: input.sessionId,
      childId: input.childId ?? null,
    };
    return true;
  };

  const clearSync = (filter?: {
    readonly sessionId?: string | undefined;
    readonly childId?: string | undefined;
  }): boolean => {
    if (registered === null) return false;
    if (filter?.sessionId !== undefined && registered.sessionId !== filter.sessionId) {
      return false;
    }
    if (
      filter?.childId !== undefined &&
      registered.childId !== null &&
      registered.childId !== filter.childId
    ) {
      return false;
    }
    registered = null;
    return true;
  };

  const onRevokedSync = (sessionId: string): void => {
    if (registered !== null && registered.sessionId === sessionId) {
      registered = null;
    }
  };

  const onRevokedExceptSync = (keptSessionId: string): void => {
    if (registered !== null && registered.sessionId !== keptSessionId) {
      registered = null;
    }
  };

  const hook: RevocationHook = {
    onRevoked: onRevokedSync,
    onRevokedExcept: onRevokedExceptSync,
  };
  activeRevocationHooks.add(hook);

  const service = PhoneOwnerSessionRegistry.of({
    register: Effect.fn("PhoneOwnerSessionRegistry.register")((input) =>
      Effect.sync(() => registerSync(input)),
    ),
    clear: Effect.fn("PhoneOwnerSessionRegistry.clear")((filter) =>
      Effect.sync(() => clearSync(filter)),
    ),
    isRegistered: Effect.fn("PhoneOwnerSessionRegistry.isRegistered")((sessionId) =>
      Effect.sync(() => registered !== null && registered.sessionId === sessionId),
    ),
    current: Effect.sync(() => registered),
    onSessionRevoked: Effect.fn("PhoneOwnerSessionRegistry.onSessionRevoked")((sessionId) =>
      Effect.sync(() => onRevokedSync(sessionId)),
    ),
    onOtherSessionsRevoked: Effect.fn("PhoneOwnerSessionRegistry.onOtherSessionsRevoked")(
      (keptSessionId) => Effect.sync(() => onRevokedExceptSync(keptSessionId)),
    ),
  });

  return { service, hook };
}

export function makePhoneOwnerSessionRegistry(): PhoneOwnerSessionRegistryShape {
  return createRegistryState().service;
}

export const layer = Layer.effect(
  PhoneOwnerSessionRegistry,
  Effect.acquireRelease(
    Effect.sync(() => createRegistryState()),
    ({ hook }) =>
      Effect.sync(() => {
        activeRevocationHooks.delete(hook);
      }),
  ).pipe(Effect.map(({ service }) => service)),
);
