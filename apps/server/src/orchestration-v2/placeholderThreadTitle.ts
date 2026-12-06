// An agent may create a thread with neither a title nor a prompt; its name is then a placeholder
// that the first message should replace, unlike a title the caller chose.
export const placeholderThreadTitle = (parentTitle: string, index: number): string =>
  `${parentTitle} thread ${index + 1}`;

export const isPlaceholderThreadTitle = (title: string): boolean => / thread \d+$/u.test(title);

// A thread's untitled names: the client's empty-thread title, and the name Work document starters
// used before they launched with it. The first message replaces either one.
export const UNTITLED_THREAD_TITLE = "New thread";
export const LEGACY_WORK_STARTER_THREAD_TITLE = "Untitled";
const UNTITLED_THREAD_TITLES = new Set([UNTITLED_THREAD_TITLE, LEGACY_WORK_STARTER_THREAD_TITLE]);

export const isUntitledThreadTitle = (title: string): boolean =>
  UNTITLED_THREAD_TITLES.has(title.trim());
