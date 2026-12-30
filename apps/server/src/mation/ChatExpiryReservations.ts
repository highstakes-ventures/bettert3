import { ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as Execution from "./AutomationExecutionService.ts";

interface Reservations {
  readonly pending: Effect.Effect<
    ReadonlyArray<{ readonly threadId: ThreadId; readonly token: string }>,
    ScheduledTaskError
  >;
  readonly reserve: (threadId: ThreadId) => Effect.Effect<string | null, ScheduledTaskError>;
  readonly finish: (
    threadId: ThreadId,
    token: string,
    deleted: boolean,
  ) => Effect.Effect<void, ScheduledTaskError>;
}

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export class ChatExpiryReservations extends Context.Service<
  ChatExpiryReservations,
  Reservations | null
>()("t3/mation/ChatExpiryReservations") {}

export const layer = Layer.effect(
  ChatExpiryReservations,
  Effect.gen(function* () {
    const variables = yield* HostProcess.Environment;
    if (variables.MATION_OWNS_SCHEDULES !== "1") return null;
    const service = yield* Execution.AutomationExecutionService;
    const identity = yield* Environment.ServerEnvironmentIdentity;
    const call = Effect.fn("ChatExpiryReservations.call")(
      function* <A, I>(
        operation: "expirylist" | "expiryreserve" | "expiryfinish",
        input: {
          readonly threadId?: ThreadId;
          readonly token?: string;
          readonly deleted?: boolean;
        },
        codec: Schema.Codec<A, I>,
      ) {
        const environmentId = yield* identity.getEnvironmentId;
        const body = yield* encodeRequest({ environmentId, ...input });
        const response = yield* service
          .proxy(
            `/api/t3/tasks/${operation}`,
            "POST",
            new TextEncoder().encode(body),
            "application/json",
          )
          .pipe(Effect.timeout("10 seconds"));
        if (response.status !== 200)
          return yield* new ScheduledTaskError({
            message: "Mation could not confirm the automatic chat deletion reservation.",
          });
        return yield* Schema.decodeEffect(Schema.fromJsonString(codec))(
          new TextDecoder().decode(response.body),
        );
      },
      Effect.mapError(
        (cause) =>
          new ScheduledTaskError({
            message: "Mation could not confirm the automatic chat deletion reservation.",
            cause,
          }),
      ),
    );
    return {
      pending: call(
        "expirylist",
        {},
        Schema.Struct({
          reservations: Schema.Array(Schema.Struct({ threadId: ThreadId, token: Schema.String })),
        }),
      ).pipe(Effect.map(({ reservations }) => reservations)),
      reserve: Effect.fn("ChatExpiryReservations.reserve")((threadId: ThreadId) =>
        call(
          "expiryreserve",
          { threadId },
          Schema.Struct({ token: Schema.NullOr(Schema.String) }),
        ).pipe(Effect.map(({ token }) => token)),
      ),
      finish: Effect.fn("ChatExpiryReservations.finish")(
        (threadId: ThreadId, token: string, deleted: boolean) =>
          call("expiryfinish", { threadId, token, deleted }, Schema.Struct({})).pipe(Effect.asVoid),
      ),
    };
  }),
);
