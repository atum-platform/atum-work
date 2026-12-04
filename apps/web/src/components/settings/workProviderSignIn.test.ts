import { afterEach, expect, it, vi } from "vite-plus/test";
import { copyProviderSignIn, openProviderSignIn, prepareWorkCodexSignIn } from "./workProviderSignIn";

const { openExternal, writeTextToClipboard } = vi.hoisted(() => ({
  openExternal: vi.fn(),
  writeTextToClipboard: vi.fn(),
}));
vi.mock("../../hooks/useCopyToClipboard", () => ({ writeTextToClipboard }));
vi.mock("../../localApi", () => ({ ensureLocalApi: () => ({ shell: { openExternal } }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("continues to native T3 authentication without the retired Work custody bridge", async () => {
  const prepareCodexSignIn = vi.fn().mockResolvedValue(false);
  vi.stubGlobal("window", { atumWork: { prepareCodexSignIn } });
  const startNativeAuth = vi.fn();
  if (await prepareWorkCodexSignIn()) startNativeAuth();
  expect(startNativeAuth).toHaveBeenCalledOnce();
  expect(prepareCodexSignIn).not.toHaveBeenCalled();
});

it("allows native login when the current Work host omits the retired bridge", async () => {
  vi.stubGlobal("window", { atumWork: {} });
  expect(await prepareWorkCodexSignIn()).toBe(true);
});

it.each(["codex", "claudeAgent", "antigravity"])(
  "hands %s sign-in to the Work owner view",
  async (provider) => {
    const openProviderSignInBridge = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("window", { atumWork: { openProviderSignIn: openProviderSignInBridge } });
    const url = "https://example.test/oauth";
    await openProviderSignIn(provider, url);
    expect(openProviderSignInBridge).toHaveBeenCalledWith(provider, url);
    expect(openExternal).not.toHaveBeenCalled();
  },
);

it("keeps native T3 sign-in routing outside Work", async () => {
  vi.stubGlobal("window", {});
  const url = "https://auth.openai.com/";
  expect(await prepareWorkCodexSignIn()).toBe(true);
  await openProviderSignIn("codex", url);
  expect(openExternal).toHaveBeenCalledWith(url);
});

it("copies the Antigravity link through the embedded host without calling the web clipboard", async () => {
  const copyAntigravitySignIn = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("window", { atumWork: { copyAntigravitySignIn } });
  const url = "https://example.test/sign-in";
  await copyProviderSignIn("antigravity", url);
  expect(copyAntigravitySignIn).toHaveBeenCalledExactlyOnceWith(url);
  expect(writeTextToClipboard).not.toHaveBeenCalled();

  copyAntigravitySignIn.mockResolvedValue(false);
  await expect(copyProviderSignIn("antigravity", url)).rejects.toThrow(
    "Work could not copy provider sign-in.",
  );
  expect(writeTextToClipboard).not.toHaveBeenCalled();
});

it.each([
  ["antigravity", {}],
  ["codex", { copyAntigravitySignIn: vi.fn() }],
  ["antigravity", undefined],
] as const)(
  "keeps the browser copy path for %s when the bridge is inapplicable",
  async (provider, bridge) => {
    vi.stubGlobal("window", { atumWork: bridge });
    const url = "https://example.test/sign-in";
    writeTextToClipboard.mockResolvedValue(true);
    await copyProviderSignIn(provider, url);
    expect(writeTextToClipboard).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({ target: "Provider sign-in link" }),
    );
  },
);
