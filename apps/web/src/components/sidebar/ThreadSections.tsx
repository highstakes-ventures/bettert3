import { T, Var, msg, useGT, useMessages } from "gt-react";
import { useDroppable } from "@dnd-kit/core";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  groupThreadsBySection,
  resolveThreadSection,
  threadSectionKey,
} from "@t3tools/client-runtime/state/thread-sections";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ProjectSection, ProjectSectionChange } from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  ListTreeIcon,
  Rows3Icon,
  PlusIcon,
  TagIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { m, type MessageResolver } from "../../i18n/messages";
import { projectIconColorClassName, PROJECT_ICON_COLORS } from "../../projectIconColors";
import { projectEnvironment } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useUiStateStore } from "../../uiStateStore";
import { cn, randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import { toastManager } from "../ui/toast";

export function useSidebarThreadSections(
  projects: readonly EnvironmentProject[],
  scopedProjectKeys: ReadonlySet<string> | null,
) {
  const gt = useGT();
  const sectionGrouping = useUiStateStore((state) => state.sidebarThreadGrouping);
  const persistedSectionFilter = useUiStateStore((state) => state.sidebarSectionFilter);
  const collapsedThreadSections = useUiStateStore((state) => state.collapsedThreadSections);
  const sectionProjects = projects.filter(
    (project) =>
      scopedProjectKeys === null || scopedProjectKeys.has(`${project.environmentId}:${project.id}`),
  );
  const sectionFilter = projects.some((project) =>
    (project.sections ?? []).some(
      (section) => threadSectionKey(project, section.id) === persistedSectionFilter,
    ),
  )
    ? persistedSectionFilter
    : null;
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const assignThreadSection = (threadRef: ScopedThreadRef, sectionId: string | null) => {
    void updateThreadMetadata({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, sectionId },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not move chat`,
          description: error instanceof Error ? error.message : gt`Try again.`,
        });
      }
    });
  };
  return {
    sectionGrouping,
    sectionFilter,
    collapsedThreadSections,
    sectionProjects,
    assignThreadSection,
  };
}

export function threadSectionMenuItems(
  project: EnvironmentProject | undefined,
  thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "sectionId">,
  canOperate: boolean,
  resolve: MessageResolver = m,
): ContextMenuItem[] {
  if (project?.sections === undefined) return [];
  return [
    {
      id: "assign-section",
      label: resolve(msg("Category")),
      disabled: !canOperate,
      children: [
        {
          id: "clear-section",
          label: resolve(msg("Uncategorized")),
          checked: resolveThreadSection(project, thread) === null,
        },
        ...project.sections.map((section) => ({
          id: `assign-section:${section.id}`,
          label: section.name,
          checked: section.id === thread.sectionId,
        })),
      ],
    },
  ];
}

type ThreadSectionGroup = ReturnType<
  typeof groupThreadsBySection<EnvironmentProject, EnvironmentThreadShell>
>[number];

export function renderThreadSectionItems(input: {
  readonly groups: readonly ThreadSectionGroup[];
  readonly filter: string | null;
  readonly collapsedKeys: readonly string[];
  readonly showProject: boolean;
  readonly drag: {
    readonly source: EnvironmentThreadShell | undefined;
    readonly expandedKeys: readonly string[];
    readonly targetKey: string | null;
  } | null;
  readonly onNewThread: (project: EnvironmentProject, sectionId: string | null) => void;
  readonly renderThread: (thread: EnvironmentThreadShell) => ReactNode;
}) {
  // Headings and rows must remain separate virtual-list items.
  const items: ReactNode[] = [];
  for (const group of input.groups) {
    const sameProject =
      input.drag !== null &&
      input.drag.source?.environmentId === group.project.environmentId &&
      input.drag.source.projectId === group.project.id;
    if (group.section === null && group.threads.length === 0 && !sameProject) continue;
    if (input.drag === null && input.filter !== null && group.key !== input.filter) continue;
    const expandForDrop = input.drag?.expandedKeys.includes(group.key) === true;
    items.push(
      <ThreadSectionHeading
        key={`heading:${group.key}`}
        project={group.project}
        section={group.section}
        count={group.threads.length}
        dropEnabled={sameProject}
        expandForDrop={expandForDrop}
        isDropTarget={input.drag?.targetKey === group.key}
        showProject={input.showProject}
        onNewThread={() => input.onNewThread(group.project, group.section?.id ?? null)}
      />,
    );
    if (!input.collapsedKeys.includes(group.key) || expandForDrop) {
      items.push(...group.threads.map(input.renderThread));
    }
  }
  return items;
}

function SectionDot({ section }: { section: ProjectSection | null }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full bg-current",
        section ? projectIconColorClassName(section.color) : "text-muted-foreground",
      )}
    />
  );
}

function useSectionChange(project: EnvironmentProject) {
  const gt = useGT();
  const update = useOrchestrationCommand(projectEnvironment.update, gt`Could not update category`);
  return (sectionChange: ProjectSectionChange) =>
    update({
      environmentId: project.environmentId,
      input: { projectId: project.id, sectionChange },
    });
}

function SectionEditor({
  project,
  section,
  onClose,
  onSaved,
}: {
  project: EnvironmentProject;
  section?: ProjectSection;
  onClose: () => void;
  onSaved?: (sectionId: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [name, setName] = useState(section?.name ?? "");
  const [color, setColor] = useState(section?.color ?? "blue");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = useSectionChange(project);
  const canChange = useEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim() || saving || !canChange) return;
            setSaving(true);
            const sectionId = section?.id ?? randomUUID();
            void change({
              type: "upsert",
              section: { id: sectionId, name: name.trim(), color },
            }).then((result) => {
              setSaving(false);
              if (result._tag === "Success") {
                onSaved?.(sectionId);
                onClose();
              } else
                setError(
                  gt`Could not save this category. Check the name and connection, then try again.`,
                );
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{section ? <T>Edit category</T> : <T>New category</T>}</DialogTitle>
            <DialogDescription>
              <T>
                Organize chats in <Var>{project.title}</Var>.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-2 text-sm">
                <T>Name</T>
                <Input
                  autoFocus
                  maxLength={64}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <fieldset>
                <legend className="mb-2 text-sm">
                  <T>Color</T>
                </legend>
                <div className="flex flex-wrap gap-2">
                  {PROJECT_ICON_COLORS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      aria-label={resolve(option.label)}
                      aria-pressed={color === option.value}
                      className={cn(
                        "flex size-6 items-center justify-center rounded-full text-white -outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
                        option.swatchClassName,
                      )}
                      onClick={() => setColor(option.value)}
                    >
                      {color === option.value ? <CheckIcon className="size-3.5" /> : null}
                    </button>
                  ))}
                </div>
              </fieldset>
              {error ? (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" disabled={saving} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={saving || !name.trim() || !canChange}>
              {saving ? <T>Saving…</T> : <T>Save</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function NewSectionItem({
  project,
  onCreate,
}: {
  project: EnvironmentProject;
  onCreate: () => void;
}) {
  const canChange = useEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);
  return (
    <MenuItem disabled={!canChange || project.sections === undefined} onClick={onCreate}>
      <PlusIcon />
      <T>
        New category in <Var>{project.title}</Var>
      </T>
    </MenuItem>
  );
}

export function SectionViewMenu({ projects }: { projects: readonly EnvironmentProject[] }) {
  const gt = useGT();
  const grouping = useUiStateStore((state) => state.sidebarThreadGrouping);
  const setGrouping = useUiStateStore((state) => state.setSidebarThreadGrouping);
  const filter = useUiStateStore((state) => state.sidebarSectionFilter);
  const setFilter = useUiStateStore((state) => state.setSidebarSectionFilter);
  const [editingProject, setEditingProject] = useState<EnvironmentProject | null>(null);
  const viewLabel =
    grouping === "section"
      ? filter
        ? gt`View: By category, filtered`
        : gt`View: By category`
      : filter
        ? gt`View: Chats, filtered`
        : gt`View: Chats`;
  return (
    <>
      <Menu>
        <MenuTrigger render={<SidebarHeaderIconButton label={viewLabel} />}>
          {grouping === "section" ? <ListTreeIcon /> : <Rows3Icon />}
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => setGrouping("chats")}>
            <CheckIcon className={grouping === "chats" ? "opacity-100" : "opacity-0"} />
            <T>Chats</T>
          </MenuItem>
          <MenuItem onClick={() => setGrouping("section")}>
            <CheckIcon className={grouping === "section" ? "opacity-100" : "opacity-0"} />
            <T>By category</T>
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => setFilter(null)}>
            <CheckIcon className={filter === null ? "opacity-100" : "opacity-0"} />
            <T>All categories</T>
          </MenuItem>
          {projects.flatMap((project) =>
            (project.sections ?? []).map((section) => (
              <MenuItem
                key={threadSectionKey(project, section.id)}
                onClick={() => setFilter(threadSectionKey(project, section.id))}
              >
                <SectionDot section={section} />
                {section.name}
                <span className="ml-auto text-xs text-muted-foreground">{project.title}</span>
                {filter === threadSectionKey(project, section.id) ? <CheckIcon /> : null}
              </MenuItem>
            )),
          )}
          <MenuSeparator />
          {projects.map((project) => (
            <NewSectionItem
              key={`${project.environmentId}:${project.id}`}
              project={project}
              onCreate={() => setEditingProject(project)}
            />
          ))}
        </MenuPopup>
      </Menu>
      {editingProject ? (
        <SectionEditor project={editingProject} onClose={() => setEditingProject(null)} />
      ) : null}
    </>
  );
}

export function ThreadSectionPicker({
  project,
  section,
  onChange,
}: {
  project: EnvironmentProject;
  section: ProjectSection | null;
  onChange: (sectionId: string | null) => void;
}) {
  const gt = useGT();
  const canChange = useEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);
  const [creating, setCreating] = useState(false);
  return (
    <span
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              disabled={!canChange || project.sections === undefined}
              aria-label={
                section ? gt`Category: ${{ name: section.name }}` : gt`Category: Uncategorized`
              }
              className="flex h-5 max-w-24 items-center gap-1 rounded px-1 text-3xs text-muted-foreground hover:bg-sidebar-row-hover focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          {section ? (
            <SectionDot section={section} />
          ) : (
            <TagIcon aria-hidden className="size-2.5" />
          )}
          {section ? <span className="truncate">{section.name}</span> : null}
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuItem onClick={() => onChange(null)}>
            <T>Uncategorized</T>
            {section === null ? <CheckIcon /> : null}
          </MenuItem>
          {(project.sections ?? []).map((candidate) => (
            <MenuItem key={candidate.id} onClick={() => onChange(candidate.id)}>
              <SectionDot section={candidate} />
              {candidate.name}
              {section?.id === candidate.id ? <CheckIcon /> : null}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onClick={() => setCreating(true)}>
            <PlusIcon />
            <T>New category</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
      {creating ? (
        <SectionEditor project={project} onSaved={onChange} onClose={() => setCreating(false)} />
      ) : null}
    </span>
  );
}

function ThreadSectionHeading({
  project,
  section,
  count,
  showProject,
  onNewThread,
  dropEnabled = false,
  expandForDrop = false,
  isDropTarget = false,
}: {
  project: EnvironmentProject;
  section: ProjectSection | null;
  count: number;
  showProject: boolean;
  onNewThread: () => void;
  dropEnabled?: boolean;
  expandForDrop?: boolean;
  isDropTarget?: boolean;
}) {
  const gt = useGT();
  const key = threadSectionKey(project, section?.id ?? null);
  const { setNodeRef } = useDroppable({
    id: `category:${key}`,
    disabled: !dropEnabled,
  });
  const collapsed =
    useUiStateStore((state) => state.collapsedThreadSections.includes(key)) && !expandForDrop;
  const toggle = useUiStateStore((state) => state.toggleThreadSection);
  const [editing, setEditing] = useState(false);
  const change = useSectionChange(project);
  const sections = project.sections ?? [];
  const index = sections.findIndex((candidate) => candidate.id === section?.id);
  const move = (offset: number) => {
    const ids = sections.map((candidate) => candidate.id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    void change({ type: "reorder", sectionIds: ids });
  };
  const canChange = useEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);
  return (
    <>
      <li
        ref={setNodeRef}
        data-category-key={key}
        className={cn(
          "group/category relative mt-3 flex min-w-0 items-center gap-1 rounded px-2 text-xs",
          section ? projectIconColorClassName(section.color) : "text-sidebar-muted-foreground",
        )}
      >
        {isDropTarget ? (
          <span
            aria-hidden
            data-category-drop-indicator
            className="pointer-events-none absolute inset-x-2 -bottom-px z-10 h-0.5 rounded-full bg-current"
          />
        ) : null}
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={
            section
              ? gt`Category ${{ name: section.name }} in ${{ project: project.title }}`
              : gt`Category Uncategorized in ${{ project: project.title }}`
          }
          aria-expanded={!collapsed}
          onClick={() => toggle(key)}
        >
          <span className="max-w-1/2 truncate font-medium">
            {section ? section.name : <T>Uncategorized</T>}
          </span>
          {showProject ? (
            <span className="truncate text-3xs opacity-60">{project.title}</span>
          ) : null}
          <span aria-hidden className="h-px min-w-3 flex-1 bg-current opacity-25" />
          <span className="text-3xs tabular-nums text-sidebar-muted-foreground">{count}</span>
          {collapsed ? (
            <ChevronRightIcon className="size-3" />
          ) : (
            <ChevronDownIcon className="size-3" />
          )}
        </button>
        <Button
          size="icon-micro"
          variant="ghost-muted"
          disabled={!canChange || project.sections === undefined}
          aria-label={
            section ? gt`New chat in ${{ name: section.name }}` : gt`New chat in Uncategorized`
          }
          onClick={onNewThread}
        >
          <PlusIcon />
        </Button>
        {section ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  disabled={!canChange || project.sections === undefined}
                  aria-label={gt`Manage ${{ name: section.name }}`}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem disabled={!canChange} onClick={() => setEditing(true)}>
                <T>Edit category</T>
              </MenuItem>
              <MenuItem disabled={!canChange || index <= 0} onClick={() => move(-1)}>
                <T>Move up</T>
              </MenuItem>
              <MenuItem
                disabled={!canChange || index === sections.length - 1}
                onClick={() => move(1)}
              >
                <T>Move down</T>
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                disabled={!canChange}
                onClick={() => {
                  void change({ type: "delete", sectionId: section.id });
                }}
              >
                <T>Delete category. Keep chats</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </li>
      {editing && section ? (
        <SectionEditor project={project} section={section} onClose={() => setEditing(false)} />
      ) : null}
    </>
  );
}
