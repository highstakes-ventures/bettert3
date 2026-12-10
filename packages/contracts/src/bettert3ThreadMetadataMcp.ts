import * as Schema from "effect/Schema";

import { PositiveInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const ThreadMetadataMcpPullRequestUrl = TrimmedNonEmptyString.check(
  Schema.makeFilter((value) =>
    isHttpUrl(value) ? true : "Pull request URL must be a well-formed HTTP(S) URL.",
  ),
).annotate({
  description: "Canonical HTTP(S) pull request URL, including self-hosted repository URLs.",
});

export const ThreadMetadataMcpPullRequest = Schema.Struct({
  repository: TrimmedNonEmptyString.annotate({
    description: "Repository name as owner/name.",
  }),
  number: PositiveInt.annotate({ description: "Pull request number." }),
  url: ThreadMetadataMcpPullRequestUrl,
});
export type ThreadMetadataMcpPullRequest = typeof ThreadMetadataMcpPullRequest.Type;

export const bettert3ThreadMetadataMcpActions = [
  "link_pull_request",
  "unlink_pull_request",
  "set_section",
  "move_to_project",
] as const;

export const bettert3ThreadMetadataMcpActionDescription =
  "Metadata mutation: rename, regenerate_title, link_pull_request, unlink_pull_request, set_section, or move_to_project.";

export const bettert3ThreadMetadataMcpInputFields = {
  sourceProjectId: Schema.optional(ProjectId).annotate({
    description: "Expected current project for move_to_project.",
  }),
  targetProjectId: Schema.optional(ProjectId).annotate({
    description:
      "Destination project for move_to_project. Both projects must use the same checkout; the chat must be stopped.",
  }),
  sectionId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).annotate({
    description: "Project section id for set_section. Pass null to remove the assignment.",
  }),
  pullRequest: Schema.optional(ThreadMetadataMcpPullRequest),
};

export const bettert3ThreadMetadataMcpResultFields = {
  projectId: Schema.optional(ProjectId),
  sectionId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
};

export function validateThreadMetadataMcpUpdateInput(input: {
  readonly action:
    | "rename"
    | "regenerate_title"
    | "link_pull_request"
    | "unlink_pull_request"
    | "set_section"
    | "move_to_project";
  readonly sourceProjectId?: ProjectId | undefined;
  readonly targetProjectId?: ProjectId | undefined;
  readonly sectionId?: string | null | undefined;
  readonly title?: string | undefined;
  readonly pullRequest?: ThreadMetadataMcpPullRequest | undefined;
}): true | string {
  if (input.action === "move_to_project") {
    return input.sourceProjectId !== undefined &&
      input.targetProjectId !== undefined &&
      input.title === undefined &&
      input.sectionId === undefined &&
      input.pullRequest === undefined
      ? true
      : "move_to_project requires sourceProjectId and targetProjectId only.";
  }
  if (input.sourceProjectId !== undefined || input.targetProjectId !== undefined) {
    return `${input.action} does not accept project move fields.`;
  }
  if (input.action !== "set_section" && input.sectionId !== undefined) {
    return `${input.action} does not accept sectionId.`;
  }
  switch (input.action) {
    case "set_section":
      return input.sectionId !== undefined &&
        input.title === undefined &&
        input.pullRequest === undefined
        ? true
        : "set_section requires sectionId and does not accept title or pullRequest.";
    case "rename":
      return input.title !== undefined && input.pullRequest === undefined
        ? true
        : "rename requires title and does not accept pullRequest.";
    case "link_pull_request":
      return input.pullRequest !== undefined && input.title === undefined
        ? true
        : "link_pull_request requires pullRequest and does not accept title.";
    case "regenerate_title":
    case "unlink_pull_request":
      return input.title === undefined && input.pullRequest === undefined
        ? true
        : `${input.action} does not accept title or pullRequest.`;
  }
}
