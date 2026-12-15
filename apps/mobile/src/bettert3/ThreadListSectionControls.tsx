import { msg, part, plural, useMessages } from "gt-react-native";
import { memo } from "react";
import { Pressable } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";

const TIMER_SHELF_COPY = {
  label: msg({ context: "thread list section" })`Waiting`,
  count: ({ count }: { count: number }) =>
    msg`${plural(
      { count },
      {
        one: part`${{ count }} waiting thread`,
        other: part`${{ count }} waiting threads`,
      },
    )}`,
  collapse: msg("Collapses the waiting threads."),
  expand: msg("Expands the waiting threads."),
} as const;

export const ThreadListV2TimerShelfHeader = memo(function ThreadListV2TimerShelfHeader(props: {
  readonly count: number;
  readonly disabled?: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly pane?: "screen" | "sidebar";
}) {
  const m = useMessages();
  const sidebarPane = props.pane === "sidebar";
  const textToneClassName = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <Pressable
      accessibilityHint={m(props.expanded ? TIMER_SHELF_COPY.collapse : TIMER_SHELF_COPY.expand)}
      accessibilityLabel={m(TIMER_SHELF_COPY.count({ count: props.count }))}
      accessibilityRole="button"
      accessibilityState={{
        disabled: props.disabled,
        expanded: props.expanded,
      }}
      className={cn("min-h-8 flex-row items-center gap-2", sidebarPane ? "px-3" : "px-5")}
      disabled={props.disabled}
      onPress={props.onToggle}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Text
        className={cn("min-w-0 flex-1 text-xs font-t3-medium", textToneClassName)}
        numberOfLines={1}
      >
        {m(TIMER_SHELF_COPY.label)}
      </Text>
      <Text className={cn("shrink-0 text-xs tabular-nums", textToneClassName)}>{props.count}</Text>
      <SymbolView
        name="chevron.down"
        size={12}
        tintColorClassName={
          sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
        }
        type="monochrome"
        style={{ transform: [{ rotate: props.expanded ? "0deg" : "-90deg" }] }}
      />
    </Pressable>
  );
});
