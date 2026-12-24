# Work native consent review, 2026-12-24

REQ-DESKTOP-MAIN-LOOP-APPNAP-CONSENT-01, Work half. Local review of `73c2ac713472` against `f504e602286a`. The coordinator owns integration and release.

The candidate exported a process-wide setter that could remove the grants path or replace the connector or Mac identity. The integrated fixture now uses the existing peer test server with isolated Vitest startup values. Production admission holds its startup identity and credentials. Bound sessions without a grants path fail closed. The optional connector argument for standalone Node fixtures cannot replace a configured connector or use its secret.

OAuth previously converted a failed cold membership check to a non-member and could issue an ordinary session. Approval now requires a conclusive lookup, checks for membership or binding changes at code mint, and rechecks the binding at token exchange. The best-effort boolean probe remains separate. A configured host outage can now delay sign-in for a previously unknown client until membership can be verified. Peer links retain their existing path.

A single 2,500 ms abort signal covers headers and body per loopback request. Redirects are refused without following Location. Transport failures and 5xx carry HTTP 503, the admission error header and the JSON error code `desktop_connector_unresponsive`. Consent denials remain 403. OAuth keeps its typed service errors and applies this distinction to native admission failures only. A post-call 503 withholds the result after execution and does not establish that retrying a write is safe.

Local verification used Node 24.21.0 with a frozen offline server install. Five Node tests and 46 Vitest tests passed, including real OAuth and MCP requests against a loopback fixture. The integration test covers cold lookup failure, membership and binding changes, header and body stalls, HTTP failures, redirects, malformed JSON, expiry and revocation. The server typecheck and focused format and lint checks passed. No live Desktop, S2 or release operations were used.
