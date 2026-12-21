const LOOPBACK_CONNECTOR_ORIGIN_RE = /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u;

/**
 * Validate and normalize a local Desktop connector URL strictly to an IPv4 loopback origin
 * (`http://127.0.0.1:<port>`), rejecting credentials, non-HTTP schemes, and non-loopback hosts.
 */
export function normalizeLoopbackConnectorOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }
  const origin = parsed.origin;
  return LOOPBACK_CONNECTOR_ORIGIN_RE.test(origin) ? origin : null;
}
