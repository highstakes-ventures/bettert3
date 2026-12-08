import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE bugfix_lane_configurations (
    project_id TEXT PRIMARY KEY, configuration_json TEXT NOT NULL
  )`;
  // Phase and builder thread are columns so the thread shell can read them by index.
  yield* sql`CREATE TABLE bugfix_lane_runs (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, phase TEXT NOT NULL,
    builder_thread_id TEXT, run_json TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX bugfix_lane_runs_builder ON bugfix_lane_runs(builder_thread_id)`;
});
