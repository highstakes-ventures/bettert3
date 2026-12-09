import type {
  BetterT3WorkflowRun,
  WorkflowTicket,
  WorkflowDependencyEvidence,
  WorkflowDelayDuration,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { preparationGoal, implementationGoal } from "./goals.ts";

const ticketTypeNames = new Set([
  "Feature",
  "Bug",
  "Maintenance / Improvement",
  "Content",
  "Campaign",
  "Market research",
]);

/** Ticket types are native Linear labels; other labels remain independent. */
export function ticketType(labels: ReadonlyArray<{ id: string; name: string }>) {
  const types = labels.filter((label) => ticketTypeNames.has(label.name));
  return types.length === 1 ? types[0] : undefined;
}

/** The runtime supplies its durable, idempotent task launch operation. */
export function prepare<A, E, R>(
  request: string,
  launch: (goal: string) => Effect.Effect<A, E, R>,
) {
  return launch(`${preparationGoal}\n\nRequest:\n${request}`);
}

export function implement<A, E, R>(
  ticket: WorkflowTicket,
  launch: (goal: string) => Effect.Effect<A, E, R>,
) {
  return launch(
    `${implementationGoal}\n\n${ticket.identifier}: ${ticket.title}\n${ticket.url}\n\n${ticket.description}`,
  );
}

export const workflowDelayOptions = [
  { value: "1-day", label: "1 day" },
  { value: "3-days", label: "3 days" },
  { value: "1-week", label: "1 week" },
  { value: "2-weeks", label: "2 weeks" },
  { value: "1-month", label: "1 month" },
] as const satisfies ReadonlyArray<{ value: WorkflowDelayDuration; label: string }>;

/** Calendar months clamp to their final day, preserving the UTC time. */
export function workflowDelayUntil(start: string, duration: WorkflowDelayDuration = "1-week") {
  const days = { "1-day": 1, "3-days": 3, "1-week": 7, "2-weeks": 14 };
  return DateTime.makeUnsafe(start).pipe(
    DateTime.add(duration === "1-month" ? { months: 1 } : { days: days[duration] }),
    DateTime.formatIso,
  );
}

/** Delays also postpone dependent tickets. Eligible prerequisites come first. */
export function orderRefinementQueue(
  runs: ReadonlyArray<BetterT3WorkflowRun>,
  now: number,
): BetterT3WorkflowRun[] {
  const waiting = runs.filter((run) => run.kind === "tickets" && run.phase === "review");
  const byIssue = new Map(
    waiting.flatMap((run) => (run.issueId === null ? [] : [[run.issueId, run] as const])),
  );
  const result: BetterT3WorkflowRun[] = [];
  // A delayed prerequisite takes its dependents with it; otherwise they would
  // pull the delayed ticket straight back to the front of the queue.
  const delayed = new Map(
    waiting.map((run) => {
      const deadline =
        run.delayedUntil !== undefined
          ? Date.parse(run.delayedUntil)
          : run.delayedAt !== undefined
            ? Date.parse(run.delayedAt) + 5 * 24 * 60 * 60 * 1_000
            : 0;
      return [run.id, Number.isNaN(deadline) ? Infinity : deadline];
    }),
  );
  for (let changed = true; changed;) {
    changed = false;
    for (const run of waiting) {
      const rank = run.blockerIds.reduce((latest, id) => {
        const blocker = byIssue.get(id);
        const value = blocker ? delayed.get(blocker.id)! : 0;
        return value > latest ? value : latest;
      }, delayed.get(run.id)!);
      if (rank !== delayed.get(run.id)) {
        delayed.set(run.id, rank);
        changed = true;
      }
    }
  }
  const remaining = new Set(
    waiting
      .filter((run) => {
        return delayed.get(run.id)! <= now;
      })
      .map((run) => run.id),
  );
  const compare = (a: BetterT3WorkflowRun, b: BetterT3WorkflowRun) =>
    delayed.get(a.id)! - delayed.get(b.id)! ||
    (a.priority || 5) - (b.priority || 5) ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.id.localeCompare(b.id);
  while (remaining.size > 0) {
    const candidates = waiting
      .filter(
        (run) =>
          remaining.has(run.id) &&
          run.blockerIds.every((id) => {
            const blocker = byIssue.get(id);
            return blocker === undefined || !remaining.has(blocker.id);
          }),
      )
      .sort(compare);
    if (candidates.length === 0) {
      result.push(...waiting.filter((run) => remaining.has(run.id)).sort(compare));
      break;
    }
    const next = candidates[0]!;
    remaining.delete(next.id);
    result.push(next);
  }
  return result;
}

export function ticketApprovalKey(ticket: WorkflowTicket): string {
  return JSON.stringify({
    title: ticket.title,
    description: ticket.description,
    projectId: ticket.project?.id ?? null,
    priority: ticket.priority,
    labels: ticket.labels.map((label) => label.id).sort(),
    blockedBy: ticket.blockedBy.map((issue) => issue.id).sort(),
  });
}

export function refinementQuestions(
  ticket: WorkflowTicket,
  runs: ReadonlyArray<BetterT3WorkflowRun>,
  evidence: ReadonlyArray<WorkflowDependencyEvidence>,
  dependencies: ReadonlyArray<WorkflowTicket> = [],
): string[] {
  const graph = new Map(
    runs.filter((run) => run.issueId !== null).map((run) => [run.issueId!, run.blockerIds]),
  );
  const managed = new Set(graph.keys());
  for (const dependency of dependencies)
    graph.set(
      dependency.id,
      dependency.blockedBy.map((issue) => issue.id),
    );
  graph.set(
    ticket.id,
    ticket.blockedBy.map((issue) => issue.id),
  );
  const reachesTicket = (id: string, seen: Set<string>): boolean => {
    if (id === ticket.id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return (graph.get(id) ?? []).some((blocker) => reachesTicket(blocker, seen));
  };
  const questions: string[] = [];
  if (!ticketType(ticket.labels))
    questions.push("Choose exactly one ticket type in chat before approval.");
  if (ticket.blockedBy.some((blocker) => reachesTicket(blocker.id, new Set())))
    questions.push("Resolve the dependency cycle before approval.");
  for (const blocker of ticket.blockedBy) {
    if (!managed.has(blocker.id) && !evidence.some((entry) => entry.issueId === blocker.id))
      questions.push(
        `Classify ${blocker.identifier} as a code or external prerequisite in chat before approval.`,
      );
  }
  return questions;
}
