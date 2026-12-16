import "../../index.css";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({ startTurn: vi.fn() }));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) =>
    atom === "keybindings" ? DEFAULT_RESOLVED_KEYBINDINGS : true) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useParams: (({ select }: { select: (params: object) => unknown }) =>
    select({ environmentId: "test", threadId: "chat" })) as never,
}));
vi.mock(import("../../state/server"), () => ({
  primaryServerKeybindingsAtom: "keybindings" as never,
  serverEnvironment: {
    workflowLive: () => "live",
    intakeWorkflow: { permissionAtom: () => null },
    refreshWorkflows: { permissionAtom: () => null },
    updateSettings: { permissionAtom: () => null },
  } as never,
}));
vi.mock(import("../../state/session"), () => ({
  useEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../state/threads"), () => ({
  threadEnvironment: { startTurn: "startTurn", unsettle: "unsettle" } as never,
}));
vi.mock(import("../../state/use-orchestration-command"), () => ({
  useOrchestrationCommand: (() => state.startTurn) as never,
}));
vi.mock(import("../../state/query"), () => ({
  useEnvironmentQuery: (() => ({
    data: { connected: false, configuration: null, runs: [] },
    error: null,
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => vi.fn()) as never,
}));
vi.mock(import("../../hooks/useHandleNewThread"), () => ({
  useHandleNewThread: (() => ({
    activeThread: {
      id: "chat",
      environmentId: "test",
      projectId: "project",
      runtimeMode: "full-access",
    },
  })) as never,
}));
vi.mock(import("../../hooks/useSettings"), () => ({
  useEnvironmentSettings: (() => DEFAULT_SERVER_SETTINGS) as never,
  useClientSettings: ((select: (settings: object) => unknown) => select({})) as never,
}));
vi.mock(import("../../composerDraftStore"), async () => {
  const Schema = await import("effect/Schema");
  return {
    DraftId: Schema.String.pipe(Schema.brand("DraftId")),
    useComposerDraftStore: (() => null) as never,
  };
});
vi.mock(import("../../state/entities"), () => ({
  useProject: (() => ({ environmentId: "test", id: "project" })) as never,
  useProjects: (() => []) as never,
  useThreadShells: (() => []) as never,
  readThreadShell: (() => null) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  usePrimaryEnvironment: (() => null) as never,
}));
vi.mock(import("../../shortcutModifierState"), () => ({
  useShortcutModifierState: (() => ({})) as never,
}));
vi.mock(import("./WorkflowActivity"), () => ({ WorkflowActivity: () => <></> }));
vi.mock(import("./useOpenWorkflowRun"), () => ({ useOpenWorkflowRun: () => vi.fn() }));
vi.mock(import("../ui/toast"), () => ({
  toastManager: { add: vi.fn() } as never,
  stackedThreadToast: ((value: unknown) => value) as never,
}));
import { Sidebar, SidebarProvider, useSidebar } from "../ui/sidebar";
import { SidebarWorkflowControls, WorkflowActionShortcuts } from "./WorkflowControls";
import { requestWorkflowAction } from "./workflowActions";

function MobileState() {
  const sidebar = useSidebar();
  return (
    <p data-testid="sidebar-state">
      {sidebar.isMobile ? "mobile" : "desktop"} {sidebar.openMobile ? "open" : "closed"}
    </p>
  );
}

it("mounts ticket capture from the closed responsive mobile sidebar without navigating", async () => {
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => page.viewport(1280, 720));
  await page.viewport(390, 844);
  await using screen = await render(
    <SidebarProvider>
      <MobileState />
      <WorkflowActionShortcuts />
      <Sidebar>
        <SidebarWorkflowControls />
      </Sidebar>
    </SidebarProvider>,
  );
  await expect.element(screen.getByTestId("sidebar-state")).toHaveTextContent("mobile closed");
  await act(async () => requestWorkflowAction("ticket"));
  await expect.element(page.getByRole("dialog", { name: "Add a ticket" })).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/");
});

it("focuses ticket capture, keeps Shift+Enter multiline, and submits Enter as a lightweight /f thread without navigating", async () => {
  state.startTurn.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WorkflowActionShortcuts />
      <Sidebar>
        <SidebarWorkflowControls />
      </Sidebar>
    </SidebarProvider>,
  );
  await page.getByRole("button", { name: "Add ticket", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Ticket request" });
  await expect.element(field).toHaveFocus();
  await field.fill("Add a receipt export");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(state.startTurn).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(state.startTurn).toHaveBeenCalledOnce());
  expect(state.startTurn.mock.calls[0]![0]).toMatchObject({
    environmentId: "test",
    input: {
      message: {
        role: "user",
        text: "$f\n\nAdd a receipt export",
        attachments: [],
      },
      titleSeed: "Add a receipt export",
      runtimeMode: "full-access",
      interactionMode: "default",
      bootstrap: {
        createThread: {
          projectId: "project",
          title: "Add a receipt export",
          branch: null,
          worktreePath: null,
        },
      },
    },
  });
  expect(screen.router?.state.location.pathname).toBe("/");
  await expect.element(page.getByRole("dialog", { name: "Add a ticket" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Add ticket", exact: true }).click();
  await expect.element(field).toHaveFocus();
  await field.fill("/f fix logout 500");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(state.startTurn).toHaveBeenCalledTimes(2));
  expect(state.startTurn.mock.calls[1]![0].input.message.text).toBe("$f fix logout 500");
  await page.getByRole("button", { name: "Add ticket", exact: true }).click();
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "Add a ticket" })).not.toBeInTheDocument();
});

it("attaches images via file picker and paste, allows removal, and sends them with the /f thread", async () => {
  state.startTurn.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  const pngBytes = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  const first = new File([pngBytes], "bug-shot.png", { type: "image/png" });
  const second = new File([pngBytes], "extra.png", { type: "image/png" });

  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WorkflowActionShortcuts />
      <Sidebar>
        <SidebarWorkflowControls />
      </Sidebar>
    </SidebarProvider>,
  );

  await page.getByRole("button", { name: "Add ticket", exact: true }).click();
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input).not.toBeNull();
  const list = new DataTransfer();
  list.items.add(first);
  list.items.add(second);
  await act(async () => {
    Object.defineProperty(input, "files", { value: list.files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

  await expect.element(page.getByRole("img", { name: "bug-shot.png" })).toBeVisible();
  await expect.element(page.getByRole("img", { name: "extra.png" })).toBeVisible();

  await page.getByRole("button", { name: "Remove extra.png" }).click();
  await expect.element(page.getByRole("img", { name: "extra.png" })).not.toBeInTheDocument();

  const field = page.getByRole("textbox", { name: "Ticket request" });
  await field.fill("Fix alignment in header");
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() => expect(state.startTurn).toHaveBeenCalledOnce());
  expect(state.startTurn.mock.calls[0]![0]).toMatchObject({
    environmentId: "test",
    input: {
      message: {
        role: "user",
        text: "$f\n\nFix alignment in header",
        attachments: [
          expect.objectContaining({
            type: "image",
            name: "bug-shot.png",
            mimeType: "image/png",
            dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
          }),
        ],
      },
    },
  });

  // Also allow pasting an image and submitting without text.
  await page.getByRole("button", { name: "Add ticket", exact: true }).click();
  const textarea = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Ticket request"]',
  )!;
  const clipboard = new DataTransfer();
  clipboard.items.add(new File([pngBytes], "pasted-ui.png", { type: "image/png" }));
  await act(async () => {
    textarea.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: clipboard,
      }),
    );
  });
  await expect.element(page.getByRole("img", { name: "pasted-ui.png" })).toBeVisible();
  await page.getByRole("button", { name: "Add ticket", exact: true }).last().click();

  await vi.waitFor(() => expect(state.startTurn).toHaveBeenCalledTimes(2));
  expect(state.startTurn.mock.calls[1]![0]).toMatchObject({
    input: {
      titleSeed: "pasted-ui.png",
      message: {
        text: "$f",
        attachments: [
          expect.objectContaining({
            type: "image",
            name: "pasted-ui.png",
            mimeType: "image/png",
          }),
        ],
      },
    },
  });
  expect(screen.router?.state.location.pathname).toBe("/");
});
