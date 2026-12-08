export { builderGoal, reviewerGoal } from "./goals.ts";
import type {
  BugfixLaneAgentResult,
  BugfixLaneArea,
  BugfixLaneRun,
  PullRequestCheck,
  PullRequestState,
} from "@t3tools/contracts";

/** The first review, then at most this many fix-and-review cycles. */
export const MAX_FIX_ROUNDS = 2;

/** Phases in which the lane still owns the run. */
export const ACTIVE_PHASES: ReadonlyArray<BugfixLaneRun["phase"]> = [
  "queued",
  "building",
  "reviewing",
  "fixing",
  "merging",
];

/** Exactly one area label routes a bug; none or both wait for a person. */
export function laneArea(labels: ReadonlyArray<string>): BugfixLaneArea | null {
  const names = new Set(labels.map((label) => label.trim().toLowerCase()));
  const frontend = names.has("frontend");
  const backend = names.has("backend");
  return frontend === backend ? null : frontend ? "frontend" : "backend";
}

export type LaneEffect =
  | { readonly type: "launch_reviewer" }
  | { readonly type: "send_builder"; readonly text: string }
  | { readonly type: "hand_to_user" }
  | { readonly type: "merge"; readonly headSha: string };

export type LaneStep =
  | { readonly ok: false; readonly message: string }
  | {
      readonly ok: true;
      readonly run: BugfixLaneRun;
      readonly effect: LaneEffect | null;
      /** Progress note for the Linear issue. */
      readonly comment: string | null;
    };

const refuse = (message: string): LaneStep => ({ ok: false, message });

function handToUser(run: BugfixLaneRun, reason: string): LaneStep {
  return {
    ok: true,
    run: { ...run, phase: "needs_user", reason, error: null },
    effect: { type: "hand_to_user" },
    comment: `Bugfix lane needs a person: ${reason}`,
  };
}

function fixRound(run: BugfixLaneRun, problem: string, instructions: string): LaneStep {
  if (run.round >= MAX_FIX_ROUNDS)
    return handToUser(run, `${problem} after ${MAX_FIX_ROUNDS} fix rounds.`);
  return {
    ok: true,
    run: { ...run, phase: "fixing", round: run.round + 1, error: null },
    effect: {
      type: "send_builder",
      text: `${instructions}\n\nFix this with new commits on the same branch. Do not rewrite or force-push earlier commits. Push, then report the new head with t3_bugfix_result, type pull_request.`,
    },
    comment: `${problem}. Fix round ${run.round + 1} of ${MAX_FIX_ROUNDS} started.`,
  };
}

/** The head a passing review approved, if it is still the run's current head. */
export function reviewedHead(run: BugfixLaneRun): string | null {
  const last = run.reviews.at(-1);
  return last !== undefined && last.verdict === "pass" && last.headSha === run.headSha
    ? last.headSha
    : null;
}

/**
 * Applies an agent's result. The caller has already checked the pull request
 * against the host for `pull_request` results.
 */
export function applyResult(
  run: BugfixLaneRun,
  result: BugfixLaneAgentResult,
  caller: "builder" | "reviewer",
  pullRequestUrl?: string,
): LaneStep {
  if (result.type === "review") {
    if (caller !== "reviewer" || run.phase !== "reviewing")
      return refuse("Only the active reviewer can submit a review.");
    if (result.headSha !== run.headSha)
      return refuse(
        `Review the pull request's current head ${run.headSha}, not ${result.headSha}.`,
      );
    if (result.verdict === "changes_required" && !result.findings.trim())
      return refuse("List the required changes in findings.");
    const reviewed = {
      ...run,
      reviews: [
        ...run.reviews,
        {
          round: run.round,
          headSha: result.headSha,
          verdict: result.verdict,
          findings: result.findings,
        },
      ],
    };
    if (result.verdict === "pass")
      return {
        ok: true,
        run: { ...reviewed, phase: "merging", error: null },
        effect: null,
        comment: `Review passed for ${result.headSha.slice(0, 12)}. Merging after the required checks pass.`,
      };
    return fixRound(
      reviewed,
      "Review found required changes",
      `The reviewer requires changes on ${result.headSha}:\n\n${result.findings}`,
    );
  }
  if (caller !== "builder") return refuse("Only the builder can submit this result.");
  if (run.phase !== "building" && run.phase !== "fixing")
    return refuse("This run is not waiting for the builder.");
  if (result.type === "not_reproduced")
    return handToUser(run, `The builder could not reproduce the bug.\n\n${result.report}`);
  if (run.pullRequest !== null && run.pullRequest.number !== result.number)
    return refuse(`Keep working on pull request #${run.pullRequest.number}.`);
  if (run.phase === "fixing" && result.headSha === run.headSha)
    return refuse("Push the fix first. The pull request head has not changed.");
  return {
    ok: true,
    run: {
      ...run,
      phase: "reviewing",
      pullRequest: { number: result.number, url: pullRequestUrl ?? run.pullRequest?.url ?? "" },
      headSha: result.headSha,
      error: null,
    },
    effect: { type: "launch_reviewer" },
    comment: `Pull request #${result.number} is ready at ${result.headSha.slice(0, 12)}. Review started.${pullRequestUrl ? `\n\n${pullRequestUrl}` : ""}`,
  };
}

export interface PullRequestStatus {
  readonly state: PullRequestState;
  readonly headSha: string | undefined;
  readonly checks: ReadonlyArray<PullRequestCheck>;
}

/** Decides the next merge step. A merge is only ever requested for the reviewed head. */
export function mergeStep(run: BugfixLaneRun, pr: PullRequestStatus): LaneStep | null {
  if (run.phase !== "merging") return null;
  if (pr.state === "merged")
    return {
      ok: true,
      run: { ...run, phase: "merged", reason: null, error: null },
      effect: null,
      comment: `Merged pull request #${run.pullRequest?.number} into its target branch.`,
    };
  if (pr.state === "closed") return handToUser(run, "The pull request was closed without merging.");
  const head = reviewedHead(run);
  if (head === null || pr.headSha !== head)
    return handToUser(
      run,
      `The pull request head changed after review (now ${pr.headSha ?? "unknown"}). It was not merged.`,
    );
  const checks = pr.checks.filter((check) => check.placeholder !== true);
  if (checks.some((check) => check.status === "action-required"))
    return handToUser(run, "A check on the pull request needs a person's approval.");
  const failed = checks.filter(
    (check) => check.status === "failure" || check.status === "cancelled",
  );
  if (failed.length > 0)
    return fixRound(
      run,
      `Checks failed (${failed.map((check) => check.name).join(", ")})`,
      `These checks failed on ${head}: ${failed.map((check) => `${check.name}${check.url ? ` (${check.url})` : ""}`).join(", ")}. Read their logs, for example with gh run view --log-failed.`,
    );
  if (checks.some((check) => check.status === "pending")) return null;
  return { ok: true, run, effect: { type: "merge", headSha: head }, comment: null };
}
