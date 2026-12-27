import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bettert3_execution_lifecycles (
      thread_id TEXT PRIMARY KEY,
      owner_command_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('idle', 'settle-on-complete', 'managed')),
      lease_until TEXT,
      finished_at TEXT,
      settle_on_finish INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bettert3_execution_lifecycles_active_lease_idx
    ON bettert3_execution_lifecycles(lease_until)
    WHERE mode = 'managed'
      AND finished_at IS NULL
      AND lease_until IS NOT NULL
  `;
});
