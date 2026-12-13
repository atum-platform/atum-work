/**
 * Per-table read instrumentation for R-U3 refusal proofs (§6.3).
 * Zero overhead when no collector is active.
 */
export type InstrumentedReadTable =
  | "turnItems"
  | "runs"
  | "providerThreads"
  | "runtimeRequests"
  | "sourceThreads"
  | "ensureTranscript"
  | "getThreadShell";

export interface ProjectionReadCounts {
  readonly turnItems: number;
  readonly runs: number;
  readonly providerThreads: number;
  readonly runtimeRequests: number;
  readonly sourceThreads: number;
  readonly ensureTranscript: number;
  readonly getThreadShell: number;
}

export interface ProjectionReadCounterCollector {
  readonly counts: () => ProjectionReadCounts;
  readonly reset: () => void;
  readonly dispose: () => void;
}

interface MutableReadCounts {
  turnItems: number;
  runs: number;
  providerThreads: number;
  runtimeRequests: number;
  sourceThreads: number;
  ensureTranscript: number;
  getThreadShell: number;
}

const activeCollectors = new Set<MutableReadCounts>();

export function recordInstrumentedRead(table: InstrumentedReadTable, count = 1): void {
  if (activeCollectors.size === 0 || count <= 0) return;
  for (const collector of activeCollectors) {
    collector[table] += count;
  }
}

export function createReadCounterCollector(): ProjectionReadCounterCollector {
  const counts: MutableReadCounts = {
    turnItems: 0,
    runs: 0,
    providerThreads: 0,
    runtimeRequests: 0,
    sourceThreads: 0,
    ensureTranscript: 0,
    getThreadShell: 0,
  };
  activeCollectors.add(counts);
  return {
    counts: () => ({ ...counts }),
    reset: () => {
      counts.turnItems = 0;
      counts.runs = 0;
      counts.providerThreads = 0;
      counts.runtimeRequests = 0;
      counts.sourceThreads = 0;
      counts.ensureTranscript = 0;
      counts.getThreadShell = 0;
    },
    dispose: () => {
      activeCollectors.delete(counts);
    },
  };
}
