import { describe, expect, it } from "vite-plus/test";

import { GuestMessageId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";

import { resolveUserMessageFileCards, resolveUserMessagePresentation } from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });

  it("attributes system-created and Factory-dispatched user-role messages to automation", () => {
    const prompt = "Resume the interrupted assignment for REL-20261222-122032.";
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "system",
        creationSource: "server",
        text: prompt,
      }),
    ).toEqual({ text: prompt, attribution: "automation", scheduledTaskId: undefined });

    expect(
      resolveUserMessagePresentation({
        id: "factory-msg-f5ee1bf0-897f-441c-95ba-1cb5f111d079",
        role: "user",
        createdBy: "user",
        creationSource: "server",
        text: prompt,
      }),
    ).toEqual({ text: prompt, attribution: "automation", scheduledTaskId: undefined });

    expect(
      resolveUserMessagePresentation({
        id: "user-msg-1",
        role: "user",
        createdBy: "user",
        creationSource: "web",
        text: "stop this release",
      }),
    ).toEqual({ text: "stop this release", attribution: null, scheduledTaskId: undefined });
  });
});
