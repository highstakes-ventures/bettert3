import { assert, describe, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import {
  offerablePromptSuggestion,
  repeatsAttachmentPrompt,
  shouldPredictHumanFollowUp,
} from "./promptSuggestion.ts";

describe("repeatsAttachmentPrompt", () => {
  it("rejects the attachment-only placeholder after a text-only turn", () => {
    const turn = {
      message: {
        messageId: MessageId.make("message:follow-up"),
        text: "Thanks, now fix the bug.",
        attachments: [],
        createdBy: "user",
        creationSource: "server",
      },
    } as const;
    assert.isTrue(repeatsAttachmentPrompt(turn, ATTACHMENT_ONLY_BOOTSTRAP_PROMPT));
    assert.isTrue(
      repeatsAttachmentPrompt(turn, `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`),
    );
    assert.isTrue(
      repeatsAttachmentPrompt(turn, "[User attached one or more files without additional text.]"),
    );
    assert.isFalse(repeatsAttachmentPrompt(turn, "Run the tests."));
  });

  it("skips prompt suggestions for delegated and automatic threads even when escalated", () => {
    const lineage = {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    } as const;
    const message = {
      messageId: MessageId.make("message:1"),
      text: "Check status.",
      attachments: [],
      createdBy: "system",
      creationSource: "server",
    } as const;
    assert.isTrue(shouldPredictHumanFollowUp({ lineage, createdBy: "user" }));
    assert.isFalse(
      shouldPredictHumanFollowUp({
        lineage: { ...lineage, relationshipToParent: "subagent" },
        createdBy: "agent",
      }),
    );
    assert.isFalse(
      shouldPredictHumanFollowUp({
        lineage,
        createdBy: "system",
        automationOrigin: "external",
      }),
    );
    assert.isFalse(
      shouldPredictHumanFollowUp({
        lineage,
        createdBy: "system",
        automationOrigin: "external",
        externalAttention: true,
      }),
    );
    assert.isNull(
      offerablePromptSuggestion(
        {
          message,
          appThread: { lineage, createdBy: "system", automationOrigin: "external" },
        },
        "Deploy to staging",
      ),
    );
  });
});
