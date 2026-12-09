import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const betterT3Table = yield* sql`
    SELECT name FROM pragma_table_info('bettert3_workflow_runs') WHERE name = 'run_json'
  `;
  if (betterT3Table.length === 1) {
    yield* sql`CREATE INDEX workflow_runs_thread ON bettert3_workflow_runs(json_extract(run_json, '$.threadId'))`;
  } else {
    yield* sql`CREATE INDEX workflow_runs_thread ON workflow_runs(json_extract(run_json, '$.threadId'))`;
  }
});
