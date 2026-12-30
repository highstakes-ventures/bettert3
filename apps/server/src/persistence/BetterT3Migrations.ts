import * as Migrator from "effect/sql/Migrator";

import ProjectSections from "./BetterT3Migrations/001_ProjectSections.ts";
import Workflows from "./BetterT3Migrations/002_Workflows.ts";
import WorkflowThreadLookup from "./BetterT3Migrations/003_WorkflowThreadLookup.ts";
import EmailReviewLookup from "./BetterT3Migrations/004_EmailReviewLookup.ts";

import EmailReviewInlineOutput from "./BetterT3Migrations/005_EmailReviewInlineOutput.ts";
import AutomaticChatExpiryLookup from "./BetterT3Migrations/006_AutomaticChatExpiryLookup.ts";
import RefinementNamespace from "./BetterT3Migrations/007_RefinementNamespace.ts";
import DropBetterT3Workflows from "./BetterT3Migrations/008_DropBetterT3Workflows.ts";
import AutomaticChatLookup from "./BetterT3Migrations/009_AutomaticChatLookup.ts";
import ExecutionLifecycle from "./BetterT3Migrations/010_ExecutionLifecycle.ts";

import ShellReadIndexes from "./BetterT3Migrations/011_ShellReadIndexes.ts";

export const BETTERT3_MIGRATIONS_TABLE = "bettert3_sql_migrations";

const entries = [
  [1, "ProjectSections", ProjectSections],
  [2, "Workflows", Workflows],
  [3, "WorkflowThreadLookup", WorkflowThreadLookup],
  [4, "EmailReviewLookup", EmailReviewLookup],
  [5, "EmailReviewInlineOutput", EmailReviewInlineOutput],
  [6, "AutomaticChatExpiryLookup", AutomaticChatExpiryLookup],
  [7, "RefinementNamespace", RefinementNamespace],
  [8, "DropBetterT3Workflows", DropBetterT3Workflows],
  [9, "AutomaticChatLookup", AutomaticChatLookup],
  [10, "ExecutionLifecycle", ExecutionLifecycle],
  [11, "ShellReadIndexes", ShellReadIndexes],
] as const;

export const betterT3MigrationManifest = entries.map(([id, name]) => [id, name] as const);

export const betterT3MigrationLoader = Migrator.fromRecord(
  Object.fromEntries(entries.map(([id, name, migration]) => [`${id}_${name}`, migration])),
);
