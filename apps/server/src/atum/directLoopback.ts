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
  const candidate = source as {
    readonly socket?: { readonly remoteAddress?: string | null };
    readonly remoteAddress?: string | null;
  };
  const raw = candidate.socket?.remoteAddress ?? candidate.remoteAddress;
  const normalized = typeof raw === "string" ? raw.trim() : undefined;
  if (!normalized) return undefined;
  return normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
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
