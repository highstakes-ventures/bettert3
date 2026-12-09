import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import { betterT3MigrationLoader, BETTERT3_MIGRATIONS_TABLE } from "./BetterT3Migrations.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "./Migrations.ts";

it.effect("keeps published email reviews visible after the inline-output migration", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 94 });
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
      VALUES ('review', 'thread-review', 1, 'dynamic_tool', 'completed', '2026-11-18',
        '{"type":"dynamic_tool","toolName":"mation_publish_email_items","output":{"paiWidget":{"reportId":"report-existing"}}}')`;
    yield* runMigrations();
    const [review] = yield* sql<{ readonly inline_work_output: number }>`
      SELECT inline_work_output FROM orchestration_v2_projection_turn_items WHERE turn_item_id = 'review'`;
    assert.equal(review?.inline_work_output, 1);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect.each([5, 6, 7])(
  "preserves existing refinement rows when upgrading after custom migration %s",
  (through) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 109 });
      yield* Migrator.make({})({
        loader: betterT3MigrationLoader.pipe(
          Effect.map((entries) => entries.filter(([id]) => id <= 5)),
        ),
        table: BETTERT3_MIGRATIONS_TABLE,
      });
      for (let index = 0; index < 95; index++) {
        yield* sql`INSERT INTO workflow_runs (id, project_id, run_json)
        VALUES (${`existing-${index}`}, 'existing-project', ${JSON.stringify({ id: index, threadId: `thread-${index}`, phase: "review" })})`;
      }
      yield* sql`INSERT INTO workflow_configurations (project_id, configuration_json) VALUES ('existing-project', '{"retained":true}')`;
      const before = yield* sql`SELECT id, project_id, run_json FROM workflow_runs ORDER BY id`;
      const projectIndex = yield* sql`PRAGMA index_xinfo(workflow_runs_project)`;
      const threadIndex = yield* sql`PRAGMA index_xinfo(workflow_runs_thread)`;
      if (through > 5)
        yield* Migrator.make({})({
          loader: betterT3MigrationLoader.pipe(
            Effect.map((entries) => entries.filter(([id]) => id <= through)),
          ),
          table: BETTERT3_MIGRATIONS_TABLE,
        });
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT id, project_id, run_json FROM bettert3_workflow_runs ORDER BY id`,
        before,
      );
      assert.deepStrictEqual(yield* sql`SELECT configuration_json FROM workflow_configurations`, [
        { configuration_json: '{"retained":true}' },
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'bettert3_workflow_runs' AND sql IS NOT NULL ORDER BY name`,
        [{ name: "workflow_runs_project" }, { name: "workflow_runs_thread" }],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA index_xinfo(workflow_runs_project)`, projectIndex);
      assert.deepStrictEqual(yield* sql`PRAGMA index_xinfo(workflow_runs_thread)`, threadIndex);
      assert.deepStrictEqual(yield* sql`SELECT run_id FROM workflow_runs`, []);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
