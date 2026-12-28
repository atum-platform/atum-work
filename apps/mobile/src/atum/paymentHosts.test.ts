// Payment-host coverage for the embedded graft bundle: the redaction applied to the license
// manifest and the byte scan in verify-module-graph.mjs share one list (paymentHosts.cjs).
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterAll, describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const hosts = require("./paymentHosts.cjs") as {
  ATUM_PAYMENT_HOSTS: ReadonlyArray<string>;
  ATUM_PAYMENT_HOST_PATTERN: RegExp;
  REDACTED: string;
  redactPaymentHosts: (text: string) => string;
  redactPaymentHostsDeep: <T>(value: T) => T;
};

const projectRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const verify = (await import(
  NodeURL.pathToFileURL(
    NodePath.resolve(projectRoot, "../../scripts/atum-work/mobile/verify-module-graph.mjs"),
  ).href
)) as { verifyArtifact: (file: string, bundle: boolean) => void; PURCHASE_HOSTS: RegExp };

// Mirrors of the host repo's lists as of 2026-12-22 (they live outside this repo).
const APP_REVIEW_SCANNER_PAYMENT_HOSTS = [
  "payos.vn",
  "vietqr.io",
  "vietqr.net",
  "stripe.com",
  "stripe.network",
  "paypal.com",
  "paypal.me",
  "paddle.com",
  "lemonsqueezy.com",
  "momo.vn",
  "zalopay.vn",
  "vnpay.vn",
  "vnpayment.vn",
];
const LINK_POLICY_PURCHASE_HOSTS = [
  "payos.vn",
  "vietqr.io",
  "vietqr.net",
  "checkout.stripe.com",
  "buy.stripe.com",
  "billing.stripe.com",
  "invoice.stripe.com",
  "js.stripe.com",
  "m.stripe.network",
  "paypal.com",
  "paypal.me",
  "checkout.paddle.com",
  "buy.paddle.com",
  "lemonsqueezy.com",
  "momo.vn",
  "zalopay.vn",
  "vnpay.vn",
  "vnpayment.vn",
];

const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-pay-"));
afterAll(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

describe("payment hosts", () => {
  it.each([...new Set([...APP_REVIEW_SCANNER_PAYMENT_HOSTS, ...LINK_POLICY_PURCHASE_HOSTS])])(
    "verifyArtifact rejects %s in the embedded bytes (UTF-8 and UTF-16)",
    (host) => {
      expect(verify.PURCHASE_HOSTS).toBe(hosts.ATUM_PAYMENT_HOST_PATTERN);
      const file = NodePath.join(scratch, "main.jsbundle");
      for (const bytes of [Buffer.from(`x https://${host}/docs y`), Buffer.from(host, "utf16le")]) {
        NodeFS.writeFileSync(file, Buffer.concat([Buffer.from("main "), bytes]));
        expect(() => verify.verifyArtifact(file, true)).toThrow("Forbidden");
      }
    },
  );

  it("redacts the license manifest's payment URLs and keeps the attribution", () => {
    const entry = {
      name: "@stripe/stripe-js",
      license: "MIT",
      homepage: "https://stripe.com/docs/js",
      repository: "git+https://github.com/stripe/stripe-js.git",
      noticeText:
        "MIT License\n\nCopyright (c) 2017 Stripe\n\nSee https://js.stripe.com/v3/?x=1#y.",
    };
    const redacted = hosts.redactPaymentHostsDeep({ schemaVersion: 1, entries: [entry] });
    expect(redacted.entries[0]).toEqual({
      ...entry,
      homepage: hosts.REDACTED,
      noticeText: `MIT License\n\nCopyright (c) 2017 Stripe\n\nSee ${hosts.REDACTED}`,
    });
    expect(hosts.ATUM_PAYMENT_HOST_PATTERN.test(JSON.stringify(redacted))).toBe(false);
    // Unrelated hosts and plain words survive.
    expect(hosts.redactPaymentHosts("https://github.com/x (stripes) paypal")).toBe(
      "https://github.com/x (stripes) paypal",
    );
  });

  it("redacts the real generated license manifest when Metro has produced it", () => {
    const file = NodePath.join(projectRoot, ".generated/atum/third-party-licenses/index.js");
    if (!NodeFS.existsSync(file)) return;
    expect(hosts.ATUM_PAYMENT_HOST_PATTERN.test(NodeFS.readFileSync(file, "utf8"))).toBe(false);
  });
});
