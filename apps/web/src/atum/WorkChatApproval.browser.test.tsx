import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { openRelayApproval, relayApprovalTargetAtom } from "~/atum/relayApproval";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithApproval,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it.runIf(import.meta.env.VITE_ATUM_WORK_BUILD === "1").each([
  ["local approval", false, "Approve", "accept"],
  ["local denial", false, "Decline", "decline"],
  ["local Stop", false, "Stop generation", null],
  ["relay approval", true, "Approve", "accept"],
  ["relay denial", true, "Decline", "decline"],
  ["relay Stop", true, "Stop generation", null],
] as const)("routes %s to the live session in Work", async (_label, relayed, button, decision) => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const local = threadWithApproval("local");
  const relay = threadWithApproval("relayed-assistant", true);
  const thread = relayed ? relay : local;
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([local, relay], { acceptCommands: true });
  using _target = {
    [Symbol.dispose]: () => appAtomRegistry.set(relayApprovalTargetAtom, null),
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${local.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("button", { name: "Permissions: Supervised" })).toBeVisible();
  if (relayed) {
    expect(await openRelayApproval(router, relay.id, local.runs[0]!.id)).toBe(false);
    expect(await openRelayApproval(router, local.id, runId)).toBe(false);
    expect(await openRelayApproval(router, relay.id, runId)).toBe(true);
    await expect.element(page.getByText("relayed-assistant: question 0")).toBeVisible();
  }

  const action =
    decision === null
      ? page.getByRole("button", { name: button, exact: true })
      : page
          .getByRole("group", { name: "Allow a step on this Mac?" })
          .getByRole("button", { name: button });
  await userEvent.click(action);
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining(
        decision === null
          ? { type: "run.interrupt", threadId: thread.id, runId }
          : {
              type: "runtime-request.respond",
              threadId: thread.id,
              requestId: thread.runtimeRequests![0]!.id,
              decision,
            },
      ),
    ),
  );
});

it.runIf(import.meta.env.VITE_ATUM_WORK_BUILD === "1")(
  "shows Work's default permission mode and opens the native mode menu",
  async () => {
    const style = document.createElement("style");
    style.textContent = stylesheet;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const thread = threadWithHistory("default-mode", 1);
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    await page.viewport(1400, 900);
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await userEvent.click(page.getByRole("button", { name: "Permissions: Full access" }));
    await expect.element(page.getByRole("menuitemradio", { name: "Full access" })).toBeChecked();
    await expect.element(page.getByRole("menuitemradio", { name: "Supervised" })).toBeEnabled();
  },
);
