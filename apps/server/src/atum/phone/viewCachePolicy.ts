import { phoneViewsEqual, type PhoneViewRevision } from "./viewRevision.ts";

/** Maximum age of a cached view since that view's own last successful verification (§6.4, §10). */
export const PHONE_VIEW_MAX_AGE_MS = 90_000;

export interface PhoneViewCacheKey {
  readonly account: string;
  readonly phoneId: string;
  readonly deviceServiceId: string;
  readonly enrollmentEpoch: number;
  readonly grantGeneration: number;
  readonly view: PhoneViewRevision;
}

export type PhoneViewId =
  | { readonly kind: "list"; readonly macId: string; readonly group: string }
  | { readonly kind: "detail"; readonly macId: string; readonly threadId: string };

export function phoneViewCacheKeysEqual(
  left: PhoneViewCacheKey,
  right: PhoneViewCacheKey,
): boolean {
  return (
    left.account === right.account &&
    left.phoneId === right.phoneId &&
    left.deviceServiceId === right.deviceServiceId &&
    left.enrollmentEpoch === right.enrollmentEpoch &&
    left.grantGeneration === right.grantGeneration &&
    phoneViewsEqual(left.view, right.view)
  );
}

function serializeViewId(id: PhoneViewId): string {
  return id.kind === "list" ? `list:${id.macId}:${id.group}` : `detail:${id.macId}:${id.threadId}`;
}

export interface CachedListViewEntry<Row, Counts> {
  readonly key: PhoneViewCacheKey;
  readonly verifiedAtMs: number;
  readonly counts: Counts;
  readonly firstPage: ReadonlyArray<Row>;
  readonly laterPages: ReadonlyArray<ReadonlyArray<Row>>;
  readonly nextCursor: string | null;
}

export interface CachedDetailViewEntry<Detail> {
  readonly key: PhoneViewCacheKey;
  readonly verifiedAtMs: number;
  readonly detail: Detail;
  readonly eventsCursor: string | null;
}

/**
 * In-memory per-view cache enforcing the 90-second max age (§6.4, §10) and retiring later list
 * pages on every first-page refresh (§6.3). Unrelated views/Macs never renew `verifiedAtMs`.
 */
export class PhoneViewCache<Row = unknown, Counts = unknown, Detail = unknown> {
  private readonly listEntries = new Map<string, CachedListViewEntry<Row, Counts>>();
  private readonly detailEntries = new Map<string, CachedDetailViewEntry<Detail>>();
  private readonly nowMs: () => number;
  private readonly maxAgeMs: number;

  constructor(options: { readonly nowMs?: () => number; readonly maxAgeMs?: number } = {}) {
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.maxAgeMs = options.maxAgeMs ?? PHONE_VIEW_MAX_AGE_MS;
  }

  /**
   * Apply a freshly computed first-page list answer. Always replaces first page + counts and
   * retires every later page (§6.3, §9.1, §10).
   */
  applyListFirstPage(input: {
    readonly macId: string;
    readonly group: string;
    readonly key: PhoneViewCacheKey;
    readonly counts: Counts;
    readonly rows: ReadonlyArray<Row>;
    readonly nextCursor: string | null;
  }): CachedListViewEntry<Row, Counts> {
    const entry: CachedListViewEntry<Row, Counts> = {
      key: input.key,
      verifiedAtMs: this.nowMs(),
      counts: input.counts,
      firstPage: input.rows,
      laterPages: [],
      nextCursor: input.nextCursor,
    };
    this.listEntries.set(
      serializeViewId({ kind: "list", macId: input.macId, group: input.group }),
      entry,
    );
    return entry;
  }

  /**
   * Append a later list page ONLY if the view key still matches and the view has not expired.
   * Does NOT renew `verifiedAtMs` (only a fresh first-page answer renews a list, §10).
   */
  appendListLaterPage(input: {
    readonly macId: string;
    readonly group: string;
    readonly key: PhoneViewCacheKey;
    readonly rows: ReadonlyArray<Row>;
    readonly nextCursor: string | null;
  }): boolean {
    const id = serializeViewId({ kind: "list", macId: input.macId, group: input.group });
    const existing = this.listEntries.get(id);
    if (existing === undefined) return false;
    if (this.isExpired(existing.verifiedAtMs)) {
      this.listEntries.delete(id);
      return false;
    }
    if (!phoneViewCacheKeysEqual(existing.key, input.key)) {
      return false;
    }
    this.listEntries.set(id, {
      ...existing,
      laterPages: [...existing.laterPages, input.rows],
      nextCursor: input.nextCursor,
    });
    return true;
  }

  getListView(macId: string, group: string): CachedListViewEntry<Row, Counts> | null {
    const id = serializeViewId({ kind: "list", macId, group });
    const entry = this.listEntries.get(id);
    if (entry === undefined) return null;
    if (this.isExpired(entry.verifiedAtMs)) {
      this.listEntries.delete(id);
      return null;
    }
    return entry;
  }

  /** Store a fresh detail snapshot answer; sets verifiedAtMs for this view only. */
  applyDetail(input: {
    readonly macId: string;
    readonly threadId: string;
    readonly key: PhoneViewCacheKey;
    readonly detail: Detail;
    readonly eventsCursor: string | null;
  }): CachedDetailViewEntry<Detail> {
    const entry: CachedDetailViewEntry<Detail> = {
      key: input.key,
      verifiedAtMs: this.nowMs(),
      detail: input.detail,
      eventsCursor: input.eventsCursor,
    };
    this.detailEntries.set(
      serializeViewId({ kind: "detail", macId: input.macId, threadId: input.threadId }),
      entry,
    );
    return entry;
  }

  /**
   * Renew a detail view on a successful events answer (including an empty one) for THAT SAME view
   * and key (§10). Returns false and drops if key mismatched or expired.
   */
  renewDetailFromEvents(input: {
    readonly macId: string;
    readonly threadId: string;
    readonly key: PhoneViewCacheKey;
    readonly eventsCursor: string | null;
    readonly updatedDetail?: Detail;
  }): boolean {
    const id = serializeViewId({ kind: "detail", macId: input.macId, threadId: input.threadId });
    const existing = this.detailEntries.get(id);
    if (existing === undefined) return false;
    if (this.isExpired(existing.verifiedAtMs)) {
      this.detailEntries.delete(id);
      return false;
    }
    if (!phoneViewCacheKeysEqual(existing.key, input.key)) {
      return false;
    }
    this.detailEntries.set(id, {
      ...existing,
      verifiedAtMs: this.nowMs(),
      eventsCursor: input.eventsCursor,
      detail: input.updatedDetail ?? existing.detail,
    });
    return true;
  }

  getDetailView(macId: string, threadId: string): CachedDetailViewEntry<Detail> | null {
    const id = serializeViewId({ kind: "detail", macId, threadId });
    const entry = this.detailEntries.get(id);
    if (entry === undefined) return null;
    if (this.isExpired(entry.verifiedAtMs)) {
      this.detailEntries.delete(id);
      return null;
    }
    return entry;
  }

  clearView(viewId: PhoneViewId): void {
    const id = serializeViewId(viewId);
    if (viewId.kind === "list") this.listEntries.delete(id);
    else this.detailEntries.delete(id);
  }

  clearAll(): void {
    this.listEntries.clear();
    this.detailEntries.clear();
  }

  private isExpired(verifiedAtMs: number): boolean {
    return this.nowMs() - verifiedAtMs > this.maxAgeMs;
  }
}
