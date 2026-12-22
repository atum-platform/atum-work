import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as AtumConnectorConfig from "../../mcp/toolkits/atum/config.ts";
import { normalizeLoopbackConnectorOrigin } from "../loopbackOrigin.ts";
import {
  DESKTOP_PEER_CONNECTOR_CHECK_PATH,
  DESKTOP_PEER_CONNECTOR_VERIFY_PATH,
  DESKTOP_PEER_LIMITS,
  type DesktopPeerAction,
  type DesktopPeerAdmission,
  type DesktopPeerBinding,
  type DesktopPeerVerifyOutcome,
  interpretDesktopPeerCheckAnswer,
  interpretDesktopPeerVerifyAnswer,
  isDesktopPeerEnvEnabled,
} from "./protocol.ts";

export interface DesktopPeerConnector {
  readonly verify: (input: {
    readonly assertion: string;
    readonly environmentId: string;
  }) => Effect.Effect<DesktopPeerVerifyOutcome>;
  /** Whether the owner's own Desktop still lets this caller in, asked fresh every time. */
  readonly check: (input: {
    readonly action: DesktopPeerAction;
    readonly binding: DesktopPeerBinding;
  }) => Effect.Effect<DesktopPeerAdmission>;
}

export interface DesktopPeerConnectorOptions {
  readonly connectorUrl: string | undefined;
  readonly connectorToken: string | undefined;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Null when Desktop handed this server no loopback connector, so the route answers 503. */
export function makeDesktopPeerConnector(
  options: DesktopPeerConnectorOptions,
): DesktopPeerConnector | null {
  const origin = normalizeLoopbackConnectorOrigin(options.connectorUrl);
  const bearer = options.connectorToken?.trim() ?? "";
  if (origin === null || bearer.length === 0) return null;
  const requestFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DESKTOP_PEER_LIMITS.connectorTimeoutMs;

  /** Undefined when Desktop did not answer at all. */
  const ask = (path: string, payload: unknown) =>
    Effect.promise(async () => {
      let response: Response;
      try {
        response = await requestFetch(`${origin}${path}`, {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
          },
          body: encodeJson(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return undefined;
      }
      const body: unknown = await response.json().catch(() => null);
      return { status: response.status, body };
    });

  return {
    verify: Effect.fn("DesktopPeerConnector.verify")(function* ({ assertion, environmentId }) {
      const answer = yield* ask(DESKTOP_PEER_CONNECTOR_VERIFY_PATH, { assertion, environmentId });
      if (answer === undefined) return { ok: false, status: 503 };
      return interpretDesktopPeerVerifyAnswer(answer.status, answer.body, {
        environmentId,
        nowMs: yield* Clock.currentTimeMillis,
      });
    }),
    check: Effect.fnUntraced(function* ({ action, binding }) {
      const answer = yield* ask(DESKTOP_PEER_CONNECTOR_CHECK_PATH, { version: 1, action, binding });
      return answer === undefined
        ? { status: "unavailable" }
        : interpretDesktopPeerCheckAnswer(answer.status, answer.body, binding.assertionId);
    }),
  };
}

/** This server's own Desktop. Null, which refuses every peer, while the feature flag is off. */
export const CurrentDesktopPeerConnector = Context.Reference<DesktopPeerConnector | null>(
  "t3/atum/desktopPeer/CurrentDesktopPeerConnector",
  {
    defaultValue: () =>
      isDesktopPeerEnvEnabled()
        ? makeDesktopPeerConnector({
            connectorUrl: AtumConnectorConfig.endpoint,
            connectorToken: AtumConnectorConfig.token,
          })
        : null,
  },
);
