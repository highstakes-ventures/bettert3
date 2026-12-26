import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_automatic_idx
    ON orchestration_v2_projection_threads(updated_at DESC, thread_id ASC)
    WHERE deleted_at IS NULL
      AND archived_at IS NULL
      AND (
        json_extract(payload_json, '$.automationOrigin') IN ('t3', 'external')
        OR (
          json_type(payload_json, '$.automationOrigin') = 'null'
          AND json_extract(payload_json, '$.createdBy') NOT IN ('user', 'agent')
        )
        OR json_extract(payload_json, '$.runDestination.origin') = 'automatic'
      )
  `;
});
