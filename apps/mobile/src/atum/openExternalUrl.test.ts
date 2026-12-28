import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ATUM_EXTERNAL_URL_TARGETS,
  ATUM_LINK_MAX_LENGTH,
  type AtumLinkOpenMessage,
  bindAtumLinkOpener,
  tryOpenExternalUrl,
  tryOpenWebLink,
} from "./openExternalUrl";

const here = NodePath.dirname(new URL(import.meta.url).pathname);

function bindRecorder(generation = 7) {
  const sent: AtumLinkOpenMessage[] = [];
  const unbind = bindAtumLinkOpener({
    send: (message) => sent.push(message),
    getGeneration: () => generation,
  });
  return { sent, unbind };
}

describe("Atum openExternalUrl", () => {
  let unbind: (() => void) | null = null;
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    unbind?.();
    unbind = null;
    vi.restoreAllMocks();
  });

  it("keeps upstream's seven targets, in order", () => {
    const upstream = NodeFS.readFileSync(NodePath.join(here, "../lib/openExternalUrl.ts"), "utf8");
    const literals = /Schema\.Literals\(\[([\s\S]*?)\]\)/.exec(upstream)?.[1] ?? "";
    expect([...literals.matchAll(/"([^"]+)"/g)].map((match) => match[1])).toEqual([
      ...ATUM_EXTERNAL_URL_TARGETS,
    ]);
  });

  it("hands every target to the host as link.open with the current generation", async () => {
    const recorder = bindRecorder(7);
    unbind = recorder.unbind;
    for (const target of ATUM_EXTERNAL_URL_TARGETS) {
      await expect(tryOpenExternalUrl(`https://example.com/${target}`, target)).resolves.toBe(true);
    }
    expect(recorder.sent).toEqual(
      ATUM_EXTERNAL_URL_TARGETS.map((target) => ({
        op: "link.open",
        generation: 7,
        url: `https://example.com/${target}`,
        target,
      })),
    );
  });

  it("defaults to external-link and coerces an unknown target", async () => {
    const recorder = bindRecorder();
    unbind = recorder.unbind;
    await tryOpenExternalUrl("https://example.com");
    await tryOpenExternalUrl("https://example.com", "bogus" as never);
    expect(recorder.sent.map((message) => message.target)).toEqual([
      "external-link",
      "external-link",
    ]);
  });

  it("returns false without a bound opener, and logs only the scheme and target", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      tryOpenExternalUrl("https://secret.example.com/token=abc", "mcp-app"),
    ).resolves.toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    const [message, details] = error.mock.calls[0] ?? [];
    expect(message).toBe("Failed to open mcp-app URL with the https scheme.");
    expect(details).toMatchObject({
      _tag: "ExternalUrlOpenError",
      scheme: "https",
    });
    expect(JSON.stringify(details)).not.toContain("token=abc");
    expect(JSON.stringify(details)).not.toContain("secret.example.com");
  });

  it("refuses empty and over-long URLs before the bridge", async () => {
    const recorder = bindRecorder();
    unbind = recorder.unbind;
    await expect(tryOpenExternalUrl("")).resolves.toBe(false);
    await expect(
      tryOpenExternalUrl(`https://example.com/${"a".repeat(ATUM_LINK_MAX_LENGTH)}`),
    ).resolves.toBe(false);
    expect(recorder.sent).toEqual([]);
  });

  it("stops sending once unbound, and a stale unbind leaves a newer opener alone", async () => {
    const first = bindRecorder(1);
    const second = bindRecorder(2);
    first.unbind();
    unbind = second.unbind;
    await expect(tryOpenExternalUrl("https://example.com")).resolves.toBe(true);
    expect(first.sent).toEqual([]);
    expect(second.sent).toHaveLength(1);
    second.unbind();
    await expect(tryOpenExternalUrl("https://example.com")).resolves.toBe(false);
  });

  it("tryOpenWebLink passes only web, mail and phone links", async () => {
    const recorder = bindRecorder();
    unbind = recorder.unbind;
    for (const url of [
      "https://a.example",
      "HTTP://b.example",
      "mailto:x@example.com",
      "tel:+100",
    ]) {
      await expect(tryOpenWebLink(url)).resolves.toBe(true);
    }
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/hosts",
      "t3code://thread/1",
      "itms-apps://x",
    ]) {
      await expect(tryOpenWebLink(url)).resolves.toBe(false);
    }
    expect(recorder.sent).toHaveLength(4);
  });

  it("never imports React Native Linking", () => {
    const source = NodeFS.readFileSync(NodePath.join(here, "openExternalUrl.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["']react-native["']/);
    expect(source).not.toMatch(/\bLinking\.openURL\(/);
  });
});
