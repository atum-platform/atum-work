import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, RunId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { Atom } from "effect/reactivity";
import type { AppRouter } from "../router";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "../state/environments";
import { readEnvironmentScope } from "../state/session";
import { environmentThreadShells } from "../state/threads";
import { buildThreadRouteParams } from "../threadRoutes";

export const relayApprovalTargetAtom = Atom.make<{ threadKey: string; runId: RunId } | null>(
  null,
).pipe(Atom.keepAlive);

export function relayApprovalRun(
  shell: EnvironmentThreadShell | null,
  target: { threadKey: string; runId: RunId } | null,
): RunId | undefined {
  if (!shell || !target || shell.deletedAt !== null || shell.archivedAt !== null) return;
  const ref = scopeThreadRef(shell.environmentId, shell.id);
  if (scopedThreadKey(ref) !== target.threadKey) return;
  const runId = shell.source.activeRunId ?? shell.source.latestRunId;
  return runId === target.runId ? target.runId : undefined;
}

/** Review only the operation the signed-in desktop opened, on its own Work runtime. */
export async function openRelayApproval(router: AppRouter, threadId: string, runId: string) {
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    return false;
  }
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref));
  const target = { threadKey: scopedThreadKey(ref), runId: RunId.make(runId) };
  const status = shell?.runtime?.status;
  if (!shell?.hasPendingApprovals || (status !== "waiting" && status !== "running")) return false;
  if (!relayApprovalRun(shell, target)) return false;
  appAtomRegistry.set(relayApprovalTargetAtom, target);
  await router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  return true;
}
