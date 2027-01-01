// Payment-host coverage for the embedded graft bundle: license manifest sourceUrl sanitization
// and the byte scan in verify-module-graph.mjs share one list (paymentHosts.cjs).
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  decodeThirdPartyLicenseManifest,
  type ThirdPartyLicenseEntry,
} from "@t3tools/shared/thirdPartyLicenses";
import { afterAll, describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const hosts = require("./paymentHosts.cjs") as {
  ATUM_PAYMENT_HOSTS: ReadonlyArray<string>;
  ATUM_PAYMENT_HOST_PATTERN: RegExp;
  loadGraftLicenseEntries: (
    workspaceRoot: string,
    configFile?: string,
  ) => Promise<ReadonlyArray<ThirdPartyLicenseEntry>>;
  serializeLicenseManifest: (manifest: unknown) => string;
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

// Matches the real transitive `@stripe/stripe-js` entry pulled through upstream Clerk metadata.
const TRANSITIVE_STRIPE_ENTRY: ThirdPartyLicenseEntry = {
  bundles: ["mobile"],
  kind: "package",
  license: "MIT",
  name: "@stripe/stripe-js",
  noticeText:
    "MIT License\n\nCopyright (c) 2017 Stripe\n\nPermission is hereby granted, free of charge.",
  sourceUrl: "https://stripe.com/docs/js",
  version: "5.6.0",
};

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

  it("keeps all notices readable when a transitive dependency links to a payment host", () => {
    const entry = TRANSITIVE_STRIPE_ENTRY;
    const other = { ...entry, name: "other", sourceUrl: "https://github.com/stripe/stripe-js" };
    const manifest = { schemaVersion: 1, entries: [entry, other] };
    expect(() =>
      decodeThirdPartyLicenseManifest({
        ...manifest,
        entries: [{ ...entry, sourceUrl: "[redacted]" }, other],
      }),
    ).toThrow("invalid shape");

    const json = hosts.serializeLicenseManifest(manifest);
    const decoded = decodeThirdPartyLicenseManifest(JSON.parse(json));
    expect(decoded.entries).toEqual([{ ...entry, sourceUrl: null }, other]);
    expect(entry.sourceUrl).toBe("https://stripe.com/docs/js");
    expect(hosts.ATUM_PAYMENT_HOST_PATTERN.test(json)).toBe(false);
  });

  it.each(["stripe.com/docs", "JS.Stripe.com/v3/", "https://example.org/?next=paypal.me"])(
    "omits an optional link containing %s",
    (sourceUrl) => {
      const entries = [{ ...TRANSITIVE_STRIPE_ENTRY, sourceUrl }];
      const json = hosts.serializeLicenseManifest({ schemaVersion: 1, entries });
      expect(decodeThirdPartyLicenseManifest(JSON.parse(json)).entries[0]?.sourceUrl).toBeNull();
    },
  );

  it.each([
    { noticeText: "See https://js.stripe.com/v3/?x=1#y" },
    { noticeText: "MIT License\n\nTerms at stripe.com/terms" },
    { name: "sdk-for-paypal.com" },
    { extra: { nested: ["checkout.paddle.com"] } },
    { "payos.vn": null },
  ])("refuses to rewrite other attribution fields (%j)", (fields) => {
    const entries = [{ ...TRANSITIVE_STRIPE_ENTRY, ...fields }];
    expect(() => hosts.serializeLicenseManifest({ schemaVersion: 1, entries })).toThrow(
      "Forbidden",
    );
    expect(entries[0]).toMatchObject(fields);
  });

  it("appends real graft custom notices, rejects duplicates, and redacts payment links", async () => {
    const workspaceRoot = NodePath.resolve(projectRoot, "../..");
    const extra = await hosts.loadGraftLicenseEntries(workspaceRoot);
    expect(extra.every((entry) => entry.kind === "custom")).toBe(true);
    expect(extra.map((entry) => entry.name)).toEqual([
      "@pierre/trees",
      "@pierre/vscode-icons",
      "Lucide Icons",
      "Phosphor Icons",
      "remend (C++ port in react-native-enriched-markdown)",
      "selfh.st/icons (Azure DevOps SVG)",
      "T3 Code",
    ]);
    const json = hosts.serializeLicenseManifest({
      schemaVersion: 1,
      entries: [TRANSITIVE_STRIPE_ENTRY, ...extra],
    });
    expect(hosts.ATUM_PAYMENT_HOST_PATTERN.test(json)).toBe(false);
    const decoded = decodeThirdPartyLicenseManifest(JSON.parse(json));
    expect(decoded.entries).toEqual([{ ...TRANSITIVE_STRIPE_ENTRY, sourceUrl: null }, ...extra]);
    expect(() =>
      hosts.serializeLicenseManifest({ schemaVersion: 1, entries: [...extra, extra[0]] }),
    ).toThrow("Duplicate");
  });

  it("fails when a graft notice references a missing file", async () => {
    const workspaceRoot = NodePath.resolve(projectRoot, "../..");
    const badConfig = NodePath.join(scratch, "missing-notice.config.json");
    NodeFS.writeFileSync(
      badConfig,
      JSON.stringify({
        customNotices: [
          { bundles: ["mobile"], license: "MIT", name: "Missing", noticeFile: "missing/LICENSE" },
        ],
      }),
    );
    await expect(hosts.loadGraftLicenseEntries(workspaceRoot, badConfig)).rejects.toThrow(/ENOENT/);
  });
});
