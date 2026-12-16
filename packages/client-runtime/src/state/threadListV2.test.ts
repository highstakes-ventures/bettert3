import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
// Through the entry apps import, which evaluates threadListV2.ts before threadList.ts.
import {
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  partitionThreadList,
} from "./threadList.ts";
import { threadListVisibility } from "./threadListPolicy.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

describe("buildThreadListV2Items", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === working!.id,
      workingShelfExpanded: true,
      settledShelfExpanded: false,
      selectedThreadKey: `${settledOpen!.environmentId}:${settledOpen!.id}`,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      [pinned!.id, "card", true],
      [active!.id, "card", false],
      [working!.id, "card", false],
      [settledOpen!.id, "slim", false],
    ]);
    expect(layout).toMatchObject({
      workingCount: 1,
      workingShelfHeaderIndex: 2,
      snoozedShelfHeaderIndex: null,
      settledCount: 2,
      settledShelfHeaderIndex: 3,
    });

    const rows = buildThreadListV2ListItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "v2-thread" ? row.item.thread.id : row.type))).toEqual([
      pinned!.id,
      active!.id,
      "v2-working-shelf",
      working!.id,
      "v2-settled-shelf",
      settledOpen!.id,
    ]);
  });

  it("moves working grouped threads into Working while keeping pinned groups in Pinned", () => {
    const group = { id: "g", name: "Bugfix Lane" };
    const groupedActive = { ...active!, group };
    const groupedWorking = { ...working!, group };
    const layout = buildThreadListV2Items({
      threads: [groupedActive, groupedWorking],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === groupedWorking.id,
      workingShelfExpanded: true,
    });
    expect(layout.workingCount).toBe(1);
    expect(layout.items.map((item) => [item.thread.id, item.outline?.heading ?? null])).toEqual([
      [groupedActive.id, "Bugfix Lane  ·  1"],
      [groupedWorking.id, "Bugfix Lane  ·  1"],
    ]);

    const pinnedLayout = buildThreadListV2Items({
      threads: [
        { ...groupedActive, pinnedAt: "2026-06-01T00:00:00.000Z", pinOrderKey: "a" },
        groupedWorking,
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === groupedWorking.id,
      workingShelfExpanded: true,
    });
    expect(pinnedLayout.workingCount).toBe(0);
    expect(pinnedLayout.items.map((item) => [item.thread.id, item.pinned])).toEqual([
      [groupedActive.id, true],
      [groupedWorking.id, false],
    ]);
  });
});

it("keeps a Todo-linked archived thread within its project scope", () => {
  const projectId = ProjectId.make("todo-project");
  const archived = { ...active!, projectId, archivedAt: NOW };
  const automatic = {
    ...working!,
    projectId,
    source: { ...working!.source, backgroundWorkflowId: "automatic-worker" },
  };
  const todoThreadKeys = new Set([archived.environmentId + ":" + archived.id]);
  const list = (scope: ReadonlySet<string>, keys: ReadonlySet<string>) =>
    partitionThreadList({
      threads: [archived, automatic],
      now: NOW,
      scopedProjectKeys: scope,
      visibility: (thread) =>
        threadListVisibility(thread, {
          automaticEnvironmentId: archived.environmentId,
          todoThreadKeys: keys,
        }),
    }).visibleThreads.map((thread) => thread.id);

  expect(list(new Set([archived.environmentId + ":" + projectId]), todoThreadKeys)).toEqual([
    archived.id,
  ]);
  expect(list(new Set([archived.environmentId + ":other"]), todoThreadKeys)).toEqual([]);
  expect(list(new Set([archived.environmentId + ":" + projectId]), new Set())).toEqual([]);
});
