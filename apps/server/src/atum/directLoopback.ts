import * as NodeNet from "node:net";

import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import { requestUrl } from "../requestUrl.ts";

const FORWARDED_PROXY_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
  "cf-connecting-ip",
  "cf-ray",
  "true-client-ip",
] as const;

export function readRemoteAddressFromSource(source: unknown): string | undefined {
  if (typeof source !== "object" || source === null) return undefined;
  const socket = Reflect.get(source, "socket");
  if (typeof socket !== "object" || socket === null) return undefined;
  const remoteAddress = Reflect.get(socket, "remoteAddress");
  if (typeof remoteAddress !== "string") return undefined;
  const normalized = remoteAddress.startsWith("::ffff:") ? remoteAddress.slice(7) : remoteAddress;
  return normalized.length > 0 ? normalized : undefined;
}

const isLoopbackIpAddress = (address: string): boolean =>
  (NodeNet.isIPv4(address) && address.startsWith("127.")) || address === "::1";

function stripHostPort(hostHeader: string): string | undefined {
  const trimmed = hostHeader.trim();
  if (trimmed.length === 0) return undefined;
  try {
    return new URL(`http://${trimmed}`).hostname;
  } catch {
    return undefined;
  }
}

/**
 * Strictly true only for direct local-loopback non-browser requests (never proxied/tunneled).
 */
export function isDirectLoopbackRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  if (request.headers.origin !== undefined) return false;
  for (const header of FORWARDED_PROXY_HEADERS) {
    if (request.headers[header] !== undefined) return false;
  }
  const peer = readRemoteAddressFromSource(request.source);
  if (!peer || !isLoopbackIpAddress(peer)) return false;
  const hostHeader = request.headers.host;
  if (hostHeader === undefined) return false;
  const hostname = stripHostPort(hostHeader);
  if (!hostname || !isLocalLoopbackHost(hostname)) return false;
  const url = requestUrl(request);
  if (Option.isNone(url) || !isLocalLoopbackHost(url.value.hostname)) {
    return false;
  }
  return true;
}
