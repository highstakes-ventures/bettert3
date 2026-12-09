import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveThreadSection } from "@t3tools/client-runtime/state/thread-sections";
import type { ProjectSection } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { msg, part, plural, useGT, useMessages } from "gt-react-native";
import { memo, useCallback, useMemo } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { Menu } from "../components/ui/Menu";
import { cn } from "../lib/cn";
import { projectIconColorClassNames } from "../lib/projectIcon";
import { mobilePreferencesAtom, saveMobilePreferences } from "../state/preferences";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import type { ThreadListV2SectionItem, ThreadListV2SectionViewItem } from "./threadListExtensions";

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

function ThreadListV2SectionViewRow({ item }: { readonly item: ThreadListV2SectionViewItem }) {
  const gt = useGT();
  const save = useAtomCommand(saveMobilePreferences);
  return (
    <Menu
      actions={[
        { id: "chats", title: gt`Chats`, state: item.grouped ? "off" : "on" },
        { id: "section", title: gt`By category`, state: item.grouped ? "on" : "off" },
      ]}
      onPressAction={({ nativeEvent }) =>
        save({ threadSectionGrouping: nativeEvent.event === "section" })
      }
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Thread view`}
        className="min-h-11 flex-row items-center gap-2 px-4"
      >
        <Text className="text-xs text-foreground-muted">
          {item.grouped ? gt`By category` : gt`Chats`}
        </Text>
        <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground-muted" />
      </Pressable>
    </Menu>
  );
}

function ThreadListV2SectionHeaderRow({ item }: { readonly item: ThreadListV2SectionItem }) {
  const gt = useGT();
  const save = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !item.collapsed }}
      className="min-h-11 flex-row items-center gap-2 px-4"
      onPress={() => {
        const keys =
          preferences._tag === "Success" ? (preferences.value.collapsedThreadSections ?? []) : [];
        save({
          collapsedThreadSections: keys.includes(item.key)
            ? keys.filter((key) => key !== item.key)
            : [...keys, item.key],
        });
      }}
    >
      <SymbolView
        name={item.collapsed ? "chevron.right" : "chevron.down"}
        size={10}
        tintColorClassName="accent-foreground-muted"
      />
      <Text
        numberOfLines={1}
        className={cn(
          "text-xs font-t3-medium",
          item.section
            ? projectIconColorClassNames(item.section.color).text
            : "text-foreground-muted",
        )}
      >
        {item.section?.name ?? gt`Uncategorized`}
      </Text>
      <Text numberOfLines={1} className="max-w-24 text-xs text-foreground-muted">
        {item.project.title}
      </Text>
      <View
        className={cn(
          "h-px flex-1",
          item.section ? projectIconColorClassNames(item.section.color).background : "bg-border",
        )}
      />
      <Text className="text-xs text-foreground-muted">{item.count}</Text>
    </Pressable>
  );
}

export function ThreadListV2SectionControl({
  item,
}: {
  readonly item: ThreadListV2SectionItem | ThreadListV2SectionViewItem;
}) {
  if (item.type === "v2-section-view") {
    return <ThreadListV2SectionViewRow item={item} />;
  }
  return <ThreadListV2SectionHeaderRow item={item} />;
}

export function useThreadListV2SectionRow(
  project: EnvironmentProject | null,
  thread: EnvironmentThreadShell,
  canOperateThread: boolean,
) {
  const gt = useGT();
  const section = resolveThreadSection(project, thread);
  const updateSection = useAtomCommand(threadEnvironment.updateMetadata, "Could not move chat");
  const canChangeSection = canOperateThread;
  const sectionMenuItems = useMemo<MenuAction[]>(
    () =>
      project?.sections === undefined
        ? []
        : [
            {
              id: "section",
              title: gt`Category: ${{ category: section?.name ?? gt`Uncategorized` }}`,
              image: "tag",
              subactions: [
                {
                  id: "clear-section",
                  title: gt`Uncategorized`,
                  state: section === null ? "on" : "off",
                  attributes: { disabled: !canChangeSection },
                },
                ...project.sections.map((candidate) => ({
                  id: `section:${candidate.id}`,
                  title: candidate.name,
                  state: candidate.id === section?.id ? ("on" as const) : ("off" as const),
                  attributes: { disabled: !canChangeSection },
                })),
              ],
            },
          ],
    [project, section, canChangeSection, gt],
  );
  const handleSectionMenuAction = useCallback(
    (event: string): boolean => {
      if ((event === "clear-section" || event.startsWith("section:")) && canChangeSection) {
        const selected =
          event === "clear-section"
            ? null
            : project?.sections?.find((candidate) => candidate.id === event.slice(8));
        if (selected !== undefined) {
          void updateSection({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, sectionId: selected?.id ?? null },
          });
        }
        return true;
      }
      return false;
    },
    [canChangeSection, project, thread.environmentId, thread.id, updateSection],
  );
  return { section, sectionMenuItems, handleSectionMenuAction };
}

export function ThreadListV2SectionBadge({ section }: { readonly section: ProjectSection | null }) {
  if (!section) return null;
  return (
    <Text
      numberOfLines={1}
      className={cn("text-xs", projectIconColorClassNames(section.color).text)}
    >
      {section.name}
    </Text>
  );
}
