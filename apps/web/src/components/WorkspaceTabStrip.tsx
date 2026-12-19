// Both containers share the DndContext owned by ChatView. Blank strip space
// is a drop target that appends tabs to its container.
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type {
  ContextMenuItem,
  EnvironmentId,
  PreviewSessionSnapshot,
  PullRequestState,
} from "@t3tools/contracts";
import { getTerminalLabel } from "@t3tools/shared/terminalLabels";
import {
  BotIcon,
  FileDiff,
  Files,
  Globe2,
  MessageSquare,
  MessagesSquare,
  Plus,
  Smartphone,
  TerminalSquare,
  Volume2Icon,
  VolumeOffIcon,
  WorkflowIcon,
  X,
} from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import {
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { mSource as m, type M as MessageResolver } from "gt-react";
import { linkedThreadTitle } from "~/linkedThreadSurface";
import type { DesktopPreviewOverlay } from "~/previewStateStore";
import {
  isNonClosableSurface,
  isPreviewFileSurface,
  type RightPanelSurface,
  type WorkspaceTabContainer,
} from "~/rightPanelStore";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { ScrollArea } from "~/components/ui/scroll-area";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";
import { useTheme } from "~/hooks/useTheme";
import { useQuietThreadShell } from "~/state/entities";
import {
  MAIN_CHAT_TAB_ID,
  workspaceTabContainerDropId,
  workspaceTabDragState,
} from "~/workspaceTabs";

import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { IssueGlyph } from "./issue/issuePresentation";
import { AndroidIcon, AppleIcon, GitHubIcon, GraphStarIcon, LinearIcon } from "./Icons";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { FaviconImage } from "./preview/PreviewFaviconIcon";
import { previewBridge } from "./preview/previewBridge";
import { textDirection } from "~/textDirection";

export interface WorkspacePullRequestTabStatus {
  projectId: string;
  repository: string;
  number: number;
  state: PullRequestState;
  isDraft: boolean;
}

export type WorkspacePullRequestTabStatusIcon = Pick<
  WorkspacePullRequestTabStatus,
  "state" | "isDraft"
>;

export function rightPanelTabWheelDelta(
  event: Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY">,
  pageWidth: number,
): number {
  const dominantDelta =
    Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (event.deltaMode === 1) return dominantDelta * 24;
  if (event.deltaMode === 2) return dominantDelta * pageWidth;
  return dominantDelta;
}

export const threadTabTitle = (shell: Pick<EnvironmentThreadShell, "title" | "lineage">): string =>
  shell.lineage.sideChat === true ? shell.title : formatSubagentDisplayTitle(shell.title);

export function surfaceTitle(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
  terminalLabelsById: ReadonlyMap<string, string>,
  resolve: MessageResolver = m,
): string {
  const browserTitle = () => resolve(msg({ context: "workspace tab title" })`Browser`);
  switch (surface.kind) {
    case "new-tab":
      return resolve(msg("New Tab"));
    case "diff":
      return resolve(msg({ context: "workspace tab title" })`Diff`);
    case "files":
      return resolve(msg({ context: "workspace tab title" })`Files`);
    case "file":
      return surface.relativePath.slice(surface.relativePath.lastIndexOf("/") + 1);
    case "linear":
      return resolve(msg("Linear Issue"));
    case "github-pr":
      return resolve(msg("GitHub PR"));
    case "terminal":
      return (
        terminalLabelsById.get(surface.activeTerminalId) ??
        getTerminalLabel(surface.activeTerminalId)
      );
    case "pull-request":
      return `#${surface.number}`;
    case "pull-requests":
      return resolve(msg("Linked items"));
    case "subagents":
      return resolve(msg("Subagents"));
    case "issue":
      return /^\d+$/.test(surface.key) ? `#${surface.key}` : surface.key;
    case "device":
      return (
        surface.title ??
        surface.target?.name ??
        resolve(msg({ context: "workspace tab title" })`Device`)
      );
    case "thread":
      return resolve(msg({ context: "workspace tab title" })`Thread`);
    case "linked-thread":
      return linkedThreadTitle(surface, resolve(msg`Thread on ${{ label: surface.label }}`));
    case "swarm":
      return resolve(msg({ context: "workspace tab title" })`Swarm`);
    case "workflow-run":
      return surface.title;
    case "preview": {
      const snapshot = surface.resourceId ? sessions[surface.resourceId] : null;
      if (!snapshot || snapshot.navStatus._tag === "Idle") return browserTitle();
      if (snapshot.navStatus.title.trim().length > 0) return snapshot.navStatus.title;
      try {
        return new URL(snapshot.navStatus.url).host || browserTitle();
      } catch {
        return browserTitle();
      }
    }
  }
}

function PreviewFavicon({ capturedUrl, url }: { capturedUrl: string | null; url: string | null }) {
  const publicProviderUrl = faviconUrlForOrigin(url, 32);
  return (
    <FaviconImage
      sources={[capturedUrl, publicProviderUrl]}
      fallback={<Globe2 className="size-3 shrink-0" />}
      className="size-3 shrink-0 rounded-sm object-contain"
    />
  );
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

export function SurfaceIcon({
  surface,
  sessions,
  desktopByTabId,
  theme,
  pullRequestStatuses,
  subagent = false,
}: {
  surface: RightPanelSurface;
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId?: Readonly<Record<string, DesktopPreviewOverlay>>;
  theme: "light" | "dark";
  pullRequestStatuses?: Readonly<Record<string, WorkspacePullRequestTabStatusIcon>>;
  subagent?: boolean;
}) {
  switch (surface.kind) {
    case "new-tab":
      return <Plus className="size-3 shrink-0" />;
    case "preview": {
      const snapshot = surface.resourceId ? sessions[surface.resourceId] : null;
      const url = !snapshot || snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
      const favicon = snapshot ? (desktopByTabId?.[snapshot.tabId]?.favicon ?? null) : null;
      const capturedUrl =
        favicon && url && sameOrigin(favicon.pageUrl, url) ? favicon.dataUrl : null;
      return <PreviewFavicon capturedUrl={capturedUrl} url={url} />;
    }
    case "linear":
      return <LinearIcon className="size-3.5 shrink-0" />;
    case "github-pr":
      return <GitHubIcon className="size-3.5 shrink-0" />;
    case "diff":
      return <FileDiff className="size-3 shrink-0" />;
    case "files":
      return <Files className="size-3 shrink-0" />;
    case "file":
      return (
        <PierreEntryIcon
          pathValue={surface.relativePath}
          kind="file"
          theme={theme}
          className="size-3"
        />
      );
    case "terminal":
      return <TerminalSquare className="size-3 shrink-0" />;
    case "pull-request": {
      const status = pullRequestStatuses?.[surface.id] ?? null;
      const toneClassName =
        status?.state === "merged"
          ? "text-violet-600 dark:text-violet-300/90"
          : status?.state === "closed"
            ? "text-red-600 dark:text-red-300/90"
            : status?.isDraft
              ? "text-zinc-500 dark:text-zinc-400/80"
              : status?.state === "open"
                ? "text-emerald-600 dark:text-emerald-300/90"
                : "text-muted-foreground";
      return <PullRequestGlyph.pullRequest className={cn("size-3 shrink-0", toneClassName)} />;
    }
    case "pull-requests":
      return <PullRequestGlyph.link className="size-3 shrink-0" />;
    case "subagents":
      return <BotIcon className="size-3 shrink-0" />;
    case "issue":
      return <IssueGlyph.issue className="size-3 shrink-0" />;
    case "device":
      return surface.target?.platform === "ios" ? (
        <AppleIcon className="size-3 shrink-0" />
      ) : surface.target?.platform === "android" ? (
        <AndroidIcon className="size-3 shrink-0" />
      ) : (
        <Smartphone className="size-3 shrink-0" />
      );
    case "thread":
      return subagent ? (
        <BotIcon className="size-3 shrink-0" />
      ) : (
        <MessagesSquare className="size-3 shrink-0" />
      );
    case "linked-thread":
      return <MessagesSquare className="size-3 shrink-0" />;
    case "swarm":
      return <GraphStarIcon className="size-3 shrink-0" />;
    case "workflow-run":
      return <WorkflowIcon className="size-3 shrink-0" />;
  }
}

type TabContextMenuAction =
  | "open-in-main-view"
  | "keep-open"
  | "copy-path"
  | "duplicate"
  | "toggle-mute"
  | "close"
  | "close-others"
  | "close-to-right"
  | "close-all";

function previewTabIdOf(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
): string | null {
  if (surface.kind !== "preview" || !surface.resourceId) return null;
  return sessions[surface.resourceId]?.tabId ?? null;
}

function tabMuteMenuItem(input: {
  overlay: DesktopPreviewOverlay | null;
  canResolveRuntimeTabId: boolean;
}): { label: string; disabled: boolean } {
  return {
    label: input.overlay?.audioMuted ? m(msg("Unmute tab")) : m(msg("Mute tab")),
    disabled: input.overlay === null || !input.canResolveRuntimeTabId,
  };
}

type TabAudioState = "none" | "audible" | "muted";

function tabAudioState(overlay: DesktopPreviewOverlay | null): TabAudioState {
  if (!overlay?.audible) return "none";
  return overlay.audioMuted ? "muted" : "audible";
}

const TAB_BASE_CLASS =
  "group/tab flex h-7 max-w-40 shrink-0 items-center gap-1 rounded-md text-xs font-medium [-webkit-app-region:no-drag]";

const tabStateClass = (active: boolean) =>
  active
    ? "bg-accent text-foreground"
    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground";

/** The tab chip rendered inside the DragOverlay while a tab is dragged. */
export function WorkspaceTabDragPreview(props: {
  surface: RightPanelSurface;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  terminalLabelsById: ReadonlyMap<string, string>;
}) {
  const { resolvedTheme } = useTheme();
  const messages = useMessages();
  const title = surfaceTitle(
    props.surface,
    props.previewSessions,
    props.terminalLabelsById,
    messages,
  );
  return (
    <div
      className={cn(
        TAB_BASE_CLASS,
        "cursor-grabbing bg-accent pr-2.5 pl-2 text-foreground shadow-md",
      )}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <SurfaceIcon
          surface={props.surface}
          sessions={props.previewSessions}
          desktopByTabId={props.desktopByTabId}
          theme={resolvedTheme}
        />
      </span>
      <span className="truncate">{title}</span>
    </div>
  );
}

export interface MainChatTabProps {
  /** Chat title shown as the tab label. */
  label: string;
  active: boolean;
  /** Identity of the underlying thread; switching it discards a pending rename. */
  renameKey: string;
  onActivate: () => void;
  /** Enables double-click inline renaming of the chat title. */
  onRename?: (title: string) => Promise<void>;
  onFind?: () => void;
}

/** Pinned, non-closable chat tab at the head of the main container. */
function MainChatTab(props: MainChatTabProps) {
  const gt = useGT();
  // Registers as a (drag-disabled) sortable so dropping on it targets the
  // first slot of the main container.
  const { setNodeRef } = useSortable({
    id: MAIN_CHAT_TAB_ID,
    data: { type: "workspace-tab", container: "main" satisfies WorkspaceTabContainer },
    disabled: { draggable: true },
  });
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameTitle, setRenameTitle] = useState(props.label);
  const [renameStartTitle, setRenameStartTitle] = useState(props.label);
  const [renamePending, setRenamePending] = useState(false);
  const renamePendingRef = useRef(false);
  const { onRename } = props;
  const renameInputRef = (input: HTMLInputElement | null) => {
    if (!input) return;
    input.focus();
    input.select();
  };

  const beginRename = () => {
    if (!onRename) return;
    setRenameTitle(props.label);
    setRenameStartTitle(props.label);
    setIsRenaming(true);
  };
  const cancelRename = () => {
    if (renamePendingRef.current) return;
    setIsRenaming(false);
  };
  const commitRename = async () => {
    if (!onRename || renamePendingRef.current) return;
    if (renameTitle.trim() === renameStartTitle) {
      setIsRenaming(false);
      return;
    }
    renamePendingRef.current = true;
    setRenamePending(true);
    await onRename(renameTitle);
    setIsRenaming(false);
    renamePendingRef.current = false;
    setRenamePending(false);
  };

  if (isRenaming) {
    return (
      <input
        ref={renameInputRef}
        type="text"
        dir="auto"
        aria-label={gt`Rename chat`}
        value={renameTitle}
        disabled={renamePending}
        className="h-6 w-56 shrink-0 rounded-md border border-border bg-background px-1.5 text-xs text-foreground outline-hidden [-webkit-app-region:no-drag] focus:border-ring focus:ring-1 focus:ring-inset focus:ring-ring disabled:opacity-60"
        onChange={(event) => setRenameTitle(event.currentTarget.value)}
        onBlur={() => void commitRename()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void commitRename();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            cancelRename();
          }
        }}
      />
    );
  }

  return (
    <div
      ref={setNodeRef}
      data-active-tab={props.active}
      onContextMenu={(event) => {
        const api = readLocalApi();
        if (!api || (!onRename && !props.onFind)) return;
        event.preventDefault();
        const items: ContextMenuItem[] = [];
        if (onRename) items.push({ id: "rename", label: gt`Rename chat` });
        if (props.onFind) items.push({ id: "find", label: gt`Find in thread` });
        void api.contextMenu.show(items, { x: event.clientX, y: event.clientY }).then((action) => {
          if (action === "rename") beginRename();
          if (action === "find") props.onFind?.();
        });
      }}
      className={cn(TAB_BASE_CLASS, "max-w-56 min-w-16 shrink", tabStateClass(props.active))}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 self-stretch pr-2.5 pl-2"
              onClick={props.onActivate}
              onDoubleClick={beginRename}
            >
              <MessageSquare className="size-3 shrink-0" />
              <span className="truncate" dir={textDirection(props.label)}>
                {props.label}
              </span>
            </button>
          }
        />
        <TooltipPopup>
          {onRename ? gt`${{ label: props.label }} · Double-click to rename` : props.label}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

function preventTabMiddleButtonDefault(event: ReactMouseEvent) {
  if (event.button !== 1) return;
  event.preventDefault();
}

function WorkspaceSurfaceTab(props: {
  container: WorkspaceTabContainer;
  environmentId: EnvironmentId | null;
  surface: RightPanelSurface;
  active: boolean;
  pending: boolean;
  title: string;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  theme: "light" | "dark";
  pullRequestStatuses?: Readonly<Record<string, WorkspacePullRequestTabStatusIcon>>;
  onActivate: (surface: RightPanelSurface) => void;
  onCloseSurface: (surface: RightPanelSurface) => void;
  onAuxClick: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
  onContextMenu: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
  onKeepFile?: (relativePath: string) => void;
  previewRuntimeTabId?: ((tabId: string) => string) | undefined;
}) {
  const gt = useGT();
  const threadShell = useQuietThreadShell(
    props.surface.kind === "thread" && props.environmentId !== null
      ? scopeThreadRef(props.environmentId, props.surface.threadId)
      : null,
  );
  const title = threadShell === null ? props.title : threadTabTitle(threadShell);
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: props.surface.id,
    data: { type: "workspace-tab", container: props.container },
  });
  const previewTabId = previewTabIdOf(props.surface, props.previewSessions);
  const audio = tabAudioState(previewTabId ? (props.desktopByTabId[previewTabId] ?? null) : null);
  const audioRuntimeTabId = previewTabId
    ? (props.previewRuntimeTabId?.(previewTabId) ?? null)
    : null;
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...listeners}
      data-active-tab={props.active}
      onMouseDown={preventTabMiddleButtonDefault}
      onMouseUp={preventTabMiddleButtonDefault}
      onAuxClick={(event) => props.onAuxClick(event, props.surface)}
      onContextMenu={(event) => props.onContextMenu(event, props.surface)}
      onClick={() => props.onActivate(props.surface)}
      className={cn(
        TAB_BASE_CLASS,
        "cursor-pointer pr-2.5 pl-2",
        tabStateClass(props.active),
        isDragging && "opacity-40",
      )}
    >
      {isNonClosableSurface(props.surface) ? (
        <span className="relative flex size-4 shrink-0 items-center justify-center">
          <span className="relative flex size-3 items-center justify-center">
            <SurfaceIcon
              surface={props.surface}
              sessions={props.previewSessions}
              desktopByTabId={props.desktopByTabId}
              theme={props.theme}
              subagent={threadShell !== null && threadShell.lineage.sideChat !== true}
              {...(props.pullRequestStatuses !== undefined
                ? { pullRequestStatuses: props.pullRequestStatuses }
                : {})}
            />
            {props.pending ? (
              <span
                className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-current"
                aria-hidden
              />
            ) : null}
          </span>
        </span>
      ) : (
        <button
          type="button"
          className="group/close relative flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-muted"
          aria-label={gt`Close ${{ title }}`}
          onClick={(event) => {
            event.stopPropagation();
            props.onCloseSurface(props.surface);
          }}
        >
          <span className="relative flex size-3 items-center justify-center group-hover/tab:hidden group-focus-visible/close:hidden">
            <SurfaceIcon
              surface={props.surface}
              sessions={props.previewSessions}
              desktopByTabId={props.desktopByTabId}
              theme={props.theme}
              subagent={threadShell !== null && threadShell.lineage.sideChat !== true}
              {...(props.pullRequestStatuses !== undefined
                ? { pullRequestStatuses: props.pullRequestStatuses }
                : {})}
            />
            {props.pending ? (
              <span
                className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-current"
                aria-hidden
              />
            ) : null}
          </span>
          <X className="hidden size-3 group-hover/tab:block group-focus-visible/close:block" />
        </button>
      )}
      {audio === "none" || !audioRuntimeTabId ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-muted"
                aria-label={audio === "muted" ? gt`Unmute ${{ title }}` : gt`Mute ${{ title }}`}
                onClick={(event) => {
                  event.stopPropagation();
                  void previewBridge
                    ?.setAudioMuted(audioRuntimeTabId, audio !== "muted")
                    .catch(() => undefined);
                }}
              />
            }
          >
            {audio === "muted" ? (
              <VolumeOffIcon className="size-3" />
            ) : (
              <Volume2Icon className="size-3" />
            )}
          </TooltipTrigger>
          <TooltipPopup>{audio === "muted" ? gt`Unmute tab` : gt`Mute tab`}</TooltipPopup>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center self-stretch"
              onDoubleClick={() => {
                if (isPreviewFileSurface(props.surface)) {
                  props.onKeepFile?.(props.surface.relativePath);
                }
              }}
            >
              <span
                dir={textDirection(title)}
                className={cn("truncate", isPreviewFileSurface(props.surface) && "italic")}
              >
                {title}
              </span>
            </button>
          }
        />
        <TooltipPopup>
          <div dir={textDirection(title)}>{title}</div>
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

export interface WorkspaceTabStripProps {
  container: WorkspaceTabContainer;
  environmentId: EnvironmentId | null;
  surfaces: readonly RightPanelSurface[];
  activeSurfaceId: string | null;
  pendingSurfaceIds: ReadonlySet<string>;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  previewRuntimeTabId?: ((tabId: string) => string) | undefined;
  terminalLabelsById: ReadonlyMap<string, string>;
  pullRequestStatuses?: Readonly<Record<string, WorkspacePullRequestTabStatusIcon>>;
  /** Surface ids fixed beside the chat tab and protected from close/drag. */
  onActivate: (surface: RightPanelSurface) => void;
  onCloseSurface: (surface: RightPanelSurface) => void;
  onCloseOtherSurfaces: (surface: RightPanelSurface) => void;
  onCloseSurfacesToRight: (surface: RightPanelSurface) => void;
  onCloseAllSurfaces: () => void;
  onCopyFilePath: (relativePath: string) => void;
  onKeepFile?: (relativePath: string) => void;
  onDuplicateBrowser?: (surface: RightPanelSurface) => void;
  /** Moves a subagent, side chat or linked thread tab to the main screen. */
  onOpenInMainView?: (
    surface: Extract<RightPanelSurface, { kind: "thread" | "linked-thread" }>,
  ) => void;
  /** Pinned chat tab rendered at the head of the main container's strip. */
  chatTab?: MainChatTabProps;
  className?: string;
}

export function WorkspaceTabStrip(props: WorkspaceTabStripProps) {
  const { resolvedTheme } = useTheme();
  const gt = useGT();
  const messages = useMessages();
  const tabListRef = useRef<HTMLDivElement>(null);
  const { setNodeRef: setBlankSpaceDropRef } = useDroppable({
    id: workspaceTabContainerDropId(props.container),
    data: { container: props.container },
  });

  const handleTabContextMenu = async (event: ReactMouseEvent, surface: RightPanelSurface) => {
    event.preventDefault();
    event.stopPropagation();

    const api = readLocalApi();
    if (!api) return;

    const surfaceIndex = props.surfaces.findIndex((entry) => entry.id === surface.id);
    if (surfaceIndex < 0) return;

    const items: ContextMenuItem<TabContextMenuAction>[] = [];
    if ((surface.kind === "thread" || surface.kind === "linked-thread") && props.onOpenInMainView) {
      items.push({ id: "open-in-main-view", label: gt`Open in main view` });
    }
    if (isPreviewFileSurface(surface) && props.onKeepFile) {
      items.push({ id: "keep-open", label: gt`Keep open` });
    }
    if (surface.kind === "file") {
      items.push({ id: "copy-path", label: gt`Copy path` });
    }
    const menuPreviewTabId = previewTabIdOf(surface, props.previewSessions);
    const menuOverlay = menuPreviewTabId ? (props.desktopByTabId[menuPreviewTabId] ?? null) : null;
    const menuMuted = menuOverlay?.audioMuted ?? false;
    if (surface.kind === "preview") {
      items.push({
        id: "duplicate",
        label: gt`Duplicate`,
        disabled: !menuPreviewTabId || !props.onDuplicateBrowser,
      });
      items.push({
        id: "toggle-mute",
        ...tabMuteMenuItem({
          overlay: menuOverlay,
          canResolveRuntimeTabId: props.previewRuntimeTabId !== undefined,
        }),
      });
    }
    const hasOtherClosable = props.surfaces.some(
      (entry) => entry.id !== surface.id && !isNonClosableSurface(entry),
    );
    const hasClosableToRight = props.surfaces
      .slice(surfaceIndex + 1)
      .some((entry) => !isNonClosableSurface(entry));
    const hasAnyClosable = props.surfaces.some((entry) => !isNonClosableSurface(entry));
    if (!isNonClosableSurface(surface)) {
      items.push({ id: "close", label: gt({ context: "verb, closes a tab" })`Close` });
    }
    items.push(
      {
        id: "close-others",
        label: gt`Close others`,
        disabled: !hasOtherClosable,
      },
      {
        id: "close-to-right",
        label: gt`Close to the right`,
        disabled: !hasClosableToRight,
      },
      {
        id: "close-all",
        label: gt`Close all`,
        disabled: !hasAnyClosable,
      },
    );

    const action = await api.contextMenu.show(items, {
      x: event.clientX,
      y: event.clientY,
    });
    switch (action) {
      case "open-in-main-view":
        if (surface.kind === "thread" || surface.kind === "linked-thread") {
          props.onOpenInMainView?.(surface);
        }
        break;
      case "keep-open":
        if (isPreviewFileSurface(surface)) {
          props.onKeepFile?.(surface.relativePath);
        }
        break;
      case "copy-path":
        if (surface.kind === "file") {
          props.onCopyFilePath(surface.relativePath);
        }
        break;
      case "duplicate":
        props.onDuplicateBrowser?.(surface);
        break;
      case "toggle-mute": {
        const runtimeTabId =
          menuPreviewTabId && menuOverlay
            ? (props.previewRuntimeTabId?.(menuPreviewTabId) ?? null)
            : null;
        if (runtimeTabId) {
          void previewBridge?.setAudioMuted(runtimeTabId, !menuMuted).catch(() => undefined);
        }
        break;
      }
      case "close":
        props.onCloseSurface(surface);
        break;
      case "close-others":
        props.onCloseOtherSurfaces(surface);
        break;
      case "close-to-right":
        props.onCloseSurfacesToRight(surface);
        break;
      case "close-all":
        props.onCloseAllSurfaces();
        break;
      case null:
        break;
    }
  };
  const handleTabAuxClick = (event: ReactMouseEvent, surface: RightPanelSurface) => {
    if (event.button !== 1) return;
    if (isNonClosableSurface(surface)) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCloseSurface(surface);
  };
  const handleTabListWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    const viewport = event.currentTarget.querySelector<HTMLElement>(
      "[data-slot='scroll-area-viewport']",
    );
    if (!viewport) return;

    const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    if (maxScrollLeft === 0) return;

    const delta = rightPanelTabWheelDelta(event, viewport.clientWidth);
    if (delta === 0) return;

    const nextScrollLeft = Math.min(maxScrollLeft, Math.max(0, viewport.scrollLeft + delta));
    if (nextScrollLeft === viewport.scrollLeft) return;

    event.preventDefault();
    event.stopPropagation();
    viewport.scrollLeft = nextScrollLeft;
  };
  // A completed drag must not fire the click that follows pointerup (it would
  // activate or close whatever tab landed under the pointer).
  const handleClickCapture = (event: ReactMouseEvent) => {
    if (!workspaceTabDragState.suppressClickAfterDrag) return;
    workspaceTabDragState.suppressClickAfterDrag = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const handlePointerDownCapture = () => {
    workspaceTabDragState.suppressClickAfterDrag = false;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the active tab into the visible tab strip after selection
  useEffect(() => {
    const activeTab = tabListRef.current?.querySelector<HTMLElement>("[data-active-tab='true']");
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- tab selection changes which DOM node must be revealed
  }, [props.activeSurfaceId]);

  const sortableItems = [
    ...(props.chatTab ? [MAIN_CHAT_TAB_ID] : []),
    ...props.surfaces.map((surface) => surface.id),
  ];
  const renderSurfaceTab = (surface: RightPanelSurface) => (
    <WorkspaceSurfaceTab
      key={surface.id}
      container={props.container}
      environmentId={props.environmentId}
      surface={surface}
      active={surface.id === props.activeSurfaceId}
      pending={props.pendingSurfaceIds.has(surface.id)}
      title={surfaceTitle(surface, props.previewSessions, props.terminalLabelsById, messages)}
      previewSessions={props.previewSessions}
      desktopByTabId={props.desktopByTabId}
      {...(props.previewRuntimeTabId !== undefined
        ? { previewRuntimeTabId: props.previewRuntimeTabId }
        : {})}
      theme={resolvedTheme}
      {...(props.pullRequestStatuses !== undefined
        ? { pullRequestStatuses: props.pullRequestStatuses }
        : {})}
      onActivate={props.onActivate}
      onCloseSurface={props.onCloseSurface}
      onAuxClick={handleTabAuxClick}
      onContextMenu={(event, contextSurface) => void handleTabContextMenu(event, contextSurface)}
      {...(props.onKeepFile ? { onKeepFile: props.onKeepFile } : {})}
    />
  );

  return (
    // The whole strip opts out of the Electron window-drag region: drag
    // regions swallow pointer and wheel events, which used to make scrolling
    // dead in the gaps between tabs.
    <div
      className={cn(
        "flex h-full w-fit min-w-0 max-w-full flex-[0_1_auto] items-center gap-1 [-webkit-app-region:no-drag]",
        props.className,
      )}
      data-workspace-tab-list={props.container}
      data-right-panel-tab-list={props.container === "panel" ? true : undefined}
      onWheel={handleTabListWheel}
      onClickCapture={handleClickCapture}
      onPointerDownCapture={handlePointerDownCapture}
    >
      <SortableContext items={sortableItems} strategy={horizontalListSortingStrategy}>
        {/* The chat tab is pinned outside the scroll viewport so it stays
            visible however many tabs are open. */}
        {props.chatTab ? <MainChatTab key={props.chatTab.renameKey} {...props.chatTab} /> : null}
        <ScrollArea
          ref={tabListRef}
          hideScrollbars
          scrollFade
          className={cn(
            "h-full w-fit min-w-0 max-w-full flex-[0_1_auto] rounded-none",
            props.surfaces.length === 0 && "-ml-1",
          )}
        >
          <div
            ref={setBlankSpaceDropRef}
            className="flex h-full w-max min-w-full items-center gap-1"
          >
            {props.surfaces.map(renderSurfaceTab)}
          </div>
        </ScrollArea>
      </SortableContext>
    </div>
  );
}
