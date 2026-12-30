/**
 * Factory (`factory.localhost`) as a standalone issue tracker. Reads and writes tickets directly
 * against the local Factory HTTP API (`FACTORY_URL`, default `http://127.0.0.1:4380`) with no API
 * key required.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import {
  DEFAULT_FACTORY_DASHBOARD_URL,
  FACTORY_ISSUE_DEFAULT_SCOPE,
  FACTORY_ISSUE_HOST,
  FACTORY_ISSUE_TRACKER_KIND,
  FACTORY_ISSUE_WORKSPACE,
  formatFactoryIssueUrl,
  parseFactoryIssueUrl,
} from "@t3tools/contracts/factory";
import {
  type IssueActor,
  type IssueCapabilities,
  type IssueComment,
  type IssueEvent,
  type IssueLabel,
  type IssueLinkedPullRequest,
  type IssueState,
  type IssueViewerPermissions,
  type StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
  type StandaloneIssueTrackerApi,
  type TrackerIssueDetail,
  type TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

const DEFAULT_FACTORY_API_URL = "http://127.0.0.1:4380";
const REQUEST_TIMEOUT = "15 seconds";
const HEALTH_TIMEOUT = "8 seconds";

const STAGE_ORDER = [
  "intake",
  "filtering",
  "needs_clarification",
  "blocked",
  "ready",
  "building",
  "reviewing",
  "needs_human",
  "staging",
  "done",
  "parked",
] as const;

type FactoryStage = (typeof STAGE_ORDER)[number];

const STAGE_LABEL: Record<FactoryStage, string> = {
  intake: "Intake",
  filtering: "Filtering",
  needs_clarification: "Needs clarification",
  blocked: "Blocked",
  ready: "Ready",
  building: "Building",
  reviewing: "Reviewing",
  needs_human: "Needs human",
  staging: "Staging",
  done: "Done",
  parked: "Parked",
};

const STAGE_BY_NAME = new Map<string, FactoryStage>(
  STAGE_ORDER.flatMap((stage) => [
    [stage.toLowerCase(), stage] as const,
    [STAGE_LABEL[stage].toLowerCase(), stage] as const,
  ]),
);

const ALL_STATES: ReadonlyArray<IssueState> = STAGE_ORDER.map((stage) => toIssueState(stage));

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: FACTORY_ISSUE_TRACKER_KIND,
  displayName: "Factory",
  host: FACTORY_ISSUE_HOST,
  scopeNoun: "queue",
  credential: {
    label: "Factory API URL",
    helpUrl: null,
  },
};

const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: false,
  assignees: false,
  reactions: false,
  templates: false,
  linkedPullRequests: true,
  events: true,
  search: true,
};

const VIEWER_PERMISSIONS: IssueViewerPermissions = {
  setState: true,
  comment: true,
  edit: true,
  labels: false,
  assignees: false,
};

const HealthResponse = Schema.Struct({
  ok: Schema.Boolean,
  name: Schema.optional(Schema.String),
  nodeName: Schema.optional(Schema.String),
});

const FactoryTicketComment = Schema.Struct({
  id: Schema.String,
  actor: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});

const FactoryTicketActivity = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  actor: Schema.String,
  field: Schema.String,
  value: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
});

const FactoryTicket = Schema.Struct({
  id: Schema.String,
  identifier: Schema.String,
  title: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  stage: Schema.String,
  pool: Schema.optional(Schema.String),
  area: Schema.optional(Schema.NullOr(Schema.String)),
  priority: Schema.optional(Schema.Number),
  pullRequestUrl: Schema.optional(Schema.NullOr(Schema.String)),
  doneAt: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

const FactoryTicketDetail = Schema.Struct({
  ...FactoryTicket.fields,
  comments: Schema.optional(Schema.Array(FactoryTicketComment)),
  activity: Schema.optional(Schema.Array(FactoryTicketActivity)),
});

type FactoryTicketType = typeof FactoryTicket.Type;
type FactoryTicketDetailType = typeof FactoryTicketDetail.Type;

const decodeHealth = Schema.decodeUnknownEffect(HealthResponse);
const decodeTicketList = Schema.decodeUnknownEffect(Schema.Array(FactoryTicket));
const decodeTicketDetail = Schema.decodeUnknownEffect(FactoryTicketDetail);
const decodeTicket = Schema.decodeUnknownEffect(FactoryTicket);
const decodeTicketComment = Schema.decodeUnknownEffect(FactoryTicketComment);

const GITHUB_PR_URL_RE = /^https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i;

const PRIORITY_LABELS: Partial<Record<number, IssueLabel>> = {
  1: { name: "P1 Urgent", color: "ef4444" },
  2: { name: "P2 High", color: "f97316" },
  3: { name: "P3 Medium", color: "eab308" },
  4: { name: "P4 Low", color: "6b7280" },
};

const POOL_COLORS: Record<string, string> = {
  builder: "6366f1",
  filter: "0ea5e9",
  refine: "a855f7",
  "ci-repair": "f59e0b",
  dogfood: "10b981",
  release: "ec4899",
};

function parseValidHttpUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password) return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

function resolveDashboardUrl(apiUrl: URL, configuredPublicUrl: URL | null): string {
  if (configuredPublicUrl !== null) return configuredPublicUrl.origin;
  if (!isLoopbackHost(apiUrl.hostname)) return apiUrl.origin;
  return DEFAULT_FACTORY_DASHBOARD_URL;
}

function toIssueState(stage: string): IssueState {
  const normalized = stage.trim().toLowerCase() as FactoryStage;
  const label = STAGE_LABEL[normalized] ?? stage;
  if (normalized === "done") {
    return { category: "closed", name: label, closeReason: "completed" };
  }
  if (normalized === "parked") {
    return { category: "closed", name: label, closeReason: "parked" };
  }
  return { category: "open", name: label };
}

function toActor(actor: string): IssueActor {
  const trimmed = actor.trim() || "factory";
  const isHuman = trimmed.toLowerCase() === "you";
  return {
    login: trimmed,
    name: isHuman ? "You" : trimmed,
    avatarUrl: null,
    ...(isHuman ? {} : { isBot: true }),
  };
}

function ticketLabels(ticket: FactoryTicketType): ReadonlyArray<IssueLabel> {
  const labels: IssueLabel[] = [];
  if (ticket.priority !== undefined) {
    const priority = PRIORITY_LABELS[ticket.priority];
    if (priority) labels.push(priority);
  }
  if (ticket.pool) {
    labels.push({
      name: ticket.pool,
      color: POOL_COLORS[ticket.pool] ?? "64748b",
    });
  }
  if (ticket.area) {
    labels.push({ name: ticket.area, color: "475569" });
  }
  return labels;
}

const FACTORY_AUTHOR: IssueActor = {
  login: "factory",
  name: "Factory",
  avatarUrl: null,
  isBot: true,
};

function toSummary(
  ticket: FactoryTicketType,
  dashboardUrl: string,
  commentCount = 0,
): TrackerIssueSummary {
  const state = toIssueState(ticket.stage);
  return {
    key: ticket.identifier,
    displayKey: ticket.identifier,
    title: ticket.title,
    url: formatFactoryIssueUrl(ticket.identifier, dashboardUrl),
    author: FACTORY_AUTHOR,
    state,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    closedAt: state.category === "closed" ? (ticket.doneAt ?? ticket.updatedAt) : null,
    assignees: [],
    labels: ticketLabels(ticket),
    commentCount,
  };
}

function toLinkedPullRequests(
  ticket: FactoryTicketDetailType,
): ReadonlyArray<IssueLinkedPullRequest> {
  const prUrl = ticket.pullRequestUrl?.trim();
  if (!prUrl) return [];
  const match = GITHUB_PR_URL_RE.exec(prUrl);
  if (!match?.[1] || !match[2]) return [];
  const number = Number(match[2]);
  if (!Number.isSafeInteger(number) || number <= 0) return [];
  const normalizedStage = ticket.stage.trim().toLowerCase();
  const state =
    normalizedStage === "staging" || normalizedStage === "done"
      ? ("merged" as const)
      : ("open" as const);
  return [
    {
      repository: match[1],
      number,
      title: `PR #${number}`,
      url: prUrl,
      state,
      isDraft: false,
      closesIssue: true,
    },
  ];
}

function toComments(
  ticket: FactoryTicketDetailType,
  dashboardUrl: string,
): ReadonlyArray<IssueComment> {
  return (ticket.comments ?? []).map((comment) => ({
    id: comment.id,
    author: toActor(comment.actor),
    body: absolutizeScreenshotUrls(comment.body, dashboardUrl),
    createdAt: comment.createdAt,
    url: null,
  }));
}

function toEvents(ticket: FactoryTicketDetailType): ReadonlyArray<IssueEvent> {
  const events: IssueEvent[] = [];
  for (const entry of ticket.activity ?? []) {
    if (entry.field === "stage" && typeof entry.value === "string") {
      const targetState = toIssueState(entry.value);
      events.push({
        id: entry.id,
        kind: targetState.category === "closed" ? "closed" : "state-changed",
        actor: toActor(entry.actor),
        createdAt: entry.at,
        detail: targetState.name,
      });
    } else if (entry.field === "title" && typeof entry.value === "string" && entry.value.trim()) {
      events.push({
        id: entry.id,
        kind: "renamed",
        actor: toActor(entry.actor),
        createdAt: entry.at,
        detail: entry.value.trim(),
      });
    }
  }
  return events;
}

const RELATIVE_SCREENSHOT_MD_RE = /(\]\()(\/api\/v1\/ticket-screenshots\/[^)\s]+)(\))/g;

function absolutizeScreenshotUrls(body: string, dashboardUrl: string): string {
  const base = dashboardUrl.trim().replace(/\/+$/, "");
  if (!base) return body;
  return body.replace(RELATIVE_SCREENSHOT_MD_RE, `$1${base}$2$3`);
}

function relativizeScreenshotUrls(body: string, dashboardUrl: string): string {
  const base = dashboardUrl.trim().replace(/\/+$/, "");
  if (!base) return body;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return body.replace(
    new RegExp(`(\\]\\()${escaped}(\\/api\\/v1\\/ticket-screenshots\\/[^)\\s]+)(\\))`, "g"),
    "$1$2$3",
  );
}

function toDetail(ticket: FactoryTicketDetailType, dashboardUrl: string): TrackerIssueDetail {
  const comments = toComments(ticket, dashboardUrl);
  return {
    ...toSummary(ticket, dashboardUrl, comments.length),
    body: absolutizeScreenshotUrls(ticket.description ?? "", dashboardUrl),
    viewer: "you",
    viewerPermissions: VIEWER_PERMISSIONS,
    states: ALL_STATES,
    comments,
    commentsCursor: null,
    events: toEvents(ticket),
    linkedPullRequests: toLinkedPullRequests(ticket),
  };
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const parsed = Number.parseInt(cursor, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function factoryError(
  operation: string,
  reason: "unauthenticated" | "not-found" | "failed",
  detail: string,
  cause?: unknown,
): IssueTrackerError {
  return new IssueTrackerError({
    tracker: FACTORY_ISSUE_TRACKER_KIND,
    operation,
    reason,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });
}

export function resolveFactoryApiUrl(
  env: Readonly<Record<string, string | undefined>>,
  credential: Option.Option<IssueTrackerCredential>,
): URL {
  if (Option.isSome(credential)) {
    const fromCredential = parseValidHttpUrl(credential.value.token);
    if (fromCredential !== null) return fromCredential;
  }
  return parseValidHttpUrl(env.FACTORY_URL) ?? new URL(DEFAULT_FACTORY_API_URL);
}

export const make: Effect.Effect<
  StandaloneIssueTrackerApi,
  never,
  HttpClient.HttpClient | IssueTrackerHost.IssueTrackerHost
> = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;
  const hostEnv = yield* Effect.serviceOption(HostProcess.Environment);
  const env: Readonly<Record<string, string | undefined>> = Option.isSome(hostEnv)
    ? hostEnv.value
    : process.env;
  const configuredPublicUrl = parseValidHttpUrl(env.FACTORY_PUBLIC_URL);

  const readEndpoint = () =>
    host.credentials.get(FACTORY_ISSUE_TRACKER_KIND).pipe(
      Effect.orElseSucceed(() => Option.none<IssueTrackerCredential>()),
      Effect.map((credential) => {
        const apiUrl = resolveFactoryApiUrl(env, credential);
        return {
          apiUrl,
          dashboardUrl: resolveDashboardUrl(apiUrl, configuredPublicUrl),
        };
      }),
    );

  const requestJson = Effect.fn("FactoryIssueTracker.requestJson")(function* <A>(options: {
    readonly operation: string;
    readonly method: "GET" | "POST" | "PATCH";
    readonly path: string;
    readonly body?: unknown;
    readonly decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError>;
    readonly apiUrl?: URL;
    readonly timeout?: typeof REQUEST_TIMEOUT | typeof HEALTH_TIMEOUT;
    readonly unreachableAsUnauthenticated?: boolean;
  }) {
    const apiUrl = options.apiUrl ?? (yield* readEndpoint()).apiUrl;
    const target = new URL(options.path, apiUrl).href;
    let req =
      options.method === "GET"
        ? HttpClientRequest.get(target)
        : options.method === "POST"
          ? HttpClientRequest.post(target)
          : HttpClientRequest.patch(target);
    req = HttpClientRequest.setHeader(req, "accept", "application/json");
    if (options.method !== "GET") {
      req = HttpClientRequest.setHeader(req, "x-factory-actor", "you");
    }
    if (options.body !== undefined) {
      req = HttpClientRequest.bodyJsonUnsafe(req, options.body);
    }
    const response = yield* http.execute(req).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.timeout(options.timeout ?? REQUEST_TIMEOUT),
      Effect.mapError((cause) =>
        factoryError(
          options.operation,
          options.unreachableAsUnauthenticated ? "unauthenticated" : "failed",
          "Factory is not reachable.",
          cause,
        ),
      ),
    );
    if (response.status === 404) {
      return yield* factoryError(options.operation, "not-found", "Factory ticket not found.");
    }
    if (response.status < 200 || response.status >= 300) {
      const errorBody = yield* response.json.pipe(Effect.option);
      const detail =
        errorBody._tag === "Some" &&
        typeof errorBody.value === "object" &&
        errorBody.value !== null &&
        "error" in errorBody.value &&
        typeof (errorBody.value as { error?: unknown }).error === "string"
          ? (errorBody.value as { error: string }).error
          : `Factory returned HTTP ${response.status}.`;
      return yield* factoryError(options.operation, "failed", detail);
    }
    const parsed = yield* response.json.pipe(
      Effect.mapError((cause) =>
        factoryError(options.operation, "failed", "Factory returned unreadable JSON.", cause),
      ),
    );
    return yield* options
      .decode(parsed)
      .pipe(
        Effect.mapError((cause) =>
          factoryError(
            options.operation,
            "failed",
            "Factory returned an unexpected response.",
            cause,
          ),
        ),
      );
  });

  const probe = Effect.fn("FactoryIssueTracker.probeCredential")(function* (
    credential: IssueTrackerCredential,
  ) {
    const apiUrl = resolveFactoryApiUrl(env, Option.some(credential));
    const health = yield* requestJson({
      operation: "probeCredential",
      method: "GET",
      path: "/api/v1/health",
      decode: decodeHealth,
      apiUrl,
      timeout: HEALTH_TIMEOUT,
      unreachableAsUnauthenticated: true,
    });
    if (!health.ok) {
      return yield* factoryError(
        "probeCredential",
        "unauthenticated",
        "Factory health check failed.",
      );
    }
    return {
      account: health.nodeName?.trim() || health.name?.trim() || FACTORY_ISSUE_HOST,
      workspace: FACTORY_ISSUE_WORKSPACE,
      scopes: [{ key: FACTORY_ISSUE_DEFAULT_SCOPE, name: "Factory" }],
    };
  });

  const api: StandaloneIssueTrackerApi = {
    kind: FACTORY_ISSUE_TRACKER_KIND,
    capabilities: CAPABILITIES,
    standalone: DESCRIPTOR,
    parseIssueUrl: parseFactoryIssueUrl,
    probeCredential: probe,
    getViewer: () =>
      requestJson({
        operation: "getViewer",
        method: "GET",
        path: "/api/v1/health",
        decode: decodeHealth,
        timeout: HEALTH_TIMEOUT,
        unreachableAsUnauthenticated: true,
      }).pipe(Effect.as("you")),
    listIssues: Effect.fn("FactoryIssueTracker.listIssues")(function* (input) {
      const { apiUrl, dashboardUrl } = yield* readEndpoint();
      const search = new URLSearchParams();
      const query = input.query?.trim();
      if (query) search.set("q", query);
      const queryString = search.toString();
      const tickets = yield* requestJson({
        operation: "listIssues",
        method: "GET",
        path: queryString ? `/api/v1/tickets?${queryString}` : "/api/v1/tickets",
        decode: decodeTicketList,
        apiUrl,
      });
      const requiredLabels = (input.labels ?? []).map((label) => label.trim().toLowerCase());
      const filtered = tickets
        .map((ticket) => toSummary(ticket, dashboardUrl))
        .filter((summary) => {
          if (input.state === "open" && summary.state.category !== "open") return false;
          if (input.state === "closed" && summary.state.category !== "closed") return false;
          if (
            requiredLabels.length > 0 &&
            !requiredLabels.every((wanted) =>
              summary.labels.some((label) => label.name.toLowerCase() === wanted),
            )
          ) {
            return false;
          }
          return true;
        });
      const sortField = input.sort === "created" ? "createdAt" : "updatedAt";
      filtered.sort((a, b) => Date.parse(b[sortField]) - Date.parse(a[sortField]));
      const offset = parseCursor(input.cursor);
      const limit = Math.max(1, input.limit);
      const items = filtered.slice(offset, offset + limit);
      const nextOffset = offset + items.length;
      return {
        items,
        nextCursor: nextOffset < filtered.length ? String(nextOffset) : null,
      };
    }),
    getIssueSummaries: Effect.fn("FactoryIssueTracker.getIssueSummaries")(function* (input) {
      const { apiUrl, dashboardUrl } = yield* readEndpoint();
      const tickets = yield* requestJson({
        operation: "getIssueSummaries",
        method: "GET",
        path: "/api/v1/tickets",
        decode: decodeTicketList,
        apiUrl,
      });
      const wanted = new Set(input.keys.map((key) => key.trim().toLowerCase()));
      return tickets
        .filter(
          (ticket) =>
            wanted.has(ticket.identifier.toLowerCase()) || wanted.has(ticket.id.toLowerCase()),
        )
        .map((ticket) => toSummary(ticket, dashboardUrl));
    }),
    getIssue: Effect.fn("FactoryIssueTracker.getIssue")(function* (input) {
      const { apiUrl, dashboardUrl } = yield* readEndpoint();
      const ticket = yield* requestJson({
        operation: "getIssue",
        method: "GET",
        path: `/api/v1/tickets/${encodeURIComponent(input.key.trim())}`,
        decode: decodeTicketDetail,
        apiUrl,
      });
      return toDetail(ticket, dashboardUrl);
    }),
    getIssueLink: Effect.fn("FactoryIssueTracker.getIssueLink")(function* (input) {
      const { apiUrl, dashboardUrl } = yield* readEndpoint();
      const ticket = yield* requestJson({
        operation: "getIssueLink",
        method: "GET",
        path: `/api/v1/tickets/${encodeURIComponent(input.key.trim())}`,
        decode: decodeTicket,
        apiUrl,
      });
      return {
        title: ticket.title,
        displayKey: ticket.identifier,
        url: formatFactoryIssueUrl(ticket.identifier, dashboardUrl),
      };
    }),
    getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    create: Effect.fn("FactoryIssueTracker.create")(function* (input) {
      const { apiUrl, dashboardUrl } = yield* readEndpoint();
      const created = yield* requestJson({
        operation: "create",
        method: "POST",
        path: "/api/v1/tickets",
        body: {
          title: input.title,
          description: relativizeScreenshotUrls(input.body, dashboardUrl),
        },
        decode: decodeTicket,
        apiUrl,
      });
      return {
        key: created.identifier,
        displayKey: created.identifier,
        url: formatFactoryIssueUrl(created.identifier, dashboardUrl),
      };
    }),
    comment: Effect.fn("FactoryIssueTracker.comment")(function* (input) {
      const { apiUrl, dashboardUrl } = yield* readEndpoint();
      yield* requestJson({
        operation: "comment",
        method: "POST",
        path: `/api/v1/tickets/${encodeURIComponent(input.key.trim())}/comments`,
        body: { body: relativizeScreenshotUrls(input.body, dashboardUrl) },
        decode: decodeTicketComment,
        apiUrl,
      });
    }),
    update: Effect.fn("FactoryIssueTracker.update")(function* (input) {
      const { apiUrl, dashboardUrl } = yield* readEndpoint();
      yield* requestJson({
        operation: "update",
        method: "PATCH",
        path: `/api/v1/tickets/${encodeURIComponent(input.key.trim())}`,
        body: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.body !== undefined
            ? { description: relativizeScreenshotUrls(input.body, dashboardUrl) }
            : {}),
        },
        decode: decodeTicket,
        apiUrl,
      });
    }),
    setState: (input) => {
      const stage = STAGE_BY_NAME.get(input.state.trim().toLowerCase());
      if (stage === undefined) {
        return Effect.fail(
          factoryError("setState", "failed", `Unknown Factory stage: ${input.state}`),
        );
      }
      return requestJson({
        operation: "setState",
        method: "PATCH",
        path: `/api/v1/tickets/${encodeURIComponent(input.key.trim())}`,
        body: { stage },
        decode: decodeTicket,
      }).pipe(Effect.asVoid);
    },
  };

  return api;
});
