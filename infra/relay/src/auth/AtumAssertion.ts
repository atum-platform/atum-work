import * as Effect from "effect/Effect";
import * as Jwt from "effect/jose/Jwt";
import * as Jwks from "effect/jose/Jwks";
import * as Signature from "effect/crypto/Signature";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as IdentityProvider from "./IdentityProvider.ts";

export interface AtumAssertionPolicy {
  readonly issuer: string;
  readonly audience: string;
  readonly jwks: Jwks.KeySet;
}

const Claims = Schema.Struct({
  sub: Schema.String,
  iat: Schema.Int,
  exp: Schema.Int,
  jti: Schema.NonEmptyString,
});
const ownerId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

// Trust only operator-pinned public JWKS; never a URL or key supplied by a token.
export const verifyAtumAssertion = Effect.fn("relay.auth.verify_atum_assertion")(function* (
  policy: AtumAssertionPolicy,
  token: string,
  expectedOwner?: string,
) {
  const verified = yield* Jwt.verifyWithKeySet(Claims, token, {
    algorithms: ["EdDSA"],
    typ: "atum-relay-assertion+jwt",
    issuer: policy.issuer,
    audience: policy.audience,
    maxTokenAge: "60 seconds",
    clockTolerance: 0,
    requiredClaims: ["sub", "iat", "exp", "jti"],
    ...(expectedOwner === undefined ? {} : { subject: expectedOwner }),
  }).pipe(
    Effect.provide(Jwks.layerLocal(policy.jwks)),
    Effect.provide(Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
  );
  const claims = verified.claims;
  if (!ownerId.test(claims.sub) || claims.exp <= claims.iat || claims.exp - claims.iat > 60) {
    return yield* Effect.fail(new Error("invalid_atum_owner_assertion"));
  }
  return { sub: claims.sub, mode: "atum_assertion" as const };
});

/**
 * Provides an `IdentityProvider` backed exclusively by Atum EdDSA assertions so upstream
 * `infra/relay/src/Config.ts` and `infra/relay/src/http/Api.ts` remain unmodified.
 */
export const layerAtumIdentityProvider = (policy: AtumAssertionPolicy) =>
  Layer.succeed(
    IdentityProvider.IdentityProvider,
    IdentityProvider.IdentityProvider.of({
      verifySessionToken: Effect.fn("AtumIdentityProvider.verifySessionToken")(function* (token) {
        const verified = yield* verifyAtumAssertion(policy, token).pipe(
          Effect.mapError(
            (cause) =>
              new IdentityProvider.IdentityProviderError({
                operation: "verify_session_token",
                cause,
              }),
          ),
        );
        return { sub: verified.sub, aud: policy.audience };
      }),
      verifyOAuthToken: () =>
        Effect.fail(
          new IdentityProvider.IdentityProviderError({
            operation: "verify_oauth_token",
            cause: "atum_assertion_mode_disables_clerk_oauth",
          }),
        ),
      getUserEmails: () =>
        Effect.fail(
          new IdentityProvider.IdentityProviderError({
            operation: "get_user",
            cause: "atum_assertion_mode_disables_clerk_users",
          }),
        ),
    }),
  );
