/**
 * Binds the peer engine (P1-B) to T3's own connection services through `createRuntimeCommand` on
 * `connectionAtomRuntime`; only the input mapping is Atum code. Loading it opens the connection
 * runtime, so `index.atum.ts` imports it only after the launch fence allowed startup.
 */
import {
  type ConnectionCatalogEntry,
  ConnectionOnboarding,
  CredentialStore,
  EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import {
  type AtomCommand,
  createRuntimeCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { environmentCatalog } from "../connection/catalog";
import { updateBearerConnection } from "../connection/onboarding";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../state/atom-registry";
import type { AtumDpopSignerAdapter, AtumOnboardingAdapter } from "./peerEnvironments";
import type { AtumSavedPeerRecord } from "./peers.logic";

/** Failures keep their cause for the engine's classifier but never carry the pairing code. */
export class AtumGraftCommandError extends Schema.TaggedError<AtumGraftCommandError>()(
  "AtumGraftCommandError",
  { label: Schema.String, cause: Schema.Unknown },
) {}

async function run<W, A, E>(command: AtomCommand<W, A, E>, input: W): Promise<A> {
  const result = await runAtomCommand(appAtomRegistry, command, input, {
    // The engine classifies and presents every failure itself (closed codes only).
    reportFailure: false,
    reportDefect: true,
  });
  if (result._tag === "Success") return result.value;
  throw new AtumGraftCommandError({ label: command.label, cause: result.cause });
}

const registerPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "atum:graft:register-pairing",
  concurrency: {
    mode: "singleFlight",
    key: (input: { readonly expectedEnvironmentId: EnvironmentId }) => input.expectedEnvironmentId,
  },
  execute: (
    input: ConnectionOnboarding.PairingConnectionInput & {
      readonly expectedEnvironmentId: EnvironmentId;
    },
  ) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerPairing(input)),
    ),
});

const supportsKeyBinding = createRuntimeCommand(connectionAtomRuntime, {
  label: "atum:graft:diagnose-key-binding",
  execute: (httpBaseUrl: string) =>
    fetchRemoteEnvironmentDescriptor({ httpBaseUrl }).pipe(
      Effect.map(ConnectionOnboarding.supportsDirectPairing),
    ),
});

const credentialOf = createRuntimeCommand(connectionAtomRuntime, {
  label: "atum:graft:read-credential",
  execute: (connectionId: string) =>
    CredentialStore.ConnectionCredentialStore.pipe(
      Effect.flatMap((store) => store.get(connectionId)),
      Effect.map(Option.getOrNull),
    ),
});

const removeCredential = createRuntimeCommand(connectionAtomRuntime, {
  label: "atum:graft:remove-credential",
  execute: (connectionId: string) =>
    CredentialStore.ConnectionCredentialStore.pipe(
      Effect.flatMap((store) => store.remove(connectionId)),
    ),
});

const createProof = createRuntimeCommand(connectionAtomRuntime, {
  label: "atum:graft:dpop-proof",
  execute: (input: {
    readonly method: "GET" | "POST";
    readonly url: string;
    readonly accessToken?: string;
  }) =>
    ManagedRelay.ManagedRelayDpopSigner.pipe(Effect.flatMap((signer) => signer.createProof(input))),
});

const setEnabledInRegistry = createRuntimeCommand(connectionAtomRuntime, {
  label: "atum:graft:set-enabled",
  execute: (input: { readonly environmentId: EnvironmentId; readonly enabled: boolean }) =>
    EnvironmentRegistry.EnvironmentRegistry.pipe(
      Effect.flatMap((registry) => registry.setEnabled(input.environmentId, input.enabled)),
    ),
});

type CatalogEntry = ConnectionCatalogEntry;

// The UI catalog can still be empty at the 25 ms launch cap, or lag a just-completed
// registration. Read the hydrated registry directly for credential and reconciliation decisions.
const registryEntries = createRuntimeCommand(connectionAtomRuntime, {
  label: "atum:graft:read-registry",
  execute: () =>
    EnvironmentRegistry.EnvironmentRegistry.pipe(
      Effect.flatMap((registry) => SubscriptionRef.get(registry.entries)),
    ),
});

async function connectionIdOf(environmentId: EnvironmentId): Promise<string | null> {
  const target = (await run(registryEntries, undefined)).get(environmentId)?.target;
  return target !== undefined && "connectionId" in target ? target.connectionId : null;
}

function httpBaseUrlOf(entry: CatalogEntry): string | null {
  const profile = Option.getOrUndefined(entry.profile);
  if (profile !== undefined && profile._tag === "BearerConnectionProfile")
    return profile.httpBaseUrl;
  return "httpBaseUrl" in entry.target ? entry.target.httpBaseUrl : null;
}

export function createLiveAtumOnboardingAdapter(isCurrent: () => boolean): AtumOnboardingAdapter {
  const savedCredential = async (environmentId: EnvironmentId) => {
    const connectionId = await connectionIdOf(environmentId);
    return connectionId === null ? null : run(credentialOf, connectionId);
  };
  return {
    registerPairing: (input) => run(registerPairing, input),
    supportsKeyBinding: (host) => run(supportsKeyBinding, host),
    updateBearer: async (input) => {
      await run(updateBearerConnection, input);
    },
    removeEnvironment: async (environmentId) => {
      await run(environmentCatalog.remove, environmentId);
    },
    setEnabled: async (environmentId, enabled) => {
      await run(setEnabledInRegistry, { environmentId, enabled });
    },
    retryNow: async (environmentId) => {
      await run(environmentCatalog.retryNow, environmentId);
    },
    listSavedEnvironments: async () => {
      const entries = [...(await run(registryEntries, undefined))];
      return Promise.all(
        entries.map(async ([environmentId, entry]): Promise<AtumSavedPeerRecord> => {
          const credential =
            "connectionId" in entry.target
              ? await run(credentialOf, entry.target.connectionId)
              : null;
          return {
            environmentId,
            // Device and epochs come from the engine's tracked peer state.
            deviceServiceId: null,
            httpBaseUrl: httpBaseUrlOf(entry),
            enrollmentEpoch: null,
            routeEpoch: null,
            credentialKind:
              credential === null
                ? "none"
                : credential._tag === "DpopConnectionCredential"
                  ? "dpop"
                  : "bearer",
            enabled: entry.enabled,
          };
        }),
      );
    },
    getSavedCredential: async (environmentId) => {
      const credential = await savedCredential(environmentId);
      if (credential === null) return null;
      return credential._tag === "DpopConnectionCredential"
        ? { _tag: "DpopConnectionCredential", accessToken: credential.accessToken }
        : { _tag: "BearerConnectionCredential", token: credential.token };
    },
    deleteSavedCredential: async (environmentId) => {
      const connectionId = await connectionIdOf(environmentId);
      if (isCurrent() && connectionId !== null) await run(removeCredential, connectionId);
    },
  };
}

export function createLiveAtumDpopSigner(): AtumDpopSignerAdapter {
  return { createProof: (input) => run(createProof, input) };
}
