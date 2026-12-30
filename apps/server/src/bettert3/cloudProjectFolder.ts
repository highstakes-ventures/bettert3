import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";

import type * as ProjectService from "../project/ProjectService.ts";

/** Cloud never runs local checkpoints or commands, so its project can live inside a development checkout. */
export function makeEnsureCloudProject<FolderErr, ProjectErr>(deps: {
  readonly baseDir: string;
  readonly path: Path.Path;
  readonly projects: ProjectService.ProjectService["Service"];
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly makeScratchFolder: (folder: string) => Effect.Effect<void, FolderErr>;
  readonly makeProjectError: (workspaceRoot: string, cause: unknown) => ProjectErr;
}): Effect.Effect<{ readonly projectId: ProjectId }, FolderErr | ProjectErr> {
  const workspaceRoot = deps.path.resolve(deps.baseDir, "cloud");
  return Effect.gen(function* () {
    yield* deps.makeScratchFolder(workspaceRoot);
    const id = yield* deps.random
      .uuidV4()
      .pipe(Effect.mapError((cause) => deps.makeProjectError(workspaceRoot, cause)));
    const bootstrapped = yield* deps.projects
      .bootstrap({
        commandId: CommandId.make(`scratch-project:${id}`),
        projectId: ProjectId.make(id),
        title: "Codex Cloud",
        workspaceRoot,
      })
      .pipe(
        // bootstrap looks the root up before taking the workspace lock, so a
        // racing create loses with a conflict that names the winner.
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            Effect.succeed({
              project: { id: conflict.conflictingProjectId },
              created: false,
            }),
        }),
        Effect.mapError((cause) => deps.makeProjectError(workspaceRoot, cause)),
      );
    if (bootstrapped.created) {
      yield* deps.projects
        .update({
          commandId: CommandId.make(`scratch-project-icon:${id}`),
          projectId: bootstrapped.project.id,
          projectIcon: {
            kind: "lucide",
            name: "cloud",
            color: "gray",
          },
        })
        .pipe(Effect.mapError((cause) => deps.makeProjectError(workspaceRoot, cause)));
    }
    return { projectId: bootstrapped.project.id };
  }).pipe(Effect.withSpan("ManagedProjectFolders.ensureProject"));
}
