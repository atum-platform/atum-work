/**
 * `atum.work-desktop-peer/1`: one signed-in Atum Desktop opens Work and Code on another Mac of the
 * same owner. The target Mac's Desktop verifies the caller's assertion; this server only trades an
 * approved assertion for a short-lived one-time pairing credential that `POST /oauth/token` takes.
 * See docs/atum/work-desktop-peer-1217.md.
 */
export const DESKTOP_PEER_PROTOCOL = "atum.work-desktop-peer/1" as const;
export const DESKTOP_PEER_EXCHANGE_PATH = "/api/atum/desktop-peer/exchange" as const;
/** Route on Desktop's loopback connector (the listener the phone door also asks). */
export const DESKTOP_PEER_CONNECTOR_VERIFY_PATH = "/desktop-peer/verify" as const;
export const DESKTOP_PEER_ENABLED_ENV = "ATUM_WORK_DESKTOP_PEER_ENABLED" as const;
/** Pairing-link subject, so the pairing list and audits show where the session came from. */
export const DESKTOP_PEER_PAIRING_SUBJECT = "atum-work-desktop-peer" as const;

export const DESKTOP_PEER_LIMITS = {
  maxRequestBodyBytes: 8 * 1024,
  maxAssertionLength: 8 * 1024,
  maxCallerDeviceServiceIdLength: 256,
  windowMs: 60_000,
  requestsPerIp: 12,
  requestsTotal: 60,
  connectorTimeoutMs: 5_000,
  /** The caller exchanges the credential right away; two minutes covers a slow tunnel. */
  bootstrapTtlMs: 2 * 60_000,
} as const;

export function isDesktopPeerEnvEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[DESKTOP_PEER_ENABLED_ENV] === "1";
}

export interface DesktopPeerExchangeRequest {
  readonly assertion: string;
}

export function parseDesktopPeerExchangeRequest(value: unknown): DesktopPeerExchangeRequest | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const assertion = (value as Record<string, unknown>).assertion;
  if (
    typeof assertion !== "string" ||
    assertion.length === 0 ||
    assertion.length > DESKTOP_PEER_LIMITS.maxAssertionLength
  ) {
    return null;
  }
  return { assertion };
}

export function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  return contentType.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

export type DesktopPeerVerifyOutcome =
  | { readonly ok: true; readonly callerDeviceServiceId: string }
  | { readonly ok: false; readonly status: 401 | 403 | 503 };

const CALLER_ID_PATTERN = /^[A-Za-z0-9._:@-]+$/u;

/** Anything but `200 { ok: true, callerDeviceServiceId }` refuses; 403 stays 403. */
export function interpretDesktopPeerVerifyAnswer(
  status: number,
  body: unknown,
): DesktopPeerVerifyOutcome {
  if (status === 403) return { ok: false, status: 403 };
  if (status === 404 || status >= 500) return { ok: false, status: 503 };
  if (status !== 200) return { ok: false, status: 401 };
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 401 };
  }
  const record = body as Record<string, unknown>;
  const callerDeviceServiceId = record.callerDeviceServiceId;
  if (
    record.ok !== true ||
    typeof callerDeviceServiceId !== "string" ||
    callerDeviceServiceId.length === 0 ||
    callerDeviceServiceId.length > DESKTOP_PEER_LIMITS.maxCallerDeviceServiceIdLength ||
    !CALLER_ID_PATTERN.test(callerDeviceServiceId)
  ) {
    return { ok: false, status: 401 };
  }
  return { ok: true, callerDeviceServiceId };
}

/** Only admitted requests occupy slots, so distinct addresses cannot grow storage past the global cap. */
export function makeDesktopPeerLimiter() {
  const recent: Array<{ address: string; at: number }> = [];
  return (address: string, now: number): boolean => {
    const cutoff = now - DESKTOP_PEER_LIMITS.windowMs;
    while (recent[0] && recent[0].at <= cutoff) recent.shift();
    if (recent.length >= DESKTOP_PEER_LIMITS.requestsTotal) return false;
    let count = 0;
    for (const request of recent) {
      if (request.address === address && ++count >= DESKTOP_PEER_LIMITS.requestsPerIp) return false;
    }
    recent.push({ address, at: now });
    return true;
  };
}
