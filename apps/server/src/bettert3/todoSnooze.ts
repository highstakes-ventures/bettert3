import { CommandId, EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PaiService from "../pai/PaiService.ts";
import * as TodoService from "../todo/TodoService.ts";

const TodoCreatePayload = Schema.Struct({
  sourceChat: Schema.optionalKey(
    Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId }),
  ),
});
const decodeTodoCreatePayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(TodoCreatePayload),
);

const TodoListPayload = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      completedAt: Schema.NullOr(Schema.String),
      sourceChat: Schema.optionalKey(
        Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId }),
      ),
    }),
  ),
});
const decodeTodoListPayload = Schema.decodeUnknownOption(Schema.fromJsonString(TodoListPayload));

const TODO_RETURN_ZONE = DateTime.zoneMakeNamed("Europe/Amsterdam");
const INDEFINITE_SNOOZE_MS = Date.parse(INDEFINITE_SNOOZE_UNTIL);

export function resolveTodoReturnWakeAt(returnOn: string, now: DateTime.Utc): IsoDateTime | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(returnOn);
  if (!match) return null;
  const zone = Option.getOrUndefined(TODO_RETURN_ZONE);
  if (!zone) return null;
  const wake = DateTime.makeZoned(
    {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: 9,
      minute: 0,
    },
    { timeZone: zone, adjustForTimeZone: true, disambiguation: "later" },
  );
  if (Option.isNone(wake)) return null;
  const wakeUtc = DateTime.toUtc(wake.value);
  return DateTime.isGreaterThan(wakeUtc, now)
    ? IsoDateTime.make(DateTime.formatIso(wakeUtc))
    : null;
}

type ThreadSnoozePort = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  "getThreadRecords" | "dispatch"
>;

const snoozeTodoSourceThread = Effect.fn("TodoSnooze.snoozeSourceThread")(function* (
  threads: ThreadSnoozePort,
  random: SecureRandom.SecureRandom["Service"],
  threadId: ThreadId,
  snoozedUntil: IsoDateTime,
  options?: { readonly onlyReplaceIndefinite?: boolean },
) {
  const records = yield* threads
    .getThreadRecords(threadId, [])
    .pipe(Effect.orElseSucceed(() => null));
  const thread = records?.thread;
  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled"
  ) {
    return;
  }
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const currentMs =
    thread.snoozedUntil == null ? null : DateTime.toEpochMillis(thread.snoozedUntil);
  const currentlySnoozed = currentMs !== null && currentMs > nowMs;
  if (options?.onlyReplaceIndefinite === true) {
    if (currentMs !== INDEFINITE_SNOOZE_MS) return;
  } else if (currentlySnoozed) {
    return;
  }
  const uuid = yield* random.uuidV4();
  yield* threads
    .dispatch({
      type: "thread.snooze",
      commandId: CommandId.make(`server:todo-snooze:${threadId}:${uuid}`),
      threadId,
      snoozedUntil,
    })
    .pipe(
      Effect.catch((cause) =>
        Effect.logDebug("Todo thread snooze skipped", { threadId, snoozedUntil, cause }),
      ),
    );
});

export const layerWithTodoSnooze = Layer.effect(
  TodoService.TodoService,
  Effect.gen(function* () {
    const base = yield* TodoService.TodoService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const random = yield* SecureRandom.SecureRandom;
    return TodoService.TodoService.of({
      page: base.page,
      request: Effect.fn("TodoSnooze.request")(function* (input) {
        const result = yield* base.request(input);
        if (
          input.method === "POST" &&
          input.path === "todos" &&
          input.body !== undefined &&
          result.status >= 200 &&
          result.status < 300
        ) {
          const decoded = decodeTodoCreatePayload(input.body);
          const sourceChat = Option.isSome(decoded) ? decoded.value.sourceChat : undefined;
          if (sourceChat && sourceChat.environmentId === (yield* environment.getEnvironmentId)) {
            yield* snoozeTodoSourceThread(
              threads,
              random,
              sourceChat.threadId,
              IsoDateTime.make(INDEFINITE_SNOOZE_UNTIL),
            );
          }
        }
        return result;
      }),
    });
  }),
);

export const layerWithPaiTodoReturnSnooze = Layer.effect(
  PaiService.PaiService,
  Effect.gen(function* () {
    const base = yield* PaiService.PaiService;
    const todos = yield* TodoService.TodoService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const random = yield* SecureRandom.SecureRandom;
    return PaiService.PaiService.of({
      ...base,
      prepareTodo: Effect.fn("TodoSnooze.prepareTodo")(function* (input, caller) {
        const result = yield* base.prepareTodo(input, caller);
        const wakeAt = resolveTodoReturnWakeAt(input.returnOn, yield* DateTime.now);
        if (wakeAt === null) return result;
        const response = yield* todos
          .request({ path: "todos", method: "GET" })
          .pipe(Effect.orElseSucceed(() => null));
        if (!response || response.status !== 200) return result;
        const decoded = decodeTodoListPayload(response.body);
        if (Option.isNone(decoded)) return result;
        const item = decoded.value.items.find(
          (candidate) => candidate.id === input.todoId && candidate.completedAt === null,
        );
        if (
          item?.sourceChat &&
          item.sourceChat.environmentId === (yield* environment.getEnvironmentId)
        ) {
          yield* snoozeTodoSourceThread(threads, random, item.sourceChat.threadId, wakeAt, {
            onlyReplaceIndefinite: true,
          });
        }
        return result;
      }),
    });
  }),
);
