import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { describe, expect, it } from "@effect/vitest";
import {
  FACTORY_ISSUE_DEFAULT_SCOPE,
  FACTORY_ISSUE_HOST,
  FACTORY_ISSUE_TRACKER_KIND,
  parseFactoryIssueUrl,
  parseFactoryScreenshotUrl,
} from "@t3tools/contracts/factory";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as FactoryIssueTracker from "./FactoryIssueTracker.ts";
import { factoryScreenshotResponse } from "./factoryMediaResponse.ts";

function makeStubFactoryHttpClient() {
  const requests: Array<{ method: string; url: string; actor: string | undefined; body: unknown }> =
    [];
  const tickets = new Map<
    string,
    {
      id: string;
      identifier: string;
      title: string;
      description: string | null;
      stage: string;
      pool: string;
      area: string | null;
      priority: number;
      pullRequestUrl: string | null;
      doneAt: string | null;
      createdAt: string;
      updatedAt: string;
      comments: Array<{ id: string; actor: string; body: string; createdAt: string }>;
      activity: Array<{
        id: string;
        at: string;
        actor: string;
        field: string;
        value: string | number | null;
      }>;
    }
  >([
    [
      "FAC-101",
      {
        id: "t-101",
        identifier: "FAC-101",
        title: "Open Factory tickets in BetterT3",
        description: "## Problem\n\nTickets open in browser.\n",
        stage: "ready",
        pool: "builder",
        area: "fullstack",
        priority: 1,
        pullRequestUrl: "https://github.com/highstakes-ventures/bettert3/pull/42",
        doneAt: null,
        createdAt: "2026-12-24T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
        comments: [
          {
            id: "c-1",
            actor: "you",
            body: "Needs side panel support\n![After — fixed](/api/v1/ticket-screenshots/0a1b2c3d-4e5f-6789-abcd-ef0123456789.png)",
            createdAt: "2026-12-25T09:00:00.000Z",
          },
        ],
        activity: [
          {
            id: "a-1",
            at: "2026-12-25T09:30:00.000Z",
            actor: "agent:filter",
            field: "stage",
            value: "ready",
          },
        ],
      },
    ],
    [
      "FAC-102",
      {
        id: "t-102",
        identifier: "FAC-102",
        title: "Parked idea",
        description: "Hold for later",
        stage: "parked",
        pool: "builder",
        area: null,
        priority: 4,
        pullRequestUrl: null,
        doneAt: null,
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-21T10:00:00.000Z",
        comments: [],
        activity: [],
      },
    ],
  ]);

  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const rawBody =
        request.body._tag === "Uint8Array"
          ? new TextDecoder().decode(request.body.body)
          : undefined;
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
      const actor = request.headers["x-factory-actor"];
      requests.push({
        method: request.method,
        url: `${url.pathname}${url.search}`,
        actor,
        body,
      });

      const respond = (status: number, payload: unknown) =>
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(payload), {
            status,
            headers: { "content-type": "application/json" },
          }),
        );

      if (request.method === "GET" && url.pathname === "/api/v1/health") {
        return respond(200, { ok: true, name: "factory.localhost", nodeName: "local-dev" });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/tickets") {
        const q = url.searchParams.get("q")?.toLowerCase();
        const rows = [...tickets.values()].filter(
          (ticket) =>
            !q ||
            ticket.identifier.toLowerCase().includes(q) ||
            ticket.title.toLowerCase().includes(q),
        );
        return respond(200, rows);
      }
      if (request.method === "POST" && url.pathname === "/api/v1/tickets") {
        const created = {
          id: "t-103",
          identifier: "FAC-103",
          title: String(body?.title ?? ""),
          description: typeof body?.description === "string" ? body.description : null,
          stage: "intake",
          pool: "builder",
          area: null,
          priority: 3,
          pullRequestUrl: null,
          doneAt: null,
          createdAt: "2026-12-25T11:00:00.000Z",
          updatedAt: "2026-12-25T11:00:00.000Z",
          comments: [],
          activity: [],
        };
        tickets.set(created.identifier, created);
        return respond(201, created);
      }
      const commentMatch = /^\/api\/v1\/tickets\/([^/]+)\/comments$/.exec(url.pathname);
      if (request.method === "POST" && commentMatch?.[1]) {
        const ticket = tickets.get(decodeURIComponent(commentMatch[1]));
        if (!ticket) return respond(404, { error: "Ticket not found" });
        const comment = {
          id: `c-${ticket.comments.length + 1}`,
          actor: "you",
          body: String(body?.body ?? ""),
          createdAt: "2026-12-25T11:05:00.000Z",
        };
        ticket.comments.push(comment);
        return respond(201, comment);
      }
      const ticketMatch = /^\/api\/v1\/tickets\/([^/]+)$/.exec(url.pathname);
      if (ticketMatch?.[1]) {
        const ticket = tickets.get(decodeURIComponent(ticketMatch[1]));
        if (!ticket) return respond(404, { error: "Ticket not found" });
        if (request.method === "GET") return respond(200, ticket);
        if (request.method === "PATCH") {
          if (typeof body?.stage === "string") ticket.stage = body.stage;
          if (typeof body?.title === "string") ticket.title = body.title;
          if (typeof body?.description === "string") ticket.description = body.description;
          return respond(200, ticket);
        }
      }
      return respond(404, { error: "Not found" });
    }),
  );

  return { client, requests };
}

describe("FactoryIssueTracker", () => {
  it("parses Factory ticket URLs and ignores unrelated hosts", () => {
    expect(
      parseFactoryIssueUrl(new URL("http://factory.localhost:4380/tickets?ticket=fac-101")),
    ).toEqual({
      host: FACTORY_ISSUE_HOST,
      workspace: "factory",
      scope: FACTORY_ISSUE_DEFAULT_SCOPE,
      key: "FAC-101",
    });
    expect(parseFactoryIssueUrl(new URL("http://127.0.0.1:4380/tickets?ticket=FAC-42"))?.key).toBe(
      "FAC-42",
    );
    expect(
      parseFactoryIssueUrl(new URL("http://factory.localhost:4380/api/v1/tickets/FAC-9"))?.key,
    ).toBe("FAC-9");
    expect(parseFactoryIssueUrl(new URL("https://example.com/tickets?ticket=FAC-1"))).toBeNull();
  });

  it.effect("reads, updates, comments on, and creates tickets via local Factory HTTP API", () =>
    Effect.gen(function* () {
      const { client, requests } = makeStubFactoryHttpClient();
      const layer = Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, client),
        Layer.succeed(IssueTrackerHost.IssueTrackerHost, {
          credentials: { get: () => Effect.succeedNone },
        }),
        Layer.succeed(HostProcess.Environment, { FACTORY_URL: "http://127.0.0.1:4380" }),
      );

      const tracker = yield* FactoryIssueTracker.make.pipe(Effect.provide(layer));
      expect(tracker.kind).toBe(FACTORY_ISSUE_TRACKER_KIND);

      const probed = yield* tracker.probeCredential({ token: "", fields: {} });
      expect(probed).toEqual({
        account: "local-dev",
        workspace: "factory",
        scopes: [{ key: "factory", name: "Factory" }],
      });

      const openPage = yield* tracker.listIssues({
        cwd: "/tmp",
        host: FACTORY_ISSUE_HOST,
        scope: FACTORY_ISSUE_DEFAULT_SCOPE,
        involvement: "all",
        state: "open",
        limit: 50,
        sort: "updated",
      });
      expect(openPage.items.map((item) => item.key)).toEqual(["FAC-101"]);

      const closedPage = yield* tracker.listIssues({
        cwd: "/tmp",
        host: FACTORY_ISSUE_HOST,
        scope: FACTORY_ISSUE_DEFAULT_SCOPE,
        involvement: "all",
        state: "closed",
        limit: 50,
        sort: "updated",
      });
      expect(closedPage.items.map((item) => item.key)).toEqual(["FAC-102"]);

      const detail = yield* tracker.getIssue({
        cwd: "/tmp",
        host: FACTORY_ISSUE_HOST,
        scope: FACTORY_ISSUE_DEFAULT_SCOPE,
        key: "FAC-101",
      });
      expect(detail.title).toBe("Open Factory tickets in BetterT3");
      expect(detail.comments).toHaveLength(1);
      expect(detail.comments[0]?.body).toContain(
        "http://factory.localhost:4380/api/v1/ticket-screenshots/0a1b2c3d-4e5f-6789-abcd-ef0123456789.png",
      );
      expect(detail.events).toHaveLength(1);
      expect(detail.linkedPullRequests).toHaveLength(1);
      expect(detail.linkedPullRequests[0]?.number).toBe(42);

      yield* tracker.setState!({
        cwd: "/tmp",
        host: FACTORY_ISSUE_HOST,
        scope: FACTORY_ISSUE_DEFAULT_SCOPE,
        key: "FAC-101",
        state: "Done",
      });
      yield* tracker.comment!({
        cwd: "/tmp",
        host: FACTORY_ISSUE_HOST,
        scope: FACTORY_ISSUE_DEFAULT_SCOPE,
        key: "FAC-101",
        body: "Shipped",
      });
      const created = yield* tracker.create!({
        cwd: "/tmp",
        host: FACTORY_ISSUE_HOST,
        scope: FACTORY_ISSUE_DEFAULT_SCOPE,
        title: "Follow-up",
        body: "Details",
        labels: [],
        assignees: [],
      });
      expect(created.key).toBe("FAC-103");

      const mutations = requests.filter((req) => req.method !== "GET");
      expect(mutations.every((req) => req.actor === "you")).toBe(true);
    }),
  );

  it.effect("parses and proxies Factory screenshot PNGs while rejecting non-Factory URLs", () =>
    Effect.gen(function* () {
      expect(
        parseFactoryScreenshotUrl(
          "http://factory.localhost:4380/api/v1/ticket-screenshots/0a1b2c3d-4e5f-6789-abcd-ef0123456789.png",
        ),
      ).toEqual({
        path: "/api/v1/ticket-screenshots/0a1b2c3d-4e5f-6789-abcd-ef0123456789.png",
        fileName: "0a1b2c3d-4e5f-6789-abcd-ef0123456789.png",
      });
      expect(
        parseFactoryScreenshotUrl("https://evil.example/api/v1/ticket-screenshots/0a1b.png"),
      ).toBeNull();
      expect(
        parseFactoryScreenshotUrl("http://factory.localhost:4380/api/v1/ticket-screenshots/../etc"),
      ).toBeNull();

      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          const url = new URL(request.url);
          if (url.pathname === "/api/v1/ticket-screenshots/0a1b.png") {
            return HttpClientResponse.fromWeb(
              request,
              new Response(pngBytes, {
                status: 200,
                headers: {
                  "content-type": "image/png",
                  "cross-origin-resource-policy": "same-origin",
                },
              }),
            );
          }
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
        }),
      );

      const response = yield* factoryScreenshotResponse({
        path: "/api/v1/ticket-screenshots/0a1b.png",
        expiresAt: 3_600_000,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(HttpClient.HttpClient, client),
            Layer.succeed(HostProcess.Environment, { FACTORY_URL: "http://127.0.0.1:4380" }),
          ),
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toBe("image/png");
      expect(response.headers["cross-origin-resource-policy"]).toBeUndefined();

      const invalid = yield* factoryScreenshotResponse({
        path: "/api/v1/tickets",
        expiresAt: 3_600_000,
      });
      expect(invalid.status).toBe(404);
    }),
  );
});
