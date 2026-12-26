import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { OrchestrationV2ThreadShell } from "./orchestrationV2.ts";

export const AutomaticChatsCursor = Schema.Struct({
  updatedAt: IsoDateTime,
  threadId: ThreadId,
});
export type AutomaticChatsCursor = typeof AutomaticChatsCursor.Type;

export const AutomaticChatsListInput = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  before: Schema.optionalKey(AutomaticChatsCursor),
});
export type AutomaticChatsListInput = typeof AutomaticChatsListInput.Type;

export const AutomaticChatsSummary = Schema.Struct({
  total: NonNegativeInt,
  running: NonNegativeInt,
  unopened: NonNegativeInt,
});
export type AutomaticChatsSummary = typeof AutomaticChatsSummary.Type;

export const AutomaticChatsListResult = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  threads: Schema.Array(OrchestrationV2ThreadShell),
  nextCursor: Schema.NullOr(AutomaticChatsCursor),
  summary: AutomaticChatsSummary,
});
export type AutomaticChatsListResult = typeof AutomaticChatsListResult.Type;

export const AutomaticChatsSubscribeInput = Schema.Struct({});
export type AutomaticChatsSubscribeInput = typeof AutomaticChatsSubscribeInput.Type;

export const AutomaticChatsChangeEvent = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  changedAt: IsoDateTime,
});
export type AutomaticChatsChangeEvent = typeof AutomaticChatsChangeEvent.Type;

export class AutomaticChatsError extends Schema.TaggedError<AutomaticChatsError>()(
  "AutomaticChatsError",
  {
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}
