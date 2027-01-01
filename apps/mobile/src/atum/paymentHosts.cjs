// Payment hosts never allowed in the embedded graft bundle (Guideline 3.1.1): the host's App
// Review scanner PAYMENT_HOSTS plus LinkPolicy.purchaseHosts (substring match covers subdomains).
// Shared by metro.config.atum.js (license manifest sanitization) and verify-module-graph.mjs.
"use strict";

const path = require("node:path");
const { pathToFileURL } = require("node:url");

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

async function loadGraftLicenseEntries(
  workspaceRoot,
  configFile = path.join(workspaceRoot, "third-party-licenses.mobile-graft.config.json"),
) {
  const { generateThirdPartyLicenseManifest } = await import(
    pathToFileURL(path.join(workspaceRoot, "scripts/lib/third-party-licenses.ts")).href
  );
  return (
    await generateThirdPartyLicenseManifest({
      configFile,
      packageManifests: [],
      bundleName: "mobile",
    })
  ).entries;
}

// The shared decoder accepts a URL or null. Preserve every notice verbatim and check
// the actual serialized payload, including keys and fields unknown to this version.
function serializeLicenseManifest(manifest) {
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.entries)) {
    throw new Error("Upstream third-party license manifest format changed");
  }
  const seen = new Set();
  const entries = manifest.entries.map((entry) => {
    const key = JSON.stringify([entry.kind, entry.name, entry.version]);
    if (seen.has(key)) throw new Error(`Duplicate third-party license entry: ${key}`);
    seen.add(key);
    return typeof entry.sourceUrl === "string" && ATUM_PAYMENT_HOST_PATTERN.test(entry.sourceUrl)
      ? { ...entry, sourceUrl: null }
      : entry;
  });
  const json = JSON.stringify({ ...manifest, entries });
  if (ATUM_PAYMENT_HOST_PATTERN.test(json)) {
    throw new Error("Forbidden payment host outside a license sourceUrl");
  }
  return json;
}

module.exports = {
  ATUM_PAYMENT_HOSTS,
  ATUM_PAYMENT_HOST_PATTERN,
  loadGraftLicenseEntries,
  serializeLicenseManifest,
};
