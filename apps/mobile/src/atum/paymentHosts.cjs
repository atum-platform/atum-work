// Payment hosts never allowed in the embedded graft bundle (Guideline 3.1.1): the host's App
// Review scanner PAYMENT_HOSTS plus LinkPolicy.purchaseHosts (substring match covers subdomains).
// Shared by metro.config.atum.js (license redaction) and verify-module-graph.mjs.
"use strict";

const ATUM_PAYMENT_HOSTS = Object.freeze([
  "stripe.com",
  "stripe.network",
  "stripe.link",
  "paypal.com",
  "paypal.me",
  "paddle.com",
  "paddle.net",
  "lemonsqueezy.com",
  "payos.vn",
  "vietqr.io",
  "vietqr.net",
  "vietqr.vn",
  "momo.vn",
  "zalopay.vn",
  "vnpay.vn",
  "vnpayment.vn",
]);

const escaped = ATUM_PAYMENT_HOSTS.map((host) => host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

/** Any occurrence of a payment host, including as a subdomain suffix. */
const ATUM_PAYMENT_HOST_PATTERN = new RegExp(escaped.join("|"), "i");

// The whole URL or bare host around a payment host: scheme, subdomains, path, query, fragment.
const urlAroundHost = new RegExp(
  `(?:[a-z][a-z0-9+.-]*:\\/\\/)?(?:[a-z0-9-]+\\.)*(?:${escaped.join("|")})(?![a-z0-9-])(?:[:/?#][^\\s"'<>()\\[\\]]*)?`,
  "gi",
);

const REDACTED = "[redacted]";

/** Replaces each payment URL or host in `text`; everything else (attribution) is kept. */
function redactPaymentHosts(text) {
  return text.replace(urlAroundHost, REDACTED);
}

/** Deep copy of a JSON value with every string passed through `redactPaymentHosts`. */
function redactPaymentHostsDeep(value) {
  if (typeof value === "string") return redactPaymentHosts(value);
  if (Array.isArray(value)) return value.map(redactPaymentHostsDeep);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactPaymentHostsDeep(entry)]),
    );
  }
  return value;
}

module.exports = {
  ATUM_PAYMENT_HOSTS,
  ATUM_PAYMENT_HOST_PATTERN,
  REDACTED,
  redactPaymentHosts,
  redactPaymentHostsDeep,
};
