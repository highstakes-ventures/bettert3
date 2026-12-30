import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_threads_automatic_idx`;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_threads_automatic_idx
    ON orchestration_v2_projection_threads(updated_at DESC, thread_id ASC)
    WHERE deleted_at IS NULL AND archived_at IS NULL AND json_valid(payload_json)
      AND (
        json_extract(payload_json, '$.automationOrigin') IN ('t3', 'external')
        OR (
          json_type(payload_json, '$.automationOrigin') = 'null'
          AND json_extract(payload_json, '$.createdBy') NOT IN ('user', 'agent')
        )
        OR json_extract(payload_json, '$.runDestination.origin') = 'automatic'
      )
  `;

  // Like thread item counts, keep the total transactionally so shell reads never walk run history.
  const duration = (row: "r" | "new" | "old") =>
    sql.literal(`CASE
    WHEN ${row}.status NOT IN ('preparing','starting','running','waiting')
      AND ${row}.completed_at IS NOT NULL AND json_valid(${row}.payload_json)
    THEN COALESCE(MAX(0, CAST(ROUND((julianday(${row}.completed_at)
      - julianday(json_extract(${row}.payload_json, '$.startedAt'))) * 86400000) AS INTEGER)), 0)
    ELSE 0 END`);
  const imported = (row: "r" | "new" | "old") =>
    sql.literal(`(instr(${row}.run_id, 'cloud-run:' || ${row}.thread_id || ':') = 1)`);
  yield* sql`
    CREATE TABLE IF NOT EXISTS bettert3_thread_time (
      thread_id TEXT PRIMARY KEY, completed_ms INTEGER NOT NULL, imported INTEGER NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`DELETE FROM bettert3_thread_time`;
  yield* sql`
    INSERT INTO bettert3_thread_time
    SELECT r.thread_id, SUM(${duration("r")}), SUM(${imported("r")})
    FROM orchestration_v2_projection_runs r GROUP BY r.thread_id
  `;
  const add = sql`
    INSERT INTO bettert3_thread_time VALUES (new.thread_id, ${duration("new")}, ${imported("new")})
    ON CONFLICT(thread_id) DO UPDATE SET
      completed_ms = completed_ms + excluded.completed_ms,
      imported = imported + excluded.imported;
  `;
  const remove = sql`
    UPDATE bettert3_thread_time SET completed_ms = completed_ms - ${duration("old")},
      imported = imported - ${imported("old")} WHERE thread_id = old.thread_id;
    DELETE FROM bettert3_thread_time WHERE thread_id = old.thread_id AND completed_ms = 0 AND imported = 0;
  `;
  yield* sql`CREATE TRIGGER IF NOT EXISTS bettert3_time_insert AFTER INSERT ON orchestration_v2_projection_runs
    BEGIN ${add} END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS bettert3_time_update AFTER UPDATE ON orchestration_v2_projection_runs
    BEGIN ${remove} ${add} END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS bettert3_time_delete AFTER DELETE ON orchestration_v2_projection_runs
    BEGIN ${remove} END`;
});
