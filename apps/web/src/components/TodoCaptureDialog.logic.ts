import { mSource, msg, part, plural } from "gt-react";
import type { MessageResolver } from "../i18n/messages";

export function prepareTodoCaptureNote(
  note: string,
  context?: string,
  resolve: MessageResolver = mSource,
) {
  const value = [note.trim(), context].filter(Boolean).join("\n\n");
  const excess = value.length - 5000;
  if (excess > 0) {
    return {
      note: null,
      error: resolve(
        context
          ? msg`${plural(
              { excess },
              {
                one: part`Shorten your note by ${{ excess }} character to keep the full linked conversation.`,
                other: part`Shorten your note by ${{ excess }} characters to keep the full linked conversation.`,
              },
            )}`
          : msg`${plural(
              { excess },
              {
                one: part`Shorten your note by ${{ excess }} character to fit the 5,000-character limit.`,
                other: part`Shorten your note by ${{ excess }} characters to fit the 5,000-character limit.`,
              },
            )}`,
      ),
    };
  }
  return { note: value, error: null };
}
