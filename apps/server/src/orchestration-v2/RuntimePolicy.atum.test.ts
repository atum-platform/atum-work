import { ProviderDriverKind } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import * as RuntimePolicy from "../atum/unattendedPolicy.ts";

it("admits Claude, Codex, and Antigravity (>= 1.5.8) for unattended launch while refusing older or unverified runtimes", () => {
  for (const driver of ["claudeAgent", "codex", "antigravity"] as const) {
    assert.isUndefined(RuntimePolicy.unattendedProviderRefusal(ProviderDriverKind.make(driver)));
  }
  assert.isUndefined(
    RuntimePolicy.unattendedProviderRefusal(ProviderDriverKind.make("antigravity"), "1.5.8"),
  );
  assert.isUndefined(
    RuntimePolicy.unattendedProviderRefusal(ProviderDriverKind.make("antigravity"), "1.5.26"),
  );
  const oldAntigravity = RuntimePolicy.unattendedProviderRefusal(
    ProviderDriverKind.make("antigravity"),
    "1.5.7",
  );
  assert.isString(oldAntigravity);
  assert.include(oldAntigravity ?? "", "1.5.8");
  for (const driver of ["cursor", "acp", "opencode", "pi", undefined] as const) {
    const refusal = RuntimePolicy.unattendedProviderRefusal(
      driver === undefined ? undefined : ProviderDriverKind.make(driver),
    );
    assert.isString(refusal);
    assert.include(refusal ?? "", "verified isolation");
  }
});
