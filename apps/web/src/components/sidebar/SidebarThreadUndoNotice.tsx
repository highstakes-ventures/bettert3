import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages, plural, part } from "gt-react";
import { Undo2Icon } from "lucide-react";
import { useState } from "react";

import {
  threadUndoLabel,
  undoLatestThreadAction,
  useThreadUndoNotice,
} from "../../hooks/showThreadUndoNotice";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { InlineButton } from "../ui/button";

const SHORT_SUMMARY = {
  Approved: ({ count }: { count: number }) => msg`Approved ${{ count }},`,
  Rejected: ({ count }: { count: number }) => msg`Rejected ${{ count }},`,
  Delayed: ({ count }: { count: number }) => msg`Delayed ${{ count }},`,
  Settled: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Settled,", other: part`Settled ${{ count }},` })}`,
  Snoozed: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Snoozed,", other: part`Snoozed ${{ count }},` })}`,
  Unpinned: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Unpinned,", other: part`Unpinned ${{ count }},` })}`,
  Archived: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Archived,", other: part`Archived ${{ count }},` })}`,
  Discarded: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Discarded,", other: part`Discarded ${{ count }},` })}`,
};

/** Floats above the sidebar footer so extra utility icons cannot squeeze it out, while keeping list shelves stationary. */
export function SidebarThreadUndoNotice() {
  const notice = useThreadUndoNotice((state) => state.notice);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const m = useMessages();
  const summary = notice ? m(SHORT_SUMMARY[notice.action]({ count: notice.count })) : null;

  // Keeps the last text on screen while it fades out, then unmounts on transitionend.
  const [shownSummary, setShownSummary] = useState(summary);
  if (summary && summary !== shownSummary) setShownSummary(summary);
  const text = summary ?? shownSummary;
  if (!text) return null;

  return (
    <div
      data-testid="sidebar-thread-undo-notice"
      aria-hidden={!summary}
      inert={!summary}
      onTransitionEnd={(event) => {
        if (!summary && event.target === event.currentTarget) setShownSummary(null);
      }}
      className={cn(
        "pointer-events-none absolute inset-x-[var(--sidebar-content-inset)] bottom-full z-20 mb-1.5 transition-[opacity,transform] duration-200 ease-out starting:translate-y-1 starting:opacity-0",
        !summary && "translate-y-1 opacity-0",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-1.5 rounded-lg border border-sidebar-border bg-popover px-2.5 py-1.5 text-xs leading-4 text-popover-foreground shadow-md",
          summary ? "pointer-events-auto" : "pointer-events-none",
        )}
      >
        <Undo2Icon aria-hidden="true" className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
        <span className="min-w-0 truncate text-sidebar-muted-foreground">{text}</span>
        <InlineButton className="shrink-0" onClick={undoLatestThreadAction}>
          {threadUndoLabel(keybindings, m)}
        </InlineButton>
      </div>
    </div>
  );
}
