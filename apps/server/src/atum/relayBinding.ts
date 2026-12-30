import {
  RELAY_BINDING_DOMAIN,
  RELAY_BINDING_PATH,
  RelayBindingStatement,
} from "./relayBindingProtocol.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { CloudLink } from "../cloud/CloudLink.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { getActiveCompanyMode } from "./company/companyMode.ts";
import {
  companySha256Bytes,
  companySha256Hex,
  companyWorkCanonicalJson,
  normalizeCompanyEnvironmentKeyPem,
} from "./company/companyProtocol.ts";
import { makeCompanySigningKey } from "./company/companySigningKey.ts";
import { DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT } from "./environmentAuthWrapper.ts";

export const relayKeyDigest = (publicKey: string) => {
  const pem = normalizeCompanyEnvironmentKeyPem(publicKey);
  return companySha256Hex(Buffer.from(pem.split("\n").slice(1, -1).join(""), "base64"));
};

const parse = Schema.decodeUnknownOption(RelayBindingStatement, { onExcessProperty: "error" });
const noStore = { headers: { "cache-control": "no-store" } };

// Use the running Connect identity. Never provision a second environment or sign a caller's digest.
const relayBinding = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth;
  const cloud = yield* CloudLink;
  const environment = yield* ServerEnvironment;
  const secrets = yield* ServerSecretStore;
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (
      session._tag === "None" ||
      session.value.subject !== DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT ||
      (yield* getActiveCompanyMode) !== null
    )
      return HttpServerResponse.empty({ status: 403 });

    const state = yield* cloud.linkState();
    if (!state.linked || state.linkRevoked || !state.managedTunnelActive || !state.tunnelHostname) {
      return HttpServerResponse.empty({ status: 409 });
    }
    const key = yield* makeCompanySigningKey.pipe(
      Effect.provideService(ServerSecretStore, secrets),
    );
    const environmentId = yield* environment.getEnvironmentId;
    const environmentKeyPem = normalizeCompanyEnvironmentKeyPem(key.publicKey);
    const endpoint = "https://" + state.tunnelHostname;
    if (request.method === "GET") {
      return HttpServerResponse.jsonUnsafe({ environmentId, environmentKeyPem, endpoint }, noStore);
    }
    const length = Number(request.headers["content-length"]);
    if (
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > 4096 ||
      request.headers["content-type"] !== "application/json"
    ) {
      return HttpServerResponse.empty({ status: 400 });
    }
    const decoded = parse(yield* request.json);
    if (decoded._tag === "None") return HttpServerResponse.empty({ status: 400 });
    const statement = decoded.value;
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    if (
      statement.environmentId !== environmentId ||
      statement.environmentKeySha256 !== relayKeyDigest(environmentKeyPem) ||
      statement.endpoint !== endpoint ||
      statement.expiresAt <= now ||
      statement.expiresAt > now + 120
    ) {
      return HttpServerResponse.empty({ status: 409 });
    }
    const bytes = RELAY_BINDING_DOMAIN + companyWorkCanonicalJson(statement);
    const signature = yield* key.signDigest(companySha256Bytes(bytes));
    return HttpServerResponse.jsonUnsafe({ signature }, noStore);
  }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 })));
});

export const layerRelayBinding = Layer.unwrap(
  relayBinding.pipe(
    Effect.map((handler) =>
      Layer.merge(
        HttpRouter.add("GET", RELAY_BINDING_PATH, handler),
        HttpRouter.add("POST", RELAY_BINDING_PATH, handler),
      ),
    ),
  ),
);
