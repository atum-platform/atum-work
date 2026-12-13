// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous SHA-256 digest over canonical visibility rows.
import * as NodeCrypto from "node:crypto";

import type { ThreadVisibilityFieldsSnapshot } from "./visibilityClock.ts";

/**
 * Comparable view revision carried in every answer, embedded in every cursor, and part of
 * the phone's cache key (§6.4).
 */
export interface PhoneViewRevision {
  /** Random UUID per server process. */
  readonly epoch: string;
  /** Visibility authority generation. */
  readonly settings: number;
  /** Desktop scope generation. */
  readonly scope: number;
  /** Monotonic process-lifetime visibility transition revision (§6.2 edit 3, §6.4). */
  readonly rev: number;
  /** SHA-256 hex digest over the canonical narrow rows of the chain (detail) or eligible set (list). */
  readonly vis: string;
}

export function phoneViewsEqual(left: PhoneViewRevision, right: PhoneViewRevision): boolean {
  return (
    left.epoch === right.epoch &&
    left.settings === right.settings &&
    left.scope === right.scope &&
    left.rev === right.rev &&
    left.vis === right.vis
  );
}

export interface CanonicalVisibilityRowInput extends ThreadVisibilityFieldsSnapshot {
  readonly threadId: string;
}

/**
 * Deterministic SHA-256 hex digest over sorted narrow visibility rows.
 */
export function computeVisibilityRowsHash(
  rows: ReadonlyArray<CanonicalVisibilityRowInput>,
): string {
  const sorted = [...rows].toSorted((a, b) => a.threadId.localeCompare(b.threadId));
  const canonical = sorted.map((row) => ({
    archivedAt: row.archivedAt,
    cloudBrowserRelay: row.cloudBrowserRelay,
    delegatedFromThreadId: row.delegatedFromThreadId,
    deletedAt: row.deletedAt,
    forkedFromRunId: row.forkedFromRunId,
    forkedFromThreadId: row.forkedFromThreadId,
    forkedFromType: row.forkedFromType,
    guestSharePresent: row.guestSharePresent,
    hidden: row.hidden,
    parentThreadId: row.parentThreadId,
    projectId: row.projectId,
    relationshipToParent: row.relationshipToParent,
    sideChat: row.sideChat,
    tags: row.tags,
    threadId: row.threadId,
    workflowStep: row.workflowStep,
  }));
  return NodeCrypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
