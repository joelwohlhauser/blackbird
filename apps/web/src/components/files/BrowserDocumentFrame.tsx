import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type KeybindingCommand,
  type KeybindingShortcut,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  type ScopedThreadRef,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts";
import {
  type FilePreviewFileRequest,
  type FilePreviewScroll,
  filePreviewFileChangedMessage,
  filePreviewFileError,
  filePreviewFileResult,
  filePreviewRestoreScrollMessage,
  isFilePreviewScrollRestored,
  readFilePreviewFileRequest,
  readFilePreviewScroll,
  readFilePreviewUnwatch,
  type HtmlRenderShortcut,
  type HtmlRenderTheme,
  htmlRenderShortcutsMessage,
  HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  htmlRenderHeightFollower,
  htmlRenderResult,
  readHtmlRenderContentHeight,
  readHtmlRenderImageRequest,
  readHtmlRenderKeyDown,
  readHtmlRenderLinkRequest,
  readHtmlRenderMessage,
} from "@t3tools/shared/htmlRender";
import {
  isMacPlatform,
  matchesKeybindingShortcut,
  normalizeEventKey,
} from "@t3tools/shared/keybindings";
import { parseThreadLinkHref, threadLinkCandidates } from "@t3tools/shared/threadLinks";
import { useNavigate } from "@tanstack/react-router";
import {
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { msg } from "gt-react";
import { isElectron } from "~/env";
import { mSource as m } from "gt-react";
import { Button } from "~/components/ui/button";
import { FileSurfaceLoading } from "./fileSurfaceChrome";
import { createPositionMemory, PreviewPositionKey } from "./previewPosition";
import type { PdfViewState } from "./PdfViewer";

import { useOpenLink } from "~/browser/useOpenLink";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "~/components/chat/ExpandedImagePreview";
import { placeComposerPrompt } from "~/components/promptLinks/linkedPrompt";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { shortcutConflictKey } from "~/keybindings";
import { useOpenIssueLink } from "~/lib/openIssueLink";
import { useOpenChangeRequestLink } from "~/lib/openPullRequestLink";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { readLocalApi } from "~/localApi";
import { cn, newMessageId } from "~/lib/utils";
import { readThreadShell } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";

/**
 * The page reports the keys, and a page script can report any key it likes,
 * so only commands that change what the reader sees are here, never one that
 * changes a thread.
 */
const HTML_RENDER_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "chat.find",
  "preview.find",
  "sidebar.toggle",
  "rightPanel.toggle",
  "threadPanel.toggle",
  "terminal.toggle",
  "preview.toggle",
  "navigation.back",
  "navigation.forward",
  "thread.previous",
  "thread.next",
  ...THREAD_JUMP_KEYBINDING_COMMANDS,
  ...MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
]);

export const isPdfPreviewFile = (path: string): boolean => /\.pdf$/i.test(path);

const PdfViewer = lazy(() => import("./PdfViewer"));

// The document stays mounted while each revision gets a fresh PDF.js document.
function PdfDocument(props: {
  src: string;
  title: string;
  documentKey: string;
  isLocalFile: boolean;
  threadRef: ScopedThreadRef | undefined;
  actions?: ReactNode;
}) {
  const [view, setView] = useState<PdfViewState>({ page: 0, offset: 0, zoom: null, left: 0 });
  return (
    <PdfDocumentRevision
      key={props.documentKey}
      src={props.src}
      title={props.title}
      isLocalFile={props.isLocalFile}
      positionKey={props.documentKey}
      initialView={view}
      onViewChange={setView}
      threadRef={props.threadRef}
      actions={props.actions}
    />
  );
}

// Keep signed URL renewals from reloading the same revision.
function PdfDocumentRevision(props: {
  src: string;
  title: string;
  isLocalFile: boolean;
  positionKey: string;
  initialView: PdfViewState;
  onViewChange: (view: PdfViewState) => void;
  threadRef: ScopedThreadRef | undefined;
  actions?: ReactNode;
}) {
  const [src] = useState(props.src);
  const openLink = useOpenLink(props.threadRef);
  // The Electron shell does not enable PDF plugins. WebKit embeds on iOS
  // expose only the first page, even when pdfViewerEnabled reports support.
  const native =
    props.isLocalFile &&
    !isElectron &&
    navigator.pdfViewerEnabled &&
    !/iPad|iPhone|iPod/.test(navigator.userAgent) &&
    !(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return native ? (
    // oxlint-disable-next-line react/iframe-missing-sandbox -- Chromium's PDF plugin requires an unsandboxed frame; src is an exact-file asset grant.
    <iframe
      src={`${src.split("#", 1)[0]}#navpanes=0&view=FitH`}
      title={props.title}
      className="block h-full min-h-0 w-full flex-1 border-0 bg-white"
    />
  ) : (
    <Suspense fallback={<FileSurfaceLoading />}>
      <PdfViewer
        src={props.src}
        title={props.title}
        isLocalFile={props.isLocalFile}
        positionKey={props.positionKey}
        initialView={props.initialView}
        onViewChange={props.onViewChange}
        onOpenLink={(url, event) => {
          void openLink(url, { event }).catch((cause: unknown) => console.error(cause));
        }}
        actions={props.actions}
      />
    </Suspense>
  );
}

function parseInAppThreadLink(
  url: string,
  defaultEnvironmentId: EnvironmentId | undefined,
): ScopedThreadRef | null {
  const parsed = parseThreadLinkHref(url);
  if (parsed === null) return null;
  if (defaultEnvironmentId !== undefined) {
    return threadLinkCandidates(parsed, defaultEnvironmentId)[0] ?? null;
  }
  return parsed.environmentId === null
    ? null
    : { environmentId: parsed.environmentId, threadId: parsed.threadId };
}

function useHtmlFrameLinkOpener(threadRef: ScopedThreadRef | undefined) {
  const ownerWindow = useOwnerWindow();
  const navigate = useNavigate();
  const openChangeRequestLink = useOpenChangeRequestLink(threadRef);
  const openIssueLink = useOpenIssueLink(threadRef);
  const openLink = useOpenLink(threadRef);
  return useEffectEvent((url: string, modifiers: { metaKey: boolean; ctrlKey: boolean }) => {
    const targetThread = parseInAppThreadLink(url, threadRef?.environmentId);
    if (targetThread !== null) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          resolveThreadOpenRoute(
            targetThread,
            readThreadShell(targetThread),
            ownerWindow !== window,
          ),
        ),
      });
      return;
    }
    if (modifiers.metaKey || modifiers.ctrlKey) {
      void readLocalApi()
        ?.shell.openExternal(url)
        .catch((cause: unknown) => console.error(cause));
      return;
    }
    const event = {
      ...modifiers,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    };
    if (
      threadRef !== undefined &&
      (openChangeRequestLink(event, url, undefined, threadRef.environmentId) ||
        openIssueLink(event, url, threadRef.environmentId))
    ) {
      return;
    }
    void openLink(url, { event: modifiers }).catch((cause: unknown) => console.error(cause));
  });
}

export interface FilePreviewBridge {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly htmlRelativePath: string;
  readonly canWriteFiles: boolean;
  readonly granted: boolean;
  readonly onGrant: () => void;
  readonly watchPollMs?: number | undefined;
}

const FILE_PREVIEW_WATCH_POLL_MS = 2_000;
const FILE_PREVIEW_MAX_PENDING_REQUESTS = 64;

function htmlFileScopeDir(htmlRelativePath: string): string {
  const normalized = htmlRelativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const slash = normalized.lastIndexOf("/");
  return slash <= 0 ? "." : normalized.slice(0, slash);
}

function htmlFileName(htmlRelativePath: string): string {
  const normalized = htmlRelativePath.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || htmlRelativePath;
}

function resolveScopedBridgePath(
  htmlRelativePath: string,
  requestedPath: string,
): { readonly scopeDir: string; readonly relativePath: string } | null {
  if (
    requestedPath.length === 0 ||
    requestedPath.includes("\0") ||
    requestedPath.includes("\\") ||
    requestedPath.startsWith("/") ||
    requestedPath.startsWith("~/") ||
    /^[a-zA-Z]:/.test(requestedPath)
  ) {
    return null;
  }
  const resolved: string[] = [];
  for (const segment of requestedPath.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
      continue;
    }
    const lower = segment.toLowerCase();
    if (lower === ".git" || lower === ".env" || lower.startsWith(".env.")) return null;
    resolved.push(segment);
  }
  if (resolved.length === 0) return null;
  const scopeDir = htmlFileScopeDir(htmlRelativePath);
  const relativeTarget = resolved.join("/");
  return {
    scopeDir,
    relativePath: scopeDir === "." ? relativeTarget : `${scopeDir}/${relativeTarget}`,
  };
}

function withThemeFragment(url: string, theme: HtmlRenderTheme): string {
  return url.includes("#") ? url : `${url}${htmlRenderThemeFragment(theme)}`;
}

/**
 * HTML runs in a sandboxed frame with an opaque origin, so a page cannot reach
 * the app's session or storage. PDFs use a native viewer or the lazy PDF.js fallback.
 */
export function BrowserDocumentFrame(props: {
  readonly src: string;
  readonly title: string;
  readonly pdf: boolean;
  readonly isLocalFile?: boolean;
  readonly htmlRender?: boolean;
  readonly threadRef?: ScopedThreadRef | undefined;
  /** Stable resource identity and revision; defaults to src for callers that reload on URL changes. */
  readonly documentKey?: string | undefined;
  /** Resource identity without its revision, so PDF reloads can retain the reading position. */
  readonly documentId?: string | undefined;
  /** Toolbar actions for the in-app PDF viewer; Chromium's own viewer brings its own. */
  readonly pdfActions?: ReactNode;
  /** Scoped folder file bridge for workspace HTML files opened in the Files Viewer. */
  readonly fileBridge?: FilePreviewBridge | undefined;
}) {
  const key = props.documentKey ?? props.src;
  return props.pdf ? (
    <PdfDocument
      key={props.documentId ?? key}
      documentKey={key}
      isLocalFile={props.isLocalFile === true || props.src.startsWith("blob:")}
      src={props.src}
      title={props.title}
      threadRef={props.threadRef}
      actions={props.pdfActions}
    />
  ) : props.htmlRender ? (
    <HtmlRenderDocument
      key={key}
      src={props.src}
      title={props.title}
      threadRef={props.threadRef}
      className="min-h-0 flex-1"
    />
  ) : (
    <FileDocument
      key={props.documentId ?? key}
      documentKey={key}
      src={props.src}
      title={props.title}
      threadRef={props.threadRef}
      fileBridge={props.fileBridge}
    />
  );
}

interface FileDocumentRevision {
  readonly key: string;
  readonly src: string;
}

interface FileDocumentFrames {
  readonly shown: FileDocumentRevision;
  readonly next: FileDocumentRevision | null;
}

// Identity, not key, so a late load from a replaced frame cannot uncover a newer unloaded one.
const showRevision =
  (next: FileDocumentRevision) =>
  (current: FileDocumentFrames): FileDocumentFrames =>
    current.next === next ? { shown: next, next: null } : current;

// A page whose load never fires (a stalled subresource) must not pin the previous revision.
const FILE_DOCUMENT_SWAP_TIMEOUT_MS = 5_000;

interface PendingFilePreviewRequest {
  readonly source: Window;
  readonly request: FilePreviewFileRequest;
}

interface WatchedFilePreviewEntry {
  readonly scopeDir: string;
  readonly relativePath: string;
  lastSnapshot: string | null;
}
const savedScrolls = createPositionMemory<FilePreviewScroll>();

const popoutPosters = new WeakMap<Window, (target: Window, message: unknown) => void>();

/**
 * Preview pages take scroll restores and HTML render shortcuts only from their parent (see
 * FILE_PREVIEW_SCROLL_SCRIPT, which older servers also inject, and the HTML render bootstrap), and a
 * message's source is the window whose code sent it. A pop-out runs no code of its own, so it gets a
 * one-line script that posts for this page.
 */
function postMessageFrom(view: Window, target: Window, message: unknown) {
  let post = view === window ? undefined : popoutPosters.get(view);
  if (view !== window && post === undefined) {
    const script = view.document.createElement("script");
    script.textContent = "window.t3PostMessage=function(t,m){t.postMessage(m,'*')}";
    view.document.head.append(script);
    script.remove();
    const posted: unknown = Reflect.get(view, "t3PostMessage");
    if (typeof posted === "function") {
      post = (to, data) => Reflect.apply(posted, undefined, [to, data]);
      popoutPosters.set(view, post);
    }
  }
  if (post === undefined) target.postMessage(message, "*");
  else post(target, message);
}

// URL renewals keep a revision's first URL, so they do not discard form input or scroll. A new
// revision loads beneath the page on screen, takes its scroll position and replaces it once
// painted, so no blank frame shows and the reader keeps their place.
function FileDocument(props: {
  readonly documentKey: string;
  readonly src: string;
  readonly title: string;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly fileBridge?: FilePreviewBridge | undefined;
}) {
  const theme = useHtmlRenderTheme();
  const openLink = useHtmlFrameLinkOpener(props.threadRef);
  const readProjectFile = useAtomQueryRunner(projectEnvironment.readFile, {
    reportFailure: false,
    refresh: true,
  });
  const writeProjectFile = useAtomCommand(projectEnvironment.writeFile, {
    reportFailure: false,
  });
  const [frames, setFrames] = useState<FileDocumentFrames>(() => ({
    shown: { key: props.documentKey, src: withThemeFragment(props.src, theme) },
    next: null,
  }));
  if ((frames.next ?? frames.shown).key !== props.documentKey) {
    setFrames({
      shown: frames.shown,
      next:
        frames.shown.key === props.documentKey
          ? null
          : { key: props.documentKey, src: withThemeFragment(props.src, theme) },
    });
  }
  const view = useOwnerWindow();
  const { next } = frames;
  const shownFrame = useRef<HTMLIFrameElement>(null);
  const nextFrame = useRef<HTMLIFrameElement>(null);
  const [accessPromptOpen, setAccessPromptOpen] = useState(false);
  const pendingRequestsRef = useRef<PendingFilePreviewRequest[]>([]);
  const watchersRef = useRef<Map<Window, Map<string, WatchedFilePreviewEntry>>>(new Map());
  const writeSeqByTargetRef = useRef<Map<string, number>>(new Map());
  const [watcherCount, setWatcherCount] = useState(0);
  const positionKey = useContext(PreviewPositionKey);
  // The page reports its scroll position (see FILE_PREVIEW_SCROLL_SCRIPT); the next revision
  // scrolls there before it is uncovered, and a remount scrolls there once its page loads.
  const [saved] = useState(() => savedScrolls.get(positionKey) ?? null);
  const scroll = useRef(saved);
  const restoreOnLoad = useRef(saved);
  // Two frames let the browser paint the incoming page before it is uncovered.
  const reveal = (revision: FileDocumentRevision) =>
    view.requestAnimationFrame(() =>
      view.requestAnimationFrame(() => setFrames(showRevision(revision))),
    );

  const activeFrameForSource = (source: MessageEventSource | null): HTMLIFrameElement | null => {
    if (source === null) return null;
    if (source === shownFrame.current?.contentWindow) return shownFrame.current;
    if (source === nextFrame.current?.contentWindow) return nextFrame.current;
    return null;
  };

  const isSourceActive = (source: Window): boolean =>
    source === shownFrame.current?.contentWindow || source === nextFrame.current?.contentWindow;

  const postToWindow = (source: Window, message: unknown) => {
    if (!isSourceActive(source)) return;
    postMessageFrom(view, source, message);
  };

  const syncWatcherCount = () => {
    let total = 0;
    for (const entries of watchersRef.current.values()) {
      total += entries.size;
    }
    setWatcherCount(total);
  };

  const pruneInactiveWindows = useEffectEvent(() => {
    const shownWindow = shownFrame.current?.contentWindow ?? null;
    const nextWindow = nextFrame.current?.contentWindow ?? null;
    const isActive = (win: Window) => win === shownWindow || win === nextWindow;
    for (const win of watchersRef.current.keys()) {
      if (!isActive(win)) {
        watchersRef.current.delete(win);
      }
    }
    pendingRequestsRef.current = pendingRequestsRef.current.filter((entry) =>
      isActive(entry.source),
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts the current theme to active preview frames
  useEffect(() => {
    const message = htmlRenderThemeMessage(theme);
    const shownWindow = shownFrame.current?.contentWindow;
    if (shownWindow) postMessageFrom(view, shownWindow, message);
    const nextWindow = nextFrame.current?.contentWindow;
    if (nextWindow) postMessageFrom(view, nextWindow, message);
  }, [theme, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops watchers and queued requests belonging to a swapped-out frame
  useEffect(() => {
    pruneInactiveWindows();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- frame key changes indicate a swapped iframe whose old window must be pruned
  }, [frames.shown.key, frames.next?.key]);

  const executeFileRequest = useEffectEvent(
    async (source: Window, request: FilePreviewFileRequest) => {
      const bridge = props.fileBridge;
      if (!bridge) {
        postToWindow(
          source,
          filePreviewFileError(request.id, "File access is not available for this preview."),
        );
        return;
      }
      if (!bridge.granted) {
        postToWindow(source, filePreviewFileError(request.id, "Folder access denied by user."));
        return;
      }
      const target = resolveScopedBridgePath(bridge.htmlRelativePath, request.path);
      if (target === null) {
        postToWindow(
          source,
          filePreviewFileError(
            request.id,
            `Path '${request.path}' is outside this page's allowed folder.`,
          ),
        );
        return;
      }

      if (request.kind === "read") {
        const result = await readProjectFile({
          environmentId: bridge.environmentId,
          input: {
            cwd: bridge.cwd,
            relativePath: target.relativePath,
            allowMissing: true,
            scopeDir: target.scopeDir,
          },
        });
        if (result._tag !== "Success") {
          const message =
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "Unable to read file.";
          postToWindow(source, filePreviewFileError(request.id, message));
          return;
        }
        if (result.value.truncated) {
          postToWindow(
            source,
            filePreviewFileError(request.id, "File exceeds the 1 MB size limit."),
          );
          return;
        }
        const exists = result.value.exists !== false;
        postToWindow(
          source,
          filePreviewFileResult(request.id, {
            exists,
            contents: exists ? result.value.contents : "",
          }),
        );
        return;
      }

      if (request.kind === "write") {
        if (!bridge.canWriteFiles) {
          postToWindow(
            source,
            filePreviewFileError(request.id, "This connection does not have file write access."),
          );
          return;
        }
        const targetKey = `${target.scopeDir}\0${target.relativePath}`;
        writeSeqByTargetRef.current.set(
          targetKey,
          (writeSeqByTargetRef.current.get(targetKey) ?? 0) + 1,
        );
        const result = await writeProjectFile({
          environmentId: bridge.environmentId,
          input: {
            cwd: bridge.cwd,
            relativePath: target.relativePath,
            contents: request.contents,
            scopeDir: target.scopeDir,
          },
        });
        writeSeqByTargetRef.current.set(
          targetKey,
          (writeSeqByTargetRef.current.get(targetKey) ?? 0) + 1,
        );
        if (result._tag !== "Success") {
          const message =
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "Unable to write file.";
          postToWindow(source, filePreviewFileError(request.id, message));
          return;
        }
        // Keep this frame's own watcher in sync so its own write does not echo back via onChange.
        const windowWatchers = watchersRef.current.get(source);
        if (windowWatchers) {
          for (const watched of windowWatchers.values()) {
            if (watched.relativePath === target.relativePath) {
              watched.lastSnapshot = request.contents;
            }
          }
        }
        postToWindow(source, filePreviewFileResult(request.id, {}));
        return;
      }

      const initial = await readProjectFile({
        environmentId: bridge.environmentId,
        input: {
          cwd: bridge.cwd,
          relativePath: target.relativePath,
          allowMissing: true,
          scopeDir: target.scopeDir,
        },
      });
      if (initial._tag !== "Success") {
        const message =
          thrownErrorMessage(squashAtomCommandFailure(initial), m) ?? "Unable to watch file.";
        postToWindow(source, filePreviewFileError(request.id, message));
        return;
      }
      if (initial.value.truncated) {
        postToWindow(source, filePreviewFileError(request.id, "File exceeds the 1 MB size limit."));
        return;
      }
      if (!isSourceActive(source) || !props.fileBridge?.granted) {
        postToWindow(source, filePreviewFileError(request.id, "Watcher cancelled."));
        return;
      }
      let windowWatchers = watchersRef.current.get(source);
      if (!windowWatchers) {
        windowWatchers = new Map();
        watchersRef.current.set(source, windowWatchers);
      }
      windowWatchers.set(request.path, {
        scopeDir: target.scopeDir,
        relativePath: target.relativePath,
        lastSnapshot: initial.value.exists === false ? null : initial.value.contents,
      });
      syncWatcherCount();
      postToWindow(source, filePreviewFileResult(request.id, {}));
    },
  );

  const fileBridgeGranted = props.fileBridge?.granted === true;

  const flushQueuedFileRequests = useEffectEvent(() => {
    const queued = pendingRequestsRef.current.splice(0);
    for (const entry of queued) {
      if (isSourceActive(entry.source)) {
        void executeFileRequest(entry.source, entry.request);
      }
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flushes queued requests once the user grants folder access
  useEffect(() => {
    if (!fileBridgeGranted) return;
    flushQueuedFileRequests();
  }, [fileBridgeGranted]);

  const pollWatchedFiles = useEffectEvent(async () => {
    const bridge = props.fileBridge;
    if (!bridge?.granted || document.hidden) return;
    pruneInactiveWindows();
    const targets = new Map<string, { readonly scopeDir: string; readonly relativePath: string }>();
    for (const entries of watchersRef.current.values()) {
      for (const entry of entries.values()) {
        targets.set(`${entry.scopeDir}\0${entry.relativePath}`, {
          scopeDir: entry.scopeDir,
          relativePath: entry.relativePath,
        });
      }
    }
    if (targets.size === 0) return;

    const startSeqByTarget = new Map<string, number>();
    for (const key of targets.keys()) {
      startSeqByTarget.set(key, writeSeqByTargetRef.current.get(key) ?? 0);
    }

    const snapshots = new Map<string, string | null>();
    await Promise.all(
      [...targets.entries()].map(async ([key, target]) => {
        const result = await readProjectFile({
          environmentId: bridge.environmentId,
          input: {
            cwd: bridge.cwd,
            relativePath: target.relativePath,
            allowMissing: true,
            scopeDir: target.scopeDir,
          },
        });
        if (result._tag !== "Success" || result.value.truncated) return;
        // Drop a read that raced with a page write so stale contents never overwrite the newer edit.
        if ((writeSeqByTargetRef.current.get(key) ?? 0) !== startSeqByTarget.get(key)) return;
        snapshots.set(key, result.value.exists === false ? null : result.value.contents);
      }),
    );

    if (!props.fileBridge?.granted) return;
    for (const [win, entries] of watchersRef.current.entries()) {
      if (!isSourceActive(win)) continue;
      for (const [requestedPath, entry] of entries.entries()) {
        const key = `${entry.scopeDir}\0${entry.relativePath}`;
        if (!snapshots.has(key)) continue;
        if ((writeSeqByTargetRef.current.get(key) ?? 0) !== startSeqByTarget.get(key)) continue;
        const nextSnapshot = snapshots.get(key) ?? null;
        if (nextSnapshot === entry.lastSnapshot) continue;
        entry.lastSnapshot = nextSnapshot;
        postToWindow(
          win,
          filePreviewFileChangedMessage(requestedPath, nextSnapshot !== null, nextSnapshot ?? ""),
        );
      }
    }
  });

  const watchPollMs = props.fileBridge?.watchPollMs ?? FILE_PREVIEW_WATCH_POLL_MS;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls watched files while the page is visible so external writes reach onChange
  useEffect(() => {
    if (!fileBridgeGranted || watcherCount === 0) return;
    let inFlight = false;
    const tick = () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      void pollWatchedFiles().finally(() => {
        inFlight = false;
      });
    };
    const interval = setInterval(tick, watchPollMs);
    const onVisibilityChange = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [fileBridgeGranted, watcherCount, watchPollMs]);
  const onFrameMessage = useEffectEvent((event: MessageEvent) => {
    const position = readFilePreviewScroll(event.data);
    if (position !== undefined) {
      if (event.source === shownFrame.current?.contentWindow) {
        scroll.current = position;
        if (positionKey) savedScrolls.set(positionKey, position);
      }
      return;
    }
    if (
      next !== null &&
      event.source === nextFrame.current?.contentWindow &&
      isFilePreviewScrollRestored(event.data)
    ) {
      reveal(next);
      return;
    }
    const frame = activeFrameForSource(event.source);
    if (frame === null) return;
    const sourceWindow = frame.contentWindow;
    if (sourceWindow === null) return;

    const linkRequest = readHtmlRenderLinkRequest(event.data);
    if (linkRequest !== undefined) {
      if (document.activeElement !== frame || navigator.userActivation?.isActive === false) return;
      openLink(linkRequest.url, linkRequest);
      sourceWindow.postMessage(htmlRenderResult(linkRequest.id), "*");
      return;
    }

    const unwatch = readFilePreviewUnwatch(event.data);
    if (unwatch !== undefined) {
      const windowWatchers = watchersRef.current.get(sourceWindow);
      if (windowWatchers?.delete(unwatch.path)) {
        if (windowWatchers.size === 0) watchersRef.current.delete(sourceWindow);
        syncWatcherCount();
      }
      return;
    }

    const fileRequest = readFilePreviewFileRequest(event.data);
    if (fileRequest === undefined) return;
    if (!props.fileBridge) {
      postToWindow(
        sourceWindow,
        filePreviewFileError(fileRequest.id, "File access is not available for this preview."),
      );
      return;
    }
    if (!props.fileBridge.granted) {
      if (pendingRequestsRef.current.length >= FILE_PREVIEW_MAX_PENDING_REQUESTS) {
        postToWindow(
          sourceWindow,
          filePreviewFileError(fileRequest.id, "Too many pending file access requests."),
        );
        return;
      }
      pendingRequestsRef.current.push({ source: sourceWindow, request: fileRequest });
      setAccessPromptOpen(true);
      return;
    }
    void executeFileRequest(sourceWindow, fileRequest);
  });

  // Attach at commit because a fast page may call window.blackbird.files before passive effects run.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the frames' scroll, link, and file bridge messages
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => onFrameMessage(event);
    view.addEventListener("message", onMessage);
    return () => view.removeEventListener("message", onMessage);
  }, [view]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- swaps in a revision whose load event never arrives
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setFrames(showRevision(next)), FILE_DOCUMENT_SWAP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [next]);

  const denyAccess = () => {
    setAccessPromptOpen(false);
    const queued = pendingRequestsRef.current.splice(0);
    for (const entry of queued) {
      postToWindow(
        entry.source,
        filePreviewFileError(entry.request.id, "Folder access denied by user."),
      );
    }
  };

  const allowAccess = () => {
    setAccessPromptOpen(false);
    props.fileBridge?.onGrant();
  };

  const scopeFolderLabel =
    props.fileBridge === undefined
      ? ""
      : (() => {
          const dir = htmlFileScopeDir(props.fileBridge.htmlRelativePath);
          return dir === "." ? m(msg("this workspace folder")) : `${dir}/`;
        })();

  // The shown frame stays last so it paints on top and is never moved, which would reload it.
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {accessPromptOpen && props.fileBridge && !props.fileBridge.granted ? (
        <div
          role="region"
          aria-label={m(msg("Folder access request"))}
          className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-3 py-2 text-xs text-foreground"
        >
          <span className="min-w-0 truncate">
            {m(
              msg`Allow ${{ file: htmlFileName(props.fileBridge.htmlRelativePath) }} to read and write files in ${{ folder: scopeFolderLabel }}?`,
            )}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="xs" variant="ghost" onClick={denyAccess}>
              {m(msg("Deny"))}
            </Button>
            <Button size="xs" variant="default" onClick={allowAccess}>
              {m(msg("Allow"))}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        {[next, frames.shown].map((revision) =>
          revision === null ? null : (
            <iframe
              key={revision.key}
              ref={revision === next ? nextFrame : shownFrame}
              src={revision.src}
              title={props.title}
              className="absolute inset-0 size-full border-0"
              style={{ backgroundColor: "Canvas" }}
              sandbox="allow-scripts allow-forms allow-popups allow-downloads"
              inert={revision === next}
              aria-hidden={revision === next ? true : undefined}
              onLoad={(event) => {
                const page = event.currentTarget.contentWindow;
                if (page !== null) {
                  postMessageFrom(view, page, htmlRenderThemeMessage(theme));
                }
                const restore = revision === next ? scroll.current : restoreOnLoad.current;
                restoreOnLoad.current = null;
                if (restore === null) {
                  if (revision === next) reveal(revision);
                  return;
                }
                if (page !== null) {
                  postMessageFrom(view, page, filePreviewRestoreScrollMessage(restore));
                }
              }}
            />
          ),
        )}
      </div>
    </div>
  );
}

/** Keep the initial URL while mounted; re-signing must not reload the page. */
export function HtmlRenderDocument(props: {
  readonly src: string;
  readonly title: string;
  readonly frameRef?: React.RefObject<HTMLIFrameElement | null>;
  readonly className?: string;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onContentHeight?: (height: number) => void;
  readonly onUnhandledEscape?: () => void;
  /** Keeps the page's scrollIntoView calls from scrolling the host, for frames inline in the chat. */
  readonly containScroll?: boolean | undefined;
  /** Reports fullscreen changes so virtualized rows can stay mounted. */
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
}) {
  const theme = useHtmlRenderTheme();
  const internalFrameRef = useRef<HTMLIFrameElement>(null);
  const frameRef = props.frameRef ?? internalFrameRef;
  const [src] = useState(
    () =>
      `${props.src.split("#", 1)[0]}${htmlRenderThemeFragment(theme)}${props.containScroll ? HTML_RENDER_CONTAIN_SCROLL_FRAGMENT : ""}`,
  );
  const [loaded, setLoaded] = useState(false);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [followHeight] = useState(htmlRenderHeightFollower);
  const postTheme = () => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts the current theme to the sandboxed iframe's window
  useEffect(postTheme, [theme]);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const environmentKeybindings = useAtomValue(
    serverEnvironment.configValueAtom(props.threadRef?.environmentId ?? null),
  )?.keybindings;
  // Replay only Cmd/Ctrl chords exclusive to allowed commands regardless of when; live resolution could
  // otherwise type in the composer.
  const mac = isMacPlatform(navigator.platform);
  const resolve = (shortcut: KeybindingShortcut): HtmlRenderShortcut => ({
    key: shortcut.key,
    metaKey: shortcut.metaKey || (shortcut.modKey && mac),
    ctrlKey: shortcut.ctrlKey || (shortcut.modKey && !mac),
    shiftKey: shortcut.shiftKey,
    altKey: shortcut.altKey,
  });
  const blocked = [...keybindings, ...(environmentKeybindings ?? [])]
    .filter((binding) => !HTML_RENDER_SHORTCUT_COMMANDS.has(binding.command))
    .map((binding) => resolve(binding.shortcut));
  const shortcutsByKey = new Map<string, HtmlRenderShortcut>();
  for (const { command, shortcut } of keybindings) {
    if (
      HTML_RENDER_SHORTCUT_COMMANDS.has(command) &&
      (shortcut.metaKey || shortcut.ctrlKey || shortcut.modKey)
    ) {
      shortcutsByKey.set(shortcutConflictKey(shortcut), resolve(shortcut));
    }
  }
  const shortcuts = [...shortcutsByKey.values()];
  const postShortcuts = () => {
    const frame = frameRef.current;
    const page = frame?.contentWindow;
    if (!frame || !page) return;
    postMessageFrom(
      frame.ownerDocument.defaultView ?? window,
      page,
      htmlRenderShortcutsMessage(shortcuts, blocked),
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts allowed and blocked shortcuts to the sandboxed iframe's window
  useEffect(postShortcuts, [blocked, shortcuts]);
  // Pages can forge key/code pairs; reject pairs matching other bindings and require named keys to match the
  // shortcut.
  const isShortcut = useEffectEvent(
    (key: NonNullable<ReturnType<typeof readHtmlRenderKeyDown>>) => {
      const matches = (shortcut: HtmlRenderShortcut) =>
        matchesKeybindingShortcut(key, { ...shortcut, modKey: false }, navigator.platform);
      const allowed = shortcuts.filter(matches);
      return (
        allowed.length > 0 &&
        !blocked.some(matches) &&
        (key.key.length === 1 ||
          key.key === "Dead" ||
          allowed.some((shortcut) => shortcut.key === normalizeEventKey(key.key)))
      );
    },
  );
  const open = useHtmlFrameLinkOpener(props.threadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const sendingRef = useRef(false);
  const fillComposer = useEffectEvent((text: string, unsent: boolean) => {
    if (props.threadRef === undefined) return;
    placeComposerPrompt(props.threadRef, text, {
      ...(unsent
        ? {
            placed: {
              title: m(msg("Couldn't send the page's message")),
              description: m(msg("It's in your message box. Send it from there.")),
            },
          }
        : {}),
      replace: {
        title: unsent
          ? m(msg("Couldn't send the page's message"))
          : m(msg("Text from the page is ready")),
        description: m(
          msg("This thread already has a draft. Replace it with the text from the page?"),
        ),
      },
    });
  });
  const sendMessage = useEffectEvent(async (text: string) => {
    const thread = props.threadRef === undefined ? null : readThreadShell(props.threadRef);
    if (thread === null || sendingRef.current) return;
    sendingRef.current = true;
    const result = await startTurn({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "queue",
      },
    });
    sendingRef.current = false;
    if (result._tag === "Failure") fillComposer(text, true);
  });
  const { onFullscreenChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports fullscreen to the parent while the image viewer is open, and clears it on unmount
  useEffect(() => {
    if (expandedImage === null) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expandedImage, onFullscreenChange]);
  // Links, keys and images require frame focus and recent reader activity: a page can take
  // focus by script, so this blocks opens on load, though not a page that waits for the
  // reader's next input.
  const onFrameMessage = useEffectEvent((frame: HTMLIFrameElement, event: MessageEvent) => {
    const height = readHtmlRenderContentHeight(event.data);
    if (height !== undefined) {
      props.onContentHeight?.(followHeight(height, event.timeStamp));
      return;
    }
    if (frame.ownerDocument.activeElement !== frame) return;
    const key = readHtmlRenderKeyDown(event.data);
    // Escape does not grant transient user activation.
    if (key?.key === "Escape") {
      if (expandedImage === null) props.onUnhandledEscape?.();
      return;
    }
    const view = frame.ownerDocument.defaultView ?? window;
    if (view.navigator.userActivation?.isActive === false) return;
    const linkRequest = readHtmlRenderLinkRequest(event.data);
    if (linkRequest !== undefined) {
      open(linkRequest.url, linkRequest);
      frame.contentWindow?.postMessage(htmlRenderResult(linkRequest.id), "*");
      return;
    }
    if (key !== undefined) {
      if (isShortcut(key)) {
        frame.dispatchEvent(
          new view.KeyboardEvent("keydown", { ...key, view, bubbles: true, cancelable: true }),
        );
      }
      return;
    }
    const imageRequest = readHtmlRenderImageRequest(event.data);
    if (imageRequest !== undefined) {
      setExpandedImage({ images: [...imageRequest.images], index: imageRequest.index });
      return;
    }
    const message = readHtmlRenderMessage(event.data);
    if (message === undefined) return;
    if (message.send) void sendMessage(message.text);
    else fillComposer(message.text, false);
  });
  // Attach at commit because a fast page may post its initial height before passive effects run.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches a window message listener for the iframe at commit, before its first height post
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source === frame.contentWindow) onFrameMessage(frame, event);
    };
    // A frame in a thread pop-out posts to the pop-out's window.
    const view = frame.ownerDocument.defaultView ?? window;
    view.addEventListener("message", onMessage);
    return () => view.removeEventListener("message", onMessage);
  }, [frameRef]);
  return (
    <>
      <iframe
        ref={frameRef}
        src={src}
        title={props.title}
        // Never allow-same-origin: the opaque origin keeps the page out of the app's session.
        sandbox="allow-scripts allow-forms"
        // Lets a page's video or image viewer take the screen.
        allow="fullscreen"
        loading={props.onUnhandledEscape === undefined ? "lazy" : "eager"}
        onLoad={(event) => {
          setLoaded(true);
          const frame = event.currentTarget;
          // A navigation can leave the frame element focused while keys still go to the old document.
          if (
            props.onUnhandledEscape !== undefined &&
            frame.ownerDocument.activeElement === frame
          ) {
            frame.contentWindow?.focus();
          }
          // Covers a theme change that landed while the page was loading.
          postTheme();
          postShortcuts();
        }}
        // Match the blank document's scheme to avoid dark-mode white flashes, then follow the app after load.
        className={cn("border-0 scheme-light", props.className)}
        style={loaded ? { colorScheme: theme.appearance } : undefined}
      />
      {expandedImage !== null ? (
        <ExpandedImageDialog preview={expandedImage} onClose={() => setExpandedImage(null)} />
      ) : null}
    </>
  );
}
