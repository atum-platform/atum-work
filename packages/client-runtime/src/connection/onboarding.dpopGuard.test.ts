import {
  AuthStandardClientScopes,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ClientCapabilities from "../platform/capabilities.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import * as RpcHttp from "../rpc/http.ts";
import { preparePairingRegistration } from "./onboarding.ts";
import * as EnvironmentRegistry from "./registry.ts";

const layerClientPresentation = Layer.succeed(
  ClientCapabilities.ClientPresentation,
  ClientCapabilities.ClientPresentation.of({
    metadata: {
      label: "AtumMobile Test",
      deviceType: "mobile",
      os: "ios",
    },
  }),
);

function layerPairingHttp(
  calls: Array<{ readonly url: string; readonly init: RequestInit }>,
  options: { readonly accessTokenRenewal: boolean; readonly forceBearer?: boolean },
) {
  const fetchFn = ((input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });

    if (url.endsWith("/.well-known/t3/environment")) {
      return Promise.resolve(
        Response.json({
          environmentId: "environment-paired",
          label: "Paired environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.1.48",
          orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          capabilities: {
            repositoryIdentity: true,
            sessionKeyPairing: true,
            accessTokenRenewal: options.accessTokenRenewal,
          },
        }),
      );
    }

    if (url.endsWith("/oauth/token")) {
      const dpop = new Headers(init.headers).has("dpop");
      return Promise.resolve(
        Response.json({
          access_token: dpop ? "dpop-token" : "bearer-token",
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: dpop && !options.forceBearer ? "DPoP" : "Bearer",
          expires_in: 3600,
          scope: AuthStandardClientScopes.join(" "),
        }),
      );
    }

    return Promise.reject(new Error(`Unexpected request: ${url}`));
  }) satisfies typeof fetch;

  return RpcHttp.layerRemoteHttpClient(fetchFn);
}

const layerMinimalRegistry = Layer.effect(
  EnvironmentRegistry.EnvironmentRegistry,
  Effect.gen(function* () {
    const entries = yield* SubscriptionRef.make(new Map());
    const networkStatus = yield* SubscriptionRef.make("online" as const);
    return EnvironmentRegistry.EnvironmentRegistry.of({
      entries,
      networkStatus,
      assertKnownAddress: () => Effect.void,
    } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  }),
);

function layerPairingDeps(
  options: { readonly accessTokenRenewal: boolean; readonly forceBearer?: boolean },
  calls: Array<{ readonly url: string; readonly init: RequestInit }>,
) {
  return Layer.mergeAll(
    layerClientPresentation,
    layerPairingHttp(calls, options),
    layerMinimalRegistry,
  );
}

describe("connection onboarding requireKeyBoundSession DPoP guard (§3.3.4)", () => {
  it.effect(
    "refuses bearer fallback when requireKeyBoundSession is true and host lacks renewal, keeping the code",
    () =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const error = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
          expectedEnvironmentId: EnvironmentId.make("environment-paired"),
          requireKeyBoundSession: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              layerPairingDeps({ accessTokenRenewal: false }, calls),
              Layer.succeed(
                ManagedRelay.ManagedRelayDpopSigner,
                ManagedRelay.ManagedRelayDpopSigner.of({
                  thumbprint: Effect.succeed("device-key"),
                  createProof: (proof) => Effect.succeed(`proof:${proof.url}`),
                }),
              ),
            ),
          ),
          Effect.flip,
        );
        expect(error).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "authentication",
          hop: "device",
        });
        expect(calls.map((call) => call.url)).toEqual([
          "https://remote.example.test/.well-known/t3/environment",
        ]);
      }),
  );

  it.effect(
    "refuses bearer fallback when requireKeyBoundSession is true and no signer is installed, keeping the code",
    () =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const error = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
          expectedEnvironmentId: EnvironmentId.make("environment-paired"),
          requireKeyBoundSession: true,
        }).pipe(Effect.provide(layerPairingDeps({ accessTokenRenewal: true }, calls)), Effect.flip);
        expect(error).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "authentication",
          hop: "device",
        });
        expect(calls.map((call) => call.url)).toEqual([
          "https://remote.example.test/.well-known/t3/environment",
        ]);
      }),
  );

  it.effect(
    "refuses bearer fallback when requireKeyBoundSession is true and signer fails, keeping the code",
    () =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const error = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
          expectedEnvironmentId: EnvironmentId.make("environment-paired"),
          requireKeyBoundSession: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              layerPairingDeps({ accessTokenRenewal: true }, calls),
              Layer.succeed(
                ManagedRelay.ManagedRelayDpopSigner,
                ManagedRelay.ManagedRelayDpopSigner.of({
                  thumbprint: Effect.succeed("device-key"),
                  createProof: () =>
                    Effect.fail(
                      new ManagedRelay.ManagedRelayDpopProofCreationError({
                        method: "POST",
                        url: "https://remote.example.test/oauth/token",
                        cause: new Error("Keychain locked"),
                      }),
                    ),
                }),
              ),
            ),
          ),
          Effect.flip,
        );
        expect(error).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "authentication",
          hop: "device",
        });
        expect(calls.map((call) => call.url)).toEqual([
          "https://remote.example.test/.well-known/t3/environment",
        ]);
      }),
  );

  it.effect(
    "succeeds with DpopConnectionCredential when requireKeyBoundSession is true and signer succeeds",
    () =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const registration = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
          expectedEnvironmentId: EnvironmentId.make("environment-paired"),
          requireKeyBoundSession: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              layerPairingDeps({ accessTokenRenewal: true }, calls),
              Layer.succeed(
                ManagedRelay.ManagedRelayDpopSigner,
                ManagedRelay.ManagedRelayDpopSigner.of({
                  thumbprint: Effect.succeed("device-key"),
                  createProof: (proof) => Effect.succeed(`proof:${proof.url}`),
                }),
              ),
            ),
          ),
        );
        expect(registration.credential).toMatchObject({
          _tag: "DpopConnectionCredential",
          accessToken: "dpop-token",
        });
      }),
  );

  it.effect("leaves the code unspent when native authorization changes during signing", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      let current = true;
      const result = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
        expectedEnvironmentId: EnvironmentId.make("environment-paired"),
        requireKeyBoundSession: true,
        isPairingCurrent: () => current,
      }).pipe(
        Effect.provide(
          Layer.merge(
            layerPairingDeps({ accessTokenRenewal: true }, calls),
            Layer.succeed(
              ManagedRelay.ManagedRelayDpopSigner,
              ManagedRelay.ManagedRelayDpopSigner.of({
                thumbprint: Effect.succeed("device-key"),
                createProof: () =>
                  Effect.sync(() => {
                    current = false;
                    return "proof";
                  }),
              }),
            ),
          ),
        ),
        Effect.exit,
      );
      expect(result._tag === "Failure" && Cause.hasInterruptsOnly(result.cause)).toBe(true);
      expect(calls.map((call) => call.url)).toEqual([
        "https://remote.example.test/.well-known/t3/environment",
      ]);
    }),
  );

  it.effect("rejects a Bearer token returned to a key-bound exchange", () =>
    Effect.gen(function* () {
      const error = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
        expectedEnvironmentId: EnvironmentId.make("environment-paired"),
        requireKeyBoundSession: true,
      }).pipe(
        Effect.provide(
          Layer.merge(
            layerPairingDeps({ accessTokenRenewal: true, forceBearer: true }, []),
            Layer.succeed(
              ManagedRelay.ManagedRelayDpopSigner,
              ManagedRelay.ManagedRelayDpopSigner.of({
                thumbprint: Effect.succeed("device-key"),
                createProof: () => Effect.succeed("valid-proof"),
              }),
            ),
          ),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "authentication" });
    }),
  );

  it.effect(
    "preserves default bearer fallback when requireKeyBoundSession is omitted (identity-default)",
    () =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const registration = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
          expectedEnvironmentId: EnvironmentId.make("environment-paired"),
        }).pipe(Effect.provide(layerPairingDeps({ accessTokenRenewal: true }, calls)));
        expect(registration.credential).toMatchObject({
          _tag: "BearerConnectionCredential",
          token: "bearer-token",
        });
      }),
  );
});
