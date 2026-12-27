import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import {
  createManagedRelaySession as createUpstreamManagedRelaySession,
  ManagedRelaySessionError,
  managedRelaySessionAtom,
  setManagedRelaySession as setUpstreamManagedRelaySession,
  type ManagedRelaySession,
  type ManagedRelaySessionInput as UpstreamManagedRelaySessionInput,
} from "./managedRelayState.ts";

export * from "./managedRelayState.ts";
export interface AtumManagedRelaySessionInput extends UpstreamManagedRelaySessionInput {
  readonly cacheToken?: boolean;
}

const uncachedSessionReaders = new WeakMap<
  ManagedRelaySession,
  { update: (readClerkToken: UpstreamManagedRelaySessionInput["readClerkToken"]) => void }
>();

export function createManagedRelaySession(
  input: AtumManagedRelaySessionInput,
): ManagedRelaySession {
  if (input.cacheToken !== false) {
    return createUpstreamManagedRelaySession(input);
  }
  let readClerkToken = input.readClerkToken;
  const session: ManagedRelaySession = {
    accountId: input.accountId,
    readClerkToken: () =>
      Effect.tryPromise({
        try: () => readClerkToken(),
        catch: (cause) =>
          new ManagedRelaySessionError({
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      }),
  };
  uncachedSessionReaders.set(session, {
    update: (next) => {
      readClerkToken = next;
    },
  });
  return session;
}

export function setManagedRelaySession(
  registry: AtomRegistry.AtomRegistry,
  input: AtumManagedRelaySessionInput | null,
): void {
  if (input === null || input.cacheToken !== false) {
    setUpstreamManagedRelaySession(registry, input);
    return;
  }
  const current = registry.get(managedRelaySessionAtom);
  if (current !== null && current.accountId === input.accountId) {
    const control = uncachedSessionReaders.get(current);
    if (control !== undefined) {
      control.update(input.readClerkToken);
      return;
    }
  }
  registry.set(managedRelaySessionAtom, createManagedRelaySession(input));
}
