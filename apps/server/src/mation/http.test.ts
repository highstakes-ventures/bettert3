import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import { AuthSessionId, CommandId, EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import { BetterT3HttpApi, ExecutionHttpApi } from "@t3tools/contracts/bettert3Http";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Etag from "effect/http/Etag";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as Requests from "../orchestration-v2/ExecutionRequestService.ts";
import * as RequestsHttp from "../orchestration-v2/executionRequestsHttp.ts";
import * as Execution from "./AutomationExecutionService.ts";
import { layer } from "./http.ts";

class MationTestApi extends HttpApi.make(BetterT3HttpApi.identifier).add(
  BetterT3HttpApi.groups.mation,
) {}
it("Mation frontend requests and generic executions enforce the destination environment scopes", async () => {
  const forwarded: string[] = [];
  const routes = HttpApiBuilder.layer(MationTestApi).pipe(
    Layer.provide(layer),
    Layer.merge(HttpApiBuilder.layer(ExecutionHttpApi).pipe(Layer.provide(RequestsHttp.layer))),
    Layer.provide(
      Layer.mock(Requests.ExecutionRequestService)({
        get: () =>
          Effect.fail(
            new Requests.ExecutionNotFoundError({ commandId: CommandId.make("fixture") }),
          ),
        start: (commandId, input) =>
          Effect.sync(() => {
            forwarded.push(`PUT ${commandId} ${input.messageId}`);
            return {
              ref: {
                environmentId: EnvironmentId.make("env"),
                threadId: input.threadId,
                runId: RunId.make("run"),
              },
              status: "queued",
              startedAt: null,
              completedAt: null,
              worktreePath: null,
              branch: null,
            } as const;
          }),
        renewLifecycle: (commandId, input) =>
          Effect.sync(() => {
            forwarded.push(`RENEW ${commandId} ${input.threadId}`);
            return {
              commandId,
              threadId: input.threadId,
              mode: "managed" as const,
              leaseUntil: input.leaseUntil,
              finishedAt: null,
              settleOnFinish: true,
            };
          }),
        finishLifecycle: (commandId, input) =>
          Effect.sync(() => {
            forwarded.push(`FINISH ${commandId} ${input.threadId}`);
            return {
              commandId,
              threadId: input.threadId,
              mode: "managed" as const,
              leaseUntil: null,
              finishedAt: "2026-12-27T10:00:00.000Z",
              settleOnFinish: input.settle !== false,
            };
          }),
      }),
    ),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provide(
      Layer.mock(Auth.EnvironmentAuth)({
        authenticateHttpRequest: (request) =>
          request.headers.authorization === "Bearer reader"
            ? Effect.succeed({
                sessionId: AuthSessionId.make("reader"),
                subject: "cli-issued-session",
                method: "bearer-access-token",
                scopes: ["orchestration:read"],
              })
            : request.headers.authorization === "Bearer operator"
              ? Effect.succeed({
                  sessionId: AuthSessionId.make("operator"),
                  subject: "cli-issued-session",
                  method: "bearer-access-token",
                  scopes: ["orchestration:read", "orchestration:operate"],
                })
              : Effect.fail(new Auth.ServerAuthInvalidCredentialError({ diagnostic: "test" })),
      }),
    ),
    Layer.provide(
      Layer.mock(Execution.AutomationExecutionService)({
        frontend: Effect.succeed({ html: "<main>Mation</main>" }),
        frontendRequest: (input) =>
          Effect.sync(() => {
            forwarded.push(`${input.method} ${input.path}`);
            return { status: 200, body: "{}" };
          }),
      }),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(
    routes.pipe(
      Layer.provide(NodeHttpPlatform.layer),
      Layer.provide(Etag.layerWeak),
      Layer.provide(NodeServices.layer),
    ),
    { disableLogger: true },
  );
  const request = (method: string, token: string) =>
    handler(
      new Request("http://t3.test/api/mation/request", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: `{"path":"automations","method":"${method}"}`,
      }),
    );
  try {
    expect((await request("GET", "reader")).status).toBe(200);
    expect((await request("POST", "reader")).status).toBe(403);
    expect((await request("POST", "operator")).status).toBe(200);
    expect((await request("GET", "invalid")).status).toBe(401);
    expect(forwarded).toEqual(["GET automations", "POST automations"]);
    const executionRequest = (token: string) =>
      handler(
        new Request("http://t3.test/api/executions/caller%3Asubmission", {
          method: "PUT",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            threadId: "thread",
            messageId: "message",
            title: "Request",
            prompt: "Read only",
            target: {
              projectId: "project",
              threadId: null,
              modelSelection: { instanceId: "codex", model: "test" },
              runtimeMode: "auto",
              interactionMode: "default",
            },
            lifecycle: { mode: "settle-on-complete" },
          }),
        }),
      );
    expect((await executionRequest("reader")).status).toBe(403);
    expect((await executionRequest("operator")).status).toBe(200);
    expect((await executionRequest("invalid")).status).toBe(401);
    expect(forwarded.at(-1)).toBe("PUT caller:submission message");
    const renewRequest = (token: string) =>
      handler(
        new Request("http://t3.test/api/executions/caller%3Asubmission/lifecycle/renew", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            projectId: "project",
            threadId: "thread",
            leaseUntil: "2026-12-27T10:30:00.000Z",
          }),
        }),
      );
    expect((await renewRequest("reader")).status).toBe(403);
    expect((await renewRequest("operator")).status).toBe(200);
    expect((await renewRequest("invalid")).status).toBe(401);
    expect(forwarded.at(-1)).toBe("RENEW caller:submission thread");
    const finishRequest = (token: string) =>
      handler(
        new Request("http://t3.test/api/executions/caller%3Asubmission/lifecycle/finish", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            projectId: "project",
            threadId: "thread",
          }),
        }),
      );
    expect((await finishRequest("reader")).status).toBe(403);
    expect((await finishRequest("operator")).status).toBe(200);
    expect((await finishRequest("invalid")).status).toBe(401);
    expect(forwarded.at(-1)).toBe("FINISH caller:submission thread");
    const lookup =
      "http://t3.test/api/executions/caller%3Amissing?projectId=project&threadId=thread&messageId=message";
    expect(
      (await handler(new Request(lookup, { headers: { authorization: "Bearer reader" } }))).status,
    ).toBe(404);
    expect((await handler(new Request(lookup))).status).toBe(401);
  } finally {
    await dispose();
  }
});
