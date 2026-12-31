import type { AuthConnectDevice } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Mac from "effect/crypto/Mac";
import type { PairingGrantStore } from "../auth/PairingGrantStore.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { AuthPairingLinkRepository } from "../persistence/AuthPairingLinks.ts";
import {
  clearWorkTrust,
  readWorkTrust,
  workReconnectIdentity,
  writeWorkTrust,
} from "./workService.ts";

const keyName = "work-connect-restart";
const payload = (identity: string, devices: ReadonlyArray<AuthConnectDevice>) =>
  JSON.stringify([
    identity,
    devices.map((d) => [d.proofKeyThumbprint, d.approvedAt.epochMilliseconds]),
  ]);

// Keep the native trust table authoritative. Its restart tag can only reject rows,
// never grant a device or recover keys from a snapshot. EnvironmentAuth serializes
// approvals, revocations and proof exchanges with its existing connectTrustLock.
export const workServiceGrants = Effect.fn("WorkService.grants")(function* (
  grants: PairingGrantStore["Service"],
  baseDir: string,
  env: NodeJS.ProcessEnv,
) {
  const links = yield* AuthPairingLinkRepository;
  yield* links.revokeUnspentByProofKey({
    proofKeyThumbprint: null,
    keepProofKeyThumbprint: null,
    includeUnbound: true,
    revokedAt: yield* DateTime.now,
  });
  const secrets = yield* ServerSecretStore;
  const mac = yield* Mac.Mac;
  const signer = PayloadSigner.make(keyName).pipe(
    Effect.provideService(ServerSecretStore, secrets),
    Effect.provideService(Mac.Mac, mac),
  );
  const invalidate = Effect.sync(() => clearWorkTrust(baseDir)).pipe(
    Effect.andThen(secrets.remove(keyName)),
    Effect.orDie,
  );
  const matches = Effect.gen(function* () {
    const identity = workReconnectIdentity(baseDir, env);
    if (!identity) return false;
    const devices = yield* grants.listConnectDevices();
    const tag = readWorkTrust(baseDir);
    if (!tag) return devices.length === 0;
    return yield* (yield* signer).verify(payload(identity, devices), tag).pipe(Effect.orDie);
  });
  // Native consumption checks the trust table directly. Remove stale rows and
  // outstanding grants before issuing or spending another proof-bound credential.
  const enforce = Effect.gen(function* () {
    if (yield* matches) return;
    yield* invalidate;
    yield* grants.revokeConnectDevicesExcept(null);
  });
  yield* enforce;

  const save = Effect.gen(function* () {
    const identity = workReconnectIdentity(baseDir, env);
    const devices = yield* grants.listConnectDevices();
    if (identity && devices.length) {
      const tag = yield* (yield* signer).sign(payload(identity, devices));
      writeWorkTrust(baseDir, tag);
    }
  }).pipe(
    // Session revocation runs after this operation. Losing reconnect is safe,
    // interrupting the native revoke path for a failed tag write is not.
    Effect.catchCause(() => Effect.logWarning("Work device reconnect unavailable")),
  );

  // Discard the old signature and key *before* a mutation. An interrupted write
  // requires approval again even if both an old tag and old database are replayed.
  const change = Effect.fn("WorkService.changeTrust")(function* <A, E>(
    operation: Effect.Effect<A, E>,
  ) {
    yield* enforce;
    yield* invalidate;
    const result = yield* operation;
    yield* save;
    return result;
  });
  return {
    ...grants,
    isConnectDeviceTrusted: (key) =>
      enforce.pipe(Effect.andThen(grants.isConnectDeviceTrusted(key))),
    consume: (credential, input) =>
      input?.proofKeyThumbprint
        ? enforce.pipe(Effect.andThen(grants.consume(credential, input)))
        : grants.consume(credential, input),
    approveConnectRequest: (id) => change(grants.approveConnectRequest(id)),
    revokeConnectDevice: (key) => change(grants.revokeConnectDevice(key)),
    revokeConnectDevicesExcept: (key) => change(grants.revokeConnectDevicesExcept(key)),
  } satisfies PairingGrantStore["Service"];
});
