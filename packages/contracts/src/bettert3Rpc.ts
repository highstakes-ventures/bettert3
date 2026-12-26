import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  EnvironmentAuthorizationError,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "./auth.ts";
import {
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskError,
} from "./scheduledTask.ts";
import { RpcScopeAuthorization, WsRpcGroup } from "./rpc.ts";
import {
  AutomaticChatsChangeEvent,
  AutomaticChatsError,
  AutomaticChatsListInput,
  AutomaticChatsListResult,
  AutomaticChatsSubscribeInput,
} from "./bettert3AutomaticChats.ts";
import { CloudChatDestinationsResult } from "./cloudChats.ts";
import {
  CloudChatOpenInput,
  CloudChatOpenResult,
  CloudChatListInput,
  CloudChatListResult,
  CloudChatReadInput,
  CloudChatReadResult,
  CloudChatError,
} from "./cloudChats.ts";

export const BETTERT3_WS_METHODS = {
  automaticChatsList: "automaticChats.list",
  automaticChatsSubscribe: "automaticChats.subscribe",
  cloudChatsDestinations: "cloudChats.destinations",
  cloudChatsList: "cloudChats.list",
  cloudChatsRead: "cloudChats.read",
  cloudChatsOpen: "cloudChats.open",
  scheduledTasksList: "scheduledTasks.list",
} as const;

const WsAutomaticChatsListRpc = Rpc.make(BETTERT3_WS_METHODS.automaticChatsList, {
  payload: AutomaticChatsListInput,
  success: AutomaticChatsListResult,
  error: Schema.Union([AutomaticChatsError, EnvironmentAuthorizationError]),
});

const WsAutomaticChatsSubscribeRpc = Rpc.make(BETTERT3_WS_METHODS.automaticChatsSubscribe, {
  payload: AutomaticChatsSubscribeInput,
  success: AutomaticChatsChangeEvent,
  error: Schema.Union([AutomaticChatsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksListRpc = Rpc.make(BETTERT3_WS_METHODS.scheduledTasksList, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsCloudChatsDestinationsRpc = Rpc.make(BETTERT3_WS_METHODS.cloudChatsDestinations, {
  payload: Schema.Struct({ instanceId: ProviderInstanceId }),
  success: CloudChatDestinationsResult,
  error: Schema.Union([CloudChatError, EnvironmentAuthorizationError]),
});
const WsCloudChatsListRpc = Rpc.make(BETTERT3_WS_METHODS.cloudChatsList, {
  payload: CloudChatListInput,
  success: CloudChatListResult,
  error: Schema.Union([CloudChatError, EnvironmentAuthorizationError]),
});
const WsCloudChatsReadRpc = Rpc.make(BETTERT3_WS_METHODS.cloudChatsRead, {
  payload: CloudChatReadInput,
  success: CloudChatReadResult,
  error: Schema.Union([CloudChatError, EnvironmentAuthorizationError]),
});

const WsCloudChatsOpenRpc = Rpc.make(BETTERT3_WS_METHODS.cloudChatsOpen, {
  payload: CloudChatOpenInput,
  success: CloudChatOpenResult,
  error: Schema.Union([CloudChatError, EnvironmentAuthorizationError]),
});

export const BetterT3RpcGroup = RpcGroup.make(
  WsAutomaticChatsListRpc,
  WsAutomaticChatsSubscribeRpc,
  WsCloudChatsOpenRpc,
  WsCloudChatsDestinationsRpc,
  WsCloudChatsListRpc,
  WsCloudChatsReadRpc,
  WsScheduledTasksListRpc,
).middleware(RpcScopeAuthorization);

export const BetterT3WsRpcGroup = WsRpcGroup.merge(BetterT3RpcGroup);

export const BETTERT3_CLIENT_GUARDED_RPC_SCOPES = {
  [BETTERT3_WS_METHODS.cloudChatsOpen]: AuthOrchestrationOperateScope,
} as const;

export const BETTERT3_RPC_REQUIRED_SCOPES = {
  ...BETTERT3_CLIENT_GUARDED_RPC_SCOPES,
  [BETTERT3_WS_METHODS.automaticChatsList]: AuthOrchestrationReadScope,
  [BETTERT3_WS_METHODS.automaticChatsSubscribe]: AuthOrchestrationReadScope,
  [BETTERT3_WS_METHODS.cloudChatsDestinations]: AuthOrchestrationReadScope,
  [BETTERT3_WS_METHODS.cloudChatsList]: AuthOrchestrationReadScope,
  [BETTERT3_WS_METHODS.cloudChatsRead]: AuthOrchestrationReadScope,
  [BETTERT3_WS_METHODS.scheduledTasksList]: AuthOrchestrationReadScope,
} as const satisfies Readonly<
  Record<RpcGroup.Rpcs<typeof BetterT3RpcGroup>["_tag"], AuthEnvironmentScope>
>;
