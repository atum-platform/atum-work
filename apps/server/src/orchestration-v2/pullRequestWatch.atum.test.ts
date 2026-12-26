import {
  type PullRequestCheck,
  PullRequestComment,
  ThreadPullRequestWatch,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import {
  evaluatePullRequestWatch as evaluate,
  pullRequestWatchEndMessage,
} from "./pullRequestWatch.ts";

const evaluatePullRequestWatch = (
  ...args: Parameters<typeof evaluate> extends [...infer Head, number] ? Head : never
) => evaluate(...args, 0);

const STARTED = "2026-10-02T12:00:00.000Z";

const watch = (overrides: Partial<ThreadPullRequestWatch> = {}): ThreadPullRequestWatch => ({
  startedAt: STARTED,
  headSha: null,
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: STARTED,
  remarkIds: [],
  conflicting: false,
  wakes: 0,
  ...overrides,
});

const check = (name: string, status: PullRequestCheck["status"]): PullRequestCheck => ({
  name,
  status,
  description: null,
  url: `https://ci.example/${name}`,
});

type Detail = Parameters<typeof evaluatePullRequestWatch>[1];

const capabilities = (checksAlwaysReport: boolean): Detail["capabilities"] => ({
  diff: true,
  comment: true,
  actions: [],
  mergeMethods: [],
  search: false,
  review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
  reviewers: { request: false, listCandidates: false },
  checksAlwaysReport,
});

const detail = (overrides: Partial<Detail> = {}): Detail => ({
  capabilities: capabilities(true),
  headSha: "aaaaaaaaaa",
  checks: [check("lint", "success"), check("test", "pending")],
  mergeability: "mergeable",
  viewer: "agent-user",
  author: { login: "agent-user", name: null, avatarUrl: null },
  ...overrides,
});

const noRemarks: ReadonlyArray<PullRequestComment> = [];

const anHourLater = (
  first: ThreadPullRequestWatch,
  read: Detail,
): ReadonlyArray<ReadonlyArray<string>> => {
  const kinds: Array<ReadonlyArray<string>> = [];
  let current = first;
  for (let minute = 0; minute <= 60; minute += 10) {
    const { changes, next } = evaluate(current, read, noRemarks, minute * 60_000);
    kinds.push(changes.map((change) => change.kind));
    current = next;
  }
  return kinds;
};

describe("evaluatePullRequestWatch (Atum)", () => {
  it("never reports missing checks on a host where an empty list says nothing", () => {
    const silent = detail({ capabilities: capabilities(false), checks: [] });
    assert.isTrue(anHourLater(watch(), silent).every((kinds) => kinds.length === 0));
  });

  it("counts checks as pending until every one, a review bot's included, has finished", () => {
    const pending = (checks: ReadonlyArray<PullRequestCheck>, from = watch()) =>
      evaluatePullRequestWatch(from, detail({ checks }), noRemarks).next.checksPending;
    const ci = { ...check("test", "success"), required: true };
    assert.isTrue(pending([ci, check("CodeRabbit", "pending")]));
    assert.isFalse(pending([ci, check("CodeRabbit", "success")]));
    assert.isFalse(pending([ci, check("CodeRabbit", "failure")]));
    assert.isFalse(pending([ci, check("deploy", "action-required")]));
    // A failed read keeps the last answer, as does one with only an unreadable approval check.
    assert.isFalse(pending([], watch({ headSha: "aaaaaaaaaa", checksPending: false })));
    const unreadable = { ...check("approvals", "action-required"), placeholder: true };
    assert.isTrue(pending([unreadable], watch({ headSha: "aaaaaaaaaa", checksPending: true })));
  });

  it("waits a while for a new head's checks on every host", () => {
    const pushed = (checksAlwaysReport: boolean) =>
      evaluatePullRequestWatch(
        watch({ headSha: "aaaaaaaaaa", checksPending: false }),
        detail({
          headSha: "bbbbbbbbbb",
          capabilities: capabilities(checksAlwaysReport),
          checks: [],
        }),
        noRemarks,
      ).next.checksPending;
    assert.isTrue(pushed(true));
    assert.isTrue(pushed(false));

    // Once the no-checks window passes, the watch stops waiting for them.
    for (const checksAlwaysReport of [true, false]) {
      let current = watch({ headSha: "aaaaaaaaaa" });
      for (const minute of [0, 20]) {
        current = evaluate(
          current,
          detail({
            headSha: "bbbbbbbbbb",
            capabilities: capabilities(checksAlwaysReport),
            checks: [],
          }),
          noRemarks,
          minute * 60_000,
        ).next;
      }
      assert.isFalse(current.checksPending);
    }

    // A watch with no answer waits on an empty list only while the no-checks clock runs.
    const unanswered = (checksAwaitedSince: string | null) =>
      evaluatePullRequestWatch(
        watch({ headSha: "bbbbbbbbbb", checksAwaitedSince }),
        detail({ headSha: "bbbbbbbbbb", checks: [] }),
        noRemarks,
      ).next.checksPending;
    assert.isFalse(unanswered(null));
    assert.isTrue(unanswered(STARTED));
  });
});

describe("pullRequestWatchEndMessage", () => {
  const url = "https://git.cafe/pingdotgg/t3code/pull/7";
  const end = (overrides: Partial<Parameters<typeof pullRequestWatchEndMessage>[0]["detail"]>) =>
    pullRequestWatchEndMessage({
      number: 7,
      url,
      detail: { state: "merged", baseBranch: "main", ...overrides },
    });
  const mergeCommitSha = "3b2f958603a51d8c42c4ede02eee7b8cb310b2d9";

  it("says how the pull request ended, with the merge commit and merger the host reports", () => {
    const merged = end({
      mergeCommitSha,
      mergedBy: { login: "juliusmarminge", name: null, avatarUrl: null },
    });
    assert.equal(
      merged.text,
      `Pull request #7 (${url}) was merged into main by juliusmarminge as 3b2f958, so T3 Code stopped watching it.`,
    );
    assert.deepEqual(merged.notification, {
      source: { kind: "monitor" },
      outcome: "completed",
      summary: "#7: merged, stopped watching",
    });
    // GitCafe reports a merge made on GitHub without who made it.
    assert.equal(
      end({ mergeCommitSha }).text,
      `Pull request #7 (${url}) was merged into main as 3b2f958, so T3 Code stopped watching it.`,
    );

    const closed = end({ state: "closed" });
    assert.equal(
      closed.text,
      `Pull request #7 (${url}) was closed without merging, so T3 Code stopped watching it. If it is reopened, call watch_pull_request to watch it again.`,
    );
    assert.equal(closed.notification.summary, "#7: closed, stopped watching");
  });
});
