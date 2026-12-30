import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PullRequestArtifactsInput, PullRequestRef } from "@t3tools/contracts/pullRequest";
import { pullRequestArtifactDocument } from "@t3tools/shared/pullRequestArtifact";
import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  CodeXmlIcon,
  ExternalLinkIcon,
  FileTextIcon,
  Maximize2Icon,
  PackageOpenIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "~/components/chat/ExpandedImagePreview";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { PullRequestsUnavailableState } from "./PullRequestsUnavailableState";

const RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/u;
const MAX_ARTIFACT_GALLERY_IMAGES = 24;

function isFromArtifactFrame(event: MessageEvent, frame: HTMLIFrameElement | null): boolean {
  if (event.origin !== "null" || !frame?.contentWindow) return false;
  const source = event.source as Window | null;
  return source === frame.contentWindow || source?.parent === frame.contentWindow;
}

function parseExpandedImageMessage(data: unknown): ExpandedImagePreview | null {
  if (typeof data !== "object" || data === null) return null;
  const payload = data as { type?: unknown; images?: unknown; index?: unknown };
  if (payload.type !== "t3:artifact:expand-image" || !Array.isArray(payload.images)) return null;
  const images = payload.images.slice(0, MAX_ARTIFACT_GALLERY_IMAGES).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { src, name } = entry as { src?: unknown; name?: unknown };
    if (typeof src !== "string" || !RASTER_DATA_IMAGE_RE.test(src)) return [];
    return [{ src, name: typeof name === "string" && name.trim() ? name.trim() : "Image" }];
  });
  if (images.length === 0) return null;
  const rawIndex =
    typeof payload.index === "number" && Number.isInteger(payload.index) ? payload.index : 0;
  const index = Math.max(0, Math.min(images.length - 1, rawIndex));
  return { images, index };
}

function HtmlArtifact({
  name,
  environmentId,
  input,
  onExpand,
  onExpandImage,
  onCloseOverlay,
}: {
  name: string;
  environmentId: EnvironmentId;
  input: PullRequestArtifactsInput;
  onExpand: (initialState?: unknown) => void;
  onExpandImage: (preview: ExpandedImagePreview) => void;
  onCloseOverlay: () => void;
}) {
  const gt = useGT();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { data, error } = useEnvironmentQuery(
    pullRequestEnvironment.artifacts({ environmentId, input }),
  );
  const html = data?.html;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to expand/close requests posted from this isolated artifact frame
  useEffect(() => {
    if (html === undefined) return;
    const onMessage = (event: MessageEvent) => {
      if (!isFromArtifactFrame(event, frameRef.current)) return;
      const imagePreview = parseExpandedImageMessage(event.data);
      if (imagePreview !== null) {
        onExpandImage(imagePreview);
        return;
      }
      if (typeof event.data !== "object" || event.data === null) return;
      const type = (event.data as { type?: unknown }).type;
      if (type === "t3:artifact:expand") {
        onExpand((event.data as { state?: unknown }).state);
      } else if (type === "t3:artifact:close") {
        onCloseOverlay();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [html, onCloseOverlay, onExpand, onExpandImage]);
  if (html === undefined) {
    return (
      <div className="p-3 text-sm text-muted-foreground">
        {error ?? (data ? gt`Preview unavailable` : <Spinner tone="muted" size="sm" />)}
      </div>
    );
  }
  return (
    <div className="mx-2 overflow-hidden rounded-lg border">
      <iframe
        ref={frameRef}
        title={name}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={pullRequestArtifactDocument(html, true)}
        className="block h-[60dvh] w-full border-0 bg-background"
      />
    </div>
  );
}

function HtmlArtifactDialog({
  name,
  environmentId,
  input,
  initialState,
  onExpandImage,
  onClose,
}: {
  name: string;
  environmentId: EnvironmentId;
  input: PullRequestArtifactsInput;
  initialState?: unknown;
  onExpandImage: (preview: ExpandedImagePreview) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { data, error } = useEnvironmentQuery(
    pullRequestEnvironment.artifacts({ environmentId, input }),
  );
  const html = data?.html;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to Escape/close, state init, and image-expand requests from this fullscreen artifact frame
  useEffect(() => {
    if (html === undefined) return;
    const onMessage = (event: MessageEvent) => {
      if (!isFromArtifactFrame(event, frameRef.current)) return;
      const imagePreview = parseExpandedImageMessage(event.data);
      if (imagePreview !== null) {
        onExpandImage(imagePreview);
        return;
      }
      if (typeof event.data !== "object" || event.data === null) return;
      const type = (event.data as { type?: unknown }).type;
      if (type === "t3:artifact:ready" && initialState !== undefined) {
        (event.source as Window | null)?.postMessage(
          { type: "t3:artifact:init", state: initialState },
          "*",
        );
      } else if (type === "t3:artifact:close") {
        onClose();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [html, initialState, onClose, onExpandImage]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1"
      >
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <div className="flex h-[min(86dvh,calc(100dvh-96px))] w-[min(92vw,1440px)] flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <span className="truncate text-xs text-white/80">{name}</span>
            <Button
              type="button"
              aria-label={gt`Close`}
              size="icon-xs"
              variant="media-close"
              onClick={onClose}
            >
              <XIcon />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-lg bg-background shadow-2xl ring-1 ring-border/70">
            {html !== undefined ? (
              <iframe
                ref={frameRef}
                title={name}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={pullRequestArtifactDocument(html, true)}
                className="block size-full border-0 bg-background"
              />
            ) : (
              <div className="m-auto p-4 text-sm text-muted-foreground">
                {error ?? (data ? gt`Preview unavailable` : <Spinner tone="muted" size="md" />)}
              </div>
            )}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

export default function PullRequestArtifactsTab({
  active,
  refreshRef,
  environmentId,
  reference,
  headSha,
  cwd,
  host,
}: {
  active: boolean;
  refreshRef: Ref<() => void>;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  headSha: string | undefined;
  cwd: string;
  host: { url: string; openLabel: string; threadRef: ScopedThreadRef | null };
}) {
  const gt = useGT();
  const openLink = useOpenLink(host.threadRef);
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number | "auto" | null>("auto");
  const [fullscreen, setFullscreen] = useState<{
    number: number;
    name: string;
    updatedAt: string;
    initialState?: unknown;
  } | null>(null);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const input = { ...reference, page };
  const { data, error, isPending, refresh } = useEnvironmentQuery(
    active ? pullRequestEnvironment.artifacts({ environmentId, input }) : null,
  );
  useImperativeHandle(active ? refreshRef : null, () => refresh, [refresh]);
  if (!active) return null;
  if (!data && !error) {
    return (
      <div className="m-auto">
        <Spinner tone="muted" size="md" />
      </div>
    );
  }
  if (!error && data?.items.length === 0 && page === 1) {
    return (
      <Empty size="compact">
        <EmptyMedia variant="icon">
          <PackageOpenIcon />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>
            <T>No artifacts for this revision</T>
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  const defaultExpandedNumber =
    data?.items.find((item) => item.htmlUpdatedAt !== undefined)?.number ??
    data?.items.find((item) => item.markdown !== null)?.number ??
    null;
  const activeExpanded = expanded === "auto" ? defaultExpandedNumber : expanded;
  return (
    <div
      key={page}
      tabIndex={-1}
      data-workspace-focus-default
      className="min-h-0 overflow-y-auto px-4 pb-20 outline-none"
    >
      {error ? (
        <PullRequestsUnavailableState
          title={gt`Could not load artifacts`}
          error={error}
          host={host}
          refreshing={isPending}
          onRetry={refresh}
        />
      ) : null}
      {data?.items.map((item) => {
        const url = `${host.url}/${item.number}`;
        const htmlUpdatedAt = item.htmlUpdatedAt;
        const expandable = item.markdown !== null || htmlUpdatedAt !== undefined;
        const open = expandable && activeExpanded === item.number;
        const Icon = htmlUpdatedAt ? CodeXmlIcon : FileTextIcon;
        const outdated = Boolean(item.commitSha && headSha && item.commitSha !== headSha);
        const label = (
          <>
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium wrap-anywhere">{item.name}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {item.author ? <span className="truncate">@{item.author}</span> : null}
                {item.commitSha ? <code>{item.commitSha.slice(0, 7)}</code> : null}
                {outdated ? (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
                    <T context="review thread state">Outdated</T>
                  </span>
                ) : null}
              </span>
            </span>
          </>
        );
        const row =
          "group flex w-full items-center gap-3 rounded-md px-2 py-2.5 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
        return (
          <section key={item.number} className="border-b border-border/60 py-1">
            {expandable ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className={row}
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : item.number)}
                >
                  {label}
                  <ChevronRightIcon
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
                  />
                </button>
                {htmlUpdatedAt !== undefined ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        type="button"
                        aria-label={gt`Open full screen`}
                        size="icon-xs"
                        variant="ghost-muted"
                        className="shrink-0"
                        onClick={() =>
                          setFullscreen({
                            number: item.number,
                            name: item.name,
                            updatedAt: htmlUpdatedAt,
                          })
                        }
                      />
                    }
                    label={
                      <>
                        <T>Open full screen</T>
                      </>
                    }
                    side="left"
                  >
                    <Maximize2Icon className="size-3.5" />
                  </SharedTooltipTrigger>
                ) : null}
              </div>
            ) : null}
            {open && item.markdown !== null ? (
              <PullRequestMarkdown
                text={item.markdown}
                cwd={cwd}
                environmentId={environmentId}
                className="p-2"
              />
            ) : null}
            {open && htmlUpdatedAt !== undefined ? (
              <HtmlArtifact
                key={htmlUpdatedAt}
                name={item.name}
                environmentId={environmentId}
                input={{ ...input, html: { number: item.number, updatedAt: htmlUpdatedAt } }}
                onExpand={(initialState) =>
                  setFullscreen({
                    number: item.number,
                    name: item.name,
                    updatedAt: htmlUpdatedAt,
                    initialState,
                  })
                }
                onExpandImage={setExpandedImage}
                onCloseOverlay={() => setExpandedImage(null)}
              />
            ) : null}
            {open || !expandable ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className={
                  !expandable
                    ? row
                    : "inline-flex items-center gap-1 p-2 text-xs text-muted-foreground hover:text-foreground"
                }
                onClick={(event) => {
                  event.preventDefault();
                  void openLink(url, { event }).catch(console.error);
                }}
              >
                {expandable ? host.openLabel : label}
                <ExternalLinkIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              </a>
            ) : null}
          </section>
        );
      })}
      {fullscreen !== null ? (
        <HtmlArtifactDialog
          key={fullscreen.updatedAt}
          name={fullscreen.name}
          environmentId={environmentId}
          input={{ ...input, html: { number: fullscreen.number, updatedAt: fullscreen.updatedAt } }}
          initialState={fullscreen.initialState}
          onExpandImage={setExpandedImage}
          onClose={() => {
            if (expandedImage !== null) {
              setExpandedImage(null);
            } else {
              setFullscreen(null);
            }
          }}
        />
      ) : null}
      {expandedImage !== null ? (
        <ExpandedImageDialog preview={expandedImage} onClose={() => setExpandedImage(null)} />
      ) : null}
      {page > 1 || data?.hasNextPage ? (
        <div className="flex justify-between py-3">
          <Button
            size="xs"
            variant="outline"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >{gt`Previous`}</Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!data?.hasNextPage}
            onClick={() => setPage(page + 1)}
          >{gt`Next`}</Button>
        </div>
      ) : null}
    </div>
  );
}
