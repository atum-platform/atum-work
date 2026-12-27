// oxlint-disable-next-line effecttsgo/node-builtin-import -- Raw Ed25519 digest countersignature for Desktop RD-7 host statements (§7.1).
import * as NodeCrypto from "node:crypto";

import { RelayJwtError } from "@t3tools/shared/relayJwt";
import * as Effect from "effect/Effect";

import { getOrCreateEnvironmentKeyPairFromSecretStore } from "../../cloud/environmentKeys.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";

export interface CompanySigningKey {
  readonly publicKey: string;
  readonly signDigest: (digest: Uint8Array) => Effect.Effect<string, RelayJwtError>;
}

export const makeCompanySigningKey = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const keyPair = yield* getOrCreateEnvironmentKeyPairFromSecretStore(secrets);
  let nodePrivateKey: NodeCrypto.KeyObject | undefined;
  return {
    publicKey: keyPair.publicKey,
    signDigest: Effect.fn("CompanySigningKey.signDigest")(function* (digest) {
      return yield* Effect.try({
        try: () => {
          if (nodePrivateKey === undefined) {
            nodePrivateKey = NodeCrypto.createPrivateKey(keyPair.privateKey);
          }
          return NodeCrypto.sign(null, digest, nodePrivateKey).toString("base64url");
        },
        catch: (cause) => new RelayJwtError({ operation: "sign", typ: "atum.work-phone/1", cause }),
      });
    }),
  } satisfies CompanySigningKey;
});
