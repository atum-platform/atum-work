import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage } from "@t3tools/contracts";

import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { resolveBackgroundThreadRequest } from "../components/backgroundThreadAnnouncement";
import { resolveThreadLastVisitedAt } from "../components/Sidebar.logic";

export interface WorkAttentionCounts {
  readonly waiting: number;
  readonly finished: number;
  readonly working: number;
}

/**
 * Counts listed live threads waiting on the person, actively working, or finished unseen outside
 * the folded Settled shelf (matching sidebar visibility).
 */
export function countWorkAttention(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  liveEnvironmentIds: ReadonlySet<string>,
  localVisits: Readonly<Record<string, string>>,
): WorkAttentionCounts {
  let waiting = 0;
  let finished = 0;
  let working = 0;
  for (const thread of threads) {
    if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) continue;
    if (!liveEnvironmentIds.has(thread.environmentId)) continue;
    if (resolveBackgroundThreadRequest(thread).request !== null) {
      waiting += 1;
      continue;
    }
    if (threadRuntimeIsActive(thread.runtime)) {
      working += 1;
      continue;
    }
    if (thread.settledOverride === "settled") continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisits[key]);
    if (hasUnseenCompletion({ ...thread, lastVisitedAt })) finished += 1;
  }
  return { waiting, finished, working };
}
