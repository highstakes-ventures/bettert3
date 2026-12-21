import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP INDEX IF EXISTS workflow_runs_thread`;
  yield* sql`DROP INDEX IF EXISTS workflow_runs_project`;
  yield* sql`DROP TABLE IF EXISTS bettert3_workflow_runs`;
  yield* sql`DROP TABLE IF EXISTS workflow_configurations`;
});
