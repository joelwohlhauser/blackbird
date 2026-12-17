import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
  type PreviewSessionSnapshot,
  type SwarmId,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { useClosedViewStore } from "./closedViewStore";
import { m } from "./i18n/messages";
import { resolveStorage } from "./lib/storage";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  decodeLinkedThreadSurface,
  linkedThreadSurface,
  type LinkedThreadSurface,
} from "./linkedThreadSurface";
import type { ThreadPanelPresentation } from "./rightPanelLayout";
import type { ChatFileAttachment } from "./types";

const RIGHT_PANEL_KINDS = [
  "new-tab",
  "diff",
  "files",
  "file",
  "preview",
  "device",
  "terminal",
  "linear",
  "github-pr",
  "pull-request",
  "pull-requests",
  "subagents",
  "issue",
  "thread",
  "linked-thread",
  "swarm",
  "workflow-run",
] as const;
export type RightPanelKind = (typeof RIGHT_PANEL_KINDS)[number];

export type PullRequestDetailTab = "summary" | "guide" | "timeline" | "code";

export type FileTabMode = "preview" | "kept";

export interface DeviceTabTarget {
  hostId: string;
  deviceId: string;
  platform: "ios" | "android";
  name: string;
}

export type RightPanelSurface =
  | { id: "new-tab"; kind: "new-tab" }
  | { id: `browser:${string}`; kind: "preview"; resourceId: string; url?: string | null }
  | { id: "browser:new"; kind: "preview"; resourceId: null; url?: null }
  | { id: "device" | `device:${string}`; kind: "device"; target?: DeviceTabTarget; title?: string }
  | { id: "linear"; kind: "linear"; resourceId: string; url?: string | null }
  | { id: "github-pr"; kind: "github-pr"; resourceId: string; url?: string | null }
  | {
      id: `terminal:${string}`;
      kind: "terminal";
      resourceId: string;
      terminalIds: string[];
      activeTerminalId: string;
      splitDirection?: "horizontal" | "vertical";
    }
  | { id: "diff"; kind: "diff" }
  | { id: "files"; kind: "files"; folderTrail?: string }
  | {
      id: `file:${string}` | `attachment:${string}`;
      kind: "file";
      relativePath: string;
      revealLine: number | null;
      revealRequestId: number;
      tabMode?: "preview";
      attachment?: ChatFileAttachment;
      /** Deepest workspace path retained for navigating back down after moving up. */
      folderTrail?: string;
    }
  | {
      id: `pull-request:${string}`;
      kind: "pull-request";
      /** Cross-environment lists can repeat project ids; thread panels inherit their ref's environment. */
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link waiting for the panel to show where it points; cleared once shown. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    }
  | { id: "pull-requests"; kind: "pull-requests" }
  | { id: "subagents"; kind: "subagents" }
  /**
   * An issue opened in the issues list's shared panel, or beside a thread. Like `pull-request`,
   * the reference lives in the id so several issues can stay open as peer tabs.
   */
  | {
      id: `issue:${string}`;
      kind: "issue";
      environmentId?: string;
      projectId: string;
      tracker: string;
      host?: string;
      scope: string;
      key: string;
      url?: string;
    }
  /**
   * A thread of the panel's environment shown beside it: a side chat or a subagent. Which one is
   * the thread's own lineage, so the surface only names it.
   */
  | ThreadSurface
  /** A linked environment's thread, read through `viaEnvironmentId`; it has no thread here. */
  | LinkedThreadSurface
  | SwarmSurface
  /** A run opened on the Workflows page, titled as the run is for its tab. */
  | {
      id: `workflow-run:${string}`;
      kind: "workflow-run";
      environmentId: string;
      runId: string;
      title: string;
    };

export type SwarmSurface = {
  id: `swarm:${string}`;
  kind: "swarm";
  swarmId: SwarmId;
  rootThreadId: ThreadId;
};

export const isNonClosableSurface = (surface: RightPanelSurface): boolean =>
  surface.kind === "swarm";

const swarmSurface = (swarmId: SwarmId, rootThreadId: ThreadId): SwarmSurface => ({
  id: `swarm:${swarmId}`,
  kind: "swarm",
  swarmId,
  rootThreadId,
});

export type ThreadSurface = { id: `thread:${string}`; kind: "thread"; threadId: ThreadId };

const threadSurface = (threadId: ThreadId): ThreadSurface => ({
  id: `thread:${threadId}`,
  kind: "thread",
  threadId,
});

/**
 * A saved thread surface with its id rebuilt, or null when it names no thread. Builds before
 * subagents opened here saved it as `side-chat`.
 */
export function decodeThreadSurface(surface: object): ThreadSurface | null {
  const { kind, threadId } = surface as Record<string, unknown>;
  if ((kind !== "thread" && kind !== "side-chat") || typeof threadId !== "string") return null;
  return threadId === "" ? null : threadSurface(ThreadId.make(threadId));
}

const RIGHT_PANEL_STORAGE_KEY = "t3code:right-panel-state:v2";
const RIGHT_PANEL_STORAGE_VERSION = 17;

/** The two workspace tab containers: the right panel and the main content area. */
export type WorkspaceTabContainer = "panel" | "main";

// Keep every MacBook fullscreen width below this threshold, including 2056px
// at 16-inch More Space scaling, so only large desktop windows open the panel.
const WIDE_WORKSPACE_MIN_WIDTH = 2200;

/** Seam for tests; window is absent there, which defaults to the panel. */
export const workspaceLayoutProbe = {
  isWide: (): boolean =>
    typeof window === "undefined" || window.innerWidth >= WIDE_WORKSPACE_MIN_WIDTH,
};

export const PULL_REQUESTS_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("pull-requests-panel"),
  ThreadId.make("pull-requests-panel"),
);

/** The issues page's shared panel, with the same fixed sentinel ref as the pull-request list. */
export const ISSUES_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("issues-panel"),
  ThreadId.make("issues-panel"),
);

/**
 * The pull-request, issues and workflows pages' shared panels are session
 * state: reopening the app should show the list, not last session's tabs and detail fetches.
 */
const isPullRequestsPanelKey = (threadKey: string) =>
  threadKey.endsWith(":pull-requests-panel") ||
  threadKey.endsWith(":issues-panel") ||
  threadKey.endsWith(":workflows-panel");

export interface ThreadRightPanelState {
  isOpen: boolean;
  activeSurfaceId: string | null;
  surfaces: RightPanelSurface[];
  /** Tabs docked in the main content area alongside the pinned chat tab. */
  mainSurfaces: RightPanelSurface[];
  /** Active main-area tab; null means the chat tab is active. */
  activeMainSurfaceId: string | null;
  dismissedDeviceSurfaceIds?: string[];
  proactiveDiffTurnId?: RunId;
  proactiveSubagentsKey?: string;
  proactivePullRequestsKey?: string;
}

export function resolveAdjacentRightPanelSurface(
  state: {
    readonly activeSurfaceId: string | null;
    readonly surfaces: readonly RightPanelSurface[];
  },
  direction: "next" | "previous",
): RightPanelSurface | null {
  if (state.surfaces.length === 0) return null;

  const activeIndex = state.surfaces.findIndex((surface) => surface.id === state.activeSurfaceId);
  if (activeIndex < 0) {
    return direction === "next" ? state.surfaces[0]! : state.surfaces.at(-1)!;
  }

  const offset = direction === "next" ? 1 : -1;
  const nextIndex = (activeIndex + offset + state.surfaces.length) % state.surfaces.length;
  return state.surfaces[nextIndex] ?? null;
}

export interface ThreadPanelVisibility {
  inlineOpen: boolean;
  popoverOpen: boolean;
}

interface RightPanelStoreState {
  byThreadKey: Record<string, ThreadRightPanelState>;
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
  userActionRevisionByThreadKey: Record<string, number>;
  closeRevisionByThreadKey: Record<string, number>;
  /** Panel terminals the server last listed, per thread and terminal manager snapshot. */
  terminalObservationsByThreadKey: Record<string, PanelTerminalObservation>;
  getUserActionRevision: (ref: ScopedThreadRef) => number;
  markUserAction: (ref: ScopedThreadRef) => number;
  /** Refused if the user chose a panel after expectedUserActionRevision was read. */
  openProactive: (
    ref: ScopedThreadRef,
    request:
      | Extract<RightPanelSurface, { kind: "pull-request" }>
      | (Extract<RightPanelSurface, { kind: "pull-requests" }> & { key?: string })
      | {
          kind: "subagents";
          key: string;
          /** The active thread tab shows no composer (read-only, or hidden by a pop-out), so it yields like any other tab. */
          activeThreadYields?: boolean;
        }
      | { kind: "diff"; turnId: RunId },
    expectedUserActionRevision: number,
    activateExisting?: boolean,
  ) => boolean;

  open: (
    ref: ScopedThreadRef,
    kind: Exclude<
      RightPanelKind,
      | "file"
      | "terminal"
      | "linear"
      | "github-pr"
      | "pull-request"
      | "issue"
      | "thread"
      | "linked-thread"
      | "swarm"
      | "workflow-run"
    >,
  ) => void;
  openBrowser: (ref: ScopedThreadRef, tabId: string | null, url?: string | null) => void;
  openLinear: (ref: ScopedThreadRef, tabId: string, url?: string | null) => void;
  openGitHubPullRequest: (ref: ScopedThreadRef, tabId: string, url?: string | null) => void;
  /**
   * Opens a side chat or subagent of `ref`'s environment as a tab; `ref` itself has no tab. A
   * click that asked for this thread's side passes `"panel"`; otherwise layout places it.
   */
  openThread: (ref: ScopedThreadRef, threadId: ThreadId, placement?: "panel") => void;
  openLinkedThread: (ref: ScopedThreadRef, target: LinkedThreadTarget) => void;
  ensureSwarmSurface: (
    ref: ScopedThreadRef,
    swarmId: SwarmId,
    rootThreadId: ThreadId,
    options?: { readonly activate?: boolean },
  ) => void;
  /** Records the title the linked environment gave, so the tab and a reopened one show it. */
  setLinkedThreadTitle: (ref: ScopedThreadRef, surfaceId: string, title: string) => void;
  openDevice: (ref: ScopedThreadRef, target: DeviceTabTarget, automatic?: boolean) => void;
  /** Drops a powered-off device's tab from every thread, so an agent can still open it again. */
  closeStoppedDevice: (
    environmentId: string,
    device: Pick<DeviceTabTarget, "hostId" | "deviceId">,
  ) => void;
  renameDevice: (ref: ScopedThreadRef, surfaceId: string, title: string) => void;
  openFile: (
    ref: ScopedThreadRef,
    relativePath: string,
    line?: number,
    tabMode?: FileTabMode,
  ) => void;
  keepFile: (ref: ScopedThreadRef, relativePath: string) => void;
  /** Moves in place; "" opens the root explorer. folderTrail keeps the return path; keepSource opens beside the source. */
  navigateFolder: (
    ref: ScopedThreadRef,
    surfaceId: string,
    relativePath: string,
    folderTrail: string,
    keepSource?: boolean,
  ) => void;
  openAttachment: (ref: ScopedThreadRef, attachment: ChatFileAttachment) => void;
  openPullRequest: (
    ref: ScopedThreadRef,
    target: {
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link to reveal; reopening a surface passes only its `url`. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    },
  ) => void;
  openIssue: (ref: ScopedThreadRef, target: IssueSurfaceTarget) => void;
  /**
   * Makes `target` the panel's one tab, in place of the run it held. The panel opens only the
   * first time; after that it stays as the user left it.
   */
  openWorkflowRun: (
    ref: ScopedThreadRef,
    target: { environmentId: string; runId: string; title: string },
  ) => void;
  setPullRequestDetailTab: (
    ref: ScopedThreadRef,
    surfaceId: string,
    detailTab: PullRequestDetailTab,
  ) => void;
  /** Clears the surface's pending link only while it is still `revealUrl`. */
  settlePullRequestReveal: (ref: ScopedThreadRef, surfaceId: string, revealUrl: string) => void;
  openTerminal: (ref: ScopedThreadRef, terminalId: string) => void;
  splitTerminal: (
    ref: ScopedThreadRef,
    surfaceId: string,
    terminalId: string,
    direction?: "horizontal" | "vertical",
  ) => void;
  activateTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  closeTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  activateSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  /** Agent-driven activation. Not a user action, so it does not move keyboard focus. */
  revealSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  activateMainChat: (ref: ScopedThreadRef) => void;
  moveSurface: (
    ref: ScopedThreadRef,
    surfaceId: string,
    target: { container: WorkspaceTabContainer; index: number },
  ) => void;
  closeSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurfaces: (ref: ScopedThreadRef, surfaceIds: readonly string[]) => void;
  closeOtherSurfaces: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurfacesToRight: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeAllSurfaces: (ref: ScopedThreadRef, container?: WorkspaceTabContainer) => void;
  moveSurfaces: (ref: ScopedThreadRef, surfaceIds: readonly string[], targetId: string) => void;
  reconcileBrowserSurfaces: (
    ref: ScopedThreadRef,
    tabIds: readonly string[],
    hiddenTabIds?: ReadonlySet<string>,
    /** For tabs that closed: the tab that opened each one, to return to when it was active. */
    openerTabIds?: ReadonlyMap<string, string>,
  ) => void;
  syncPreviewSurfaceUrls: (
    ref: ScopedThreadRef,
    sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
  ) => void;
  replacePreviewSurfaceResource: (ref: ScopedThreadRef, surfaceId: string, tabId: string) => void;
  reconcileFileSurfaces: (ref: ScopedThreadRef, workspaceAvailable: boolean) => void;
  /** Drops panel terminals the server listed before, in the same snapshot, and no longer does. */
  reconcileTerminalSurfaces: (
    ref: ScopedThreadRef,
    serverIds: readonly string[],
    snapshotId: string | symbol,
  ) => void;
  show: (ref: ScopedThreadRef) => void;
  close: (ref: ScopedThreadRef) => void;
  toggleVisibility: (ref: ScopedThreadRef) => void;
  toggle: (
    ref: ScopedThreadRef,
    kind: Exclude<
      RightPanelKind,
      | "file"
      | "terminal"
      | "linear"
      | "github-pr"
      | "pull-request"
      | "issue"
      | "thread"
      | "linked-thread"
      | "swarm"
      | "workflow-run"
    >,
  ) => void;
  setThreadPanelOpen: (
    ref: ScopedThreadRef,
    presentation: ThreadPanelPresentation,
    open: boolean,
  ) => void;
  toggleThreadPanel: (ref: ScopedThreadRef, presentation: ThreadPanelPresentation) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

interface PanelTerminalObservation {
  readonly ids: readonly string[];
  readonly snapshotId: string | symbol;
}

const EMPTY_THREAD_STATE: ThreadRightPanelState = {
  isOpen: false,
  activeSurfaceId: null,
  surfaces: [],
  mainSurfaces: [],
  activeMainSurfaceId: null,
};

const DEFAULT_THREAD_PANEL_VISIBILITY: ThreadPanelVisibility = {
  inlineOpen: false,
  popoverOpen: false,
};

const singletonSurface = (
  kind: Exclude<
    RightPanelKind,
    | "file"
    | "preview"
    | "terminal"
    | "linear"
    | "github-pr"
    | "pull-request"
    | "issue"
    | "thread"
    | "linked-thread"
    | "swarm"
    | "workflow-run"
  >,
): RightPanelSurface => {
  switch (kind) {
    case "new-tab":
      return { id: "new-tab", kind };
    case "diff":
      return { id: "diff", kind };
    case "files":
      return { id: "files", kind };
    case "pull-requests":
      return { id: "pull-requests", kind };
    case "subagents":
      return { id: "subagents", kind };
    case "device":
      return { id: "device", kind };
  }
};

const browserSurface = (tabId: string | null, url?: string | null): RightPanelSurface =>
  tabId
    ? {
        id: `browser:${tabId}`,
        kind: "preview",
        resourceId: tabId,
        ...(url !== undefined ? { url } : {}),
      }
    : { id: "browser:new", kind: "preview", resourceId: null, url: null };

type FileSurface = Extract<RightPanelSurface, { kind: "file" }>;

export function isPreviewFileSurface(
  surface: RightPanelSurface,
): surface is FileSurface & { tabMode: "preview" } {
  return (
    surface.kind === "file" && surface.tabMode === "preview" && surface.attachment === undefined
  );
}

// Workspace entry paths use '/', including on Windows.
function normalizeWorkspaceFilePath(requestedPath: string): string {
  return /^[A-Za-z]:\/+$/.test(requestedPath)
    ? requestedPath
    : requestedPath.replace(/\/+$/, "") || requestedPath;
}

const fileSurface = (
  relativePath: string,
  revealLine: number | null,
  revealRequestId: number,
  tabMode?: FileTabMode,
): FileSurface => ({
  id: `file:${relativePath}`,
  kind: "file",
  relativePath,
  revealLine,
  revealRequestId,
  ...(tabMode === "preview" ? { tabMode: "preview" } : {}),
});

const attachmentSurface = (attachment: ChatFileAttachment): RightPanelSurface => ({
  id: `attachment:${attachment.id}`,
  kind: "file",
  relativePath: attachment.name,
  revealLine: null,
  revealRequestId: 0,
  attachment,
});

const terminalSurface = (terminalId: string): RightPanelSurface => ({
  id: `terminal:${terminalId}`,
  kind: "terminal",
  resourceId: terminalId,
  terminalIds: [terminalId],
  activeTerminalId: terminalId,
});

const surfaceContainer = (
  current: ThreadRightPanelState,
  surfaceId: string,
): WorkspaceTabContainer | null =>
  current.surfaces.some((surface) => surface.id === surfaceId)
    ? "panel"
    : current.mainSurfaces.some((surface) => surface.id === surfaceId)
      ? "main"
      : null;

const findSurface = (
  current: ThreadRightPanelState,
  predicate: (surface: RightPanelSurface) => boolean,
): RightPanelSurface | undefined =>
  current.surfaces.find(predicate) ?? current.mainSurfaces.find(predicate);

/**
 * Activates a surface where it already lives (existing tabs never change
 * container). New surfaces are placed by workspace layout: an open panel
 * always receives them; with the panel closed they join the panel only on a
 * very wide window and otherwise open as main-area tabs.
 */

export type PullRequestSurface = Extract<RightPanelSurface, { kind: "pull-request" }>;

export function pullRequestSurfaceId(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
}): PullRequestSurface["id"] {
  const scope =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const host = target.host === undefined ? "" : `${encodeURIComponent(target.host.toLowerCase())}:`;
  return `pull-request:${scope}${encodeURIComponent(target.projectId)}:${host}${encodeURIComponent(target.repository)}:${target.number}`;
}

export type IssueSurface = Extract<RightPanelSurface, { kind: "issue" }>;

export interface IssueSurfaceTarget {
  environmentId?: string;
  projectId: string;
  tracker: string;
  host?: string;
  scope: string;
  key: string;
  url?: string;
}

function issueSurfaceId(target: Omit<IssueSurfaceTarget, "url">): IssueSurface["id"] {
  const environment =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const host = target.host === undefined ? "" : `${encodeURIComponent(target.host.toLowerCase())}:`;
  return `issue:${environment}${encodeURIComponent(target.projectId)}:${target.tracker}:${host}${encodeURIComponent(target.scope.toLowerCase())}:${encodeURIComponent(target.key)}`;
}

function issueSurface(target: IssueSurfaceTarget): IssueSurface {
  return {
    id: issueSurfaceId(target),
    kind: "issue",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    tracker: target.tracker,
    ...(typeof target.host === "string" ? { host: target.host.toLowerCase() } : {}),
    scope: target.scope,
    key: target.key,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
  };
}

/**
 * A host-less pull request (a legacy thread link, an old saved tab) still names its host in its
 * URL, which need not be the project's: a Source PR in a GitHub checkout is not a GitHub PR.
 */
export function withPullRequestUrlHost<
  T extends { readonly host?: string | undefined; readonly url?: string; readonly number: number },
>(target: T): T {
  if (typeof target.host === "string" || typeof target.url !== "string") return target;
  const link = sourceControlClients.parseChangeRequestUrl(target.url)?.link;
  return link === undefined || link.number !== target.number
    ? target
    : { ...target, host: (link.authority ?? link.host).toLowerCase() };
}

export function pullRequestSurface(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
  url?: string;
  detailTab?: PullRequestDetailTab;
}): PullRequestSurface {
  return {
    id: pullRequestSurfaceId(target),
    kind: "pull-request",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    ...(typeof target.host === "string" ? { host: target.host.toLowerCase() } : {}),
    repository: target.repository,
    number: target.number,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
    ...(target.detailTab === undefined ? {} : { detailTab: target.detailTab }),
  };
}
/**
 * A pull-request tab's status map with one entry set. Keyed by the surface the panel is showing
 * rather than by a key rebuilt from the status, so the tab is found again whether or not that
 * surface was opened with an environment on it. Returns the same map when the tab's own fields
 * have not changed, so a caller can skip a re-render.
 */
export function updatePullRequestTabStatus<Status extends { state: unknown; isDraft: boolean }>(
  statuses: Readonly<Record<string, Status>>,
  surfaceId: string,
  status: Status,
): Readonly<Record<string, Status>> {
  return statuses[surfaceId]?.state === status.state &&
    statuses[surfaceId]?.isDraft === status.isDraft
    ? statuses
    : { ...statuses, [surfaceId]: status };
}

/** A pending link belongs to the click that made it, not to a reload or a reopen. */
const withoutReveal = (surface: RightPanelSurface): RightPanelSurface => {
  if (surface.kind !== "pull-request" || surface.revealUrl === undefined) return surface;
  const { revealUrl: _pending, ...rest } = surface;
  return rest;
};

const deviceSurfaceId = (device: Pick<DeviceTabTarget, "hostId" | "deviceId">) =>
  `device:${encodeURIComponent(device.hostId)}:${encodeURIComponent(device.deviceId)}` as const;

const upsertSurface = (
  current: ThreadRightPanelState,
  surface: RightPanelSurface,
  activate = true,
): ThreadRightPanelState => {
  if (current.mainSurfaces.some((entry) => entry.id === surface.id)) {
    return activate ? { ...current, activeMainSurfaceId: surface.id } : current;
  }
  if (current.surfaces.some((entry) => entry.id === surface.id)) {
    return {
      ...current,
      isOpen: true,
      activeSurfaceId: activate ? surface.id : current.activeSurfaceId,
    };
  }
  if (
    !current.isOpen &&
    !workspaceLayoutProbe.isWide() &&
    surface.kind !== "pull-request" &&
    surface.kind !== "pull-requests" &&
    surface.kind !== "issue"
  ) {
    return {
      ...current,
      mainSurfaces: [...current.mainSurfaces, surface],
      activeMainSurfaceId: activate ? surface.id : current.activeMainSurfaceId,
    };
  }
  return {
    ...current,
    isOpen: true,
    surfaces: [...current.surfaces, surface],
    activeSurfaceId: activate ? surface.id : current.activeSurfaceId,
  };
};

/**
 * Removes matching surfaces from both containers. The panel's active id is
 * left for the caller to resolve (upserts overwrite it); the main container
 * falls back to the chat tab when its active surface is removed.
 */
const withoutSurfaces = (
  current: ThreadRightPanelState,
  shouldRemove: (surface: RightPanelSurface) => boolean,
): ThreadRightPanelState => {
  const surfaces = current.surfaces.filter((surface) => !shouldRemove(surface));
  const mainSurfaces = current.mainSurfaces.filter((surface) => !shouldRemove(surface));
  if (
    surfaces.length === current.surfaces.length &&
    mainSurfaces.length === current.mainSurfaces.length
  ) {
    return current;
  }
  return {
    ...current,
    surfaces,
    mainSurfaces,
    activeMainSurfaceId: mainSurfaces.some((surface) => surface.id === current.activeMainSurfaceId)
      ? current.activeMainSurfaceId
      : null,
  };
};

/**
 * Opens the GitHub-PR surface that owns a dedicated browser tab: drops plain
 * preview surfaces pointing at the same tab, then replaces the surface in
 * place (keeping its container) or upserts it by layout.
 */
const openGitHubPullRequestSurface = (
  current: ThreadRightPanelState,
  surface: Extract<RightPanelSurface, { kind: "github-pr" }>,
): ThreadRightPanelState => {
  const base = withoutSurfaces(
    current,
    (entry) => entry.kind === "preview" && entry.resourceId === surface.resourceId,
  );
  if (base.mainSurfaces.some((entry) => entry.id === surface.id)) {
    return {
      ...base,
      mainSurfaces: base.mainSurfaces.map((entry) => (entry.id === surface.id ? surface : entry)),
      activeMainSurfaceId: surface.id,
    };
  }
  if (base.surfaces.some((entry) => entry.id === surface.id)) {
    return {
      ...base,
      isOpen: true,
      surfaces: base.surfaces.map((entry) => (entry.id === surface.id ? surface : entry)),
      activeSurfaceId: surface.id,
    };
  }
  return upsertSurface(base, surface);
};

const surfaceLeaveGuards = new Map<string, { surfaceId: string; confirm: () => boolean }>();

export function registerSurfaceLeaveGuard(
  threadKey: string,
  surfaceId: string,
  confirm: () => boolean,
) {
  surfaceLeaveGuards.set(threadKey, { surfaceId, confirm });
  return () => {
    surfaceLeaveGuards.delete(threadKey);
  };
}

const updateThread = (
  byThreadKey: Record<string, ThreadRightPanelState>,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Record<string, ThreadRightPanelState> => {
  const current = byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const next = updater(current);
  const guard = surfaceLeaveGuards.get(threadKey);
  if (guard) {
    const leavingMain =
      current.activeMainSurfaceId === guard.surfaceId &&
      next.activeMainSurfaceId !== guard.surfaceId;
    const leavingPanel =
      current.activeSurfaceId === guard.surfaceId &&
      current.isOpen &&
      (!next.isOpen || next.activeSurfaceId !== guard.surfaceId);
    if ((leavingMain || leavingPanel) && !guard.confirm()) return byThreadKey;
  }
  if (
    !next.isOpen &&
    next.activeSurfaceId === null &&
    next.surfaces.length === 0 &&
    next.mainSurfaces.length === 0 &&
    next.activeMainSurfaceId === null &&
    !next.dismissedDeviceSurfaceIds?.length &&
    next.proactiveDiffTurnId === undefined &&
    next.proactiveSubagentsKey === undefined &&
    next.proactivePullRequestsKey === undefined
  ) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

const updateThreadPanelVisibilityMap = (
  byThreadKey: Record<string, ThreadPanelVisibility>,
  threadKey: string,
  updater: (current: ThreadPanelVisibility) => ThreadPanelVisibility,
): Record<string, ThreadPanelVisibility> => {
  const current = byThreadKey[threadKey] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
  const next = updater(current);
  if (!next.inlineOpen && !next.popoverOpen) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

function normalizeRevealLine(line: number | undefined): number | null {
  if (line === undefined || !Number.isFinite(line)) return null;
  return Math.max(1, Math.trunc(line));
}

const renamedSideChatId = (id: string | null | undefined) =>
  id?.startsWith("side-chat:") ? `thread:${id.slice("side-chat:".length)}` : id;

function normalizePersistedSurfaces(
  persistedSurfaces: unknown,
  savedActiveSurfaceId?: unknown,
): { surfaces: RightPanelSurface[]; renamedSurfaceIds: Map<unknown, string> } {
  const renamedSurfaceIds = new Map<unknown, string>();
  if (!Array.isArray(persistedSurfaces)) return { surfaces: [], renamedSurfaceIds };
  const savedIdOf = new Map<RightPanelSurface, unknown>();
  const migratedSurfaces = (persistedSurfaces as RightPanelSurface[]).flatMap<RightPanelSurface>(
    (surface) => {
      if (!surface || typeof surface !== "object") return [];
      const kind = (surface as { kind?: string }).kind;
      if (kind === "thread" || kind === "side-chat") {
        const decoded = decodeThreadSurface(surface);
        return decoded === null ? [] : [decoded];
      }
      if (!(RIGHT_PANEL_KINDS as ReadonlyArray<unknown>).includes(kind)) return [];
      if (surface.kind === "linked-thread") {
        const decoded = decodeLinkedThreadSurface(surface);
        return decoded === null ? [] : [decoded];
      }
      if (surface.kind === "swarm") {
        if (
          typeof surface.swarmId !== "string" ||
          typeof surface.rootThreadId !== "string" ||
          surface.id !== `swarm:${surface.swarmId}`
        ) {
          return [];
        }
        return [swarmSurface(surface.swarmId as SwarmId, ThreadId.make(surface.rootThreadId))];
      }
      if (
        (surface.kind === "file" || surface.kind === "files") &&
        "folderTrail" in surface &&
        typeof surface.folderTrail !== "string"
      ) {
        const { folderTrail: _invalid, ...rest } = surface;
        surface = rest;
      }
      if (surface.kind === "file") {
        const revealLine =
          typeof surface.revealLine === "number" && Number.isFinite(surface.revealLine)
            ? Math.max(1, Math.trunc(surface.revealLine))
            : null;
        const revealRequestId =
          typeof surface.revealRequestId === "number" &&
          Number.isSafeInteger(surface.revealRequestId) &&
          surface.revealRequestId >= 0
            ? surface.revealRequestId
            : 0;
        const { tabMode, ...rest } = surface;
        return [
          {
            ...rest,
            revealLine,
            revealRequestId,
            ...(tabMode === "preview" &&
            rest.attachment === undefined &&
            typeof rest.id === "string" &&
            rest.id.startsWith("file:")
              ? { tabMode: "preview" as const }
              : {}),
          },
        ];
      }
      if (surface.kind === "pull-request") {
        if (
          typeof surface.projectId !== "string" ||
          typeof surface.repository !== "string" ||
          typeof surface.number !== "number" ||
          !Number.isSafeInteger(surface.number) ||
          surface.number < 1
        ) {
          return [];
        }
        const { environmentId, ...rest } = surface;
        const migrated = pullRequestSurface(
          withPullRequestUrlHost({
            ...rest,
            ...(typeof environmentId === "string" ? { environmentId } : {}),
          }),
        );
        if (migrated.id !== surface.id) renamedSurfaceIds.set(surface.id, migrated.id);
        savedIdOf.set(migrated, surface.id);
        return [migrated];
      }
      if (surface.kind === "issue") {
        if (
          typeof surface.projectId !== "string" ||
          typeof surface.tracker !== "string" ||
          typeof surface.scope !== "string" ||
          typeof surface.key !== "string"
        ) {
          return [];
        }
        const { environmentId, ...rest } = surface;
        return [
          issueSurface({
            ...rest,
            ...(typeof environmentId === "string" ? { environmentId } : {}),
          }),
        ];
      }
      if (surface.kind !== "terminal") return [surface];
      if (
        !("resourceId" in surface) ||
        typeof surface.resourceId !== "string" ||
        surface.id !== `terminal:${surface.resourceId}`
      ) {
        return [];
      }
      const terminalIds =
        "terminalIds" in surface && Array.isArray(surface.terminalIds)
          ? [
              ...new Set(
                surface.terminalIds.filter(
                  (terminalId): terminalId is string => typeof terminalId === "string",
                ),
              ),
            ]
          : [surface.resourceId];
      const activeTerminalId =
        "activeTerminalId" in surface &&
        typeof surface.activeTerminalId === "string" &&
        terminalIds.includes(surface.activeTerminalId)
          ? surface.activeTerminalId
          : (terminalIds[0] ?? surface.resourceId);
      return [
        {
          ...surface,
          terminalIds: terminalIds.length > 0 ? terminalIds : [surface.resourceId],
          activeTerminalId,
        },
      ];
    },
  );
  // A host-less tab and a hosted one for the same pull request now share an id; one
  // stays, the saved active one when it is among them.
  const surfacesById = new Map<string, RightPanelSurface>();
  for (const surface of migratedSurfaces) {
    if (!surfacesById.has(surface.id) || savedIdOf.get(surface) === savedActiveSurfaceId) {
      surfacesById.set(surface.id, surface);
    }
  }
  const dedupedSurfaces = [...surfacesById.values()];
  const preferredPreviewId =
    dedupedSurfaces.find(
      (surface) => surface.id === savedActiveSurfaceId && isPreviewFileSurface(surface),
    )?.id ?? dedupedSurfaces.find(isPreviewFileSurface)?.id;
  const surfaces = dedupedSurfaces.map((surface) => {
    if (!isPreviewFileSurface(surface) || surface.id === preferredPreviewId) {
      return surface;
    }
    const { tabMode: _tabMode, ...kept } = surface;
    return kept;
  });
  return { surfaces, renamedSurfaceIds };
}

export function migratePersistedRightPanelState(persistedState: unknown): {
  byThreadKey: Record<string, ThreadRightPanelState>;
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
} {
  if (!persistedState || typeof persistedState !== "object") {
    return { byThreadKey: {}, threadPanelVisibilityByThreadKey: {} };
  }
  const byThreadKey =
    "byThreadKey" in persistedState &&
    persistedState.byThreadKey &&
    typeof persistedState.byThreadKey === "object"
      ? Object.fromEntries(
          Object.entries(persistedState.byThreadKey as Record<string, ThreadRightPanelState>)
            .filter(([threadKey]) => !isPullRequestsPanelKey(threadKey))
            .map(([threadKey, threadState]) => {
              const validThreadState =
                threadState && typeof threadState === "object" ? threadState : null;
              const { surfaces, renamedSurfaceIds } = normalizePersistedSurfaces(
                validThreadState?.surfaces,
                validThreadState?.activeSurfaceId,
              );
              // Main-area tabs arrived in v11; older states have none.
              const { surfaces: mainSurfaces, renamedSurfaceIds: renamedMainSurfaceIds } =
                normalizePersistedSurfaces(
                  validThreadState?.mainSurfaces,
                  validThreadState?.activeMainSurfaceId,
                );
              const rawActiveSurfaceId = renamedSideChatId(
                renamedSurfaceIds.get(validThreadState?.activeSurfaceId) ??
                  validThreadState?.activeSurfaceId,
              );
              const persistedActiveSurfaceId = surfaces.some(
                (surface) => surface.id === rawActiveSurfaceId,
              )
                ? (rawActiveSurfaceId ?? null)
                : rawActiveSurfaceId === "pull-request"
                  ? (surfaces.find((surface) => surface.kind === "pull-request")?.id ?? null)
                  : null;
              const isOpen =
                surfaces.length > 0 &&
                (typeof validThreadState?.isOpen === "boolean"
                  ? validThreadState.isOpen
                  : persistedActiveSurfaceId !== null);
              const activeSurfaceId =
                persistedActiveSurfaceId ??
                (isOpen || rawActiveSurfaceId === "agents" ? (surfaces[0]?.id ?? null) : null);
              const savedActiveMainSurfaceId = renamedSideChatId(
                renamedMainSurfaceIds.get(validThreadState?.activeMainSurfaceId) ??
                  validThreadState?.activeMainSurfaceId,
              );
              const activeMainSurfaceId = mainSurfaces.some(
                (surface) => surface.id === savedActiveMainSurfaceId,
              )
                ? (savedActiveMainSurfaceId ?? null)
                : null;
              return [
                threadKey,
                {
                  isOpen,
                  surfaces,
                  activeSurfaceId,
                  mainSurfaces,
                  activeMainSurfaceId,
                  ...(typeof validThreadState?.proactiveDiffTurnId === "string"
                    ? { proactiveDiffTurnId: RunId.make(validThreadState.proactiveDiffTurnId) }
                    : {}),
                  ...(typeof validThreadState?.proactiveSubagentsKey === "string"
                    ? { proactiveSubagentsKey: validThreadState.proactiveSubagentsKey }
                    : {}),
                  ...(typeof validThreadState?.proactivePullRequestsKey === "string"
                    ? { proactivePullRequestsKey: validThreadState.proactivePullRequestsKey }
                    : {}),
                  ...(Array.isArray(validThreadState?.dismissedDeviceSurfaceIds)
                    ? {
                        dismissedDeviceSurfaceIds:
                          validThreadState.dismissedDeviceSurfaceIds.filter(
                            (id): id is string => typeof id === "string",
                          ),
                      }
                    : {}),
                },
              ];
            }),
        )
      : {};
  const threadPanelVisibilityByThreadKey =
    "threadPanelVisibilityByThreadKey" in persistedState &&
    persistedState.threadPanelVisibilityByThreadKey &&
    typeof persistedState.threadPanelVisibilityByThreadKey === "object"
      ? Object.fromEntries(
          Object.entries(
            persistedState.threadPanelVisibilityByThreadKey as Record<string, unknown>,
          ).flatMap(([threadKey, value]) => {
            if (!value || typeof value !== "object" || !("inlineOpen" in value)) return [];
            return value.inlineOpen === true
              ? [[threadKey, { inlineOpen: true, popoverOpen: false }]]
              : [];
          }),
        )
      : {};
  return { byThreadKey, threadPanelVisibilityByThreadKey };
}

// User choices supersede pending automatic panel requests. Restored and
// pinned attachments reconcile resources without taking over that choice.
const withThreadPanelVisibility = (
  state: RightPanelStoreState,
  threadKey: string,
  byThreadKey: Record<string, ThreadRightPanelState>,
): Pick<RightPanelStoreState, "byThreadKey" | "threadPanelVisibilityByThreadKey"> => {
  const wasOpen = state.byThreadKey[threadKey]?.isOpen ?? false;
  const isOpen = byThreadKey[threadKey]?.isOpen ?? false;
  let threadPanelVisibilityByThreadKey = state.threadPanelVisibilityByThreadKey;
  if (!wasOpen && isOpen) {
    threadPanelVisibilityByThreadKey = updateThreadPanelVisibilityMap(
      threadPanelVisibilityByThreadKey,
      threadKey,
      (visibility) => (visibility.popoverOpen ? { ...visibility, popoverOpen: false } : visibility),
    );
  } else if (wasOpen && !isOpen) {
    threadPanelVisibilityByThreadKey = updateThreadPanelVisibilityMap(
      threadPanelVisibilityByThreadKey,
      threadKey,
      (visibility) =>
        visibility.popoverOpen && !visibility.inlineOpen
          ? { ...visibility, inlineOpen: true }
          : visibility,
    );
  }
  return { byThreadKey, threadPanelVisibilityByThreadKey };
};

const automaticUpdate = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> =>
  withThreadPanelVisibility(state, threadKey, updateThread(state.byThreadKey, threadKey, updater));

// A side chat pane has no panel of its own, so its panel actions open in its parent's panel.
const panelHosts = new Map<string, ScopedThreadRef>();

/** Routes `guest`'s panel actions to `host`'s panel until the returned cleanup runs. */
export function hostRightPanel(guest: ScopedThreadRef, host: ScopedThreadRef): () => void {
  const guestKey = scopedThreadKey(guest);
  panelHosts.set(guestKey, host);
  return () => {
    if (panelHosts.get(guestKey) === host) panelHosts.delete(guestKey);
  };
}

/** The thread whose panel shows `ref`'s panel actions, so it also owns their browser tabs. */
export function rightPanelHostRef(ref: ScopedThreadRef): ScopedThreadRef {
  return panelHosts.get(scopedThreadKey(ref)) ?? ref;
}

const userAction = (
  state: RightPanelStoreState,
  guestKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView = false,
): Partial<RightPanelStoreState> => {
  const host = panelHosts.get(guestKey);
  const threadKey = host === undefined ? guestKey : scopedThreadKey(host);
  return userActionOnThread(state, threadKey, updater, closesView);
};

const userActionOnThread = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView: boolean,
): Partial<RightPanelStoreState> => {
  const updated = withThreadPanelVisibility(
    state,
    threadKey,
    updateThread(state.byThreadKey, threadKey, (current) => {
      const next = updater(current);
      if (next === current) return current;
      const nextIds = new Set([...next.surfaces, ...next.mainSurfaces].map((entry) => entry.id));
      const removed = [...current.surfaces, ...current.mainSurfaces].filter(
        (surface) => surface.kind === "device" && surface.target && !nextIds.has(surface.id),
      );
      if (removed.length === 0) return next;
      return {
        ...next,
        dismissedDeviceSurfaceIds: [
          ...new Set([
            ...(next.dismissedDeviceSurfaceIds ?? []),
            ...removed.map((surface) => surface.id),
          ]),
        ],
      };
    }),
  );
  const nextThread = updated.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const threadPanelVisibilityByThreadKey =
    nextThread.isOpen && !closesView
      ? updateThreadPanelVisibilityMap(
          updated.threadPanelVisibilityByThreadKey,
          threadKey,
          (visibility) =>
            visibility.popoverOpen ? { ...visibility, popoverOpen: false } : visibility,
        )
      : updated.threadPanelVisibilityByThreadKey;
  return {
    byThreadKey: updated.byThreadKey,
    threadPanelVisibilityByThreadKey,
    userActionRevisionByThreadKey: {
      ...state.userActionRevisionByThreadKey,
      [threadKey]: (state.userActionRevisionByThreadKey[threadKey] ?? 0) + 1,
    },
    ...(closesView
      ? {
          closeRevisionByThreadKey: {
            ...state.closeRevisionByThreadKey,
            [threadKey]: (state.closeRevisionByThreadKey[threadKey] ?? 0) + 1,
          },
        }
      : {}),
  };
};

const withoutClosedSurfaces = (
  current: ThreadRightPanelState,
  closing: ReadonlySet<string>,
): ThreadRightPanelState => {
  const surfaces = current.surfaces.filter((surface) => !closing.has(surface.id));
  const mainSurfaces = current.mainSurfaces.filter((surface) => !closing.has(surface.id));
  if (
    surfaces.length === current.surfaces.length &&
    mainSurfaces.length === current.mainSurfaces.length
  ) {
    return current;
  }
  let activeSurfaceId = current.activeSurfaceId;
  if (activeSurfaceId !== null && closing.has(activeSurfaceId)) {
    const activeIndex = current.surfaces.findIndex((surface) => surface.id === activeSurfaceId);
    const fallbackIndex = current.surfaces
      .slice(0, activeIndex)
      .filter((surface) => !closing.has(surface.id)).length;
    activeSurfaceId = surfaces[Math.min(fallbackIndex, surfaces.length - 1)]?.id ?? null;
  }
  let activeMainSurfaceId = current.activeMainSurfaceId;
  if (activeMainSurfaceId !== null && closing.has(activeMainSurfaceId)) {
    const activeIndex = current.mainSurfaces.findIndex(
      (surface) => surface.id === activeMainSurfaceId,
    );
    const fallbackIndex = current.mainSurfaces
      .slice(0, activeIndex)
      .filter((surface) => !closing.has(surface.id)).length;
    activeMainSurfaceId =
      mainSurfaces[Math.min(fallbackIndex, mainSurfaces.length - 1)]?.id ?? null;
  }
  return {
    ...current,
    isOpen: surfaces.length > 0 && current.isOpen,
    surfaces,
    activeSurfaceId,
    mainSurfaces,
    activeMainSurfaceId,
  };
};

const withoutTerminal = (
  current: ThreadRightPanelState,
  surfaceId: string,
  terminalId: string,
): ThreadRightPanelState => {
  const container = surfaceContainer(current, surfaceId);
  if (!container) return current;
  const containerSurfaces = container === "main" ? current.mainSurfaces : current.surfaces;
  const surface = containerSurfaces.find(
    (entry) => entry.id === surfaceId && entry.kind === "terminal",
  );
  if (!surface || surface.kind !== "terminal") return current;
  const terminalIds = surface.terminalIds.filter((id) => id !== terminalId);
  if (terminalIds.length === 0) {
    const index = containerSurfaces.findIndex((entry) => entry.id === surfaceId);
    const surfaces = containerSurfaces.filter((entry) => entry.id !== surfaceId);
    const fallback = surfaces[Math.min(index, surfaces.length - 1)] ?? null;
    if (container === "main") {
      return {
        ...current,
        mainSurfaces: surfaces,
        activeMainSurfaceId:
          current.activeMainSurfaceId === surfaceId
            ? (fallback?.id ?? null)
            : current.activeMainSurfaceId,
      };
    }
    return {
      ...current,
      isOpen: surfaces.length > 0 && current.isOpen,
      surfaces,
      activeSurfaceId:
        current.activeSurfaceId === surfaceId ? (fallback?.id ?? null) : current.activeSurfaceId,
    };
  }
  const shrinkSurface = (entry: RightPanelSurface): RightPanelSurface =>
    entry.id === surfaceId && entry.kind === "terminal"
      ? {
          ...entry,
          terminalIds,
          activeTerminalId:
            entry.activeTerminalId === terminalId
              ? terminalIds[
                  Math.min(entry.terminalIds.indexOf(terminalId), terminalIds.length - 1)
                ]!
              : entry.activeTerminalId,
        }
      : entry;
  if (container === "main") {
    return { ...current, mainSurfaces: current.mainSurfaces.map(shrinkSurface) };
  }
  return { ...current, surfaces: current.surfaces.map(shrinkSurface) };
};

const activated = (current: ThreadRightPanelState, surfaceId: string): ThreadRightPanelState => {
  const container = surfaceContainer(current, surfaceId);
  if (container === "main") return { ...current, activeMainSurfaceId: surfaceId };
  if (container === "panel") return { ...current, isOpen: true, activeSurfaceId: surfaceId };
  return current;
};

const closeAction = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> => userAction(state, threadKey, updater, true);

// One counter for every file tab, so a reopened tab never reuses a request a viewer already handled.
let lastFileRevealRequestId = 0;

function subagentsKeyIds(key: string | undefined): string[] {
  if (!key) return [];
  return key.split(",").filter((id) => id.length > 0);
}

function subagentsKeyAlreadySeen(seenKey: string | undefined, nextKey: string): boolean {
  const nextIds = subagentsKeyIds(nextKey);
  if (nextIds.length === 0) return true;
  const seenIds = new Set(subagentsKeyIds(seenKey).flatMap((entry) => entry.split("|")));
  // One child's records are `|`-joined; a follow-up adds a record to an entry already offered.
  return nextIds.every((entry) => entry.split("|").some((id) => seenIds.has(id)));
}

function mergeSubagentsKeys(seenKey: string | undefined, nextKey: string): string {
  const merged = new Set(
    [...subagentsKeyIds(seenKey), ...subagentsKeyIds(nextKey)].flatMap((entry) => entry.split("|")),
  );
  return [...merged].sort().join(",");
}

export const useRightPanelStore = create<RightPanelStoreState>()(
  persist(
    (set, get) => ({
      byThreadKey: {},
      threadPanelVisibilityByThreadKey: {},
      userActionRevisionByThreadKey: {},
      closeRevisionByThreadKey: {},
      terminalObservationsByThreadKey: {},
      getUserActionRevision: (ref) =>
        get().userActionRevisionByThreadKey[scopedThreadKey(ref)] ?? 0,
      markUserAction: (ref) => {
        const revision = get().getUserActionRevision(ref) + 1;
        set((state) => ({
          userActionRevisionByThreadKey: {
            ...state.userActionRevisionByThreadKey,
            [scopedThreadKey(ref)]: revision,
          },
        }));
        return revision;
      },
      openProactive: (ref, request, expectedUserActionRevision, activateExisting = false) => {
        let opened = false;
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (request.kind === "diff") {
            const current = selectThreadRightPanelState(state.byThreadKey, ref);
            if (current.proactiveDiffTurnId === request.turnId) return state;
            const activePanel = selectActiveRightPanel(state.byThreadKey, ref);
            const activeMainKind = selectActiveMainSurface(state.byThreadKey, ref)?.kind;
            const pullRequestActive =
              activePanel === "pull-request" ||
              activePanel === "pull-requests" ||
              activeMainKind === "pull-request" ||
              activeMainKind === "pull-requests";
            opened =
              (state.userActionRevisionByThreadKey[threadKey] ?? 0) ===
                expectedUserActionRevision &&
              activePanel !== "diff" &&
              activeMainKind !== "diff" &&
              !pullRequestActive;
            // Record the offer even when refused, so a revisit does not retry this turn.
            return automaticUpdate(state, threadKey, (thread) => ({
              ...(opened ? upsertSurface(thread, singletonSurface("diff")) : thread),
              proactiveDiffTurnId: request.turnId,
            }));
          }
          if (request.kind === "subagents") {
            const current = selectThreadRightPanelState(state.byThreadKey, ref);
            if (subagentsKeyAlreadySeen(current.proactiveSubagentsKey, request.key)) {
              // Keep a seen child's new aliases, so it stays seen once its older records drop out.
              const merged = mergeSubagentsKeys(current.proactiveSubagentsKey, request.key);
              if (merged === current.proactiveSubagentsKey) return state;
              return automaticUpdate(state, threadKey, (thread) => ({
                ...thread,
                proactiveSubagentsKey: merged,
              }));
            }
            const alreadyInSurfaces =
              !activateExisting &&
              ((current.isOpen && current.surfaces.some((entry) => entry.id === "subagents")) ||
                current.mainSurfaces.some((entry) => entry.id === "subagents"));
            opened =
              (state.userActionRevisionByThreadKey[threadKey] ?? 0) ===
                expectedUserActionRevision && !alreadyInSurfaces;
            // Activating would unmount a side thread's composer mid-keystroke, so the tab joins behind it.
            const activate =
              request.activeThreadYields === true ||
              !current.isOpen ||
              current.surfaces.find((entry) => entry.id === current.activeSurfaceId)?.kind !==
                "thread";
            // Record the union of offered ids even when refused, so an omitted child shrinking the key does not reopen.
            return automaticUpdate(state, threadKey, (thread) => ({
              ...(opened ? upsertSurface(thread, singletonSurface("subagents"), activate) : thread),
              proactiveSubagentsKey: mergeSubagentsKeys(thread.proactiveSubagentsKey, request.key),
            }));
          }
          const current = selectThreadRightPanelState(state.byThreadKey, ref);
          const offerKey =
            request.kind === "pull-requests" ? (request.key ?? request.id) : request.id;
          if (!activateExisting && current.proactivePullRequestsKey === offerKey) return state;
          // Keep an existing PR tab where the user left it when revisiting a thread.
          opened =
            (state.userActionRevisionByThreadKey[threadKey] ?? 0) === expectedUserActionRevision &&
            (activateExisting || !findSurface(current, (entry) => entry.id === request.id));
          const surface: RightPanelSurface =
            request.kind === "pull-requests" ? { id: request.id, kind: request.kind } : request;
          // Record the offer even when refused, so a revisit does not reopen a closed tab.
          return automaticUpdate(state, threadKey, (thread) => ({
            ...(opened ? upsertSurface(thread, surface) : thread),
            proactivePullRequestsKey: offerKey,
          }));
        });
        return opened;
      },

      open: (ref, kind) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            if (kind === "preview") {
              const existing = findSurface(current, (surface) => surface.kind === "preview");
              return upsertSurface(current, existing ?? browserSurface(null));
            }
            return upsertSurface(current, singletonSurface(kind));
          }),
        })),
      openDevice: (ref, target, automatic = false) =>
        set((state) => ({
          ...(automatic ? automaticUpdate : userAction)(state, scopedThreadKey(ref), (current) => {
            const id = deviceSurfaceId(target);
            if (automatic && current.dismissedDeviceSurfaceIds?.includes(id)) return current;
            const surface: RightPanelSurface = { id, kind: "device", target };
            const existing = findSurface(current, (entry) => entry.id === id);
            // A concrete device replaces the placeholder tab in whichever container holds it.
            const base = existing
              ? current
              : withoutSurfaces(current, (entry) => entry.id === "device");
            return upsertSurface(
              {
                ...base,
                dismissedDeviceSurfaceIds: (current.dismissedDeviceSurfaceIds ?? []).filter(
                  (entry) => entry !== id,
                ),
              },
              existing ?? surface,
            );
          }),
        })),
      openThread: (ref, threadId, placement) =>
        set((state) =>
          rightPanelHostRef(ref).threadId === threadId
            ? state
            : userAction(state, scopedThreadKey(ref), (current) => {
                const surface = threadSurface(threadId);
                if (placement !== "panel" || findSurface(current, (e) => e.id === surface.id)) {
                  return upsertSurface(current, surface);
                }
                return {
                  ...current,
                  isOpen: true,
                  surfaces: [...current.surfaces, surface],
                  activeSurfaceId: surface.id,
                };
              }),
        ),
      openLinkedThread: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = linkedThreadSurface(target);
            const next = upsertSurface(current, surface);
            return {
              ...next,
              // A later click may know the title or label an earlier one did not.
              surfaces: next.surfaces.map((entry) =>
                entry.id === surface.id && entry.kind === "linked-thread"
                  ? { ...surface, title: surface.title ?? entry.title }
                  : entry,
              ),
            };
          }),
        ),
      ensureSwarmSurface: (ref, swarmId, rootThreadId, options) =>
        set((state) => ({
          byThreadKey: updateThread(state.byThreadKey, scopedThreadKey(ref), (current) => {
            const nextSurface = swarmSurface(swarmId, rootThreadId);
            const inMain = current.mainSurfaces.some((entry) => entry.id === nextSurface.id);
            const inPanel = current.surfaces.some((entry) => entry.id === nextSurface.id);
            if (inMain) {
              return options?.activate
                ? { ...current, activeMainSurfaceId: nextSurface.id }
                : current;
            }
            if (inPanel) {
              return options?.activate
                ? { ...current, isOpen: true, activeSurfaceId: nextSurface.id }
                : current;
            }
            return {
              ...current,
              mainSurfaces: [nextSurface, ...current.mainSurfaces],
              activeMainSurfaceId: options?.activate ? nextSurface.id : current.activeMainSurfaceId,
            };
          }),
        })),
      setLinkedThreadTitle: (ref, surfaceId, title) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "linked-thread" || existing.title === title) return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "linked-thread"
                ? { ...surface, title }
                : surface,
            ),
          }));
        }),
      closeStoppedDevice: (environmentId, device) => {
        const closing = new Set([deviceSurfaceId(device)]);
        set((state) => {
          let byThreadKey = state.byThreadKey;
          for (const key of Object.keys(state.byThreadKey)) {
            if (parseScopedThreadKey(key)?.environmentId !== environmentId) continue;
            byThreadKey = updateThread(byThreadKey, key, (current) =>
              withoutClosedSurfaces(current, closing),
            );
          }
          return byThreadKey === state.byThreadKey ? state : { byThreadKey };
        });
      },
      renameDevice: (ref, surfaceId, title) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const rename = (surface: RightPanelSurface): RightPanelSurface =>
              surface.id === surfaceId && surface.kind === "device"
                ? {
                    ...surface,
                    title:
                      title.trim() ||
                      surface.target?.name ||
                      m(msg({ context: "a simulator or emulator" })`Device`),
                  }
                : surface;
            return {
              ...current,
              surfaces: current.surfaces.map(rename),
              mainSurfaces: current.mainSurfaces.map(rename),
            };
          }),
        })),
      openBrowser: (ref, tabId, url) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const surface = browserSurface(tabId, url);
            if (!tabId) return upsertSurface(current, surface);
            if (surfaceContainer(current, surface.id)) {
              return upsertSurface(
                withoutSurfaces(current, (entry) => entry.id === "browser:new"),
                surface,
              );
            }
            // A placeholder promoted to a real tab keeps its slot in
            // whichever container it lives in.
            if (current.mainSurfaces.some((entry) => entry.id === "browser:new")) {
              return {
                ...current,
                mainSurfaces: current.mainSurfaces.map((entry) =>
                  entry.id === "browser:new" ? surface : entry,
                ),
                activeMainSurfaceId:
                  current.activeMainSurfaceId === "browser:new"
                    ? surface.id
                    : current.activeMainSurfaceId,
              };
            }
            if (current.surfaces.some((entry) => entry.id === "browser:new")) {
              return {
                ...current,
                isOpen: true,
                surfaces: current.surfaces.map((entry) =>
                  entry.id === "browser:new" ? surface : entry,
                ),
                activeSurfaceId:
                  current.activeSurfaceId === "browser:new" ? surface.id : current.activeSurfaceId,
              };
            }
            return upsertSurface(current, surface);
          }),
        })),
      openLinear: (ref, tabId, url) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const surface: RightPanelSurface = {
              id: "linear",
              kind: "linear",
              resourceId: tabId,
              ...(url !== undefined ? { url } : {}),
            };
            const inPanel = current.surfaces.some((entry) => entry.id === surface.id);
            const base = withoutSurfaces(current, (entry) =>
              entry.id === surface.id
                ? !inPanel
                : entry.kind === "preview" && entry.resourceId === tabId,
            );
            return {
              ...base,
              isOpen: true,
              surfaces: inPanel
                ? base.surfaces.map((entry) => (entry.id === surface.id ? surface : entry))
                : [...base.surfaces, surface],
              activeSurfaceId: surface.id,
            };
          }),
        })),
      openGitHubPullRequest: (ref, tabId, url) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) =>
            openGitHubPullRequestSurface(current, {
              id: "github-pr",
              kind: "github-pr",
              resourceId: tabId,
              ...(url !== undefined ? { url } : {}),
            }),
          ),
        })),
      openPullRequest: (ref, target) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const surface = pullRequestSurface(target);
            const existing = findSurface(current, (entry) => entry.id === surface.id);
            const previous: PullRequestSurface =
              existing?.kind === "pull-request" ? existing : surface;
            const { url, revealUrl } = target;
            // A later link replaces one not yet shown.
            const { revealUrl: _previous, ...rest } = previous;
            const entry: PullRequestSurface =
              url || revealUrl
                ? { ...rest, ...surface, ...(revealUrl ? { revealUrl } : {}) }
                : previous;
            const inPanel = current.surfaces.some((candidate) => candidate.id === surface.id);
            const base = inPanel
              ? current
              : withoutSurfaces(current, (candidate) => candidate.id === surface.id);
            return {
              ...base,
              isOpen: true,
              surfaces: inPanel
                ? base.surfaces.map((candidate) =>
                    candidate.id === surface.id ? entry : candidate,
                  )
                : [...base.surfaces, entry],
              activeSurfaceId: surface.id,
            };
          }),
        })),
      openIssue: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = issueSurface(target);
            const next = upsertSurface(current, surface);
            if (!target.url) return next;
            const replace = (entry: RightPanelSurface) =>
              entry.id === surface.id ? surface : entry;
            return {
              ...next,
              surfaces: next.surfaces.map(replace),
              mainSurfaces: next.mainSurfaces.map(replace),
            };
          }),
        ),
      openWorkflowRun: (ref, target) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            const surface = {
              id: `workflow-run:${target.environmentId}:${target.runId}`,
              kind: "workflow-run",
              ...target,
            } as const;
            const [shown] = current.surfaces;
            if (
              current.surfaces.length === 1 &&
              shown?.kind === "workflow-run" &&
              shown.id === surface.id &&
              shown.title === surface.title
            ) {
              return current;
            }
            return {
              ...current,
              isOpen: current.isOpen || current.surfaces.length === 0,
              activeSurfaceId: surface.id,
              surfaces: [surface],
            };
          }),
        ),
      setPullRequestDetailTab: (ref, surfaceId, detailTab) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const existing = findSurface(
            state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE,
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || (existing.detailTab ?? "summary") === detailTab)
            return state;
          const withDetailTab = (surface: RightPanelSurface): RightPanelSurface =>
            surface.id === surfaceId && surface.kind === "pull-request"
              ? { ...surface, detailTab }
              : surface;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map(withDetailTab),
            mainSurfaces: current.mainSurfaces.map(withDetailTab),
          }));
        }),
      settlePullRequestReveal: (ref, surfaceId, revealUrl) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const existing = findSurface(
            state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE,
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || existing.revealUrl !== revealUrl) return state;
          const settle = (surface: RightPanelSurface): RightPanelSurface =>
            surface.id === surfaceId ? withoutReveal(surface) : surface;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map(settle),
            mainSurfaces: current.mainSurfaces.map(settle),
          }));
        }),
      openFile: (ref, requestedPath, line, tabMode = "kept") =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const relativePath = normalizeWorkspaceFilePath(requestedPath);
            const base = withoutSurfaces(current, (surface) => surface.kind === "files");
            const surfaceId = `file:${relativePath}` as const;
            const isExistingFileSurface = (surface: RightPanelSurface): surface is FileSurface =>
              surface.id === surfaceId && surface.kind === "file";
            const mainExisting = base.mainSurfaces.find(isExistingFileSurface);
            if (mainExisting) {
              const preview = tabMode === "preview" && isPreviewFileSurface(mainExisting);
              const surface = fileSurface(
                relativePath,
                normalizeRevealLine(line),
                ++lastFileRevealRequestId,
                preview ? "preview" : "kept",
              );
              return {
                ...base,
                mainSurfaces: base.mainSurfaces.map((entry) =>
                  entry.id === surface.id ? surface : entry,
                ),
                activeMainSurfaceId: surface.id,
              };
            }
            const existing = base.surfaces.find(isExistingFileSurface);
            const preview = tabMode === "preview" && (!existing || isPreviewFileSurface(existing));
            const surface = fileSurface(
              relativePath,
              normalizeRevealLine(line),
              ++lastFileRevealRequestId,
              preview ? "preview" : "kept",
            );
            if (existing) {
              return {
                ...base,
                isOpen: true,
                activeSurfaceId: surface.id,
                surfaces: base.surfaces.map((entry) => (entry.id === surface.id ? surface : entry)),
              };
            }
            if (preview) {
              const panelPreviewIndex = base.surfaces.findIndex(isPreviewFileSurface);
              if (panelPreviewIndex >= 0) {
                return {
                  ...base,
                  isOpen: true,
                  activeSurfaceId: surface.id,
                  surfaces: base.surfaces.map((entry, index) =>
                    index === panelPreviewIndex ? surface : entry,
                  ),
                };
              }
              const mainPreviewIndex = base.mainSurfaces.findIndex(isPreviewFileSurface);
              if (mainPreviewIndex >= 0) {
                return {
                  ...base,
                  mainSurfaces: base.mainSurfaces.map((entry, index) =>
                    index === mainPreviewIndex ? surface : entry,
                  ),
                  activeMainSurfaceId: surface.id,
                };
              }
            }
            return upsertSurface(base, surface);
          }),
        })),
      keepFile: (ref, requestedPath) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const surfaceId = `file:${normalizeWorkspaceFilePath(requestedPath)}` as const;
          const threadState = state.byThreadKey[threadKey];
          const inPanel = threadState?.surfaces.some(
            (surface) => surface.id === surfaceId && isPreviewFileSurface(surface),
          );
          const inMain = threadState?.mainSurfaces.some(
            (surface) => surface.id === surfaceId && isPreviewFileSurface(surface),
          );
          if (!inPanel && !inMain) return state;
          const keep = (surface: RightPanelSurface): RightPanelSurface => {
            if (surface.id !== surfaceId || !isPreviewFileSurface(surface)) return surface;
            const { tabMode: _tabMode, ...kept } = surface;
            return kept;
          };
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: inPanel ? current.surfaces.map(keep) : current.surfaces,
            mainSurfaces: inMain ? current.mainSurfaces.map(keep) : current.mainSurfaces,
          }));
        }),
      navigateFolder: (ref, surfaceId, relativePath, folderTrail, keepSource = false) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const sourceContainer = surfaceContainer(current, surfaceId);
            if (!sourceContainer) return current;
            const trail = folderTrail === relativePath ? {} : { folderTrail };
            const target: RightPanelSurface =
              relativePath === ""
                ? { ...singletonSurface("files"), ...trail }
                : { ...fileSurface(relativePath, null, 1), ...trail };
            const existingContainer =
              target.id === surfaceId ? null : surfaceContainer(current, target.id);
            const navigate = (list: RightPanelSurface[]) =>
              list.flatMap((surface) => {
                if (surface.id === surfaceId) {
                  const kept = keepSource ? [surface] : [];
                  return existingContainer ? kept : [...kept, target];
                }
                return !existingContainer && target.kind === "file" && surface.kind === "files"
                  ? []
                  : [surface];
              });
            const surfaces = navigate(current.surfaces);
            const mainSurfaces = navigate(current.mainSurfaces);
            if ((existingContainer ?? sourceContainer) === "main") {
              return {
                ...current,
                isOpen: surfaces.length > 0 && current.isOpen,
                surfaces,
                activeSurfaceId: surfaces.some((surface) => surface.id === current.activeSurfaceId)
                  ? current.activeSurfaceId
                  : (surfaces[0]?.id ?? null),
                mainSurfaces,
                activeMainSurfaceId: target.id,
              };
            }
            return {
              ...current,
              isOpen: true,
              surfaces,
              activeSurfaceId: target.id,
              mainSurfaces,
              activeMainSurfaceId: mainSurfaces.some(
                (surface) => surface.id === current.activeMainSurfaceId,
              )
                ? current.activeMainSurfaceId
                : null,
            };
          }),
        })),
      openAttachment: (ref, attachment) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const withoutStandaloneExplorer = current.surfaces.filter(
              (surface) => surface.kind !== "files",
            );
            return upsertSurface(
              { ...current, surfaces: withoutStandaloneExplorer },
              attachmentSurface(attachment),
            );
          }),
        })),
      openTerminal: (ref, terminalId) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) =>
            upsertSurface(current, terminalSurface(terminalId)),
          ),
        })),
      splitTerminal: (ref, surfaceId, terminalId, direction = "horizontal") =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const container = surfaceContainer(current, surfaceId);
            if (!container) return current;
            const splitSurface = (surface: RightPanelSurface): RightPanelSurface => {
              if (surface.id !== surfaceId || surface.kind !== "terminal") return surface;
              const { splitDirection: _splitDirection, ...baseSurface } = surface;
              return {
                ...baseSurface,
                terminalIds: surface.terminalIds.includes(terminalId)
                  ? surface.terminalIds
                  : [...surface.terminalIds, terminalId],
                activeTerminalId: terminalId,
                ...(direction === "vertical" ? { splitDirection: "vertical" as const } : {}),
              };
            };
            if (container === "main") {
              return {
                ...current,
                activeMainSurfaceId: surfaceId,
                mainSurfaces: current.mainSurfaces.map(splitSurface),
              };
            }
            return {
              ...current,
              isOpen: true,
              activeSurfaceId: surfaceId,
              surfaces: current.surfaces.map(splitSurface),
            };
          }),
        })),
      activateTerminal: (ref, surfaceId, terminalId) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const container = surfaceContainer(current, surfaceId);
            if (!container) return current;
            const withActiveTerminal = (surface: RightPanelSurface): RightPanelSurface =>
              surface.id === surfaceId &&
              surface.kind === "terminal" &&
              surface.terminalIds.includes(terminalId)
                ? { ...surface, activeTerminalId: terminalId }
                : surface;
            if (container === "main") {
              return {
                ...current,
                activeMainSurfaceId: surfaceId,
                mainSurfaces: current.mainSurfaces.map(withActiveTerminal),
              };
            }
            return {
              ...current,
              activeSurfaceId: surfaceId,
              surfaces: current.surfaces.map(withActiveTerminal),
            };
          }),
        })),
      closeTerminal: (ref, surfaceId, terminalId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) =>
            withoutTerminal(current, surfaceId, terminalId),
          ),
        ),
      activateSurface: (ref, surfaceId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => activated(current, surfaceId)),
        ),
      revealSurface: (ref, surfaceId) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => activated(current, surfaceId)),
        ),
      activateMainChat: (ref) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) =>
            current.activeMainSurfaceId === null
              ? current
              : { ...current, activeMainSurfaceId: null },
          ),
        })),
      moveSurface: (ref, surfaceId, target) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const source = surfaceContainer(current, surfaceId);
            if (!source) return current;
            if (source === target.container) {
              const list = source === "panel" ? current.surfaces : current.mainSurfaces;
              const from = list.findIndex((surface) => surface.id === surfaceId);
              const to = Math.max(0, Math.min(target.index, list.length - 1));
              if (from < 0 || from === to) return current;
              const reordered = [...list];
              const [moved] = reordered.splice(from, 1);
              reordered.splice(to, 0, moved!);
              return source === "panel"
                ? { ...current, surfaces: reordered }
                : { ...current, mainSurfaces: reordered };
            }
            if (source === "panel") {
              const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
              const moved = current.surfaces[index]!;
              const surfaces = current.surfaces.filter((surface) => surface.id !== surfaceId);
              const fallback = surfaces[Math.min(index, surfaces.length - 1)] ?? null;
              const mainSurfaces = [...current.mainSurfaces];
              mainSurfaces.splice(
                Math.max(0, Math.min(target.index, mainSurfaces.length)),
                0,
                moved,
              );
              return {
                ...current,
                surfaces,
                // Moving the panel's last tab out closes the panel.
                isOpen: surfaces.length > 0 && current.isOpen,
                activeSurfaceId:
                  current.activeSurfaceId === surfaceId
                    ? (fallback?.id ?? null)
                    : current.activeSurfaceId,
                mainSurfaces,
                activeMainSurfaceId: moved.id,
              };
            }
            const moved = current.mainSurfaces.find((surface) => surface.id === surfaceId)!;
            const mainSurfaces = current.mainSurfaces.filter((surface) => surface.id !== surfaceId);
            const surfaces = [...current.surfaces];
            surfaces.splice(Math.max(0, Math.min(target.index, surfaces.length)), 0, moved);
            return {
              ...current,
              mainSurfaces,
              activeMainSurfaceId:
                current.activeMainSurfaceId === surfaceId ? null : current.activeMainSurfaceId,
              surfaces,
              // Dropping into the panel opens it and activates the moved tab.
              isOpen: true,
              activeSurfaceId: moved.id,
            };
          }),
        })),
      closeSurface: (ref, surfaceId) =>
        set((state) => ({
          ...closeAction(state, scopedThreadKey(ref), (current) => {
            const container = surfaceContainer(current, surfaceId);
            if (container === "main") {
              const target = current.mainSurfaces.find((surface) => surface.id === surfaceId);
              if (target && isNonClosableSurface(target)) return current;
              const index = current.mainSurfaces.findIndex((surface) => surface.id === surfaceId);
              const mainSurfaces = current.mainSurfaces.filter(
                (surface) => surface.id !== surfaceId || isNonClosableSurface(surface),
              );
              const fallback = mainSurfaces[Math.min(index, mainSurfaces.length - 1)] ?? null;
              return {
                ...current,
                mainSurfaces,
                activeMainSurfaceId:
                  current.activeMainSurfaceId === surfaceId
                    ? (fallback?.id ?? null)
                    : current.activeMainSurfaceId,
              };
            }
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0) return current;
            if (isNonClosableSurface(current.surfaces[index]!)) return current;
            const surfaces = current.surfaces.filter(
              (surface) => surface.id !== surfaceId || isNonClosableSurface(surface),
            );
            if (current.activeSurfaceId !== surfaceId) {
              return {
                ...current,
                isOpen: surfaces.length > 0 && current.isOpen,
                surfaces,
              };
            }
            const fallback = surfaces[Math.min(index, surfaces.length - 1)] ?? null;
            return {
              ...current,
              isOpen: surfaces.length > 0 && current.isOpen,
              surfaces,
              activeSurfaceId: fallback?.id ?? null,
            };
          }),
        })),
      closeSurfaces: (ref, surfaceIds) => {
        const closing = new Set(surfaceIds);
        set((state) => ({
          ...closeAction(state, scopedThreadKey(ref), (current) => {
            const surfaces = current.surfaces.filter(
              (surface) => !closing.has(surface.id) || isNonClosableSurface(surface),
            );
            const mainSurfaces = current.mainSurfaces.filter(
              (surface) => !closing.has(surface.id) || isNonClosableSurface(surface),
            );
            if (
              surfaces.length === current.surfaces.length &&
              mainSurfaces.length === current.mainSurfaces.length
            ) {
              return current;
            }
            let activeSurfaceId = current.activeSurfaceId;
            if (
              activeSurfaceId !== null &&
              closing.has(activeSurfaceId) &&
              !surfaces.some((surface) => surface.id === activeSurfaceId)
            ) {
              const activeIndex = current.surfaces.findIndex(
                (surface) => surface.id === activeSurfaceId,
              );
              const fallbackIndex = current.surfaces
                .slice(0, activeIndex)
                .filter(
                  (surface) => !closing.has(surface.id) || isNonClosableSurface(surface),
                ).length;
              activeSurfaceId = surfaces[Math.min(fallbackIndex, surfaces.length - 1)]?.id ?? null;
            }
            let activeMainSurfaceId = current.activeMainSurfaceId;
            if (
              activeMainSurfaceId !== null &&
              closing.has(activeMainSurfaceId) &&
              !mainSurfaces.some((surface) => surface.id === activeMainSurfaceId)
            ) {
              const activeIndex = current.mainSurfaces.findIndex(
                (surface) => surface.id === activeMainSurfaceId,
              );
              const fallbackIndex = current.mainSurfaces
                .slice(0, activeIndex)
                .filter(
                  (surface) => !closing.has(surface.id) || isNonClosableSurface(surface),
                ).length;
              activeMainSurfaceId =
                mainSurfaces[Math.min(fallbackIndex, mainSurfaces.length - 1)]?.id ?? null;
            }
            return {
              ...current,
              isOpen: surfaces.length > 0 && current.isOpen,
              surfaces,
              activeSurfaceId,
              mainSurfaces,
              activeMainSurfaceId,
            };
          }),
        }));
      },
      closeOtherSurfaces: (ref, surfaceId) =>
        set((state) => ({
          ...closeAction(state, scopedThreadKey(ref), (current) => {
            const container = surfaceContainer(current, surfaceId);
            if (container === "main") {
              const mainSurfaces = current.mainSurfaces.filter(
                (entry) => entry.id === surfaceId || isNonClosableSurface(entry),
              );
              if (mainSurfaces.length === current.mainSurfaces.length) return current;
              return {
                ...current,
                mainSurfaces,
                activeMainSurfaceId: surfaceId,
              };
            }
            const surface = current.surfaces.find((entry) => entry.id === surfaceId);
            if (!surface) return current;
            const surfaces = current.surfaces.filter(
              (entry) => entry.id === surfaceId || isNonClosableSurface(entry),
            );
            if (surfaces.length === current.surfaces.length) return current;
            return {
              ...current,
              isOpen: true,
              surfaces,
              activeSurfaceId: surface.id,
            };
          }),
        })),
      closeSurfacesToRight: (ref, surfaceId) =>
        set((state) => ({
          ...closeAction(state, scopedThreadKey(ref), (current) => {
            const container = surfaceContainer(current, surfaceId);
            if (container === "main") {
              const index = current.mainSurfaces.findIndex((surface) => surface.id === surfaceId);
              if (index === current.mainSurfaces.length - 1) return current;
              const mainSurfaces = current.mainSurfaces.filter(
                (surface, idx) => idx <= index || isNonClosableSurface(surface),
              );
              if (mainSurfaces.length === current.mainSurfaces.length) return current;
              const activeStillExists =
                current.activeMainSurfaceId === null ||
                mainSurfaces.some((surface) => surface.id === current.activeMainSurfaceId);
              return {
                ...current,
                mainSurfaces,
                activeMainSurfaceId: activeStillExists ? current.activeMainSurfaceId : surfaceId,
              };
            }
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0 || index === current.surfaces.length - 1) return current;
            const surfaces = current.surfaces.filter(
              (surface, idx) => idx <= index || isNonClosableSurface(surface),
            );
            if (surfaces.length === current.surfaces.length) return current;
            const activeStillExists = surfaces.some(
              (surface) => surface.id === current.activeSurfaceId,
            );
            return {
              ...current,
              surfaces,
              activeSurfaceId: activeStillExists ? current.activeSurfaceId : surfaceId,
            };
          }),
        })),
      closeAllSurfaces: (ref, container = "panel") =>
        set((state) => ({
          ...closeAction(state, scopedThreadKey(ref), (current) => {
            if (container === "main") {
              const kept = current.mainSurfaces.filter(isNonClosableSurface);
              if (kept.length === current.mainSurfaces.length) return current;
              return {
                ...current,
                mainSurfaces: kept,
                activeMainSurfaceId: kept.some((s) => s.id === current.activeMainSurfaceId)
                  ? current.activeMainSurfaceId
                  : null,
              };
            }
            const kept = current.surfaces.filter(isNonClosableSurface);
            if (kept.length === current.surfaces.length) return current;
            return {
              ...current,
              isOpen: kept.length > 0 && current.isOpen,
              surfaces: kept,
              activeSurfaceId: kept.some((s) => s.id === current.activeSurfaceId)
                ? current.activeSurfaceId
                : (kept[0]?.id ?? null),
            };
          }),
        })),
      moveSurfaces: (ref, surfaceIds, targetId) =>
        set((state) => ({
          byThreadKey: updateThread(state.byThreadKey, scopedThreadKey(ref), (current) => {
            const movingIds = new Set(surfaceIds);
            if (movingIds.has(targetId)) return current;
            const firstIndex = current.surfaces.findIndex((surface) => movingIds.has(surface.id));
            const targetIndex = current.surfaces.findIndex((surface) => surface.id === targetId);
            if (firstIndex < 0 || targetIndex < 0) return current;
            const moving = current.surfaces
              .filter((surface) => movingIds.has(surface.id))
              .map((surface) => {
                if (!isPreviewFileSurface(surface)) return surface;
                const { tabMode: _tabMode, ...kept } = surface;
                return kept;
              });
            const surfaces = current.surfaces.filter((surface) => !movingIds.has(surface.id));
            const insertIndex =
              surfaces.findIndex((surface) => surface.id === targetId) +
              Number(firstIndex < targetIndex);
            surfaces.splice(insertIndex, 0, ...moving);
            return { ...current, surfaces };
          }),
        })),
      reconcileBrowserSurfaces: (ref, tabIds, hiddenTabIds, openerTabIds) => {
        const state = get();
        const next = automaticUpdate(state, scopedThreadKey(ref), (current) => {
          const validIds = new Set(tabIds.map((tabId) => `browser:${tabId}`));
          const validTabIds = new Set(tabIds);
          const dedicatedBrowserTabIds = new Set(
            [...current.surfaces, ...current.mainSurfaces].flatMap((surface) =>
              (surface.kind === "linear" || surface.kind === "github-pr") &&
              validTabIds.has(surface.resourceId)
                ? [surface.resourceId]
                : [],
            ),
          );
          // Main-area tabs keep their slot; only stale browser-backed
          // surfaces are dropped. Newly discovered sessions (opened by an
          // agent) join the visible tab bar in the background: the open
          // panel if there is one, otherwise the main area.
          const retainedMainSurfaces = current.mainSurfaces.filter((surface) => {
            if (surface.kind === "preview") {
              return (
                surface.id !== "browser:new" &&
                surface.resourceId !== null &&
                validIds.has(surface.id) &&
                !dedicatedBrowserTabIds.has(surface.resourceId)
              );
            }
            if (surface.kind === "linear" || surface.kind === "github-pr") {
              return validTabIds.has(surface.resourceId);
            }
            return true;
          });
          const mainBrowserIds = new Set(
            retainedMainSurfaces.flatMap((surface) =>
              surface.kind === "preview" ? [surface.id] : [],
            ),
          );
          const kept = current.surfaces.filter((surface) => {
            if (surface.kind === "preview") {
              return (
                surface.id !== "browser:new" &&
                surface.resourceId !== null &&
                validIds.has(surface.id) &&
                !dedicatedBrowserTabIds.has(surface.resourceId)
              );
            }
            if (surface.kind === "linear" || surface.kind === "github-pr") {
              return validTabIds.has(surface.resourceId);
            }
            return true;
          });
          const knownIds = new Set(
            kept.flatMap((surface) => (surface.kind === "preview" ? [surface.id] : [])),
          );
          const added = tabIds
            .filter(
              (tabId) =>
                !knownIds.has(`browser:${tabId}`) &&
                !mainBrowserIds.has(`browser:${tabId}`) &&
                !dedicatedBrowserTabIds.has(tabId) &&
                !hiddenTabIds?.has(tabId),
            )
            .map((tabId) => browserSurface(tabId));
          if (
            kept.length === current.surfaces.length &&
            retainedMainSurfaces.length === current.mainSurfaces.length &&
            added.length === 0 &&
            (current.surfaces.length === 0
              ? current.activeSurfaceId === null
              : current.surfaces.some((surface) => surface.id === current.activeSurfaceId)) &&
            (current.activeMainSurfaceId === null ||
              current.mainSurfaces.some((surface) => surface.id === current.activeMainSurfaceId))
          ) {
            return current;
          }
          const placeAddedInMain = added.length > 0 && !current.isOpen;
          const mainSurfaces = placeAddedInMain
            ? [...retainedMainSurfaces, ...added]
            : retainedMainSurfaces;
          const surfaces = [...kept, ...(placeAddedInMain ? [] : added)];
          const activeStillExists = surfaces.some(
            (surface) => surface.id === current.activeSurfaceId,
          );
          const closedActive = current.surfaces.find(
            (surface) => surface.id === current.activeSurfaceId,
          );
          const openerTabId =
            closedActive?.kind === "preview" && closedActive.resourceId
              ? openerTabIds?.get(closedActive.resourceId)
              : undefined;
          const fallbackBrowser =
            surfaces.find(
              (surface) => surface.kind === "preview" && surface.resourceId === openerTabId,
            ) ?? surfaces.find((surface) => surface.kind === "preview");
          const activeMainStillExists =
            current.activeMainSurfaceId === null ||
            mainSurfaces.some((surface) => surface.id === current.activeMainSurfaceId);
          const closedMainActive = current.mainSurfaces.find(
            (surface) => surface.id === current.activeMainSurfaceId,
          );
          const mainOpenerTabId =
            closedMainActive?.kind === "preview" && closedMainActive.resourceId
              ? openerTabIds?.get(closedMainActive.resourceId)
              : undefined;
          const fallbackMainBrowser = mainOpenerTabId
            ? mainSurfaces.find(
                (surface) => surface.kind === "preview" && surface.resourceId === mainOpenerTabId,
              )
            : undefined;
          // A closed session tab was the last surface: hide the panel rather than leave it on
          // the empty picker, as a user close would. A dropped `browser:new` placeholder does not count.
          const closedLastSessionTab =
            surfaces.length === 0 &&
            current.surfaces.some((surface) => surface.kind === "preview" && surface.resourceId);
          return {
            ...current,
            isOpen: closedLastSessionTab ? false : current.isOpen,
            surfaces,
            activeSurfaceId: activeStillExists
              ? current.activeSurfaceId
              : (fallbackBrowser?.id ?? surfaces[0]?.id ?? null),
            mainSurfaces,
            activeMainSurfaceId: activeMainStillExists
              ? current.activeMainSurfaceId
              : (fallbackMainBrowser?.id ?? null),
          };
        });
        if (next.byThreadKey !== state.byThreadKey) set(next);
      },
      syncPreviewSurfaceUrls: (ref, sessions) =>
        set((state) => ({
          byThreadKey: updateThread(state.byThreadKey, scopedThreadKey(ref), (current) => {
            let changed = false;
            const withSyncedUrl = (surface: RightPanelSurface): RightPanelSurface => {
              if (
                (surface.kind !== "preview" &&
                  surface.kind !== "linear" &&
                  surface.kind !== "github-pr") ||
                surface.resourceId === null
              ) {
                return surface;
              }
              const snapshot = sessions[surface.resourceId];
              if (!snapshot) return surface;
              const url = snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
              if (surface.url === url) return surface;
              changed = true;
              return { ...surface, url };
            };
            const surfaces = current.surfaces.map(withSyncedUrl);
            const mainSurfaces = current.mainSurfaces.map(withSyncedUrl);
            return changed ? { ...current, surfaces, mainSurfaces } : current;
          }),
        })),
      replacePreviewSurfaceResource: (ref, surfaceId, tabId) =>
        set((state) => ({
          byThreadKey: updateThread(state.byThreadKey, scopedThreadKey(ref), (current) => {
            const container = surfaceContainer(current, surfaceId);
            if (!container) return current;
            const containerSurfaces =
              container === "main" ? current.mainSurfaces : current.surfaces;
            const index = containerSurfaces.findIndex((surface) => surface.id === surfaceId);
            const surface = containerSurfaces[index];
            if (
              !surface ||
              (surface.kind !== "preview" &&
                surface.kind !== "linear" &&
                surface.kind !== "github-pr")
            ) {
              return current;
            }
            const replacement: RightPanelSurface =
              surface.kind === "preview"
                ? { ...surface, id: `browser:${tabId}`, resourceId: tabId }
                : { ...surface, resourceId: tabId };
            const surfaces = [...containerSurfaces];
            surfaces[index] = replacement;
            if (container === "main") {
              return {
                ...current,
                mainSurfaces: surfaces,
                activeMainSurfaceId:
                  current.activeMainSurfaceId === surfaceId
                    ? replacement.id
                    : current.activeMainSurfaceId,
              };
            }
            return {
              ...current,
              surfaces,
              activeSurfaceId:
                current.activeSurfaceId === surfaceId ? replacement.id : current.activeSurfaceId,
            };
          }),
        })),
      reconcileFileSurfaces: (ref, workspaceAvailable) => {
        if (workspaceAvailable) return;
        const state = get();
        const next = automaticUpdate(state, scopedThreadKey(ref), (current) => {
          const isWorkspaceSurface = (surface: RightPanelSurface) =>
            surface.kind === "files" ||
            (surface.kind === "file" && surface.attachment === undefined);
          const surfaces = current.surfaces.filter((surface) => !isWorkspaceSurface(surface));
          const mainSurfaces = current.mainSurfaces.filter(
            (surface) => !isWorkspaceSurface(surface),
          );
          if (
            surfaces.length === current.surfaces.length &&
            mainSurfaces.length === current.mainSurfaces.length
          ) {
            return current;
          }
          const activeStillExists = surfaces.some(
            (surface) => surface.id === current.activeSurfaceId,
          );
          const activeMainStillExists =
            current.activeMainSurfaceId === null ||
            mainSurfaces.some((surface) => surface.id === current.activeMainSurfaceId);
          return {
            ...current,
            isOpen: surfaces.length > 0 ? current.isOpen : false,
            surfaces,
            activeSurfaceId: activeStillExists
              ? current.activeSurfaceId
              : (surfaces.at(-1)?.id ?? null),
            mainSurfaces,
            activeMainSurfaceId: activeMainStillExists ? current.activeMainSurfaceId : null,
          };
        });
        if (next.byThreadKey !== state.byThreadKey) set(next);
      },
      reconcileTerminalSurfaces: (ref, serverIds, snapshotId) => {
        const state = get();
        const threadKey = scopedThreadKey(ref);
        const current = state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
        const previous = state.terminalObservationsByThreadKey[threadKey];
        const listed = new Set(serverIds);
        let next = current;
        // A different manager can start empty before old sessions reattach.
        for (const terminalId of previous?.snapshotId === snapshotId ? previous.ids : []) {
          if (listed.has(terminalId)) continue;
          for (const surface of [...next.surfaces, ...next.mainSurfaces]) {
            if (surface.kind === "terminal" && surface.terminalIds.includes(terminalId)) {
              next = withoutTerminal(next, surface.id, terminalId);
            }
          }
        }
        const observedIds = [...next.surfaces, ...next.mainSurfaces]
          .flatMap((surface) => (surface.kind === "terminal" ? surface.terminalIds : []))
          .filter((terminalId) => listed.has(terminalId))
          .toSorted();
        const observationUnchanged =
          observedIds.length === 0
            ? previous === undefined
            : previous?.snapshotId === snapshotId &&
              previous.ids.length === observedIds.length &&
              previous.ids.every((terminalId, index) => terminalId === observedIds[index]);
        if (next === current && observationUnchanged) return;
        const { [threadKey]: _previous, ...otherObservations } =
          state.terminalObservationsByThreadKey;
        set({
          ...(next === current ? {} : automaticUpdate(state, threadKey, () => next)),
          terminalObservationsByThreadKey:
            observedIds.length === 0
              ? otherObservations
              : { ...otherObservations, [threadKey]: { ids: observedIds, snapshotId } },
        });
      },
      show: (ref) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? current : { ...current, isOpen: true },
          ),
        })),
      close: (ref) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? { ...current, isOpen: false } : current,
          ),
        })),
      toggleVisibility: (ref) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            isOpen: !current.isOpen,
          })),
        })),
      toggle: (ref, kind) =>
        set((state) => ({
          ...userAction(state, scopedThreadKey(ref), (current) => {
            const active = current.surfaces.find(
              (surface) => surface.id === current.activeSurfaceId,
            );
            if (current.isOpen && active?.kind === kind) {
              return { ...current, isOpen: false };
            }
            if (kind === "preview") {
              const existing = findSurface(current, (surface) => surface.kind === "preview");
              return upsertSurface(current, existing ?? browserSurface(null));
            }
            return upsertSurface(current, singletonSurface(kind));
          }),
        })),
      setThreadPanelOpen: (ref, presentation, open) =>
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            (visibility) => {
              const key = presentation === "inline" ? "inlineOpen" : "popoverOpen";
              return visibility[key] === open ? visibility : { ...visibility, [key]: open };
            },
          ),
        })),
      toggleThreadPanel: (ref, presentation) =>
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            (visibility) =>
              presentation === "inline"
                ? { ...visibility, inlineOpen: !visibility.inlineOpen }
                : { ...visibility, popoverOpen: !visibility.popoverOpen },
          ),
        })),
      removeThread: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.threadPanelVisibilityByThreadKey) &&
            !(threadKey in state.userActionRevisionByThreadKey) &&
            !(threadKey in state.closeRevisionByThreadKey) &&
            !(threadKey in state.terminalObservationsByThreadKey)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _visibility, ...threadPanelVisibilityByThreadKey } =
            state.threadPanelVisibilityByThreadKey;
          const { [threadKey]: _removedRevision, ...userActionRevisionByThreadKey } =
            state.userActionRevisionByThreadKey;
          const { [threadKey]: _removedCloseRevision, ...closeRevisionByThreadKey } =
            state.closeRevisionByThreadKey;
          const { [threadKey]: _observation, ...terminalObservationsByThreadKey } =
            state.terminalObservationsByThreadKey;
          return {
            byThreadKey,
            threadPanelVisibilityByThreadKey,
            userActionRevisionByThreadKey,
            closeRevisionByThreadKey,
            terminalObservationsByThreadKey,
          };
        }),
    }),
    {
      name: RIGHT_PANEL_STORAGE_KEY,
      version: RIGHT_PANEL_STORAGE_VERSION,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byThreadKey: Object.fromEntries(
          Object.entries(state.byThreadKey).flatMap(([threadKey, threadState]) =>
            isPullRequestsPanelKey(threadKey)
              ? []
              : [
                  [
                    threadKey,
                    {
                      ...threadState,
                      surfaces: threadState.surfaces.map(withoutReveal),
                      mainSurfaces: threadState.mainSurfaces.map(withoutReveal),
                    },
                  ],
                ],
          ),
        ),
        threadPanelVisibilityByThreadKey: Object.fromEntries(
          Object.entries(state.threadPanelVisibilityByThreadKey).flatMap(
            ([threadKey, visibility]) =>
              visibility.inlineOpen ? [[threadKey, { inlineOpen: true, popoverOpen: false }]] : [],
          ),
        ),
        terminalObservationsByThreadKey: Object.fromEntries(
          Object.entries(state.terminalObservationsByThreadKey).filter(
            ([, observation]) => typeof observation.snapshotId === "string",
          ),
        ),
      }),
      migrate: migratePersistedRightPanelState,
      onRehydrateStorage: () => (state) => {
        for (const thread of Object.values(state?.byThreadKey ?? {})) {
          for (const surface of thread.surfaces) {
            if (surface.kind === "file") {
              lastFileRevealRequestId = Math.max(lastFileRevealRequestId, surface.revealRequestId);
            }
          }
        }
      },
    },
  ),
);

useRightPanelStore.subscribe((next, previous) => {
  if (next.closeRevisionByThreadKey === previous.closeRevisionByThreadKey) return;
  for (const [threadKey, revision] of Object.entries(next.closeRevisionByThreadKey)) {
    if (revision === previous.closeRevisionByThreadKey[threadKey]) continue;
    const threadRef = parseScopedThreadKey(threadKey);
    if (!threadRef) continue;
    const before = previous.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
    const after = next.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
    const afterIds = new Set([...after.surfaces, ...after.mainSurfaces].map((entry) => entry.id));
    const removed = [...before.surfaces, ...before.mainSurfaces].filter(
      (surface) => !afterIds.has(surface.id),
    );
    const wasActive = (surface: RightPanelSurface) =>
      surface.id === before.activeSurfaceId || surface.id === before.activeMainSurfaceId;
    const closedInOrder = [
      ...removed.filter((surface) => !wasActive(surface)),
      ...removed.filter(wasActive),
    ];
    for (const surface of closedInOrder.map(withoutReveal)) {
      if (
        surface.kind === "terminal" ||
        surface.kind === "linear" ||
        surface.kind === "github-pr" ||
        surface.kind === "new-tab" ||
        surface.kind === "thread" ||
        surface.kind === "swarm" ||
        (surface.kind === "preview" && surface.resourceId !== null)
      )
        continue;
      useClosedViewStore.getState().remember({ kind: "panel-tab", threadRef, surface });
    }
  }
});

export function selectThreadRightPanelState(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): ThreadRightPanelState {
  if (!ref) return EMPTY_THREAD_STATE;
  return byThreadKey[scopedThreadKey(ref)] ?? EMPTY_THREAD_STATE;
}

export function isRightPanelOpen(ref: ScopedThreadRef | null): boolean {
  return selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).isOpen;
}

function selectThreadPanelVisibility(
  byThreadKey: Record<string, ThreadPanelVisibility>,
  ref: ScopedThreadRef | null | undefined,
): ThreadPanelVisibility {
  if (!ref) return DEFAULT_THREAD_PANEL_VISIBILITY;
  return byThreadKey[scopedThreadKey(ref)] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
}

export function selectThreadPanelOpen(
  byThreadKey: Record<string, ThreadPanelVisibility>,
  ref: ScopedThreadRef | null | undefined,
  presentation: ThreadPanelPresentation,
): boolean {
  const visibility = selectThreadPanelVisibility(byThreadKey, ref);
  return presentation === "inline" ? visibility.inlineOpen : visibility.popoverOpen;
}

export function selectActiveRightPanel(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelKind | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId)?.kind ?? null;
}

export function selectActiveRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return selectSelectedRightPanelSurface(byThreadKey, ref);
}

export function selectSelectedRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId) ?? null;
}

/** The active main-area tab, or null when the chat tab is active. */
export function selectActiveMainSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (state.activeMainSurfaceId === null) return null;
  return state.mainSurfaces.find((surface) => surface.id === state.activeMainSurfaceId) ?? null;
}
