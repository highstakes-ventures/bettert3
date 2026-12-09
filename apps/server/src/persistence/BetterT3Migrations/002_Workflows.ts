import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workflow_configurations (
    project_id TEXT PRIMARY KEY, configuration_json TEXT NOT NULL,
    performance_enabled_at INTEGER, refactor_enabled_at INTEGER
  )`;
  const workflowRunColumns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('workflow_runs') WHERE name IN ('run_id', 'run_json')
  `;
  const hasNativeWorkflowRuns =
    workflowRunColumns.some((row) => row.name === "run_id") &&
    !workflowRunColumns.some((row) => row.name === "run_json");
  if (hasNativeWorkflowRuns) {
    yield* sql`CREATE TABLE bettert3_workflow_runs (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, run_json TEXT NOT NULL
    )`;
    yield* sql`CREATE INDEX workflow_runs_project ON bettert3_workflow_runs(project_id)`;
  } else {
    yield* sql`CREATE TABLE workflow_runs (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, run_json TEXT NOT NULL
    )`;
    yield* sql`CREATE INDEX workflow_runs_project ON workflow_runs(project_id)`;
  }
});
