import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useMessages } from "gt-react";
import { type ComponentProps, type ReactNode } from "react";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { matchesKeybindingShortcut, parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import { formatShortcutLabel } from "../keybindings";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { resolveSnoozePresets, type SnoozePreset } from "./Sidebar.snooze";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuShortcut } from "./ui/menu";

export function SnoozeMenu({
  open,
  onOpenChange,
  onSnooze,
  timestampFormat,
  environmentId,
  anchor,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  timestampFormat: TimestampFormat;
  environmentId: EnvironmentId | null;
  anchor?: ComponentProps<typeof MenuPopup>["anchor"];
  children?: ReactNode;
}) {
  const resolve = useMessages();
  const presets =
    open && environmentId
      ? // oxlint-disable-next-line react/purity -- Keep the clock inside the open-dependent expression so the compiler cannot cache it at mount.
        resolveSnoozePresets(new Date(Date.now()), timestampFormat, environmentId, resolve)
      : [];
  const choices = presets.map((preset, index) => ({
    preset,
    shortcut: parseKeybindingShortcut(`mod+${index + 1}`)!,
  }));
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      {children}
      <MenuPopup
        side="bottom"
        align="end"
        anchor={anchor}
        finalFocus
        data-snooze-menu={open ? "" : undefined}
        onKeyDownCapture={(event) => {
          const choice = choices.find(({ shortcut }) =>
            matchesKeybindingShortcut(event, shortcut, navigator.platform),
          );
          if (!choice) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          onOpenChange(false);
          onSnooze(choice.preset);
        }}
      >
        {choices.map(({ preset, shortcut }) => (
          <MenuItem
            key={preset.id}
            onClick={(event) => {
              event.stopPropagation();
              onOpenChange(false);
              onSnooze(preset);
            }}
          >
            {preset.label}
            <MenuShortcut>
              {preset.whenLabel} {formatShortcutLabel(shortcut)}
            </MenuShortcut>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem
          onClick={async (event) => {
            event.stopPropagation();
            onOpenChange(false);
            const choice = await requestCustomSnooze();
            if (choice) onSnooze(choice);
          }}
        >
          <T context="snooze duration menu option">Custom…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
