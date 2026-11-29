/**
 * Work mode, Cowork-style (owner 2026-11-28): sessions grouped by project, a time-of-day greeting.
 * Pure pieces, so the rules are tested without a renderer.
 */

/** Work mode groups the list by project: T3's own folder sidebar, on for Work whatever the Labs toggle says. */
export function workProjectFoldersOn(
  labsFolders: boolean,
  isWorkBuild: boolean,
  mode: "work" | "code",
): boolean {
  return labsFolders || (isWorkBuild && mode === "work");
}

type WorkGreeting = "morning" | "afternoon" | "evening";

/** The greeting over Work's home, by the reader's local hour (0–23). */
export function workGreeting(hour: number): WorkGreeting {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

/** A few short lines per part of the day; `greet` is the plain "Good …" and the only one that names the reader. */
const WORK_GREETING_LINES = {
  morning: ["morning.greet", "morning.first", "morning.start"],
  afternoon: ["afternoon.greet", "afternoon.next", "afternoon.back"],
  evening: ["evening.greet", "evening.left", "evening.wind"],
} as const satisfies Record<WorkGreeting, readonly string[]>;

export type WorkGreetingLine = (typeof WORK_GREETING_LINES)[WorkGreeting][number];

export interface WorkGreetingPick {
  readonly line: WorkGreetingLine;
  /** The reader's first name, only on the line that greets by name and only when Work knows it. */
  readonly name: string | null;
}

/**
 * The home's greeting: the part of the day by local hour, one of its lines by `seed` (0 ≤ seed < 1,
 * drawn once when the home opens), and the first word of `displayName` when there is one.
 */
export function pickWorkGreeting(
  hour: number,
  seed: number,
  displayName?: string | null,
): WorkGreetingPick {
  const lines = WORK_GREETING_LINES[workGreeting(hour)];
  const index = Math.min(lines.length - 1, Math.max(0, Math.floor(seed * lines.length)));
  const line = lines[index]!;
  const firstName = displayName?.trim().split(/\s+/u)[0] ?? "";
  return { line, name: line.endsWith(".greet") && firstName ? firstName : null };
}

/** When the home opened, for the greeting: which home (its draft), the local hour and the line's seed. */
export interface WorkGreetingOpening {
  readonly key: string;
  readonly hour: number;
  readonly seed: number;
}

/**
 * The greeting keeps its line while the same home stays open, remounts included; a new home, or the
 * same one met again in another part of the day, draws afresh.
 */
export function workGreetingOpening(
  previous: WorkGreetingOpening | null,
  key: string,
  hour: number,
  seed: number,
): WorkGreetingOpening {
  if (previous && previous.key === key && workGreeting(previous.hour) === workGreeting(hour)) {
    return previous;
  }
  return { key, hour, seed };
}
