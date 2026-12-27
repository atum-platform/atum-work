import { Atom } from "effect/reactivity";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { createEnvironmentThreadShellAtoms as createUpstreamEnvironmentThreadShellAtoms } from "./threadShell.ts";
import { NO_HIDDEN_THREADS } from "./threadTagFilter.ts";

export * from "./threadShell.ts";

const arrayElementsEqual = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

const shellKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

/**
 * Wraps upstream `createEnvironmentThreadShellAtoms` so `hidden === true` threads are omitted from
 * sidebar/picker lists while remaining point-readable via `threadShellAtom`, and delegated tasks
 * whose parent is `hidden === true` stay listed on their own.
 */
export function createEnvironmentThreadShellAtoms(
  input: Parameters<typeof createUpstreamEnvironmentThreadShellAtoms>[0],
): ReturnType<typeof createUpstreamEnvironmentThreadShellAtoms> {
  const base = createUpstreamEnvironmentThreadShellAtoms(input);

  let previousHiddenThreadKeys: ReadonlySet<string> = NO_HIDDEN_THREADS;
  const hiddenThreadKeysAtom = Atom.make((get) => {
    const upstream = get(base.hiddenThreadKeysAtom);
    const shells = get(base.threadShellsAtom);
    let merged: Set<string> | null = null;
    for (const thread of shells) {
      const raw = get(base.environmentThreadIndexAtom(thread.environmentId)).get(thread.id);
      if (raw?.hidden === true) {
        const key = shellKey(thread);
        if (!upstream.has(key)) {
          merged ??= new Set(upstream);
          merged.add(key);
        }
      }
    }
    const next = merged ?? upstream;
    if (
      next.size === previousHiddenThreadKeys.size &&
      [...next].every((key) => previousHiddenThreadKeys.has(key))
    ) {
      return previousHiddenThreadKeys;
    }
    previousHiddenThreadKeys = next;
    return next;
  }).pipe(Atom.withLabel("atum-environment-hidden-thread-keys"));

  const visibleThreadShellsAtom = Atom.make((get) => {
    const threads = get(base.visibleThreadShellsAtom);
    const hidden = get(hiddenThreadKeysAtom);
    if (hidden.size === 0) return threads;
    return threads.filter((thread) => !hidden.has(shellKey(thread)));
  }).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("atum-environment-visible-thread-shell-list"),
  );

  const quietThreadShellsAtom = Atom.make((get) => {
    const threads = get(base.quietThreadShellsAtom);
    const hidden = get(hiddenThreadKeysAtom);
    if (hidden.size === 0) return threads;
    return threads.filter((thread) => !hidden.has(shellKey(thread)));
  }).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("atum-environment-quiet-thread-shell-list"),
  );

  let previousDelegatedUnderParent: ReadonlySet<string> = new Set();
  const delegatedUnderParentAtom = Atom.make((get) => {
    const upstream = get(base.delegatedUnderParentAtom);
    if (upstream.size === 0) {
      previousDelegatedUnderParent = upstream;
      return upstream;
    }
    let next: Set<string> | null = null;
    for (const thread of get(base.threadShellsAtom)) {
      const key = shellKey(thread);
      if (!upstream.has(key)) continue;
      const parent = thread.delegatedFrom;
      if (parent === undefined) continue;
      const parentThread = get(base.environmentThreadIndexAtom(parent.environmentId)).get(
        parent.threadId,
      );
      if (parentThread?.hidden === true) {
        next ??= new Set(upstream);
        next.delete(key);
      }
    }
    const resolved = next ?? upstream;
    if (
      resolved.size === previousDelegatedUnderParent.size &&
      [...resolved].every((key) => previousDelegatedUnderParent.has(key))
    ) {
      return previousDelegatedUnderParent;
    }
    previousDelegatedUnderParent = resolved;
    return resolved;
  }).pipe(Atom.withLabel("atum-environment-delegated-under-parent"));

  const wrapNavigationList = (
    upstreamAtom: typeof base.navigationThreadShellsAtom,
    label: string,
  ) =>
    Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
      const upstream = get(upstreamAtom);
      const hidden = get(hiddenThreadKeysAtom);
      const underParent = get(delegatedUnderParentAtom);
      const upstreamUnderParent = get(base.delegatedUnderParentAtom);

      const freedKeys: Array<string> = [];
      for (const key of upstreamUnderParent) {
        if (!underParent.has(key) && !hidden.has(key)) {
          freedKeys.push(key);
        }
      }

      if (hidden.size === 0 && freedKeys.length === 0) return upstream;
      const seen = new Set<string>();
      const next: EnvironmentThreadShell[] = [];
      for (const thread of upstream) {
        const key = shellKey(thread);
        if (hidden.has(key)) continue;
        seen.add(key);
        next.push(thread);
      }
      if (freedKeys.length > 0) {
        const freedSet = new Set(freedKeys);
        for (const thread of get(base.threadShellsAtom)) {
          const key = shellKey(thread);
          if (!freedSet.has(key) || seen.has(key) || thread.archivedAt !== null) continue;
          seen.add(key);
          next.push(thread);
        }
      }
      return next;
    }).pipe(Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>), Atom.withLabel(label));

  const liveNavigationThreadShellsAtom = wrapNavigationList(
    base.liveNavigationThreadShellsAtom,
    "atum-environment-live-navigation-thread-shells",
  );
  const navigationThreadShellsAtom = wrapNavigationList(
    base.navigationThreadShellsAtom,
    "atum-environment-navigation-thread-shells",
  );

  return {
    ...base,
    hiddenThreadKeysAtom,
    visibleThreadShellsAtom,
    quietThreadShellsAtom,
    delegatedUnderParentAtom,
    liveNavigationThreadShellsAtom,
    navigationThreadShellsAtom,
  };
}
