// @effect-diagnostics globalFetch:off -- Same loopback connector call shape as the phone door's admission client.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { normalizeLoopbackConnectorOrigin } from "../phone/connectorClient.ts";
import {
  DESKTOP_PEER_CONNECTOR_VERIFY_PATH,
  DESKTOP_PEER_LIMITS,
  interpretDesktopPeerVerifyAnswer,
  type DesktopPeerVerifyOutcome,
} from "./protocol.ts";

export interface DesktopPeerConnector {
  readonly verify: (input: {
    readonly assertion: string;
    readonly environmentId: string;
  }) => Effect.Effect<DesktopPeerVerifyOutcome>;
}

export interface DesktopPeerConnectorOptions {
  readonly connectorUrl: string | undefined;
  readonly connectorToken: string | undefined;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

const encodeVerifyPayload = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      assertion: Schema.String,
      environmentId: Schema.String,
    }),
  ),
);

/** Null when Desktop handed this server no loopback connector, so the route answers 503. */
export function makeDesktopPeerConnector(
  options: DesktopPeerConnectorOptions,
): DesktopPeerConnector | null {
  const origin = normalizeLoopbackConnectorOrigin(options.connectorUrl);
  const bearer = options.connectorToken?.trim() ?? "";
  if (origin === null || bearer.length === 0) return null;
  const requestFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DESKTOP_PEER_LIMITS.connectorTimeoutMs;

  return {
    verify: ({ assertion, environmentId }) =>
      Effect.promise(async (): Promise<DesktopPeerVerifyOutcome> => {
        let response: Response;
        try {
          response = await requestFetch(`${origin}${DESKTOP_PEER_CONNECTOR_VERIFY_PATH}`, {
            method: "POST",
            redirect: "error",
            headers: {
              authorization: `Bearer ${bearer}`,
              "content-type": "application/json",
            },
            body: encodeVerifyPayload({ assertion, environmentId }),
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch {
          return { ok: false, status: 503 };
        }
        let body: unknown = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }
        return interpretDesktopPeerVerifyAnswer(response.status, body);
      }),
  };
}
