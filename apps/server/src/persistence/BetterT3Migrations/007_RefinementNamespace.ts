import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const betterT3Table = yield* sql`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bettert3_workflow_runs'
  `;
  if (betterT3Table.length === 1) return;
  const legacyColumns = yield* sql`
    SELECT name FROM pragma_table_info('workflow_runs') WHERE name = 'run_json'
  `;
  if (legacyColumns.length === 1) {
    yield* sql`ALTER TABLE workflow_runs RENAME TO bettert3_workflow_runs`;
  }
});
