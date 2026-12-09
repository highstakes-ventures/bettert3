import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import { betterT3MigrationLoader, BETTERT3_MIGRATIONS_TABLE } from "./BetterT3Migrations.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "./Migrations.ts";
import Workflows110 from "./Migrations/110_Workflows.ts";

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

it.effect.each([0, 3])(
  "upgrades a stock v0.1.15 database with native workflow_runs intact (custom through %s)",
  (customThrough) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 109 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "110_Workflows": Workflows110 }),
      });
      yield* sql`INSERT INTO workflow_runs (
        run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
      ) VALUES (
        'native-run-1', 'review-pr', 1, 'engine-1', 'key-1', 'Native workflow', 'completed',
        '2026-12-08T00:00:00.000Z', '2026-12-08T00:01:00.000Z'
      )`;
      if (customThrough > 0) {
        yield* Migrator.make({})({
          loader: betterT3MigrationLoader.pipe(
            Effect.map((entries) => entries.filter(([id]) => id <= customThrough)),
          ),
          table: BETTERT3_MIGRATIONS_TABLE,
        });
      }

      yield* runMigrations();

      assert.deepStrictEqual(
        yield* sql`SELECT run_id, workflow, title, status FROM workflow_runs`,
        [
          {
            run_id: "native-run-1",
            workflow: "review-pr",
            title: "Native workflow",
            status: "completed",
          },
        ],
      );
      yield* sql`INSERT INTO bettert3_workflow_runs (id, project_id, run_json)
        VALUES ('bettert3-run-1', 'project-1', '{"kind":"tickets","threadId":"thread-1","phase":"review"}')`;
      assert.deepStrictEqual(yield* sql`SELECT id, project_id FROM bettert3_workflow_runs`, [
        { id: "bettert3-run-1", project_id: "project-1" },
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'bettert3_workflow_runs' AND sql IS NOT NULL ORDER BY name`,
        [{ name: "workflow_runs_project" }, { name: "workflow_runs_thread" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id FROM ${sql(BETTERT3_MIGRATIONS_TABLE)} ORDER BY migration_id`,
        [1, 2, 3, 4, 5, 6, 7].map((migration_id) => ({ migration_id })),
      );
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
