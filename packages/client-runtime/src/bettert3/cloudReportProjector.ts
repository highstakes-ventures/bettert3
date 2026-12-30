import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const EMPTY_VISIBLE_TURN_ITEMS: OrchestrationV2ThreadProjection["visibleTurnItems"] = Object.freeze(
  [],
);

const decodeCloudCompletion = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      agentContextJson: Schema.String,
      completion: Schema.Struct({ report: Schema.String }),
    }),
  ),
);

export function createCloudReportProjector() {
  const cache = new WeakMap<OrchestrationV2ProjectedTurnItem, OrchestrationV2ProjectedTurnItem>();
  let previous: OrchestrationV2ThreadProjection["visibleTurnItems"] | undefined;
  let result = EMPTY_VISIBLE_TURN_ITEMS;
  return (
    destination: OrchestrationV2ThreadProjection["thread"]["runDestination"],
    rows: OrchestrationV2ThreadProjection["visibleTurnItems"],
  ) => {
    if (destination?.kind !== "codexCloud" || destination.origin !== "automatic") return rows;
    if (rows === previous) return result;
    previous = rows;
    let changed = false;
    const projected = rows.map((row) => {
      let next = cache.get(row);
      if (next === undefined) {
        next = row;
        const item = row.item;
        if (
          item.type === "assistant_message" &&
          !item.streaming &&
          item.text.trimStart().startsWith("{") &&
          item.text.includes('"agentContextJson"')
        ) {
          const decoded = decodeCloudCompletion(item.text);
          if (Option.isSome(decoded) && decoded.value.completion.report.trim())
            next = { ...row, item: { ...item, text: decoded.value.completion.report } };
        }
        cache.set(row, next);
      }
      changed ||= next !== row;
      return next;
    });
    result = changed ? projected : rows;
    return result;
  };
}
