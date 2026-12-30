import { act, render, fakeTimers } from "../../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type CloudChatSummary } from "@t3tools/contracts/cloudChats";
import { type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ReactNode } from "react";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  accountId: "account",
  environmentId: "env",
  params: {} as {
    cloudThreadId?: string;
    cloudEnvironmentId?: string;
    threadId?: string;
    environmentId?: string;
  },
  threads: [] as {
    id: string;
    environmentId: string;
    title?: string;
    archivedAt?: string | null;
    updatedAt?: string;
    lastVisitedAt?: string | null | undefined;
    latestRun?: { completedAt: string | null } | null;
    hasPendingApprovals?: boolean;
    hasPendingUserInput?: boolean;
    pendingSubagentRequest?: null;
    runtime?: { status: string; lastErrorClass?: string } | null;
    source: {
      createdBy?: "user" | "agent" | "system";
      runDestination?: { accountId: string; existingThreadId: string; origin?: "automatic" };
      automationOrigin?: "t3" | "external" | null;
      executionDestination?: null;
      status?: string;
      activityRunStatus?: string | null;
      activityRunStartedAt?: DateTime.Utc | null;
      activityRunExecutionStartedAt?: DateTime.Utc | null;
      completedRunDurationMs?: number | null;
      latestRunStartedAt?: DateTime.Utc | null;
      latestRunCompletedAt?: DateTime.Utc | null;
      scheduledTaskId?: string;
      latestRunId?: string | null;
    };
  }[],
  chats: [] as CloudChatSummary[],
  supportsVisits: false,
  visit: vi.fn(),
  hasMore: false,
  cloudError: null as string | null,
  tasks: [] as Pick<
    ScheduledTask,
    "threadId" | "enabled" | "schedule" | "nextRunAt" | "pendingDispatchThreadIds"
  >[],
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useParams: () => state.params,
  Link: ({
    children,
    params,
    ...props
  }: {
    children: ReactNode;
    params: Record<string, string>;
    onClick?: React.MouseEventHandler<HTMLAnchorElement>;
  }) => (
    <a
      {...props}
      onClick={(event) => {
        event.preventDefault();
        props.onClick?.(event);
      }}
      href={
        params.threadId
          ? `/${params.environmentId}/${params.threadId}`
          : `/cloud/${params.cloudEnvironmentId}/${params.cloudThreadId}`
      }
    >
      {children}
    </a>
  ),
}));
vi.mock("../../state/entities", () => ({
  useThreadShells: () => state.threads,
  useVisibleThreadShells: () => state.threads,
  useProject: () => null,
  readEnvironmentSupportsVisitedTracking: () => state.supportsVisits,
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { visit: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.visit }));
vi.mock("../../state/cloudChats", () => ({ cloudChats: { list: () => "cloud" } }));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => state.environmentId,
  useEnvironmentMachines: () => new Map([["env", "mac-mini"]]),
}));
vi.mock("../../state/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/server")>()),
  serverEnvironment: { scheduledTasksLive: () => "local" },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: string) =>
    query === "local"
      ? { error: null, data: { tasks: state.tasks } }
      : {
          error: state.cloudError,
          data: { accountId: state.accountId, chats: state.chats, hasMore: state.hasMore },
        },
}));
vi.mock("../ui/sidebar", () => ({ useSidebar: () => ({ setOpenMobile: () => {} }) }));

import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { cloudChatVisitKey, isUnopenedAutomaticChat } from "../../lib/cloudChatVisits";
import { useUiStateStore } from "../../uiStateStore";
import { AutomaticChatsSection } from "./AutomaticChatsSection";

const onToggle = vi.fn();
const onLayoutChange = () => {};
const chat = (id: string, origin: CloudChatSummary["origin"] = "automatic"): CloudChatSummary => ({
  id,
  origin,
  title: id,
  createdAt: 1,
  updatedAt: 2,
  status: "active",
  repository: null,
  githubRunUrl: null,
});
function automaticView(expanded = false) {
  return (
    <ul>
      <AutomaticChatsSection
        expanded={expanded}
        onToggle={onToggle}
        onLayoutChange={onLayoutChange}
      />
    </ul>
  );
}

it("marks the expanded automatic chats read without collapsing the section or clearing other scopes", async () => {
  using _state = setup();

  const otherKey = cloudChatVisitKey("other-env", "account", "one");
  useUiStateStore.setState({ threadLastVisitedAtById: { [otherKey]: "2026-10-15T08:00:00Z" } });
  await using screen = await render(automaticView(true), { router: false });
  const action = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label="Mark all automatic chats as read"]',
  )!;
  expect(action).not.toBeNull();
  expect(screen.container.querySelector("button button")).toBeNull();
  await act(() => action.click());

  const visits = useUiStateStore.getState().threadLastVisitedAtById;
  expect(isUnopenedAutomaticChat(chat("one"), "env", "account", visits)).toBe(false);
  expect(isUnopenedAutomaticChat(chat("two"), "env", "account", visits)).toBe(false);
  expect(visits[cloudChatVisitKey("env", "account", "user")]).toBeUndefined();
  expect(visits[otherKey]).toBe("2026-10-15T08:00:00Z");
  expect(
    screen.container.querySelector('button[aria-label="Mark all automatic chats as read"]'),
  ).toBeNull();
  expect(screen.container.querySelector('button[aria-expanded="true"]')).not.toBeNull();
  expect(onToggle).not.toHaveBeenCalled();

  state.chats.push(chat("later"));
  await screen.rerender(automaticView());
  expect(
    isUnopenedAutomaticChat(
      chat("later"),
      "env",
      "account",
      useUiStateStore.getState().threadLastVisitedAtById,
    ),
  ).toBe(true);
  state.accountId = "other-account";
  await screen.rerender(automaticView());
  expect(isUnopenedAutomaticChat(chat("one"), "env", "other-account", visits)).toBe(true);
});

it("keeps the section toggle independent from its read action", async () => {
  using _state = setup();

  await using screen = await render(automaticView(true), { router: false });
  await act(() =>
    screen.container.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.click(),
  );
  expect(onToggle).toHaveBeenCalledOnce();
  expect(
    isUnopenedAutomaticChat(
      chat("one"),
      "env",
      "account",
      useUiStateStore.getState().threadLastVisitedAtById,
    ),
  ).toBe(true);
});

it("does not report zero running when an automatic chat's activity is unavailable", async () => {
  using _state = setup();

  state.chats = [{ ...chat("one"), status: "unknown" }];
  await using screen = await render(automaticView(), { router: false });
  expect(screen.container.querySelector('[aria-label="Activity unavailable"]')).not.toBeNull();
  expect(screen.container.textContent).not.toContain("0 running");

  state.chats.push(chat("running"));
  await screen.rerender(automaticView());
  expect(screen.container.querySelector('[aria-label="At least 1 running"]')).not.toBeNull();
  expect(screen.container.textContent).toContain("· 1+ running");

  state.chats[0] = { ...chat("one"), status: "idle" };
  await screen.rerender(automaticView());
  expect(screen.container.textContent).toContain("· 1 running");
  expect(screen.container.textContent).not.toContain("At least");

  state.hasMore = true;
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("Recent ·");
  expect(screen.container.querySelector('[aria-label="At least 1 running"]')).not.toBeNull();
  expect(screen.container.textContent).toContain("· 1+ running");
  const action = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label="Mark all automatic chats as read"]',
  )!;
  await act(() => action.click());
  expect(useUiStateStore.getState().threadLastVisitedAtById).toHaveProperty(
    cloudChatVisitKey("env", "account", "running"),
  );
});

it("keeps the running lower bound visible when collapsed without counting user chats", async () => {
  using _state = setup();

  state.hasMore = true;
  state.chats = [chat("one"), chat("two"), chat("user", "user")];
  await using screen = await render(automaticView(), { router: false });
  expect(screen.container.querySelector('[aria-label="At least 2 running"]')).not.toBeNull();
  expect(screen.container.textContent).toContain("· 2+ running");
  expect(screen.container.querySelectorAll("a")).toHaveLength(0);

  state.chats = [{ ...chat("idle"), status: "idle" }, chat("user", "user")];
  await screen.rerender(automaticView());
  expect(screen.container.querySelector('[aria-label="Activity unavailable"]')).not.toBeNull();
  expect(screen.container.textContent).not.toContain("0 running");

  state.hasMore = false;
  await screen.rerender(automaticView());
  expect(screen.container.querySelector('[aria-label="0 running"]')).not.toBeNull();
  expect(screen.container.textContent).toContain("· 0 running");
});

it("keeps the collapsed count non-interactive while opening the section", async () => {
  using _state = setup();

  await using screen = await render(automaticView(false), { router: false });
  expect(
    screen.container.querySelector('button[aria-label="Mark all automatic chats as read"]'),
  ).toBeNull();
  expect(screen.container.textContent).toContain("2 new");
  await act(() =>
    screen.container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click(),
  );
  expect(onToggle).toHaveBeenCalledOnce();
  expect(useUiStateStore.getState().threadLastVisitedAtById).toEqual({});
});

it("pages automatic history while keeping unread actions scoped to the whole fetched list", async () => {
  using _state = setup();

  state.chats = Array.from({ length: 40 }, (_, index) => chat(`automatic-${index}`));
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelectorAll("a")).toHaveLength(10);
  expect(screen.container.textContent).not.toContain("automatic-39");

  await act(() =>
    screen.container
      .querySelector<HTMLButtonElement>('button[aria-label="Mark all automatic chats as read"]')!
      .click(),
  );
  expect(
    isUnopenedAutomaticChat(
      chat("automatic-39"),
      "env",
      "account",
      useUiStateStore.getState().threadLastVisitedAtById,
    ),
  ).toBe(false);

  const showMore = () =>
    Array.from(screen.container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Show "),
    )!;
  await act(() => showMore().click());
  expect(screen.container.querySelectorAll("a")).toHaveLength(35);
  await act(() => showMore().click());
  expect(screen.container.querySelectorAll("a")).toHaveLength(40);
  expect(showMore()).toBeUndefined();

  state.accountId = "other-account";
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(10);

  await act(() => showMore().click());
  state.environmentId = "other-env";
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(10);
});

it("keeps an opened chat beyond the first page visible only in its destination environment", async () => {
  using _state = setup();

  state.chats = Array.from({ length: 40 }, (_, index) => chat(`automatic-${index}`));
  state.params = { cloudThreadId: "automatic-39", cloudEnvironmentId: "env" };
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelectorAll("a")).toHaveLength(11);
  expect(screen.container.textContent).toContain("automatic-39");
  expect(screen.container.textContent).not.toContain("automatic-38");

  state.params = { ...state.params, cloudEnvironmentId: "other-env" };
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(10);
  expect(screen.container.textContent).not.toContain("automatic-39");
});

it("keeps an imported automatic chat visible on its normal thread route within the same account", async () => {
  using _state = setup();

  state.chats = Array.from({ length: 40 }, (_, index) => chat(`automatic-${index}`));
  state.threads = [
    {
      id: "normal-thread",
      environmentId: "env",
      source: { runDestination: { accountId: "account", existingThreadId: "automatic-39" } },
    },
  ];
  state.params = { threadId: "normal-thread", environmentId: "env" };
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelectorAll("a")).toHaveLength(11);
  expect(screen.container.textContent).toContain("automatic-39");

  state.accountId = "other-account";
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(10);
  expect(screen.container.textContent).not.toContain("automatic-39");
});

it("adds Cloud execution to completed work and freezes the total when settled", async () => {
  using _state = setup();

  using _timers = fakeTimers();
  try {
    vi.setSystemTime(new Date("2026-10-26T12:02:00Z"));
    const startedAt = Date.parse("2026-10-26T12:00:00Z") / 1000;
    state.chats = [
      {
        ...chat("timed"),
        createdAt: startedAt - 86400,
        completedRunDurationMs: 0,
        latestTurn: { startedAt, completedAt: null },
      },
    ];
    await using screen = await render(automaticView(true), { router: false });
    const row = screen.container.querySelector("a")!;
    expect(row.querySelector('[aria-label="Codex Cloud"]')).not.toBeNull();
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("2m");
    await act(() => vi.advanceTimersByTime(60_000));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("3m");

    state.chats = [
      {
        ...state.chats[0]!,
        status: "idle",
        latestTurn: { startedAt, completedAt: startedAt + 150 },
        completedRunDurationMs: 150_000,
      },
    ];
    await screen.rerender(automaticView(true));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("2m");
    await act(() => vi.advanceTimersByTime(60_000));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("2m");
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { status: "active", latestTurn: undefined },
  { status: "idle", latestTurn: { startedAt: 100, completedAt: null } },
  { status: "unknown", latestTurn: null },
  { status: "active", latestTurn: { startedAt: null, completedAt: null } },
])("does not substitute chat age for unavailable run timing: %j", async (timing) => {
  using _state = setup();

  state.chats = [{ ...chat("untimed"), ...timing }];
  await using screen = await render(automaticView(true), { router: false });
  const row = screen.container.querySelector("a")!;
  expect(row.querySelector('[aria-label="Codex Cloud"]')).not.toBeNull();
  expect(row.querySelector('[aria-label="Total task duration"]')).toBeNull();
});

const localVisitKey = (environmentId: string, threadId: string) =>
  scopedThreadKey(scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)));

const localTask = (threadId: string, enabled: boolean) => ({
  threadId: ThreadId.make(threadId),
  enabled,
  schedule: { type: "interval" as const, everyMs: 60_000 },
  nextRunAt: enabled ? "2026-10-31T14:04:08.930Z" : null,
  pendingDispatchThreadIds: [] as ReturnType<typeof ThreadId.make>[],
});

const localThread = (id: string, environmentId = "env") => ({
  id,
  environmentId,
  title: `Local ${id}`,
  archivedAt: null,
  updatedAt: "2026-10-26T12:00:00Z",
  lastVisitedAt: "2026-10-26T12:00:00Z",
  source: {},
  runtime: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
});

it("counts unopened local tasks and completions since the authoritative visit", async () => {
  using _state = setup();

  state.chats = [];
  state.threads = [
    {
      ...localThread("fresh"),
      lastVisitedAt: null,
      source: { automationOrigin: null, scheduledTaskId: "hook" },
    },
    {
      ...localThread("completed"),
      source: { automationOrigin: "t3" },
      latestRun: { completedAt: "2026-10-26T12:01:00Z" },
    },
    { ...localThread("read"), source: { automationOrigin: "t3" } },
    {
      ...localThread("running"),
      source: { automationOrigin: "t3" },
      runtime: { status: "running" },
    },
    {
      ...localThread("other", "other-env"),
      lastVisitedAt: null,
      source: { automationOrigin: "t3" },
    },
    {
      ...localThread("archived"),
      lastVisitedAt: null,
      archivedAt: "2026-10-26T13:00:00Z",
      source: { automationOrigin: "t3" },
    },
    { ...localThread("manual"), lastVisitedAt: null },
  ];
  // A newer browser watermark must not hide a server-owned unread completion.
  useUiStateStore.setState({
    threadLastVisitedAtById: {
      [localVisitKey("env", "completed")]: "2026-10-26T14:00:00Z",
    },
  });
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.textContent).toContain("3 new");
  expect(
    screen.container.querySelector('a[href="/env/fresh"]')?.getAttribute("aria-label"),
  ).toContain(", new");
  expect(
    screen.container.querySelector('a[href="/env/completed"]')?.getAttribute("aria-label"),
  ).toContain(", new");
  expect(
    screen.container.querySelector('a[href="/other-env/other"]')?.getAttribute("aria-label"),
  ).toContain(", new");
  expect(
    screen.container.querySelector('a[href="/env/running"]')?.getAttribute("aria-label"),
  ).not.toContain(", new");
  expect(screen.container.textContent).toContain("1 running");

  // Opening the conversations updates the existing server visit projection.
  state.threads[0]!.lastVisitedAt = "2026-10-26T12:02:00Z";
  state.threads[1]!.lastVisitedAt = "2026-10-26T12:02:00Z";
  state.threads[4]!.lastVisitedAt = "2026-10-26T12:02:00Z";
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("0 new");
  state.threads[1]!.latestRun = { completedAt: "2026-10-26T12:03:00Z" };
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("1 new");
});

it("marks every local page read through server visits even when Cloud cannot refresh", async () => {
  using _state = setup();

  state.chats = [];
  state.cloudError = "Cloud unavailable";
  state.supportsVisits = true;
  state.threads = Array.from({ length: 12 }, (_, index) => ({
    ...localThread(`workflow-${index}`),
    lastVisitedAt: null,
    source: { automationOrigin: "t3" as const },
  }));
  state.threads.push({
    ...localThread("other", "other-env"),
    lastVisitedAt: null,
    source: { automationOrigin: "t3" },
  });
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelectorAll("a")).toHaveLength(10);
  expect(screen.container.textContent).toContain("13 new");
  await act(() =>
    screen.container
      .querySelector<HTMLButtonElement>('button[aria-label="Mark all automatic chats as read"]')!
      .click(),
  );
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("0 new");
  expect(state.threads[11]!.lastVisitedAt).not.toBeNull();
  expect(state.threads[12]!.lastVisitedAt).not.toBeNull();
  expect(state.visit).toHaveBeenCalledTimes(13);
  expect(useUiStateStore.getState().threadLastVisitedAtById).toEqual({});
});

it("keeps a server-owned imported task unread if marking its visit fails", async () => {
  using _state = setup();

  state.supportsVisits = true;
  state.visit.mockResolvedValue({ _tag: "Failure" });
  state.chats = [chat("native")];
  state.threads = [
    {
      ...localThread("imported"),
      lastVisitedAt: null,
      source: {
        automationOrigin: "t3",
        runDestination: { accountId: "account", existingThreadId: "native", origin: "automatic" },
      },
    },
  ];
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.textContent).toContain("1 new");
  await act(() =>
    screen.container
      .querySelector<HTMLButtonElement>('button[aria-label="Mark all automatic chats as read"]')!
      .click(),
  );
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("1 new");
  expect(state.threads[0]!.lastVisitedAt).toBeNull();
});

it.each([true, false])(
  "uses observed task time when marking read with server tracking %s",
  async (supportsVisits) => {
    using _state = setup();

    using _timers = fakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-26T14:00:00Z"));
      state.supportsVisits = supportsVisits;
      state.chats = [];
      const priorVisit = "2026-10-26T11:00:00Z";
      state.threads = [
        {
          ...localThread("skewed"),
          lastVisitedAt: supportsVisits ? priorVisit : undefined,
          latestRun: { completedAt: "2026-10-26T11:59:00Z" },
          source: { automationOrigin: "t3" },
        },
      ];
      useUiStateStore.setState({
        threadLastVisitedAtById: { [localVisitKey("env", "skewed")]: priorVisit },
      });
      await using screen = await render(automaticView(true), { router: false });
      expect(screen.container.textContent).toContain("1 new");
      await act(() =>
        screen.container
          .querySelector<HTMLButtonElement>(
            'button[aria-label="Mark all automatic chats as read"]',
          )!
          .click(),
      );
      await screen.rerender(automaticView(true));
      expect(screen.container.textContent).toContain("0 new");
      const visitedAt = supportsVisits
        ? state.threads[0]!.lastVisitedAt
        : useUiStateStore.getState().threadLastVisitedAtById[localVisitKey("env", "skewed")];
      expect(visitedAt).toBe("2026-10-26T12:00:00Z");
      state.threads[0]!.latestRun = { completedAt: "2026-10-26T12:05:00Z" };
      state.threads[0]!.updatedAt = "2026-10-26T12:05:00Z";
      await screen.rerender(automaticView(true));
      expect(screen.container.textContent).toContain("1 new");
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps legacy imported Cloud visits read through a failed refresh and recovery", async () => {
  using _state = setup();

  state.chats = [{ ...chat("native"), status: "idle" }];
  state.threads = [
    {
      ...localThread("imported"),
      lastVisitedAt: undefined,
      source: {
        automationOrigin: "t3",
        runDestination: { accountId: "account", existingThreadId: "native", origin: "automatic" },
      },
    },
  ];
  useUiStateStore.setState({
    threadLastVisitedAtById: {
      [cloudChatVisitKey("env", "account", "native")]: "2026-10-26T12:00:00Z",
    },
  });
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.textContent).toContain("0 new");
  state.cloudError = "Cloud unavailable";
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("0 new");
  expect(
    screen.container.querySelector('a[href="/env/imported"]')?.getAttribute("aria-label"),
  ).not.toContain(", new");
  state.cloudError = null;
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("0 new");
  state.accountId = "other-account";
  await screen.rerender(automaticView(true));
  expect(screen.container.textContent).toContain("1 new");
});

it("uses scoped browser visits for local tasks on older servers", async () => {
  using _state = setup();

  state.chats = [];
  state.threads = [
    {
      ...localThread("legacy"),
      lastVisitedAt: undefined,
      source: { automationOrigin: null, scheduledTaskId: "hook" },
    },
  ];
  const otherKey = localVisitKey("other-env", "legacy");
  useUiStateStore.setState({ threadLastVisitedAtById: { [otherKey]: "2026-10-15T08:00:00Z" } });
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.textContent).toContain("1 new");
  await act(() =>
    screen.container
      .querySelector<HTMLButtonElement>('button[aria-label="Mark all automatic chats as read"]')!
      .click(),
  );
  expect(screen.container.textContent).toContain("0 new");
  expect(state.visit).not.toHaveBeenCalled();
  const visits = useUiStateStore.getState().threadLastVisitedAtById;
  expect(visits[localVisitKey("env", "legacy")]).toBeDefined();
  expect(visits[otherKey]).toBe("2026-10-15T08:00:00Z");
});

it("keeps manual chats out of Automatic before and after their timer fires", async () => {
  using _state = setup();

  state.chats = [];
  state.threads = [
    localThread("before-wake"),
    { ...localThread("after-wake"), source: { scheduledTaskId: "follow-up" } },
    {
      ...localThread("older-server-wake"),
      source: { createdBy: "user", automationOrigin: null, scheduledTaskId: "follow-up" },
    },
  ];
  await using screen = await render(automaticView(true), { router: false });
  for (const enabled of [true, false]) {
    state.tasks = state.threads.map((thread) => localTask(thread.id, enabled));
    await screen.rerender(automaticView(true));
    expect(screen.container.querySelectorAll("a")).toHaveLength(0);
  }
  state.tasks = [];
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(0);
});

it("keeps paused and running local workflows visible when Cloud fails and isolates environments", async () => {
  using _state = setup();

  state.cloudError = "Cloud unavailable";
  state.threads = [
    { ...localThread("paused"), source: { automationOrigin: "t3" } },
    {
      ...localThread("running"),
      source: { automationOrigin: "t3" },
      runtime: { status: "running" },
    },
    localThread("other", "other-env"),
    { ...localThread("archived"), archivedAt: "2026-10-26T13:00:00Z" },
    localThread("manual"),
  ];
  state.tasks = ["paused", "running", "other", "archived"].map((threadId) =>
    localTask(threadId, false),
  );
  await using screen = await render(automaticView(true), { router: false });
  expect(
    screen.container.querySelector('a[aria-label="Local paused, paused"]')?.getAttribute("href"),
  ).toBe("/env/paused");
  expect(screen.container.querySelector('a[aria-label="Local running, running"]')).not.toBeNull();
  expect(screen.container.textContent).toContain("Cloud unavailable");
  expect(screen.container.textContent).not.toContain("Local other");
  expect(screen.container.textContent).not.toContain("Local archived");
  expect(screen.container.textContent).not.toContain("Local manual");
  state.tasks = state.tasks.map((task, index) =>
    index === 0 ? { ...task, enabled: true, nextRunAt: "2026-10-31T14:04:08.930Z" } : task,
  );
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelector('a[aria-label="Local paused, waiting"]')).not.toBeNull();
});

it("keeps the selected local workflow visible beyond the first page in its own environment", async () => {
  using _state = setup();

  state.chats = [];
  state.threads = Array.from({ length: 40 }, (_, index) => ({
    ...localThread(`workflow-${index}`),
    source: { automationOrigin: "t3" },
  }));
  state.tasks = state.threads.map((thread) => localTask(thread.id, true));
  state.params = { threadId: "workflow-39", environmentId: "env" };
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelectorAll("a")).toHaveLength(11);
  expect(screen.container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe(
    "/env/workflow-39",
  );
  expect(screen.container.textContent).not.toContain("Local workflow-38");
  state.params = { ...state.params, environmentId: "other-env" };
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(10);
  expect(screen.container.querySelector('a[aria-current="page"]')).toBeNull();
});

it("keeps fresh webhook workers in Automatic after the task is disabled or removed", async () => {
  using _state = setup();

  state.chats = [];
  state.threads = [
    {
      ...localThread("fresh"),
      source: { automationOrigin: "external", scheduledTaskId: "webhook" },
    },
    {
      ...localThread("active"),
      source: { automationOrigin: "external", scheduledTaskId: "webhook" },
      runtime: { status: "running" },
    },
    {
      ...localThread("other", "other-env"),
      source: { automationOrigin: "external", scheduledTaskId: "webhook" },
    },
    localThread("manual"),
  ];
  state.tasks = [];
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelector('a[aria-label="Local fresh, completed"]')).not.toBeNull();
  expect(screen.container.querySelector('a[aria-label="Local active, running"]')).not.toBeNull();
  expect(screen.container.querySelector('a[href="/other-env/other"]')).not.toBeNull();
  expect(screen.container.textContent).not.toContain("Local manual");
});

it("includes automatic origins without exposing ordinary system chats", async () => {
  using _state = setup();

  state.chats = [];
  state.threads = [
    {
      ...localThread("scan"),
      source: { automationOrigin: "t3" },
    },
    { ...localThread("crm"), source: { automationOrigin: "external", executionDestination: null } },
    { ...localThread("legacy"), source: { automationOrigin: null, scheduledTaskId: "old-hook" } },
    localThread("manual"),
  ];
  await using screen = await render(automaticView(true), { router: false });
  expect(
    Array.from(screen.container.querySelectorAll("a")).map((row) => row.getAttribute("href")),
  ).toEqual(["/env/scan", "/env/crm", "/env/legacy"]);
  const crm = screen.container.querySelector('a[href="/env/crm"]')!;
  expect(crm.querySelector('[aria-label="Triggered externally"]')).not.toBeNull();
  expect(crm.querySelector('[aria-label="T3 host"]')).not.toBeNull();
  const legacy = screen.container.querySelector('a[href="/env/legacy"]')!;
  expect(legacy.querySelector('[aria-label="Origin unknown"]')).not.toBeNull();
  expect(legacy.querySelector('[aria-label="Execution location unknown"]')).not.toBeNull();
  expect(legacy.querySelector('[aria-label="Total task duration"]')).toBeNull();
});

it("uses native provenance once for a matching automatic Cloud chat and isolates account and environment", async () => {
  using _state = setup();

  state.chats = [chat("native")];
  state.threads = [
    {
      ...localThread("imported"),
      lastVisitedAt: undefined,
      source: {
        automationOrigin: "t3",
        runDestination: { accountId: "account", existingThreadId: "native", origin: "automatic" },
      },
    },
  ];
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelectorAll("a")).toHaveLength(1);
  expect(screen.container.textContent).toContain("1 new");
  expect(screen.container.textContent).toContain("1 running");
  const row = screen.container.querySelector("a")!;
  expect(row.getAttribute("href")).toBe("/env/imported");
  expect(row.querySelector('[aria-label="Started by T3"]')).not.toBeNull();
  expect(row.querySelector('[aria-label="Codex Cloud"]')).not.toBeNull();
  await act(() => row.click());
  expect(screen.container.textContent).toContain("0 new");
  expect(useUiStateStore.getState().threadLastVisitedAtById).toHaveProperty(
    cloudChatVisitKey("env", "account", "native"),
  );

  state.threads[0]!.source = {
    ...state.threads[0]!.source,
    latestRunStartedAt: DateTime.makeUnsafe("2026-10-26T12:00:00Z"),
    latestRunCompletedAt: DateTime.makeUnsafe("2026-10-26T12:01:00Z"),
    executionDestination: null,
  };
  await screen.rerender(automaticView(true));
  expect(
    screen.container.querySelector('a[href="/env/imported"] [aria-label="T3 host"]'),
  ).not.toBeNull();
  expect(
    screen.container.querySelector('a[href="/env/imported"] [aria-label="Codex Cloud"]'),
  ).toBeNull();

  state.threads[0]!.source.automationOrigin = null;
  await screen.rerender(automaticView(true));
  expect(
    screen.container.querySelector('a[href="/env/imported"] [aria-label="Origin unknown"]'),
  ).not.toBeNull();

  state.accountId = "other-account";
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(2);
  const otherAccount = screen.container.querySelector('a[href="/cloud/env/native"]')!;
  expect(otherAccount.querySelector('[aria-label="Triggered externally"]')).not.toBeNull();
  state.accountId = "account";
  state.environmentId = "other-env";
  await screen.rerender(automaticView(true));
  expect(screen.container.querySelectorAll("a")).toHaveLength(2);
  expect(screen.container.querySelector('a[href="/env/imported"]')).not.toBeNull();
  expect(screen.container.querySelector('a[href="/cloud/other-env/native"]')).not.toBeNull();
});

it("times native runs from recorded execution and freezes completed scans instead of using chat age", async () => {
  using _state = setup();

  using _timers = fakeTimers();
  try {
    vi.setSystemTime(new Date("2026-10-26T12:02:00Z"));
    state.chats = [];
    const startedAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z");
    state.threads = [
      {
        ...localThread("timed-scan"),
        runtime: { status: "running" },
        source: {
          automationOrigin: "t3",
          executionDestination: null,
          activityRunStatus: "running",
          activityRunStartedAt: startedAt,
          activityRunExecutionStartedAt: startedAt,
          completedRunDurationMs: 0,
        },
      },
    ];
    await using screen = await render(automaticView(true), { router: false });
    const row = screen.container.querySelector("a")!;
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("2m");
    await act(() => vi.advanceTimersByTime(60_000));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("3m");
    state.threads[0] = {
      ...state.threads[0]!,
      runtime: { status: "completed" },
      source: {
        automationOrigin: "t3",
        executionDestination: null,
        status: "completed",
        latestRunStartedAt: startedAt,
        latestRunCompletedAt: DateTime.makeUnsafe("2026-10-26T12:02:30Z"),
        completedRunDurationMs: 150_000,
      },
    };
    await screen.rerender(automaticView(true));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("2m");
    await act(() => vi.advanceTimersByTime(60_000));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("2m");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a selected imported Cloud route visible after deduplication beyond the native first page", async () => {
  using _state = setup();

  state.threads = Array.from({ length: 20 }, (_, index) => ({
    ...localThread(`scan-${index}`),
    source: {
      automationOrigin: "t3" as const,
      runDestination: {
        accountId: "account",
        existingThreadId: `cloud-${index}`,
        origin: "automatic" as const,
      },
    },
  }));
  state.chats = state.threads.map((_, index) => chat(`cloud-${index}`));
  state.params = { cloudThreadId: "cloud-19", cloudEnvironmentId: "env" };
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelectorAll("a")).toHaveLength(11);
  expect(screen.container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe(
    "/env/scan-19",
  );
  expect(screen.container.querySelector('a[href="/cloud/env/cloud-19"]')).toBeNull();
  expect(screen.container.querySelector('a[href="/env/scan-18"]')).toBeNull();
});

it.each([
  {
    status: "idle" as const,
    latestTurn: { startedAt: 100, completedAt: null },
    runStatus: "completed",
  },
  {
    status: "active" as const,
    latestTurn: { startedAt: null, completedAt: null },
    runStatus: "running",
  },
])(
  "keeps unknown Cloud timing omitted after opening an imported $runStatus turn",
  async ({ status, latestTurn, runStatus }) => {
    using _state = setup();

    state.chats = [{ ...chat("untimed-import"), status, latestTurn }];
    await using screen = await render(automaticView(true), { router: false });
    expect(screen.container.querySelector('[aria-label="Total task duration"]')).toBeNull();
    // CloudThreadService uses these fallback timestamps to order imported records.
    // Their presence must not turn an unknown runtime into a measurement.
    const fallbackStart = DateTime.makeUnsafe(100_000);
    state.threads = [
      {
        ...localThread("imported-untimed"),
        runtime: { status: runStatus },
        source: {
          latestRunId: "cloud-run:imported-untimed:external-turn",
          runDestination: {
            accountId: "account",
            existingThreadId: "untimed-import",
            origin: "automatic",
          },
          status: runStatus,
          latestRunStartedAt: fallbackStart,
          latestRunCompletedAt: status === "idle" ? fallbackStart : null,
          activityRunStartedAt: status === "active" ? fallbackStart : null,
        },
      },
    ];
    await screen.rerender(automaticView(true));
    expect(screen.container.querySelectorAll("a")).toHaveLength(1);
    expect(screen.container.querySelector("a")?.getAttribute("href")).toBe("/env/imported-untimed");
    expect(screen.container.querySelector('[aria-label="Total task duration"]')).toBeNull();
    state.cloudError = "Cloud unavailable";
    await screen.rerender(automaticView(true));
    expect(screen.container.querySelectorAll("a")).toHaveLength(1);
    expect(screen.container.querySelector('[aria-label="Total task duration"]')).toBeNull();
    state.cloudError = null;
    state.threads[0]!.source = {
      ...state.threads[0]!.source,
      latestRunId: "run:native-follow-up",
      status: "completed",
      completedRunDurationMs: null,
      activityRunStartedAt: null,
      latestRunStartedAt: DateTime.makeUnsafe(600_000),
      latestRunCompletedAt: DateTime.makeUnsafe(625_000),
    };
    await screen.rerender(automaticView(true));
    expect(screen.container.querySelector('[aria-label="Total task duration"]')).toBeNull();
    state.chats = [
      {
        ...chat("untimed-import"),
        status: "idle",
        latestTurn: { startedAt: 100, completedAt: 220 },
        completedRunDurationMs: 120_000,
      },
    ];
    await screen.rerender(automaticView(true));
    expect(screen.container.querySelector('[aria-label="Total task duration"]')?.textContent).toBe(
      "2m",
    );
  },
);

it("keeps completed work in the task clock while another reply runs and after it finishes", async () => {
  using _state = setup();

  using _timers = fakeTimers();
  try {
    vi.setSystemTime(new Date("2026-10-26T12:00:24.561Z"));
    state.chats = [];
    const startedAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z");
    state.threads = [
      {
        ...localThread("total-task"),
        source: {
          automationOrigin: "t3",
          status: "running",
          activityRunStatus: "running",
          activityRunStartedAt: DateTime.makeUnsafe("2026-10-26T11:00:00Z"),
          activityRunExecutionStartedAt: startedAt,
          latestRunStartedAt: startedAt,
          completedRunDurationMs: 233_000,
        },
      },
    ];
    await using screen = await render(automaticView(true), { router: false });
    const row = screen.container.querySelector("a")!;
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("4m");
    await act(() => vi.advanceTimersByTime(60_000));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("5m");
    state.threads[0]!.source = {
      automationOrigin: "t3",
      status: "completed",
      latestRunStartedAt: startedAt,
      latestRunCompletedAt: DateTime.makeUnsafe("2026-10-26T12:01:24.561Z"),
      completedRunDurationMs: 317_561,
    };
    await screen.rerender(automaticView(true));
    await act(() => vi.advanceTimersByTime(3_600_000));
    expect(row.querySelector('[aria-label="Total task duration"]')?.textContent).toBe("5m");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a one-time dispatch waiting and shows its consumed trigger as completed", async () => {
  using _state = setup();

  state.threads = [{ ...localThread("one-time"), source: { automationOrigin: "external" } }];
  const task = {
    ...localTask("one-time", true),
    schedule: { type: "once" as const, at: "2026-10-31T14:04:08.930Z" },
    nextRunAt: null,
    pendingDispatchThreadIds: [ThreadId.make("one-time")],
  };
  state.tasks = [task];
  await using screen = await render(automaticView(true), { router: false });
  expect(screen.container.querySelector('a[aria-label="Local one-time, waiting"]')).not.toBeNull();
  state.tasks = [{ ...task, pendingDispatchThreadIds: [] }];
  await screen.rerender(automaticView(true));
  expect(
    screen.container.querySelector('a[aria-label="Local one-time, completed"]'),
  ).not.toBeNull();
});

it("lists automatic chats from linked environments alongside primary automatic chats", async () => {
  using _state = setup();

  state.threads = [
    {
      ...localThread("remote-filter"),
      environmentId: "leaseweb",
      title: "[filter] REC-66301",
      source: { createdBy: "system", automationOrigin: "external" },
    },
  ];
  await using screen = await render(automaticView(true), { router: false });
  const link = screen.container.querySelector<HTMLAnchorElement>(
    'a[href="/leaseweb/remote-filter"]',
  );
  expect(link).not.toBeNull();
  expect(link?.textContent).toContain("[filter] REC-66301");
});

function setup() {
  state.accountId = "account";
  state.environmentId = "env";
  state.params = {};
  state.threads = [];
  state.hasMore = false;
  state.cloudError = null;
  state.tasks = [];
  state.supportsVisits = false;
  state.visit.mockReset().mockImplementation(async ({ environmentId, input }) => {
    const thread = state.threads.find(
      (thread) => thread.environmentId === environmentId && thread.id === input.threadId,
    );
    if (thread) thread.lastVisitedAt = input.visitedAt;
    return { _tag: "Success", value: undefined };
  });
  state.chats = [chat("one"), chat("two"), chat("user", "user")];
  onToggle.mockClear();
  useUiStateStore.setState({ threadLastVisitedAtById: {} });

  return {
    [Symbol.dispose]() {
      vi.unstubAllGlobals();
    },
  };
}
