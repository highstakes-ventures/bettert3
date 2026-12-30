import { BETTERT3_WS_METHODS, BetterT3RpcGroup } from "@t3tools/contracts/bettert3Rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { RpcInstrumentation } from "../observability/RpcInstrumentation.ts";
import * as CloudThreadService from "../orchestration-v2/CloudThreadService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as CodexCloudChats from "../provider/CodexCloudChats.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import { makeAutomaticChatsService } from "./AutomaticChatsService.ts";

export const layer = BetterT3RpcGroup.middleware(RpcInstrumentation).toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const orchestrationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const automaticChats = makeAutomaticChatsService({
      sql,
      threadManagement,
      orchestrationEvents,
    });
    const cloudChats = yield* CodexCloudChats.CodexCloudChats;
    const cloudThreads = yield* CloudThreadService.CloudThreadService;
    const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
    return {
      [BETTERT3_WS_METHODS.automaticChatsList]: (input) => automaticChats.list(input),
      [BETTERT3_WS_METHODS.automaticChatsSubscribe]: () => automaticChats.subscribe(),
      [BETTERT3_WS_METHODS.cloudChatsDestinations]: (input) =>
        cloudChats
          .destinations(input.instanceId)
          .pipe(Effect.map((destinations) => ({ destinations }))),
      [BETTERT3_WS_METHODS.cloudChatsList]: () => cloudChats.list(),
      [BETTERT3_WS_METHODS.cloudChatsRead]: (input) => cloudChats.read(input),
      [BETTERT3_WS_METHODS.cloudChatsOpen]: (input) => cloudThreads.open(input),
      [BETTERT3_WS_METHODS.scheduledTasksList]: () => scheduledTasks.list(),
    };
  }),
);

export const layerWsDependencies = (
  cloudChats: CodexCloudChats.CodexCloudChats["Service"],
  cloudThreads: CloudThreadService.CloudThreadService["Service"],
) =>
  Layer.merge(
    Layer.succeed(CodexCloudChats.CodexCloudChats, cloudChats),
    Layer.succeed(CloudThreadService.CloudThreadService, cloudThreads),
  );
