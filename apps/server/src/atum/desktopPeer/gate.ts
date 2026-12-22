import type { AuthSessionId } from "@t3tools/contracts";
import * as NodePlatformStream from "@effect/platform-node/NodeStream";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- a file response body is a Node Readable.
import * as NodeStream from "node:stream";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpEffect from "effect/http/HttpEffect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Socket from "effect/socket/Socket";

import { DESKTOP_PEER_LIMITS, type DesktopPeerAction } from "./protocol.ts";

/** The peer session the current request or RPC runs for, so what it signs stays tied to it. */
export const CurrentDesktopPeerSession = Context.Reference<AuthSessionId | undefined>(
  "t3/atum/desktopPeer/CurrentDesktopPeerSession",
  { defaultValue: () => undefined },
);

export type DesktopPeerAsk = (
  action: DesktopPeerAction,
) => Effect.Effect<{ readonly status: "current" | "revoked" | "denied" | "unavailable" }>;

export class DesktopPeerStreamEndedError extends Schema.TaggedError<DesktopPeerStreamEndedError>()(
  "DesktopPeerStreamEndedError",
  {},
) {
  override get message(): string {
    return "The desktop peer's access ended.";
  }
}

// RFC 6455 "policy violation": the reconnect then learns from the handshake whether to pair again.
const POLICY_CLOSE_CODE = 1008;

const requireCurrent = <E>(ask: DesktopPeerAsk, action: DesktopPeerAction, denied: () => E) =>
  Effect.flatMap(ask(action), (admission) =>
    admission.status === "current" ? Effect.void : Effect.fail(denied()),
  );

/** Never succeeds; fails once the peer is refused, so an idle stream closes without traffic. */
const untilRefused = <E>(ask: DesktopPeerAsk, denied: () => E): Effect.Effect<never, E> =>
  Effect.sleep(DESKTOP_PEER_LIMITS.idleRecheckMs).pipe(
    Effect.andThen(requireCurrent(ask, "ws", denied)),
    Effect.forever,
  );

const socketEnded = () =>
  new Socket.SocketError({
    reason: new Socket.SocketCloseError({
      code: POLICY_CLOSE_CODE,
      closeReason: "desktop peer access ended",
    }),
  });

/**
 * Checks every batch the peer sends before it is handled and everything sent to it before it leaves,
 * so a result computed while access ended is never delivered.
 */
export const gateSocket = (socket: Socket.Socket, ask: DesktopPeerAsk): Socket.Socket =>
  Socket.make({
    reader: Effect.map(socket.reader, (reader) => ({
      pull: Effect.raceFirst(reader.pull, untilRefused(ask, socketEnded)).pipe(
        Effect.tap(() => requireCurrent(ask, "rpc", socketEnded)),
      ),
      upgrade: reader.upgrade,
    })),
    writer: Effect.map(socket.writer, (writer) => {
      const send = (output: Effect.Effect<void, Socket.SocketError>) =>
        requireCurrent(ask, "emit", socketEnded).pipe(
          Effect.tapError(() =>
            writer
              .write(new Socket.CloseEvent(POLICY_CLOSE_CODE, "desktop peer access ended"))
              .pipe(Effect.ignore),
          ),
          Effect.andThen(output),
        );
      return {
        write: (chunk) =>
          Socket.isCloseEvent(chunk) ? writer.write(chunk) : send(writer.write(chunk)),
        writeAll: (chunks) => send(writer.writeAll(chunks)),
      };
    }),
  });

const gateBody = (
  response: HttpServerResponse.HttpServerResponse,
  ask: DesktopPeerAsk,
): HttpServerResponse.HttpServerResponse => {
  const body = response.body;
  if (body._tag !== "Stream" && body._tag !== "Raw") return response;
  const ended = () => new DesktopPeerStreamEndedError({});
  let source: Stream.Stream<Uint8Array, unknown>;
  if (body._tag === "Stream") source = body.stream;
  else {
    const readable = body.body;
    if (!(readable instanceof NodeStream.Readable)) return response;
    source = NodePlatformStream.fromReadable({
      evaluate: () => readable,
      onError: (cause) => cause,
    });
  }
  return HttpServerResponse.setBody(
    response,
    HttpBody.stream(
      source.pipe(
        Stream.mapEffect((chunk) => Effect.as(requireCurrent(ask, "emit", ended), chunk)),
        Stream.interruptWhen(untilRefused(ask, ended)),
      ),
      body.contentType,
      body.contentLength,
    ),
  );
};

const refusedResponse = (
  response: HttpServerResponse.HttpServerResponse,
  status: number,
): HttpServerResponse.HttpServerResponse =>
  // The CORS headers stay, or a browser client would see a network failure instead of a refusal.
  ["content-type", "content-length", "content-disposition", "etag"].reduce(
    HttpServerResponse.removeHeader,
    HttpServerResponse.setStatus(HttpServerResponse.setBody(response, HttpBody.empty), status),
  );

/**
 * Checks again as the current request's response leaves, and per chunk while its body streams. Does
 * nothing outside a server request.
 */
export const fenceCurrentResponse = (ask: DesktopPeerAsk, upgraded: () => boolean = () => false) =>
  Effect.withFiber<void>((fiber) => {
    HttpEffect.appendPreResponseHandlerUnsafe(fiber.context, (_request, response) =>
      upgraded()
        ? Effect.succeed(response)
        : Effect.map(ask("emit"), (admission) =>
            admission.status === "current"
              ? gateBody(response, ask)
              : refusedResponse(response, admission.status === "unavailable" ? 503 : 401),
          ),
    );
    return Effect.void;
  });

/** Gates everything this request leads to: its response, or the socket it is upgraded to. */
export const fenceRequest = (request: HttpServerRequest.HttpServerRequest, ask: DesktopPeerAsk) =>
  Effect.suspend(() => {
    let upgraded = false;
    // Every socket route upgrades through this property, so none can be added around the gate.
    const upgrade = request.upgrade;
    Object.defineProperty(request, "upgrade", {
      configurable: true,
      value: Effect.map(upgrade, (socket) => {
        upgraded = true;
        return gateSocket(socket, ask);
      }),
    });
    return fenceCurrentResponse(ask, () => upgraded);
  });
