import { RuntimeRequestId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  hasAutomaticOrigin,
  isBackgroundAutomaticThread,
  threadNeedsUserAttention,
} from "./threadAttention.ts";

describe("automatic chat attention", () => {
  const independent = { automationOrigin: "external" as const };
  it("keeps independent work quiet and leaves ordinary decision discussions in the inbox", () => {
    expect(isBackgroundAutomaticThread(independent)).toBe(true);
    expect(threadNeedsUserAttention(independent)).toBe(false);
    expect(isBackgroundAutomaticThread({})).toBe(false);
    const timer = { scheduledTaskId: ScheduledTaskId.make("follow-up") };
    expect(isBackgroundAutomaticThread(timer)).toBe(false);
    expect(isBackgroundAutomaticThread({ ...independent, ...timer })).toBe(true);
  });
  it.each(["user", "agent"] as const)(
    "keeps normal chats created by %s manual when an older server infers automatic origin from a timer",
    (createdBy) => {
      const manual = {
        createdBy,
        automationOrigin: null,
        scheduledTaskId: ScheduledTaskId.make("follow-up"),
      };
      expect(isBackgroundAutomaticThread(manual)).toBe(false);
      expect(isBackgroundAutomaticThread({ ...manual, createdBy: "system" })).toBe(true);
      expect(isBackgroundAutomaticThread({ ...manual, automationOrigin: "t3" })).toBe(true);
      expect(isBackgroundAutomaticThread({ ...manual, automationOrigin: "external" })).toBe(true);
      expect(
        isBackgroundAutomaticThread({
          ...manual,
          runDestination: {
            kind: "codexCloud",
            accountId: "account",
            existingThreadId: "cloud-chat",
            name: "Cloud",
            cwd: "/workspace",
            origin: "automatic",
          },
        }),
      ).toBe(true);
    },
  );
  it.each([
    "user_input",
    "command",
    "file-change",
    "file-read",
    "permission",
    "mcp-elicitation",
  ] as const)("surfaces a pending %s request until it is resolved", (kind) => {
    const waiting = {
      ...independent,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("waiting"),
        kind,
        createdAt: DateTime.makeUnsafe("2026-10-28T10:00:00Z"),
      },
    };
    expect(threadNeedsUserAttention(waiting)).toBe(true);
    expect(isBackgroundAutomaticThread(waiting)).toBe(false);
    expect(isBackgroundAutomaticThread({ ...waiting, pendingRuntimeRequest: null })).toBe(true);
  });
  it("surfaces published email review while preserving its automation attribution", () => {
    const email = { ...independent, hasEmailReview: true };
    expect(isBackgroundAutomaticThread(email)).toBe(false);
    expect(isBackgroundAutomaticThread({ ...email, hasEmailReview: false })).toBe(true);
    expect(email.automationOrigin).toBe("external");
  });
  it("does not treat provider authentication refresh as a human decision", () => {
    expect(
      isBackgroundAutomaticThread({
        ...independent,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("refresh"),
          kind: "auth_refresh",
          createdAt: DateTime.makeUnsafe("2026-10-28T10:00:00Z"),
        },
      }),
    ).toBe(true);
  });
  it("surfaces failed automatic chats until settled or recovered", () => {
    const failed = { ...independent, status: "failed" as const, settledOverride: null };
    expect(hasAutomaticOrigin(failed)).toBe(true);
    expect(threadNeedsUserAttention(failed)).toBe(true);
    expect(isBackgroundAutomaticThread(failed)).toBe(false);
    expect(isBackgroundAutomaticThread(failed)).toBe(false);
    expect(failed.automationOrigin).toBe("external");

    const settled = { ...failed, settledOverride: "settled" as const };
    expect(threadNeedsUserAttention(settled)).toBe(false);
    expect(isBackgroundAutomaticThread(settled)).toBe(true);

    const running = { ...failed, status: "running" as const };
    expect(threadNeedsUserAttention(running)).toBe(false);
    expect(isBackgroundAutomaticThread(running)).toBe(true);

    const completed = { ...failed, status: "completed" as const };
    expect(threadNeedsUserAttention(completed)).toBe(false);
    expect(isBackgroundAutomaticThread(completed)).toBe(true);
  });
  it("surfaces externalAttention reversibly while preserving automationOrigin", () => {
    const escalated = { ...independent, externalAttention: true };
    expect(threadNeedsUserAttention(escalated)).toBe(true);
    expect(isBackgroundAutomaticThread(escalated)).toBe(false);
    expect(escalated.automationOrigin).toBe("external");

    const cleared = { ...escalated, externalAttention: false };
    expect(threadNeedsUserAttention(cleared)).toBe(false);
    expect(isBackgroundAutomaticThread(cleared)).toBe(true);
    expect(cleared.automationOrigin).toBe("external");
  });
});
