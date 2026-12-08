import { describe, expect, it } from "vite-plus/test";
import { ProjectId, ThreadId, type BugfixLaneRun } from "@t3tools/contracts";
import { applyResult, laneArea, mergeStep, type PullRequestStatus } from "./lane.ts";

const head = "a".repeat(40);
const pushed = "b".repeat(40);
const run = (overrides: Partial<BugfixLaneRun> = {}): BugfixLaneRun => ({
  id: "bugfix:issue",
  projectId: ProjectId.make("platform"),
  issueId: "issue",
  issueIdentifier: "REC-1",
  issueUrl: "https://linear.app/acme/issue/REC-1",
  title: "Bug",
  area: "frontend",
  phase: "building",
  round: 0,
  builderThreadId: ThreadId.make("builder"),
  reviewerThreadIds: [],
  pullRequest: null,
  headSha: null,
  reviews: [],
  reason: null,
  error: null,
  createdAt: "2026-12-08T00:00:00Z",
  updatedAt: "2026-12-08T00:00:00Z",
  ...overrides,
});
const reviewing = run({
  phase: "reviewing",
  pullRequest: { number: 7, url: "https://github.com/acme/app/pull/7" },
  headSha: head,
  reviewerThreadIds: [ThreadId.make("reviewer")],
});
const passed = {
  ...reviewing,
  phase: "merging" as const,
  reviews: [{ round: 0, headSha: head, verdict: "pass" as const, findings: "" }],
};
const pr = (overrides: Partial<PullRequestStatus> = {}): PullRequestStatus => ({
  state: "open",
  headSha: head,
  checks: [{ name: "PR prepared", status: "success", description: null, url: null }],
  ...overrides,
});
const changes = {
  type: "review",
  headSha: head,
  verdict: "changes_required",
  findings: "Fix it",
} as const;

describe("bugfix lane", () => {
  it("routes only bugs with exactly one area label", () => {
    expect(laneArea(["Bug", "Frontend"])).toBe("frontend");
    expect(laneArea(["backend"])).toBe("backend");
    expect(laneArea(["frontend", "backend"])).toBeNull();
    expect(laneArea(["Bug"])).toBeNull();
  });

  it("merges only the head a passing review recorded", () => {
    expect(mergeStep(passed, pr())).toMatchObject({ effect: { type: "merge", headSha: head } });
    expect(mergeStep(passed, pr({ headSha: pushed }))).toMatchObject({
      run: { phase: "needs_user" },
      effect: { type: "hand_to_user" },
    });
    const unreviewed = {
      ...passed,
      reviews: [{ ...passed.reviews[0]!, verdict: "changes_required" as const }],
    };
    expect(mergeStep(unreviewed, pr())).toMatchObject({ effect: { type: "hand_to_user" } });
    expect(
      mergeStep(
        passed,
        pr({ checks: [{ name: "CI", status: "pending", description: null, url: null }] }),
      ),
    ).toBeNull();
  });

  it("refuses a review of a head other than the current one", () => {
    expect(applyResult(reviewing, { ...changes, headSha: pushed }, "reviewer")).toMatchObject({
      ok: false,
    });
    expect(applyResult(reviewing, { ...changes, verdict: "pass" }, "builder")).toMatchObject({
      ok: false,
    });
  });

  it("hands the chat to the user once findings remain after two fix rounds", () => {
    let current = reviewing;
    for (const round of [1, 2]) {
      const step = applyResult(current, { ...changes, headSha: current.headSha! }, "reviewer");
      expect(step).toMatchObject({
        ok: true,
        run: { phase: "fixing", round },
        effect: { type: "send_builder" },
      });
      if (!step.ok) throw new Error(step.message);
      const fixed = applyResult(
        step.run,
        { type: "pull_request", number: 7, headSha: round === 1 ? pushed : "c".repeat(40) },
        "builder",
      );
      expect(fixed).toMatchObject({
        ok: true,
        run: { phase: "reviewing" },
        effect: { type: "launch_reviewer" },
      });
      if (!fixed.ok) throw new Error(fixed.message);
      current = fixed.run;
    }
    expect(
      applyResult(current, { ...changes, headSha: current.headSha! }, "reviewer"),
    ).toMatchObject({
      ok: true,
      run: { phase: "needs_user", round: 2 },
      effect: { type: "hand_to_user" },
    });
  });

  it("counts a failed check after a pass as a fix round", () => {
    const failed = pr({
      checks: [{ name: "Workflow trust", status: "failure", description: null, url: null }],
    });
    expect(mergeStep(passed, failed)).toMatchObject({ run: { phase: "fixing", round: 1 } });
    expect(mergeStep({ ...passed, round: 2 }, failed)).toMatchObject({
      run: { phase: "needs_user" },
    });
  });

  it("stops at not reproduced and finishes when the pull request merged", () => {
    expect(
      applyResult(run(), { type: "not_reproduced", report: "Tried twice" }, "builder"),
    ).toMatchObject({
      ok: true,
      run: { phase: "needs_user" },
      effect: { type: "hand_to_user" },
    });
    expect(mergeStep(passed, pr({ state: "merged" }))).toMatchObject({
      run: { phase: "merged" },
      effect: null,
    });
  });
});
