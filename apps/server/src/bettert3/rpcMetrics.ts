import { BETTERT3_WS_METHODS } from "@t3tools/contracts/bettert3Rpc";

export const RPC_AGGREGATES = {
  [BETTERT3_WS_METHODS.automaticChatsList]: "orchestration",
  [BETTERT3_WS_METHODS.automaticChatsSubscribe]: "orchestration",
  [BETTERT3_WS_METHODS.scheduledTasksList]: "scheduledTasks",
  [BETTERT3_WS_METHODS.cloudChatsDestinations]: "provider",
  [BETTERT3_WS_METHODS.cloudChatsList]: "provider",
  [BETTERT3_WS_METHODS.cloudChatsRead]: "provider",
  [BETTERT3_WS_METHODS.cloudChatsOpen]: "provider",
} as const;
