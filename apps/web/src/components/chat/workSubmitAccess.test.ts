import { describe, expect, it, vi } from "vite-plus/test";

import { createModelSelection } from "@t3tools/shared/model";
import { ProviderInstanceId } from "@t3tools/contracts";
import {
  checkWorkSubmitAccess,
  readWorkProtonsAction,
  submitWorkLearning,
} from "./workSubmitAccess";

describe("Work composer handoff", () => {
  const input = {
    threadId: "draft",
    requestId: "send",
    text: "Remember this format.",
    modelSelection: createModelSelection(ProviderInstanceId.make("codex"), "fixture"),
  };
  const context = { work: true, draft: true, supported: true };
  const readModelAccess = async () => "allowed" as const;
  const attachments = [
    {
      type: "file",
      id: "pending-report",
      name: "Report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 80,
    },
    {
      type: "image",
      id: "pending-image",
      name: "Chart.png",
      mimeType: "image/png",
      sizeBytes: 80,
    },
  ] as const;

  it("does not intercept new Scratch drafts with or without attachments", () => {
    const submitLearning = vi.fn(async () => ({
      status: "started" as const,
      threadId: "work-learning-session",
    }));
    const prepareAttachments = vi.fn(async () => attachments);
    const bridge = { readModelAccess, submitLearning, supportsLearningAttachments: true };

    expect(submitWorkLearning(input, context, bridge)).toBeUndefined();
    expect(submitWorkLearning(input, { ...context, prepareAttachments }, bridge)).toBeUndefined();
    expect(submitLearning).not.toHaveBeenCalled();
    expect(prepareAttachments).not.toHaveBeenCalled();
  });

  it("does not intercept work-learning follow-ups regardless of attachments, running state, or bridge", () => {
    const bound = { ...input, threadId: "work-learning-session" };
    const submitLearning = vi.fn(async () => ({
      status: "started" as const,
      threadId: bound.threadId,
    }));
    const prepareAttachments = vi.fn(async () => attachments);
    const bridge = { readModelAccess, submitLearning, supportsLearningAttachments: true };

    expect(submitWorkLearning(bound, { ...context, draft: false }, bridge)).toBeUndefined();
    expect(
      submitWorkLearning(bound, { ...context, draft: false, running: true }, bridge),
    ).toBeUndefined();
    expect(
      submitWorkLearning(bound, { ...context, draft: false, prepareAttachments }, bridge),
    ).toBeUndefined();
    expect(
      submitWorkLearning(
        bound,
        { ...context, draft: false, running: true, prepareAttachments },
        bridge,
      ),
    ).toBeUndefined();
    expect(submitWorkLearning(bound, { ...context, draft: false }, undefined)).toBeUndefined();
    expect(submitLearning).not.toHaveBeenCalled();
    expect(prepareAttachments).not.toHaveBeenCalled();
  });
});

describe("Work submit access", () => {
  it("does not read access for another provider", () => {
    const readModelAccess = vi.fn();
    expect(checkWorkSubmitAccess(["codex"], { readModelAccess })).toBeUndefined();
    expect(readModelAccess).not.toHaveBeenCalled();
  });

  it("reads once for a selection that includes the managed provider", async () => {
    const readModelAccess = vi.fn(async () => "allowed" as const);
    await expect(
      checkWorkSubmitAccess(["codex", "atum-managed", "atum-managed"], { readModelAccess }),
    ).resolves.toBeNull();
    expect(readModelAccess).toHaveBeenCalledOnce();
  });

  it("refuses an empty balance and fails closed if the bridge cannot answer", async () => {
    const denied = await checkWorkSubmitAccess(["atum-managed"], {
      readModelAccess: async () => "empty",
    });
    const offline = await checkWorkSubmitAccess(["atum-managed"], {
      readModelAccess: async () => {
        throw new Error("offline");
      },
    });
    expect(denied).toBeTruthy();
    expect(offline).toBeTruthy();
    expect(offline).not.toEqual(denied);
    await expect(checkWorkSubmitAccess(["atum-managed"], undefined)).resolves.toBe(offline);
  });
});

describe("Work out-of-Protons action", () => {
  const readModelAccess = async () => "empty" as const;
  const refusal = async (bridge: Parameters<typeof checkWorkSubmitAccess>[1]) =>
    (await checkWorkSubmitAccess(["atum-managed"], bridge)) ?? null;

  it("offers the top-up action only for the out-of-Protons line", async () => {
    const openProtons = vi.fn(async () => true);
    const bridge = { readModelAccess, openProtons };
    const denied = await refusal(bridge);
    const offline = await refusal(undefined);

    expect(readWorkProtonsAction(offline, bridge)).toBeNull();
    expect(readWorkProtonsAction("Turn failed", bridge)).toBeNull();
    expect(readWorkProtonsAction(null, bridge)).toBeNull();

    const action = readWorkProtonsAction(denied, bridge);
    expect(action).toBeTypeOf("function");
    action?.();
    expect(openProtons).toHaveBeenCalledOnce();
  });

  it("shows no action when the bridge cannot open the top-up page", async () => {
    const denied = await refusal({ readModelAccess });
    expect(readWorkProtonsAction(denied, { readModelAccess })).toBeNull();
    expect(readWorkProtonsAction(denied, undefined)).toBeNull();
  });

  it("swallows a rejected open so the click never throws", async () => {
    const openProtons = vi.fn(async () => {
      throw new Error("closed");
    });
    const denied = await refusal({ readModelAccess });
    expect(() => readWorkProtonsAction(denied, { readModelAccess, openProtons })?.()).not.toThrow();
    await vi.waitFor(() => expect(openProtons).toHaveBeenCalledOnce());
  });
});
