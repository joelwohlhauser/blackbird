import { useRightPanelSheetLayout } from "../hooks/useRightPanelSheetLayout";

import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg, useGT, useMessages, plural, part as gtPart } from "gt-react";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { queuedRunEditBlockedReason } from "@t3tools/client-runtime/queued-run-edit";
import { ScrollToEndButton, WorkspaceFileDropOverlay } from "./chat/TimelineOverlays";
import { usePasteToFocusComposer } from "./chat/usePasteToFocusComposer";
import { useFocusComposerOnThreadOpen } from "./chat/useFocusComposerOnThreadOpen";
import {
  announcedRun,
  isDetailBehindShell,
} from "@t3tools/client-runtime/state/thread-activity-announcement";
import {
  deriveAvailableRevertTurnCounts,
  hasThreadStartCheckpoint,
  deriveThreadPendingBackgroundTasks,
  presentThreadShellFromProjection,
} from "./ChatView.logic";
import { usePullRequestDraftThread } from "./chat/usePullRequestDraftThread";
import { usePullRequestLinking } from "../hooks/usePullRequestLinking";
import { environmentFileAttachmentBytes } from "./chat/composerAttachmentFiles";
import { useComposerSelection } from "./chat/useComposerSelection";
import { useComposerFocus } from "./chat/useComposerFocus";
import { useProjectCloneBanner } from "./chat/useProjectCloneBanner";
import { useAttachmentPreviewHandoff } from "./chat/useAttachmentPreviewHandoff";
import {
  applyOptimisticUserMessagesAction,
  createOptimisticBlobPreviews,
  emptyOptimisticUserMessages,
  reconcileOptimisticUserMessages,
} from "./chat/optimisticUserMessages";
import { useTimelineRewind } from "./chat/useTimelineRewind";
import { useThreadLifecycle } from "./chat/useThreadLifecycle";
import { useRightPanelActions } from "./chat/useRightPanelActions";
import { useChatTerminalActions } from "./chat/useChatTerminalActions";
import { useComposerSend } from "./chat/useComposerSend";
import { useComposerResume } from "./chat/useComposerResume";
import { ThreadFind, ThreadFindCanvas } from "./chat/ThreadFindProvider";
import {
  threadFindStoreOf,
  closeThreadFindIn,
  openThreadFind,
  useThreadFindOpen,
} from "./chat/threadFindStore";
import { THREAD_FIND_BAR_RESERVED_HEIGHT } from "./chat/ThreadFindBar";
import { useUsageLimitRecoveryBannerItem } from "./chat/UsageLimitRecoveryBanner";
import {
  isThreadEnvironmentLocked,
  resolveDraftHeroState,
  resolveThreadErrorBanner,
} from "./ChatView.logic";
import { useQueuedRunEdit } from "./chat/useQueuedRunEdit";
import { recallCheckoutIsRepo, rememberCheckoutIsRepo } from "./ChatView.logic";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import { useStableCallback } from "../hooks/useStableCallback";
import { useProjectScriptEditing } from "./chat/useProjectScriptEditing";
import { ThreadSubagentsPanel } from "./chat/ThreadSubagentsPanel";
import {
  filterNonRolledBackSubagentShells,
  hasAnyThreadSubagents,
  partitionProjectionSubagents,
} from "@t3tools/client-runtime/state/thread-subagents";
import {
  deriveProactiveSubagentsKey,
  hasActiveFamilySubagents,
} from "./chat/threadSubagentsPanel.logic";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import { usePendingThreadRequests } from "./chat/usePendingThreadRequests";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts";
import { feedbackBannerItem } from "./chat/ComposerFeedback";
import { freshSessionBannerItem } from "./chat/ComposerFreshSession";
import { heldComposerSendBannerItem } from "./chat/ComposerHeldSendBanner";
import { armFreshSession, disarmFreshSession, useFreshSessionArmed } from "./chat/freshSessionArms";
import {
  cancelHeldComposerSend,
  countPreparingComposerImages,
  invalidatePendingSubmit,
  useComposerSendHeld,
} from "./chat/preparingComposerImages";
import { useUsageLimitsPanel } from "./chat/useUsageLimitsPanel";
import { useWorktreeSetup } from "./chat/useWorktreeSetup";
import { useChatShortcuts } from "./chat/useChatShortcuts";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspaceAtom } from "../state/threadWorkspace";
import { MissingWorkspaceWarning } from "./chat/ThreadWorkspaceDialog";
import { ChatBannerLane } from "./chat/ChatBannerLane";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  missingWorkspacePath,
  WORKSPACE_MISSING_ERROR_CODE,
  type AssistantCitation,
  type ResponseContextRecord,
  type ChatFileAttachment,
  LINEAR_APP_URL,
  type EnvironmentId,
  type IssueTrackerKind,
  type MessageId,
  type ModelSelection,
  type ProjectId,
  type PreviewAnnotationPayload,
  ProviderInstanceId,
  type ServerProvider,
  type OrchestrationV2ProjectedTurnItem,
  type ScopedThreadRef,
  type ThreadContextRecord,
  type ThreadId,
  type ThreadPullRequestLink,
  ProviderInteractionMode,
  resolveIdleCompaction,
  RuntimeMode,
  SWARM_ROOT_TAG,
} from "@t3tools/contracts";
import {
  canResumeThread,
  deriveProviderSubagentStatus,
  deriveProviderExtensionStatuses,
  deriveReportedModelSelection,
  deriveResumableRunId,
  formatModelSelectionEffort,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveLatestThreadRun,
  presentProviderStarting,
  pendingProviderStartup,
  deriveThreadStructureRuntime,
  limitRecoveryOwnsSnooze,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  resolveWorkflowOpening,
  workflowOpeningParentThreadId,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  getUserQueuedThreadRuns,
  threadCanSteer,
  threadSupportsProviderHandoff,
} from "@t3tools/client-runtime/state/thread-workflows";
import { resolvePendingHandoff } from "@t3tools/client-runtime/handoff";
import { HandoffRow } from "./chat/V2LifecycleRow";
import {
  codexFeedbackMessage,
  deriveWorkspaceMutationId,
  isCompleteTurnItemRow,
  shouldShowLoadEarlierControl,
  type CodexFeedbackSubmission,
} from "@t3tools/client-runtime/state/threads";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { orchestrationV2WorktreePending } from "@t3tools/shared/orchestrationV2ThreadError";
import { getTerminalLabel, resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useAtomValue } from "@effect/atom-react";
import {
  lazy,
  memo,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { WorkspaceMutationIdContext } from "./chat/ChatMarkdownMedia";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  assistantCitationFromLocation,
  selectAssistantCitationHref,
  selectAssistantCitationKey,
  useSideChatCitationReveal,
} from "../lib/assistantCitationNavigation";
import { useShallow } from "zustand/react/shallow";
import { shallow } from "zustand/vanilla/shallow";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { isElectron } from "../env";
import { useActiveThreadRef } from "../hooks/useActiveThreadRef";
import { composerRequiresModifier, formatAssistantCitationForComposer } from "../composer-logic";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveCanInterruptRunningThread,
  findLatestTaskList,
  isLatestRunSettled,
  type TimelineEntry,
} from "../session-logic";
import { type LegendListRef } from "@legendapp/list/react";
import { useWorkspaceRevision } from "../hooks/useWorkspaceRevision";
import { DEFAULT_INTERACTION_MODE, type ChatMessage } from "../types";
import { buildThreadRouteParams } from "../threadRoutes";
import { useTheme } from "../hooks/useTheme";
import { copyActiveReference } from "../lib/copyThreadReference";
import { subscribeSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { FileMetadataThreadProvider } from "../hooks/FileMetadataThreadProvider";
import {
  isNonClosableSurface,
  selectActiveMainSurface,
  selectActiveRightPanelSurface,
  selectSelectedRightPanelSurface,
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  type RightPanelSurface,
  type WorkspaceTabContainer,
  updatePullRequestTabStatus,
  useRightPanelStore,
} from "../rightPanelStore";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  CLOSE_WORKSPACE_TAB_EVENT,
  MAIN_CHAT_TAB_ID,
  NEW_WORKSPACE_TAB_EVENT,
  PANEL_EDGE_DROP_ID,
  isCloseWorkspaceTabShortcut,
  isNewWorkspaceTabShortcut,
  resolveWorkspaceTabDrop,
  workspaceTabCollisionDetection,
  workspaceTabDragState,
} from "../workspaceTabs";
import { threadTabTitle, WorkspaceTabDragPreview, WorkspaceTabStrip } from "./WorkspaceTabStrip";
import {
  adjacentWorkspaceTabIndex,
  buildWorkspaceTabSwitcherItems,
  WorkspaceTabSwitcherOverlay,
  type WorkspaceTabSwitcherItem,
  type WorkspaceTabSwitcherState,
} from "./WorkspaceTabSwitcher";
import {
  isPreviewSupportedInRuntime,
  setActivePreviewTab,
  useThreadPreviewState,
} from "../previewStateStore";
import { previewRuntimeTabId } from "../browser/previewRuntimeTabId";
import { useGitHubPullRequestSurface } from "./preview/useGitHubPullRequestSurface";
import { useOpenLinearUrl } from "./preview/addLinearSurface";
import { closePreviewSession } from "./preview/closePreviewSession";
import { markBrowserThreadViewed } from "../browser/browserTabRetention";
import { openPreviewSession } from "./preview/openPreviewSession";
import { ThreadPreviewMiniPlayerHost } from "./preview/ThreadPreviewMiniPlayerHost";
import { useThreadPreviewCanvasSource } from "./preview/threadPreviewMiniPlayerState";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  selectCanvasMeasurements,
} from "./chat/canvasStore";
import { usePreviewSession } from "./preview/usePreviewSession";
import { getConfiguredPreviewUrls } from "./preview/previewEmptyStateLogic";
import { githubPullRequestFromStatus } from "../githubPullRequestIntegration";
import {
  previewMiniPlayerSourceKey,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../previewMiniPlayerStore";
import {
  NewTabButton,
  NewTabPage,
  RightPanelTabs,
  type PullRequestTabStatus,
} from "./RightPanelTabs";
import { RightPanelSheet } from "./RightPanelSheet";
import { AnimatedRightSurface } from "./AnimatedRightSurface";
import {
  pullRequestPanelContext,
  threadPullRequestPanelTarget,
} from "./pullRequest/pullRequestDetail.logic";
import { IssueDetailPanel } from "./issue/IssueDetailPanel";
import { PullRequestDetailPanel } from "./pullRequest/PullRequestDetailPanel";
import { PullRequestDetailGhost } from "./pullRequest/PullRequestGhosts";
import { PullRequestsUnavailableState } from "./pullRequest/PullRequestsUnavailableState";
import { LinkPullRequestDialogHost } from "./pullRequest/LinkPullRequestDialog";
import { ThreadPullRequestsPanel } from "./pullRequest/ThreadPullRequestsPanel";
import { GuestPendingMessages } from "./chat/GuestShareControls";
import {
  ThreadHandoffFollower,
  threadHandoffSendBlockReason,
  useThreadHandoffBannerItem,
} from "./chat/ThreadHandoffBanner";
import { BranchToolbar, type BranchToolbarHandle } from "./BranchToolbar";
import { projectFileCheckpointRevision } from "./files/fileContentRevision";
import { makeWorkspaceFileDropHandlers } from "./chat/workspaceFileDrop";
import { PersistentThreadTerminalPanel } from "./PersistentThreadTerminals";
import { PanelRightIcon } from "lucide-react";
import { isEditableFocused } from "../lib/editableFocus";
import { backgroundVoiceInput, hasPresentedActiveVoiceInput } from "../speech/voiceInputSession";
import { DEFAULT_RESOLVED_KEYBINDINGS, isMacPlatform } from "@t3tools/shared/keybindings";
import { effectiveShortcutsForCommand, shortcutLabelForCommand } from "../keybindings";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { PopoverCreateHandle } from "./ui/popover";
import { projectScriptIdFromCommand } from "~/projectScripts";
import { newMessageId } from "~/lib/utils";
import {
  isInSideChatPane,
  resolveThreadOpenRoute,
  type SideChatParentPanel,
} from "~/lib/sideChatPane";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { useThreadPopoutStore } from "~/threadPopoutStore";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  shouldShowInstanceBadge,
} from "../providerInstances";
import {
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../hooks/useSettings";
import { useDeadlinePassed, useNowAfterDeadlines } from "../hooks/useDeadline";
import { linearIssueLinks } from "./linear/ThreadLinearIssues";
import { isQuickChatsProject } from "../quickChats";
import { usePanelAnimationSettings } from "../panelAnimations";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useWorktreeRepositoryChoices } from "../hooks/useWorktreeRepositoryChoices";
import { useRememberedWorktreeRepositories } from "../worktreeRepositoryChoiceStore";
import { isBrowserTabFocused, isPreviewFocused } from "../lib/previewFocus";
import { useActiveCopyReferenceReader } from "../hooks/useActiveCopyReferenceTarget";
import { draftModelSelectionApplies, threadHasStarted } from "../lib/chatThreadActions";
import { focusPanelTerminalAfterClose, getTerminalFocusOwner } from "../lib/terminalFocus";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  isSameFileDropTarget,
  useSidebarPendingFileDropStore,
} from "../sidebarPendingFileDropStore";
import {
  composerDraftHasNonPromptContent,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  composerTargetKey,
  useComposerDraftStore,
  DraftId,
} from "../composerDraftStore";
import { type TerminalContextDraft } from "../lib/terminalContext";
import { collectInlineContextIds } from "../lib/composerContextReferences";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { filesystemEnvironment } from "../state/filesystem";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { useEnvironmentScope } from "~/state/session";
import {
  primaryServerKeybindingsAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../state/server";
import { holdBrowserTraceUploads } from "../state/browserTraceUpload";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { swarmEnvironment } from "../state/swarm";
import {
  resolveProviderMentionSkillsForCwd,
  resolveProvidersForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../state/vcs";
import {
  type EnvironmentPresentation,
  useEnvironment,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironment,
} from "../state/environments";
import {
  resolveThreadDetailRef,
  useEnvironmentSupportsServerBrowser,
  useProject,
  useQuietThreadProjection,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useQuietThreadVisibleTurnItems,
  useThreadError,
  useThreadStatus,
  useThreadHistory,
  readThreadShell,
  useDescendantSubagentShells,
  useQuietThreadShell,
  useQuietThreadShellSelector,
  useReopenedRemoteTasks,
  useThreadCheckpointSummaries,
} from "../state/entities";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import {
  buildComposerPromptHistoryEntries,
  type ComposerPromptHistory,
} from "./chat/composerPromptHistory";
import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "./chat/ExpandedImageDialog";
import { pendingDraftWork } from "./chat/pendingDraftWork";
import {
  BranchRestoreConfirmHost,
  DeviceSetupDialogHost,
  openBranchRestoreConfirm,
  PullRequestThreadDialogHost,
  RevertConfirmHost,
} from "./chat/ChatOverlayHosts";
import type { AssistantCitationRequest } from "./chat/AssistantCitationSource";
import { useCitedHistory } from "./chat/citationProcedure";
import type {
  MessagesTimelineHistoryControls,
  TimelineTurnNavigation,
} from "./chat/MessagesTimeline";
import { ThreadTimeline } from "./chat/ThreadTimeline";
import { LinkedThreadPane } from "./chat/LinkedThreadPane";
import SideThreadPane from "./chat/SideThreadPane";
import { SwarmTabView } from "./swarm/SwarmTabView";
import { SwarmThreadNowLine } from "./swarm/SwarmThreadNowLine";
import { NativeChildWorkDialog } from "./chat/NativeChildWorkDialog";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import { resolveScrollToEndClearance } from "./composerFooterLayout";
import { ChatHeader } from "./chat/ChatHeader";
import { useSideChat } from "./chat/useSideChat";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { useOpenSurfaceInMainView } from "../hooks/useOpenSurfaceInMainView";
import { useRemoteOpenState } from "~/remoteOpen";
import { shouldShowOpenInPicker } from "./chat/OpenInPicker.logic";
import { useOpenFavoriteEditorShortcut } from "./chat/OpenInPickerShortcut";
import {
  PanelLayoutControls,
  type PanelLayoutControlsProps,
  WorkspaceTitlebarControls,
} from "./chat/PanelLayoutControls";
import type { ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { ThreadDetailsPanel } from "./chat/ThreadDetailsPanel";
import { NoActiveThreadState } from "./NoActiveThreadState";
import {
  offersWorkspaceModes,
  resolveEffectiveEnvMode,
  resolveLocalCheckoutBranchMismatch,
  shouldShowComposerContextStrip,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  getProviderStatusDismissalKey,
  shouldShowProviderStatusBanner,
  useProviderStatusBannerDismissed,
} from "./chat/ProviderStatusBanner";
import {
  getThreadErrorBannerKey,
  isThreadErrorBannerDismissedForSession,
  shouldShowThreadErrorBanner,
} from "./chat/ThreadErrorBanner";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./chat/QueuedRunsControl";
import { threadPullRequestRefreshSource } from "./ThreadStatusIndicators";
import { useThreadLinkedPullRequest } from "./pullRequest/useThreadLinkedPullRequest";
import { useProactivePanels } from "../hooks/useProactivePanels";
import { useIncrementalTimelineEntries } from "../hooks/useIncrementalTimelineEntries";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { modelFallbackBannerItem } from "./chat/ComposerUsageLimits";
import { ComposerSurface } from "./chat/ComposerSurface";
import { resolveThreadSyncPhase } from "../threadSync";
import { hasAvailableCompactionProvider } from "./chat/compaction.logic";
import {
  deriveLatestContextWindowSnapshot,
  hasDismissedResumeCompaction,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
  resumeCompactionAvailableAtMs,
} from "@t3tools/client-runtime/state/context-window";
import {
  MOBILE_COMPOSER_VIEW_TRANSITION_NAME,
  MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME,
} from "./chat/draftHeroTransition";
import {
  buildLocalDraftThread,
  deriveCommittedServerUserMessageIds,
  deriveTimelineWorking,
  dismissBranchMismatchForSession,
  deriveLockedProvider,
  resolveFileAttachmentUrl,
  resolveChatTerminalLocation,
  resolveComposerProviderSelection,
  resolveThreadMetadataUpdateForNextTurn,
  resolveSendEnvMode,
  startNewThreadForProject,
  codexArtifactTemplatePromptToAppend,
  shouldRefocusComposerOnWindowFocus,
  hasCompactableConversation,
} from "./ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useComposerHandleContext } from "../composerHandleContext";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import {
  readEnvironmentScope,
  readPreparedConnection,
  usePreparedConnection,
} from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { previewEnvironment } from "../state/preview";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { confirmTerminalClose } from "../lib/terminalCloseConfirm";
import { useThreadActions } from "../hooks/useThreadActions";
import { observeResize } from "~/lib/observeResize";
import { ThreadVisitWatermark } from "./chat/ThreadVisitWatermark";
import { ChatTerminalDrawers } from "./chat/ChatTerminalDrawers";
import { RightPanelTerminalReconciler } from "./PersistentThreadTerminals";
import { useDraftEnvironmentRouting } from "./chat/useDraftEnvironmentRouting";
import { branchMismatchBannerItem, extensionStatusBannerItem } from "./chat/ThreadActivityBanners";
import { ThreadNow, ThreadSyncStatus } from "./chat/ThreadNow";
import { threadRuntimeIsActive, type ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { resolveUnstartedThreadModelSelection } from "@t3tools/client-runtime/state/unstarted-thread-model";
import { useDelayedStatus } from "../hooks/useDelayedStatus";
import { useTimelineFollow } from "./chat/useTimelineFollow";
import {
  type EnvironmentUnavailableState,
  useSystemComposerBanners,
} from "./chat/useSystemComposerBanners";
import { useDraftHeroLayoutTransition } from "./chat/useDraftHeroLayoutTransition";
import { useLocalDispatchState } from "./chat/useLocalDispatchState";
import { draftFanoutSelectionsAtom, draftSendState } from "./chat/chatViewSend";
import {
  chatActionErrorMessage,
  isCompactCommandMessage,
  type LocalThreadErrorEntry,
  makeThreadErrorSetter,
} from "./ChatView.logic";

const EMPTY_PROVIDERS: ServerProvider[] = [];
const EMPTY_PULL_REQUESTS: ReadonlyArray<ThreadPullRequestLink> = [];
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const EMPTY_PROVIDER_MODELS: ServerProvider["models"] = [];
const EMPTY_USAGE_LIMIT_SOURCES: UsageLimitSourceSnapshots = [];
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";

const EMPTY_FEEDBACK_SUBMISSIONS: ReadonlyArray<CodexFeedbackSubmission> = [];
const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];
const EMPTY_TURN_ITEMS: ThreadStructure["turnItems"] = [];
const EMPTY_RUNS: ThreadStructure["runs"] = [];
const EMPTY_AUTO_UPDATE_ENVIRONMENTS: ReadonlyArray<EnvironmentPresentation> = [];
const EMPTY_COMPOSER_BANNER_ITEMS: ReadonlyArray<ComposerBannerStackItem> = [];
const EMPTY_THREAD_CONTEXTS: ReadonlyArray<ThreadContextRecord> = [];
const EMPTY_DEADLINES: ReadonlyArray<number> = [];

const PreviewPanel = lazy(() =>
  import("./preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);
const DiffPanel = lazy(() => import("./DiffPanel"));
const DevicePanel = lazy(() =>
  import("./device/DevicePanel").then((module) => ({ default: module.DevicePanel })),
);
const FilePreviewPanel = lazy(() => import("./files/FilePreviewPanel"));
const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      /** A side chat in its parent's right panel; the parent keeps the keyboard and workspace UI. */
      embedded?: SideChatParentPanel;
      routeKind: "server";
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      embedded?: never;
      routeKind: "draft";
      draftId: DraftId;
    };

const DismissedFallbackWindowSchema = Schema.NullOr(Schema.String);

const ignoreComposerFocus = () => {};

function createPromptHistoryReader(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly renderedRows: ReturnType<typeof useQuietThreadVisibleTurnItems>;
}) {
  const { threadRef, entries, renderedRows } = input;
  return (): ComposerPromptHistory => {
    const history =
      threadRef && appAtomRegistry.get(environmentThreadDetails.historyAtom(threadRef));
    const rows =
      threadRef &&
      appAtomRegistry.get(environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef));
    // A completed page can reach the store before React commits its timeline entries.
    const currentEntries =
      rows === null || rows === renderedRows
        ? entries
        : deriveTimelineEntriesFromVisibleTurnItems({
            visibleTurnItems: rows.filter(isCompleteTurnItemRow),
            optimisticMessages: [],
            anchoredMessages: entries.flatMap((entry) =>
              entry.kind === "message" && entry.projectedItem === undefined ? [entry.message] : [],
            ),
          });
    // Recall stops at the newest gap until it has loaded the prompts inside it.
    const gap = history?.gaps?.at(-1);
    const cursor = gap?.cursor ?? (history?.hasMoreHistory ? history.historyCursor : null);
    return {
      entries: buildComposerPromptHistoryEntries(
        currentEntries.flatMap((entry) =>
          entry.kind === "message" &&
          (gap === undefined ||
            entry.projectedItem === undefined ||
            entry.projectedItem.item.ordinal >= gap.ordinal)
            ? [entry.message]
            : [],
        ),
      ),
      earlier:
        threadRef && cursor !== null
          ? {
              cursor,
              load: async () => {
                await runAtomCommand(
                  appAtomRegistry,
                  threadEnvironment.loadEarlierHistory,
                  {
                    environmentId: threadRef.environmentId,
                    input: {
                      threadId: threadRef.threadId,
                      ...(gap === undefined ? {} : { gapSeamItemId: gap.seamItemId }),
                    },
                  },
                  { reportFailure: false },
                );
              },
            }
          : null,
    };
  };
}

const selectShellTitle = (shell: EnvironmentThreadShell | null) => shell?.title ?? null;
const selectShellWorktreePath = (shell: EnvironmentThreadShell | null) =>
  shell?.worktreePath ?? null;

export default function ChatView(props: ChatViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
    forceExpandedMobileComposer = false,
    embedded: parentPanel,
  } = props;
  const embedded = parentPanel !== undefined;
  const view = useOwnerWindow();
  // A thread pop-out draws the whole workspace in its own window. It is pinned to its thread:
  // only the main window's chat follows the app's route and takes app-wide actions.
  const poppedOut = !embedded && view !== window;
  const panelHostWorktreePath = useQuietThreadShellSelector(
    parentPanel?.hostRef ?? null,
    selectShellWorktreePath,
  );
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const draftId = routeKind === "draft" ? props.draftId : null;
  const handleNewThread = useNewThreadHandler();
  const routeThreadRef = scopeThreadRef(environmentId, threadId);
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed route thread key to a ref that async handlers check before applying results
  useLayoutEffect(() => {
    currentRouteThreadKeyRef.current = routeThreadKey;
    return () => {
      currentRouteThreadKeyRef.current = null;
    };
  }, [routeThreadKey]);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const setThreadRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const setThreadInteractionMode = useOrchestrationCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const closePreview = useAtomCommand(previewEnvironment.close, "preview close");
  const openLinearUrlInPanel = useOpenLinearUrl();
  const deleteUnusedSideChat = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const { settleThread } = useThreadActions();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const baseComposerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const serverThreadShell = useQuietThreadShell(routeThreadRef);
  const routeThreadDetailRef = resolveThreadDetailRef(routeThreadRef, {
    shellExists: serverThreadShell !== null,
    waitForShell: draftThread !== null,
  });
  const serverThreadProjection = useQuietThreadProjection(routeThreadDetailRef);
  const serverProjection = serverThreadProjection?.projection ?? null;
  // Only the shell-less fallback needs these; with a shell, the shell carries them.
  const fallbackDetailRef = serverThreadShell === null ? routeThreadDetailRef : null;
  const fallbackUpdatedAt = useThreadUpdatedAt(fallbackDetailRef);
  const fallbackLastVisitedAt = useThreadLastVisitedAt(fallbackDetailRef);
  const serverThread =
    serverThreadShell !== null || serverProjection === null || fallbackUpdatedAt === null
      ? serverThreadShell
      : presentThreadShellFromProjection(environmentId, threadId, serverProjection, {
          updatedAt: fallbackUpdatedAt,
          lastVisitedAt: fallbackLastVisitedAt,
        });
  const promptRef = useRef("");
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  const queuedRunEdit = useQueuedRunEdit({
    environmentId,
    routeThreadRef,
    currentRouteThreadKeyRef,
    threadDraftTarget: baseComposerDraftTarget,
    activeThreadId: serverThread !== null || draftThread !== null ? threadId : null,
    serverProjection,
    promptRef,
    composerRef,
  });
  const composerDraftTarget = queuedRunEdit.draftTarget;
  const reportedModelSelection = serverProjection
    ? deriveReportedModelSelection(serverProjection)
    : null;
  const threadStatus = useThreadStatus(routeThreadDetailRef);
  const threadSyncError = useThreadError(routeThreadDetailRef);
  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: serverProjection !== null,
    shellExists: serverThread !== null,
    status: threadStatus,
    hasError: threadSyncError !== null,
  });
  const syncingPrimaryThread =
    environmentId === primaryEnvironment?.environmentId &&
    threadSyncError === null &&
    (threadSyncPhase === "loading" || threadSyncPhase === "syncing");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep telemetry off the link while this view catches up.
  useEffect(
    () => (syncingPrimaryThread ? holdBrowserTraceUploads() : undefined),
    [syncingPrimaryThread],
  );
  const threadDetailLoading = threadSyncPhase === "loading";
  // Held back briefly, so a quick sync does not flash a status line at the end of the timeline.
  const delayedThreadSyncPhase = useDelayedStatus(routeThreadKey, threadSyncPhase);
  const activeProviderThread = serverProjection?.providerThreads.find(
    (thread) => thread.id === serverProjection.thread.activeProviderThreadId,
  );
  const activeThreadLiveTokenUsage = latestProviderTurnTokenUsage(
    serverProjection ? keptProviderTurns(serverProjection) : [],
    serverProjection,
    activeProviderThread,
  );
  const serverVisibleTurnItems = useQuietThreadVisibleTurnItems(routeThreadDetailRef);
  const serverThreadHistory = useThreadHistory(routeThreadDetailRef);
  const loadOldestTimelineHistory = (signal: AbortSignal) => {
    if (routeThreadDetailRef === null) return;
    return loadEarlierThreadHistory(
      {
        environmentId: routeThreadDetailRef.environmentId,
        input: { threadId: routeThreadDetailRef.threadId, throughStart: true },
      },
      { signal },
    );
  };
  const hasDeferredTurnWork = serverVisibleTurnItems.some(
    (row) => row.item.deferredWork?.deferredTurn === true,
  );
  const threadHistoryControls = (() => {
    const historyGaps = serverThreadHistory.gaps ?? [];
    if (
      routeThreadDetailRef === null ||
      (!shouldShowLoadEarlierControl(serverThreadHistory) &&
        historyGaps.length === 0 &&
        !hasDeferredTurnWork)
    ) {
      return undefined;
    }
    return {
      hasMoreHistory: serverThreadHistory.hasMoreHistory,
      loading: serverThreadHistory.loading,
      error: serverThreadHistory.error,
      gaps: historyGaps,
      onLoadEarlier: (throughEntryId, runId) => {
        void loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: {
            threadId: routeThreadDetailRef.threadId,
            // This timeline draws gaps, so a target far back loads as the page around it.
            ...(throughEntryId === undefined ? {} : { throughEntryId, detach: true }),
            ...(runId === undefined ? {} : { runId }),
          },
        });
      },
      onLoadGap: (gapSeamItemId) =>
        loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: { threadId: routeThreadDetailRef.threadId, gapSeamItemId },
        }),
    };
  })() as MessagesTimelineHistoryControls | undefined;
  const committedServerMessageIds = deriveCommittedServerUserMessageIds(serverVisibleTurnItems);
  // Queued messages have no turn item until starting, so cancellation must retire their optimistic rows
  // separately.
  const serverAcknowledgedUserMessageIds = (() => {
    const ids = new Set(committedServerMessageIds);
    for (const message of serverProjection?.messages ?? []) {
      if (message.role === "user") ids.add(message.id);
    }
    return ids;
  })();
  const settings = useEnvironmentSettings(environmentId);
  const clientSettingsHydrated = useClientSettingsHydrated();
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  // Selects a quote link's location only: any other navigation would render the outgoing
  // thread once more before the route's params change.
  const routeCitationHref = useLocation({ select: selectAssistantCitationHref });
  const routeCitationKey = useLocation({ select: selectAssistantCitationKey });
  // A pop-out's quote is its own: the URL belongs to the main window.
  const popoutCitation = useThreadPopoutStore((state) =>
    poppedOut ? state.citations[routeThreadKey] : undefined,
  );
  const routeCitation =
    routeCitationHref === null ? null : assistantCitationFromLocation(routeCitationHref);
  const locationCitation = poppedOut ? (popoutCitation?.citation ?? null) : routeCitation;
  const citationActivation = poppedOut
    ? (popoutCitation?.activation ?? "")
    : (routeCitationKey ?? routeCitationHref ?? "");
  const citationRequest = (
    locationCitation &&
    locationCitation.environmentId === environmentId &&
    locationCitation.threadId === threadId
      ? { citation: locationCitation, key: citationActivation }
      : null
  ) as AssistantCitationRequest | null;
  useSideChatCitationReveal(
    embedded || poppedOut ? null : routeThreadRef,
    locationCitation,
    citationActivation,
  );
  const citationHistory = useCitedHistory(citationRequest);
  const { resolvedTheme } = useTheme();
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const composerModelSelectionExplicit = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.modelSelectionExplicit === true,
  );
  const composerSelectedModelSelection = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const branchToolbarRef = useRef<BranchToolbarHandle>(null);
  const citeAssistantText = (
    citation: AssistantCitation,
    options?: { readonly send?: boolean },
  ) => {
    const inserted = composerRef.current?.citeAssistantText(citation, options) ?? false;
    if (!inserted) {
      toastManager.add({
        type: "warning",
        title: gt`The composer is not ready`,
        description: gt`Try citing the selection after the connection or pending input is resolved.`,
      });
    }
    return inserted;
  };
  const citeAssistantTextStable = useStableCallback(citeAssistantText);
  const replyToResponseStable = useStableCallback((response: ResponseContextRecord) => {
    const accepted = composerRef.current?.replyToResponse(response) ?? false;
    if (!accepted) {
      toastManager.add({
        type: "warning",
        title: gt`The composer is not ready`,
        description: gt`Try replying after the connection or pending input is resolved.`,
      });
    }
    return accepted;
  });
  const [isWorkspaceFileDragActive, setIsWorkspaceFileDragActive] = useState(false);
  const [optimisticBlobPreviews] = useState(createOptimisticBlobPreviews);
  const [heldOptimisticUserMessages, setHeldOptimisticUserMessages] = useState(() =>
    emptyOptimisticUserMessages(threadId),
  );
  // Acknowledged messages leave the timeline in the same render the server's copy enters it.
  const optimisticState = reconcileOptimisticUserMessages(
    heldOptimisticUserMessages,
    threadId,
    serverAcknowledgedUserMessageIds,
  );
  if (optimisticState !== heldOptimisticUserMessages) {
    // Idempotent, and a discarded render only delays revocation to the thread's end.
    optimisticBlobPreviews.handOff(optimisticState);
    setHeldOptimisticUserMessages(optimisticState);
  }
  const optimisticUserMessages = optimisticState.messages;
  const setOptimisticUserMessages = (action: SetStateAction<ChatMessage[]>) =>
    setHeldOptimisticUserMessages((state) =>
      applyOptimisticUserMessagesAction(state, threadId, action),
    );
  // Draft ids survive promotion and expire on navigation, keeping the pending resend scoped correctly.
  const [workLocallyResendDraftId, setWorkLocallyResendDraftId] = useState<DraftId | null>(null);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const feedbackSubmissions =
    feedbackSubmissionsByThreadKey[routeThreadKey] ?? EMPTY_FEEDBACK_SUBMISSIONS;
  const feedbackUploading = feedbackSubmissions.some(
    (submission) => submission.status === "uploading",
  );
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [localServerErrorsByThreadKey, setLocalServerErrorsByThreadKey] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const isRevertingCheckpoint = useComposerDraftStore((store) =>
    store.rewindingThreadKeys.has(routeThreadKey),
  );

  const workspaceFileDragRouteKey = `${routeThreadKey}:${draftId ?? ""}`;
  const [workspaceFileDragRoute, setWorkspaceFileDragRoute] = useState(workspaceFileDragRouteKey);
  if (workspaceFileDragRoute !== workspaceFileDragRouteKey) {
    setWorkspaceFileDragRoute(workspaceFileDragRouteKey);
    setIsWorkspaceFileDragActive(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window dragend listener that clears the workspace file drag state
  useEffect(() => {
    if (!isWorkspaceFileDragActive) return;
    const clearWorkspaceFileDrag = () => setIsWorkspaceFileDragActive(false);
    view.addEventListener("dragend", clearWorkspaceFileDrag);
    return () => view.removeEventListener("dragend", clearWorkspaceFileDrag);
  }, [isWorkspaceFileDragActive, view]);
  const prefersPlanSidebarSheet = useRightPanelSheetLayout();
  const isMobileViewport = useMediaQuery("max-sm");
  // Focusing the composer without a tap raises the on-screen keyboard on touch devices.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const [workspaceLayoutElement, setWorkspaceLayoutElement] = useState<HTMLDivElement | null>(null);
  // Overrides chosen before a server thread's first turn; they belong to that thread only.
  const [pendingServerThreadEnvModeEntry, setPendingServerThreadEnvModeEntry] = useState<{
    readonly threadId: ThreadId;
    readonly mode: DraftThreadEnvMode;
  } | null>(null);
  const [pendingServerThreadBranchEntry, setPendingServerThreadBranchEntry] = useState<{
    readonly threadId: ThreadId;
    readonly branch: string | null;
  } | null>(null);
  const [
    pendingServerThreadNewBranchNameByThreadId,
    setPendingServerThreadNewBranchNameByThreadId,
  ] = useState<Record<string, string>>({});
  const [
    pendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadStartFromOriginByThreadId,
  ] = useState<Record<string, boolean>>({});
  const legendListRef = useRef<LegendListRef | null>(null);
  const conversationArea = workspaceAreaProps("conversation", 1, gt`Conversation`);
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerTimelineInset, setComposerTimelineInset] = useState(0);
  const composerTimelineInsetRef = useRef(0);
  const [composerReservedHeight, setComposerReservedHeight] = useState(0);
  const composerReservedHeightRef = useRef(0);
  const composerExpandedHeightRef = useRef(0);
  const [scrollToEndClearance, setScrollToEndClearance] = useState(0);
  const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const multipleModelSelections = useAtomValue(fanoutSelectionsAtom);
  const setMultipleModelSelections = (
    selections: SetStateAction<ReadonlyArray<ModelSelection> | null>,
  ) => {
    appAtomRegistry.update(fanoutSelectionsAtom, (current) =>
      typeof selections === "function" ? selections(current) : selections,
    );
  };
  const setMultipleModelSelectionsStable = useStableCallback(setMultipleModelSelections);
  const feedbackUploadsInFlightRef = useRef(new Set<string>());

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );

  const fallbackDraftProjectRef = draftThread
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useProject(fallbackDraftProjectRef);
  const localDraftError = serverThread
    ? null
    : ((draftId ? localDraftErrorsByDraftId[draftId]?.message : null) ?? null);
  const localServerError = localServerErrorsByThreadKey[routeThreadKey]?.message ?? null;
  const promotedDraftError =
    serverThread && draftId ? localDraftErrorsByDraftId[draftId] : undefined;
  if (promotedDraftError !== undefined && draftId) {
    const remainingDraftErrors = { ...localDraftErrorsByDraftId };
    delete remainingDraftErrors[draftId];
    setLocalDraftErrorsByDraftId(remainingDraftErrors);
    const currentEntry = localServerErrorsByThreadKey[routeThreadKey];
    if (
      currentEntry === undefined ||
      (currentEntry.at <= promotedDraftError.at &&
        currentEntry.message !== promotedDraftError.message)
    ) {
      setLocalServerErrorsByThreadKey({
        ...localServerErrorsByThreadKey,
        [routeThreadKey]: promotedDraftError,
      });
    }
  }
  const draftDefaultModelSelection = draftThread
    ? resolveProjectSettings(
        settings,
        fallbackDraftProject?.id ?? null,
        fallbackDraftProject ?? undefined,
      ).settings.defaultModelSelection
    : null;
  const draftProviders = draftThread
    ? (providersByEnvironment.get(draftThread.environmentId) ?? EMPTY_PROVIDERS)
    : EMPTY_PROVIDERS;
  const draftResolvedDefaultSelection = draftThread
    ? (draftDefaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(draftProviders, settings, draftThread.projectId))
    : null;
  const draftFallbackResetDeadlines = (() => {
    if (!draftThread || !draftResolvedDefaultSelection || !settings.fallbackModelSelection) {
      return EMPTY_DEADLINES;
    }
    const deadlines: number[] = [];
    for (const instanceId of [
      draftResolvedDefaultSelection.instanceId,
      settings.fallbackModelSelection.instanceId,
    ]) {
      const provider = draftProviders.find((entry) => entry.instanceId === instanceId);
      for (const window of provider?.usageLimits?.windows ?? []) {
        if ((window.usedPercent ?? 0) < 100 || !window.resetsAt) continue;
        const resetsAtMs = Date.parse(window.resetsAt);
        if (Number.isFinite(resetsAtMs)) deadlines.push(resetsAtMs);
      }
    }
    return deadlines;
  })();
  const draftModelNowMs = useNowAfterDeadlines(draftFallbackResetDeadlines);
  const draftModelResolution = draftThread
    ? resolveNewThreadModelSelection({
        defaultSelection: draftResolvedDefaultSelection,
        fallbackSelection: settings.fallbackModelSelection,
        providers: draftProviders,
        settings,
        projectId: draftThread.projectId,
        now: draftModelNowMs,
      })
    : null;
  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;
  const localDraftThread = draftThread
    ? buildLocalDraftThread(
        threadId,
        draftThread,
        (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??
          NO_PROVIDER_MODEL_SELECTION,
        messages,
      )
    : undefined;
  const isServerThread = serverThread !== null;
  const serverThreadProviders = serverThread
    ? (providersByEnvironment.get(serverThread.environmentId) ?? [])
    : [];
  const serverThreadModelSelection = serverThread
    ? resolveUnstartedThreadModelSelection(serverThread, serverThreadProviders, () =>
        resolveProjectDefaultProviderModelSelection(
          serverThreadProviders.filter((provider) => provider.installed),
          settings,
          serverThread.projectId,
        ),
      )
    : null;
  const activeThread =
    serverThread && serverThreadModelSelection
      ? serverThreadModelSelection === serverThread.modelSelection
        ? serverThread
        : { ...serverThread, modelSelection: serverThreadModelSelection }
      : localDraftThread;
  const serverLatestRun =
    serverProjection === null ? null : deriveLatestThreadRun(serverProjection);
  const activityProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverActivityRun =
    serverProjection === null
      ? null
      : deriveThreadActivityRun(
          serverProjection,
          serverThread === null ? undefined : activityProviders,
        );
  const serverRuntime =
    serverProjection === null ? null : deriveThreadStructureRuntime(serverProjection);
  const runlessWorkStartedAt =
    serverProjection === null ? null : deriveRunlessWorkStartedAt(serverProjection);
  const providerSubagentStatus =
    serverProjection === null ? null : deriveProviderSubagentStatus(serverProjection);
  const sideThreadKind = serverThread === null ? null : sideThreadKindOf(serverThread.source);
  const isProviderSubagent =
    sideThreadKind !== null && sideThreadComposer(sideThreadKind) === "read-only";
  const supportsProviderSwitchingViaHandoff = threadSupportsProviderHandoff(serverProjection);
  const activeLatestRun = isServerThread ? serverLatestRun : (activeThread?.latestRun ?? null);
  const activeActivityRun = isServerThread ? serverActivityRun : (activeThread?.latestRun ?? null);
  const activeRuntime = isServerThread ? serverRuntime : (activeThread?.runtime ?? null);
  const hasHeldQueuedRuns =
    isServerThread &&
    serverProjection?.runs.some((run) => run.status === "queued" && run.queueHeld === true) ===
      true;
  const resumableRunId =
    !isServerThread || serverProjection === null
      ? null
      : deriveResumableRunId(serverProjection, serverRuntime);
  const canResume =
    serverProjection !== null &&
    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);
  const parentSubagentThreadId =
    activeThread?.lineage.relationshipToParent === "subagent"
      ? activeThread.lineage.parentThreadId
      : null;
  const parentSubagentEnvironmentId = activeThread?.environmentId ?? null;
  const parentSubagentThreadRef = (() => {
    if (parentSubagentEnvironmentId === null || parentSubagentThreadId === null) {
      return null;
    }
    return scopeThreadRef(parentSubagentEnvironmentId, parentSubagentThreadId);
  })();
  const parentSubagentTitle = useQuietThreadShellSelector(
    parentSubagentThreadRef,
    selectShellTitle,
  );
  // Workflow threads open with a script; their replacement plan lives on the parent's coordinator row.
  const workflowOpeningParentId =
    serverProjection === null
      ? null
      : workflowOpeningParentThreadId({
          thread: serverProjection.thread,
          messages: serverProjection.messages,
        });
  const workflowOpeningParentProjection = useQuietThreadProjection(
    workflowOpeningParentId === null || parentSubagentEnvironmentId === null
      ? null
      : scopeThreadRef(parentSubagentEnvironmentId, workflowOpeningParentId),
  );
  const workflowOpening =
    serverProjection === null || workflowOpeningParentId === null
      ? null
      : resolveWorkflowOpening(
          {
            thread: serverProjection.thread,
            messages: serverProjection.messages,
            parentSubagents: workflowOpeningParentProjection?.projection.subagents ?? null,
          },
          messages,
        );
  // A linked environment's agent may have delegated this thread from there.
  const delegatedFrom = activeThread?.delegatedFrom ?? null;
  const delegatedFromEnvironment = useEnvironment(delegatedFrom?.environmentId ?? null);
  const delegatedFromRef =
    delegatedFrom === null
      ? null
      : scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const delegatedFromTitle = useQuietThreadShellSelector(delegatedFromRef, selectShellTitle);
  const sideChatParentRef =
    activeThread?.lineage.sideChat === true && activeThread.lineage.parentThreadId !== null
      ? scopeThreadRef(activeThread.environmentId, activeThread.lineage.parentThreadId)
      : null;
  const sideChatParentTitle = useQuietThreadShellSelector(sideChatParentRef, selectShellTitle);
  const parentThreadLink = (() => {
    if (sideChatParentRef !== null) {
      const title = sideChatParentTitle ?? gt`Parent thread`;
      // Embedded, the parent is the view around it.
      if (embedded) return { title, sideChat: true };
      return {
        title,
        sideChat: true,
        open: (): void => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(sideChatParentRef),
          });
        },
      };
    }
    if (parentSubagentThreadRef !== null) {
      const title = parentSubagentTitle ?? gt`Parent thread`;
      // Embedded in its parent's panel, the parent is the view around it.
      if (
        parentPanel !== undefined &&
        scopedThreadKey(parentPanel.hostRef) === scopedThreadKey(parentSubagentThreadRef)
      ) {
        return { title };
      }
      return {
        title,
        open: (): void => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(
              resolveThreadOpenRoute(
                parentSubagentThreadRef,
                readThreadShell(parentSubagentThreadRef),
                view !== window,
              ),
            ),
          });
        },
      };
    }
    // An agent step of a workflow run leads back to the run, which is where its work is read.
    const workflowRun = activeThread?.workflowRun ?? null;
    if (workflowRun !== null) {
      return {
        title: `${workflowRun.workflow} · ${workflowRun.step}`,
        relation: { label: gt`Step of the workflow run`, actionLabel: gt`Open run` },
        open: (): void => {
          void navigate({
            to: "/workflows",
            search: { env: workflowRun.environmentId, run: workflowRun.runId },
          });
        },
      };
    }
    if (delegatedFrom === null || delegatedFromRef === null) return null;
    const parentRef = delegatedFromRef;
    return {
      title: delegatedFromTitle ?? delegatedFrom.title,
      environmentLabel: delegatedFromEnvironment?.label ?? activeThread?.linkOrigin?.label ?? "",
      // Only an environment this client is connected to can open the parent.
      ...(delegatedFromEnvironment === null
        ? {}
        : {
            open: (): void => {
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(parentRef),
              });
            },
          }),
    };
  })();
  const { threadError, sessionDismissal: threadErrorSessionDismissal } = resolveThreadErrorBanner({
    isServerThread,
    localServerError,
    localDraftError,
    runtimeError: serverRuntime?.lastError ?? null,
    runtimeErrorSource: serverRuntime?.lastErrorSource ?? null,
  });
  const threadErrorBannerKey =
    threadErrorSessionDismissal === null
      ? null
      : getThreadErrorBannerKey(
          routeThreadKey,
          threadErrorSessionDismissal.error,
          threadErrorSessionDismissal.source,
        );
  const visibleThreadError = shouldShowThreadErrorBanner(
    routeThreadKey,
    threadError,
    isThreadErrorBannerDismissedForSession(threadErrorBannerKey),
  )
    ? threadError
    : null;
  const [, setThreadErrorBannerDismissTick] = useState(0);
  const threadErrorIsServerRuntimeError =
    localServerError === null && visibleThreadError === serverRuntime?.lastError;
  const defaultRuntimeMode = resolveProjectSettings(settings, activeThread?.projectId ?? null)
    .settings.defaultRuntimeMode;
  const runtimeMode =
    composerRuntimeMode ??
    (isServerThread ? activeThread?.runtimeMode : undefined) ??
    defaultRuntimeMode;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = canWriteSourceControl && isLocalDraftThread;
  const activeThreadId = activeThread?.id ?? null;
  // Turn items can lag projection hydration; keep the environment locked through that gap.
  const activeMessageCount = isServerThread
    ? Math.max(committedServerMessageIds.size, serverProjection?.messages.length ?? 0)
    : 0;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = (() => {
    if (activeThreadId === null || activeThreadKnownSessionsRaw === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  })();
  const activeServerOrderedTerminalIds = activeThreadKnownSessions.map(
    (session) => session.target.terminalId,
  );
  const activeTerminalLabelsById = (() => {
    const labels = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      labels.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages),
      );
    }
    return labels;
  })();
  const activeThreadRef = useActiveThreadRef(activeThread);
  const openGitHubPullRequestSurface = useGitHubPullRequestSurface(activeThreadRef);
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the viewed thread in browser history when navigation changes
  useEffect(() => {
    if (activeThreadKey !== null) markBrowserThreadViewed(activeThreadKey);
  }, [activeThreadKey]);
  const activeEnvironmentServerBrowser = useEnvironmentSupportsServerBrowser(
    activeThreadRef?.environmentId ?? null,
  );
  const browserAvailable = isPreviewSupportedInRuntime() || activeEnvironmentServerBrowser;
  const activeThreadShell = serverThread;
  const activeThreadKeyRef = useRef(activeThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps async tab-close callbacks scoped to the current thread after commit
  useLayoutEffect(() => {
    activeThreadKeyRef.current = activeThreadKey;
  });
  const chatCloseInFlightThreadKeyRef = useRef<string | null>(null);
  const limitRecoveryRun =
    serverRuntime?.status === "failed" && serverRuntime.lastErrorClass === "usage_limit"
      ? (activeThreadShell?.latestRun ?? null)
      : null;
  // The recovery banner offers Wake now for a snooze it set.
  const limitRecoveryHoldsSnooze = limitRecoveryOwnsSnooze({
    runId: limitRecoveryRun?.runId,
    resetAt: serverRuntime?.usageLimitResetAt,
    recovery: activeThreadShell?.limitRecovery,
    snoozedUntil: activeThreadShell?.snoozedUntil,
  });
  const timelineThreadError =
    limitRecoveryRun !== null && visibleThreadError === serverRuntime?.lastError
      ? null
      : visibleThreadError;

  const [timelineAnchor, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({ threadKey: activeThreadKey, messageId: null });
  if (timelineAnchor.threadKey !== activeThreadKey) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const timelineAnchorMessageId = timelineAnchor.messageId;
  // LegendList never recomputes anchored end-space geometry, leaving phantom scroll range after content fits.
  const anchorRunSettled = (() => {
    if (timelineAnchorMessageId === null) return false;
    const anchorRun = serverProjection?.runs.find(
      (run) => run.userMessageId === timelineAnchorMessageId,
    );
    if (anchorRun === undefined) return false;
    return (
      anchorRun.status !== "preparing" &&
      anchorRun.status !== "queued" &&
      anchorRun.status !== "starting" &&
      anchorRun.status !== "running" &&
      anchorRun.status !== "waiting"
    );
  })();
  if (anchorRunSettled) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const shouldUsePlanSidebarSheet = prefersPlanSidebarSheet;
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, activeThreadRef),
  );
  const previewSurfaceRestoreInFlightRef = useRef(new Set<string>());
  const activeRightPanelSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, activeThreadRef),
  );
  const diffOpen = activeRightPanelSurface?.kind === "diff";
  const selectedRightPanelSurface = useRightPanelStore((state) =>
    selectSelectedRightPanelSurface(state.byThreadKey, activeThreadRef),
  );
  const activeMainSurface = useRightPanelStore((state) =>
    selectActiveMainSurface(state.byThreadKey, activeThreadRef),
  );
  const [draggingTabSurface, setDraggingTabSurface] = useState<RightPanelSurface | null>(null);
  const [workspaceTabSwitcher, setWorkspaceTabSwitcher] =
    useState<WorkspaceTabSwitcherState | null>(null);
  const [isTabSwitcherVisible, setIsTabSwitcherVisible] = useState(false);
  const [pullRequestTabStatuses, setPullRequestTabStatuses] = useState<
    Record<string, PullRequestTabStatus>
  >({});
  const refreshVcsStatus = useAtomCommand(vcsEnvironment.refreshStatus, {
    reportFailure: false,
  });
  const sidebarPrRefreshKeyRef = useRef<string | null>(null);
  const activePreviewState = useThreadPreviewState(activeThreadRef);
  const activePreviewServerEpoch = activePreviewState.serverEpoch;
  const resolvePreviewRuntimeTabId = activeThreadRef
    ? (tabId: string) => previewRuntimeTabId(activeThreadRef, activePreviewServerEpoch, tabId)
    : undefined;
  const activePreviewMiniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, activeThreadRef),
  );
  const panelTerminalIds = new Set(
    [...rightPanelState.surfaces, ...rightPanelState.mainSurfaces].flatMap((surface) =>
      surface.kind === "terminal" ? surface.terminalIds : [],
    ),
  );
  const canReuseTerminal = activeThreadKnownSessionsRaw !== null;
  const previewPanelOpen = activeRightPanelSurface?.kind === "preview" && browserAvailable;
  const rightPanelOpen = rightPanelState.isOpen;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const activeWorkspaceContainerRef = useRef<WorkspaceTabContainer>(
    rightPanelOpen ? "panel" : "main",
  );
  const previewSessionsReady = !activeEnvironmentServerBrowser || activePreviewState.listLoaded;
  const previousActiveWorkspaceTabsRef = useRef<{
    main: string | null;
    panel: string | null;
    thread: string | null;
  }>({ main: null, panel: null, thread: null });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps shortcut routing aligned with committed workspace tab selection
  useEffect(() => {
    const previous = previousActiveWorkspaceTabsRef.current;
    const main = activeMainSurface?.id ?? null;
    const panel = selectedRightPanelSurface?.id ?? null;
    if (previous.thread !== activeThreadKey || !rightPanelOpen) {
      activeWorkspaceContainerRef.current = rightPanelOpen && panel ? "panel" : "main";
    } else {
      if (main !== previous.main) activeWorkspaceContainerRef.current = "main";
      if (panel !== previous.panel) activeWorkspaceContainerRef.current = "panel";
    }
    previousActiveWorkspaceTabsRef.current = {
      main,
      panel,
      thread: activeThreadKey,
    };
  }, [activeMainSurface?.id, activeThreadKey, rightPanelOpen, selectedRightPanelSurface?.id]);
  const inlineRightPanelOwnsTitleBar = rightPanelOpen && !shouldUsePlanSidebarSheet;
  const missingPreviewSurfaces = [
    ...rightPanelState.surfaces,
    ...rightPanelState.mainSurfaces,
  ].filter(
    (
      surface,
    ): surface is Extract<RightPanelSurface, { kind: "preview" | "linear" | "github-pr" }> =>
      (surface.kind === "preview" || surface.kind === "linear" || surface.kind === "github-pr") &&
      (surface.resourceId === null || !activePreviewState.sessions[surface.resourceId]),
  );
  const activeThreadSettled = serverThread?.settledOverride === "settled";
  const restorablePreviewSurfaces = activeThreadSettled ? [] : missingPreviewSurfaces;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks restored browser surfaces ready only after their server sessions arrive
  useEffect(() => {
    if (
      !activeThreadRef ||
      !previewSessionsReady ||
      activePreviewState.serverEpoch === null ||
      restorablePreviewSurfaces.length > 0
    ) {
      return;
    }
    const hiddenTabIds = new Set(
      Object.values(activePreviewState.sessions)
        .filter((session) => session.runtime === "server" && session.reveal === false)
        .map((session) => session.tabId),
    );
    useRightPanelStore
      .getState()
      .reconcileBrowserSurfaces(
        activeThreadRef,
        Object.keys(activePreviewState.sessions),
        hiddenTabIds,
      );
  }, [
    activePreviewState.serverEpoch,
    activePreviewState.sessions,
    activeThreadRef,
    restorablePreviewSurfaces.length,
    previewSessionsReady,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps persisted browser tab URLs aligned with the preview server
  useEffect(() => {
    if (!activeThreadRef) return;
    useRightPanelStore
      .getState()
      .syncPreviewSurfaceUrls(activeThreadRef, activePreviewState.sessions);
  }, [activePreviewState.sessions, activeThreadRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores persisted browser tabs against the current server sessions
  useEffect(() => {
    if (
      !activeThreadRef ||
      !previewSessionsReady ||
      activePreviewState.serverEpoch === null ||
      !browserAvailable
    ) {
      return;
    }
    for (const surface of restorablePreviewSurfaces) {
      if (previewSurfaceRestoreInFlightRef.current.has(surface.id)) continue;
      previewSurfaceRestoreInFlightRef.current.add(surface.id);
      void openPreviewSession({
        openPreview,
        threadRef: activeThreadRef,
        ...(surface.url ? { url: surface.url } : {}),
      })
        .then((result) => {
          if (result._tag === "Failure") return;
          useRightPanelStore
            .getState()
            .replacePreviewSurfaceResource(activeThreadRef, surface.id, result.value.tabId);
        })
        .finally(() => {
          previewSurfaceRestoreInFlightRef.current.delete(surface.id);
        });
    }
  }, [
    activePreviewState.serverEpoch,
    activeThreadRef,
    browserAvailable,
    restorablePreviewSurfaces,
    openPreview,
    previewSessionsReady,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes a browser mini player after its server session disappears
  useEffect(() => {
    const source = activePreviewMiniPlayer?.source;
    if (
      activeThreadRef &&
      previewSessionsReady &&
      source?.kind === "browser" &&
      !activePreviewState.sessions[source.tabId]
    ) {
      usePreviewMiniPlayerStore.getState().close(activeThreadRef);
    }
  }, [activePreviewMiniPlayer, activePreviewState.sessions, activeThreadRef, previewSessionsReady]);
  const threadPanelPopoverAnchorRef = useRef<HTMLElement | null>(null);
  const [threadPanelPopoverHandle] = useState(PopoverCreateHandle);
  const [chatCanvasStore] = useState(createChatCanvasStore);

  const latestRunSettled = isLatestRunSettled(activeLatestRun, activeRuntime);
  const activeThreadEnvironmentId = activeThread?.environmentId;
  const activeThreadProjectId = activeThread?.projectId;
  const activeProjectRef =
    activeThreadEnvironmentId !== undefined && activeThreadProjectId !== undefined
      ? scopeProjectRef(activeThreadEnvironmentId, activeThreadProjectId)
      : null;
  const activeProject = useProject(activeProjectRef);
  const canMoveWorkspace = useAtomValue(canMoveThreadWorkspaceAtom(environmentId));
  const workspacePath = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const missingPath = missingWorkspacePath(serverRuntime?.lastError);
  const workspaceError =
    missingPath !== undefined || serverRuntime?.lastErrorCode === WORKSPACE_MISSING_ERROR_CODE;
  const workspaceRecovery = useEnvironmentQuery(
    isServerThread && workspacePath !== undefined && missingPath === workspacePath
      ? filesystemEnvironment.workspaceRecovery({
          environmentId,
          input: {
            path: workspacePath,
            failureKey: serverRuntime?.lastErrorSource ?? activeLatestRun?.runId ?? routeThreadKey,
          },
        })
      : null,
  );
  const missingWorkspace =
    isServerThread &&
    workspacePath !== undefined &&
    missingPath === workspacePath &&
    // A failed check, such as on a connection without filesystem read, must not block sending.
    workspaceRecovery.error === null &&
    workspaceRecovery.data?.entries[0]?.kind !== "directory"
      ? {
          path: workspacePath,
          changeProject: !activeThread?.worktreePath && activeProject?.isScratch !== true,
          canMove:
            canMoveWorkspace &&
            canOperateThread &&
            activeThreadShell?.archivedAt === null &&
            activeThreadShell.lineage.relationshipToParent !== "subagent" &&
            threadCanStartHandoff(activeThreadShell.handoff),
        }
      : null;
  const activeProjectSettings = resolveProjectSettings(
    settings,
    activeProject?.id ?? null,
    activeProject ?? undefined,
  );
  const activeProjectScripts = activeProject ? resolveProjectScripts(settings, activeProject) : [];
  const { projectCloneBannerItem, projectCloneSendBlockReason } =
    useProjectCloneBanner(activeProjectRef);
  const activeProjectDefaultModelSelection =
    !isServerThread && draftFallback
      ? draftFallback.selection
      : activeProjectSettings.settings.defaultModelSelection;
  const handleNewThreadInActiveProject = () => {
    startNewThreadForProject(activeProjectRef, handleNewThread);
  };
  const projectGroupingSettings = selectProjectGroupingSettings(settings);
  const isQuickChat = activeThread ? isQuickChatsProject({ id: activeThread.projectId }) : false;
  const handleRenameActiveThread = async (nextTitle: string) => {
    if (!isServerThread || !activeThread) return;
    const trimmedTitle = nextTitle.trim();
    if (trimmedTitle.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt`Thread title cannot be empty`,
      });
      return;
    }
    if (trimmedTitle === activeThread.title) return;
    const result = await updateThreadMetadata({
      environmentId: activeThread.environmentId,
      input: {
        threadId: activeThread.id,
        title: trimmedTitle,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to rename thread`,
          description: chatActionErrorMessage(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  const handleRenameActiveThreadStable = useStableCallback(handleRenameActiveThread);
  const activeEnvironmentBootstrapComplete = useEnvironmentShellHasSnapshot(
    activeThread?.environmentId ?? null,
  );
  const activeProjectKey = activeProject
    ? `${activeProject.environmentId}:${activeProject.workspaceRoot}`
    : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = activeProjectKey
    ? (pendingFileSurfaceIdsByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  const handleFilePendingChange = (relativePath: string, pending: boolean) => {
    if (!activeProjectKey) return;
    setPendingFileSurfaceIdsByProject((currentByProject) => {
      const current = currentByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
      const surfaceId = `file:${relativePath}`;
      if (current.has(surfaceId) === pending) return currentByProject;
      const next = new Set(current);
      if (pending) next.add(surfaceId);
      else next.delete(surfaceId);
      const nextByProject = new Map(currentByProject);
      if (next.size === 0) nextByProject.delete(activeProjectKey);
      else nextByProject.set(activeProjectKey, next);
      return nextByProject;
    });
  };
  const handleFilePendingChangeStable = useStableCallback(handleFilePendingChange);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops file surfaces from the right panel store once bootstrap shows the thread has no workspace
  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore.getState().reconcileFileSurfaces(activeThreadRef, activeProject !== null);
  }, [activeEnvironmentBootstrapComplete, activeProject, activeThreadRef]);

  const activeEnvironment =
    activeThread == null ? null : (environmentById.get(activeThread.environmentId) ?? null);
  const activeEnvironmentUnavailable =
    activeEnvironment !== null && activeEnvironment.connection.phase !== "connected";
  const activeEnvironmentUnavailableLabel = activeEnvironment?.label ?? null;
  const activeEnvironmentUnavailableState = (() => {
    if (!activeEnvironmentUnavailable || !activeEnvironmentUnavailableLabel || !activeEnvironment) {
      return null;
    }

    return {
      environmentId: activeEnvironment.environmentId,
      label: activeEnvironmentUnavailableLabel,
      connection: activeEnvironment.connection,
    };
  })() as EnvironmentUnavailableState | null;
  const activeProjectIsScratch =
    activeProject !== null &&
    isScratchProject(
      activeProject,
      environmentById.get(activeProject.environmentId)?.serverConfig?.scratchWorkspaceRoot ?? null,
    );
  const logicalProjectEnvironments = useLogicalProjectEnvironments(
    activeProject,
    activeProjectIsScratch && draftId !== null,
  );
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;
  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch;
  const activeEnvironmentOption =
    logicalProjectEnvironments.find(
      (environment) => environment.environmentId === activeThread?.environmentId,
    ) ?? null;
  const showComposerEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });

  const pullRequestLinking = usePullRequestLinking(environmentId);
  // Best effort: the thread already exists, so a failed link is only logged.
  const linkCheckoutPullRequest = useStableCallback((threadRef: ScopedThreadRef, url: string) => {
    pullRequestLinking.changeLink(threadRef, url, true).catch((error: unknown) => {
      console.warn("Failed to link the checked-out pull request to its thread.", error);
    });
  });
  const { handlePreparedPullRequestThreadStable, openPullRequestDialogStable } =
    usePullRequestDraftThread({
      routeKind,
      draftId,
      settings,
      projectGroupingSettings,
      activeProject,
      activeThreadKey,
      isServerThread,
      canCheckoutPullRequestIntoThread,
    });
  const serverConfig = activeThread
    ? (activeEnvironment?.serverConfig ?? null)
    : (primaryEnvironment?.serverConfig ?? null);
  const providerEnvironmentId = (activeThread ? activeEnvironment : primaryEnvironment)
    ?.environmentId;
  const chatTerminalLocation = activeProject
    ? resolveChatTerminalLocation({
        projectCwd: activeProject.workspaceRoot,
        serverWorktreePath: serverThread?.worktreePath,
        draftWorktreePath: draftThread?.worktreePath,
      })
    : null;
  const gitCwd = chatTerminalLocation?.cwd ?? null;
  const providerStatuses = resolveProvidersForCwd(
    (providerEnvironmentId === undefined
      ? undefined
      : providersByEnvironment.get(providerEnvironmentId)) ?? EMPTY_PROVIDERS,
    gitCwd,
  );
  const composerModelSelectionApplies = draftModelSelectionApplies(
    { modelSelectionExplicit: composerModelSelectionExplicit },
    threadHasStarted(activeThread),
  );
  const selectedProviderByThreadId = composerModelSelectionApplies ? composerActiveProvider : null;
  // A handoff can start in the detail projection before the shell catches up.
  const composerThreadModelSelection =
    serverProjection &&
    serverProjection.thread.modelSelection.instanceId !== activeThread?.modelSelection.instanceId &&
    serverLatestRun?.requestedAt &&
    serverLatestRun.requestedAt > (activeThread?.latestRun?.requestedAt ?? "")
      ? serverProjection.thread.modelSelection
      : activeThread?.modelSelection;
  const threadProvider =
    composerThreadModelSelection?.instanceId ??
    activeProjectDefaultModelSelection?.instanceId ??
    null;
  const lockedProvider = deriveLockedProvider({
    thread: activeThread,
    selectedProvider: selectedProviderByThreadId,
    threadProvider,
    providers: providerStatuses,
  });
  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;
  const pullRequestsCapabilityKnown = serverConfig !== null;
  const supportsPullRequests = serverConfig !== null;
  const attachmentEnvironmentConfig = environmentById.get(environmentId)?.serverConfig ?? null;
  const attachmentUploadsCapabilityKnown = attachmentEnvironmentConfig !== null;
  const supportsQuestionAttachments = attachmentEnvironmentConfig !== null;
  const supportsAttachmentUploads = attachmentEnvironmentConfig !== null;
  const maxFileAttachmentBytes = environmentFileAttachmentBytes(
    attachmentEnvironmentConfig,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const envLocked =
    Boolean(activeThread) &&
    isThreadEnvironmentLocked({
      messageCount: activeMessageCount,
      hasRuntime: activeRuntime !== null,
      activeProviderThreadId: serverThread?.activeProviderThreadId ?? null,
    });
  // onEnvironmentChange only retargets an unsent draft. envLocked alone does not
  // rule out a started thread: one whose machine is offline never loads its
  // messages, so it would otherwise be offered a machine picker that does nothing.
  const canChangeEnvironment =
    hasMultipleEnvironments && !envLocked && draftId !== null && !draftThread?.promotedTo;

  const loadBalancingSettings = useClientSettings((settings) => ({
    loadBalancingEnabled: settings.loadBalancingEnabled,
    loadBalancingWeights: settings.loadBalancingWeights,
  }));
  const canAutoBalanceDraft = Boolean(
    draftId &&
    !envLocked &&
    canAutoBalanceEnvironments &&
    loadBalancingSettings.loadBalancingEnabled,
  );
  const composerHasAttachments = useComposerDraftStore((store) => {
    if (!canAutoBalanceDraft) return false;
    const draft = store.getComposerDraft(composerDraftTarget);
    return (draft?.images.length ?? 0) > 0 || (draft?.files.length ?? 0) > 0;
  });
  const automaticEnvironment = Boolean(
    clientSettingsHydrated &&
    canAutoBalanceDraft &&
    draftThread?.environmentSelection !== "manual" &&
    (!composerHasAttachments || Boolean(draftThread?.loadBalancedEnvironmentId)) &&
    (!draftThread?.branch || draftThread.environmentSelection === "auto") &&
    !draftThread?.worktreePath,
  );
  const referencedThreadContexts = useComposerDraftStore(
    useShallow((store) => {
      if (!automaticEnvironment) return EMPTY_THREAD_CONTEXTS;
      const draft = store.getComposerDraft(composerDraftTarget);
      if (!draft?.threadContexts.length) return EMPTY_THREAD_CONTEXTS;
      // Linked prompts can replace text without pruning stored context records.
      const referenced = new Set(collectInlineContextIds(draft.prompt));
      return draft.threadContexts.filter((record) => referenced.has(record.contextId));
    }),
  );
  const autoUpdateEnvironments = automaticEnvironment
    ? logicalProjectEnvironments.flatMap(({ environmentId }) => {
        const environment = environmentById.get(environmentId);
        return environment ? [environment] : [];
      })
    : EMPTY_AUTO_UPDATE_ENVIRONMENTS;
  const systemComposerBannerItems = useSystemComposerBanners({
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId: activeThread?.environmentId ?? null,
    serverConfig,
    hasMultipleRegisteredEnvironments: environments.length > 1,
    automaticEnvironment,
    autoUpdateEnvironments,
  });
  const providerInstanceEntries = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProject?.id ?? null,
  );
  const activeThreadModelInstanceId = activeThread?.modelSelection.instanceId;
  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [
      selectedProviderByThreadId,
      activeRuntime?.providerInstanceId,
      activeThreadModelInstanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId: activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId,
  });
  const selectedProvider = selectedProviderEntry?.driverKind ?? requestedDriverKind;
  const activeProviderInstanceId = selectedProviderEntry?.instanceId ?? null;
  const activeProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const activeUsageModel =
    [
      composerModelSelectionApplies ? composerSelectedModelSelection : null,
      activeThread?.modelSelection,
    ].find((selection) => selection?.instanceId === activeProviderInstanceId)?.model ?? null;
  const conversationProviderStatus =
    providerStatuses.find((status) => status.instanceId === activeRuntime?.providerInstanceId) ??
    activeProviderStatus;
  const supportsConversationRollback =
    canOperateThread &&
    conversationProviderStatus !== null &&
    conversationProviderStatus.supportsConversationRollback !== false;
  const phase = derivePhase(activeRuntime);
  const serverThreadId = serverThread?.id;
  const serverThreadEnvironmentId = serverThread?.environmentId;
  const setThreadError = makeThreadErrorSetter({
    routeThreadRef,
    routeThreadKey,
    draftId,
    serverThreadRef:
      serverThreadId !== undefined && serverThreadEnvironmentId !== undefined
        ? { threadId: serverThreadId, environmentId: serverThreadEnvironmentId }
        : null,
    setLocalServerErrorsByThreadKey,
    setLocalDraftErrorsByDraftId,
  });
  const {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingIsResponding,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion: onPreviousActivePendingUserInputQuestionStable,
  } = usePendingThreadRequests({
    environmentId,
    activeThreadId,
    serverProjection,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
  });
  const [heldApprovalRequestIds, setHeldApprovalRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onHeldRequestIdsChange = useStableCallback((requestIds: ReadonlySet<string>) => {
    setHeldApprovalRequestIds((current) => (shallow(current, requestIds) ? current : requestIds));
  });
  // Answering an approval or question on any client resumes quota spending, so include it in the key.
  const usageLimitsKey =
    activeProviderInstanceId === null || (isServerThread && activeThread === undefined)
      ? null
      : [
          routeThreadKey,
          activeProviderInstanceId,
          activeThread?.latestRun?.runId ?? "",
          activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? "",
        ].join(":");
  const {
    banner: usageLimitsBanner,
    offered: providerOffersUsageLimits,
    open: openUsageLimits,
    clearFor: clearUsageLimitsFor,
  } = useUsageLimitsPanel({
    environmentId,
    threadKey: routeThreadKey,
    panelKey: usageLimitsKey,
    providerInstanceId: activeProviderInstanceId,
    model: activeUsageModel,
    providerDriver: activeProviderStatus?.driver ?? null,
    providers: providerStatuses,
    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
  });
  // Updating a queued message saves `/usage-limits` as its text.
  const usageLimitsOffered = providerOffersUsageLimits && !queuedRunEdit.isEditing;
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    isPreparingWorktree: isLocallyPreparingWorktree,
    isSendBusy,
    localDispatchProviderInstanceId,
    backgroundSubmissionPending,
  } = useLocalDispatchState({
    environmentId,
    threadKey: routeThreadKey,
    activeThread,
    activeLatestRun,
    latestUserMessageId:
      serverProjection?.messages.findLast((message) => message.role === "user")?.id ?? null,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError,
  });
  const optimisticCompactionMessage = optimisticUserMessages.at(-1);
  const latestServerUserItem = serverVisibleTurnItems.findLast(
    (row) => row.item.type === "user_message",
  )?.item;
  const compactRequestIsActive =
    (isSendBusy &&
      optimisticCompactionMessage !== undefined &&
      isCompactCommandMessage(optimisticCompactionMessage)) ||
    (latestServerUserItem?.type === "user_message" &&
      latestServerUserItem.text.trim().toLowerCase() === "/compact" &&
      latestServerUserItem.attachments.length === 0 &&
      latestServerUserItem.runId === activeActivityRun?.runId &&
      !isLatestRunSettled(activeActivityRun, activeRuntime));
  const compactionSettled = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId === activeActivityRun?.runId &&
      (item.status === "completed" ||
        item.status === "failed" ||
        item.status === "interrupted" ||
        item.status === "cancelled"),
  );
  const compactionRunning = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId !== null &&
      item.runId === activeRuntime?.activeRunId &&
      item.status === "running",
  );
  const compactCommandIsActive = compactRequestIsActive && !compactionSettled;
  const isCompacting =
    (isSendBusy || phase === "connecting" || phase === "running") &&
    (compactionRunning || compactCommandIsActive);
  const canSteer = threadCanSteer(serverProjection, {
    compactCommandIsActive,
    compactionRunning,
    activeRunId: activeRuntime?.activeRunId,
  });
  const isWorking = deriveTimelineWorking({
    phase,
    isSendBusy,
    isCompacting,
    runlessWorkStartedAt,
  });
  const activeContextWindow = deriveLatestContextWindowSnapshot(
    serverVisibleTurnItems ?? [],
    activeThreadLiveTokenUsage,
    activeProviderThread,
  );
  const pendingBackgroundTasks = deriveThreadPendingBackgroundTasks(
    serverProjection,
    serverThreadShell,
  );
  const activeWorkStartedAt =
    deriveActiveWorkStartedAt(activeActivityRun, activeRuntime, localDispatchStartedAt) ??
    runlessWorkStartedAt;
  // Until the server has the run, a send shows the provider it is starting, not the thinking brain.
  const dispatchedProviderEntry =
    providerInstanceEntries.find((entry) => entry.instanceId === localDispatchProviderInstanceId) ??
    selectedProviderEntry;
  const dispatchedProviderStartup =
    dispatchedProviderEntry === undefined
      ? null
      : pendingProviderStartup(serverProjection, dispatchedProviderEntry.instanceId);
  const providerStartingRun =
    activeActivityRun?.providerStartingLabelMsg !== undefined
      ? activeActivityRun
      : isSendBusy &&
          dispatchedProviderEntry !== undefined &&
          dispatchedProviderStartup !== null &&
          (activeActivityRun === null || !ACTIVE_RUN_STATUSES.has(activeActivityRun.status))
        ? presentProviderStarting({
            instanceId: dispatchedProviderEntry.instanceId,
            driver: dispatchedProviderEntry.driverKind,
            displayName: dispatchedProviderEntry.snapshot.displayName,
            phase: dispatchedProviderStartup.phase,
          })
        : null;
  const activeRunPreparing = activeActivityRun?.status === "preparing";
  const sendQueuesBehindSetup =
    isServerThread && (activeRunPreparing || activeActivityRun?.status === "starting");
  const [setupQueueSendThreadKey, setSetupQueueSendThreadKey] = useState<string | null>(null);
  const downloadFileAttachment = async (attachment: ChatFileAttachment) => {
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      toastManager.add({ type: "error", title: gt`The environment is not connected.` });
      return;
    }

    try {
      const url = await resolveFileAttachmentUrl({
        attachment,
        environmentId,
        httpBaseUrl: connection.httpBaseUrl,
        createAssetUrl: createAttachmentAssetUrl,
      });
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = attachment.name;
      anchor.click();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not download ${{ name: attachment.name }}`,
        description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
      });
    }
  };
  const downloadFileAttachmentStable = useStableCallback(downloadFileAttachment);
  const openFileAttachment = (attachment: ChatFileAttachment) => {
    if (activeThreadRef) {
      useRightPanelStore.getState().openAttachment(activeThreadRef, attachment);
      return;
    }
  };
  const openFileAttachmentStable = useStableCallback(openFileAttachment);
  const { timelineAttachmentUrlById } = useAttachmentPreviewHandoff({
    environmentId,
    threadId,
    serverVisibleTurnItems,
    handoff: optimisticState.handoff,
    blobPreviews: optimisticBlobPreviews,
    setOptimisticUserMessages: setHeldOptimisticUserMessages,
  });
  const anchoredTimelineMessages = feedbackSubmissions.flatMap((submission) =>
    submission.status === "interrupted"
      ? []
      : [
          { ...codexFeedbackMessage(submission, "user", messages), runId: null },
          { ...codexFeedbackMessage(submission, "assistant", messages), runId: null },
        ],
  );
  const timelineEntriesInput = {
    optimisticMessages: optimisticUserMessages,
    anchoredMessages: anchoredTimelineMessages,
    attachmentUrlById: timelineAttachmentUrlById,
    ...(serverProjection === null
      ? {}
      : {
          attempts: serverProjection.attempts,
          nodes: serverProjection.nodes,
          plans: serverProjection.plans,
        }),
  };
  const isSwarmOrchestratorThread =
    activeThreadRef !== null &&
    isServerThread &&
    (activeThread?.tags?.includes(SWARM_ROOT_TAG) === true ||
      activeThreadShell?.tags?.includes(SWARM_ROOT_TAG) === true ||
      rightPanelState.mainSurfaces.some((surface) => surface.kind === "swarm") ||
      rightPanelState.surfaces.some((surface) => surface.kind === "swarm"));
  const isSwarmRootThread = isSwarmOrchestratorThread && !embedded;
  const needsChatViewWorkEntries =
    timelineAnchorMessageId !== null || anchoredTimelineMessages.length > 0;
  // ThreadTimeline derives the full work log. ChatView only needs work rows for scroll
  // anchoring and feedback placement; otherwise keep user messages and question cards (for answer folding).
  const serverTimelineRows = serverVisibleTurnItems.filter(
    (row): row is OrchestrationV2ProjectedTurnItem =>
      isCompleteTurnItemRow(row) &&
      (needsChatViewWorkEntries ||
        row.item.type === "user_message" ||
        row.item.type === "user_input_request"),
  );
  const serverTimelineEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...timelineEntriesInput,
    visibleTurnItems: serverTimelineRows,
  });
  const draftTimelineEntries = optimisticUserMessages.map(
    (message) =>
      ({
        id: message.id,
        kind: "message",
        createdAt: message.createdAt,
        message,
      }) as const,
  );
  const timelineEntries = isServerThread ? serverTimelineEntries : draftTimelineEntries;
  const readPromptHistory = createPromptHistoryReader({
    threadRef: isServerThread ? routeThreadDetailRef : null,
    entries: timelineEntries,
    renderedRows: serverVisibleTurnItems,
  });
  const timelineMessages = timelineEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.message] : [],
  );
  const displayedTimelineKey = activeThreadKey ?? routeThreadKey;
  const displayedThreadRef = parseScopedThreadKey(displayedTimelineKey);
  const {
    worktreeSetup,
    isPreparingWorktree,
    blocksSend: worktreeSetupBlocksSend,
    retryableRunIds: retryableWorkspacePreparationRunIds,
    begin: beginWorktreeSetup,
    cancel: cancelWorktreeSetup,
    retryPreparation: onRetryWorkspacePreparationStable,
    openSetupTerminal: onOpenWorktreeSetupTerminal,
  } = useWorktreeSetup({
    routeThreadRef,
    ownerKey: draftId ?? routeThreadKey,
    activeThread,
    threadRef: activeThreadRef,
    serverProjection,
    activityRun: activeActivityRun,
    localPreparing: isLocallyPreparingWorktree,
    sendQueuesBehindSetup,
    // Include optimistic sends to retire the row before the server echo.
    userMessages: timelineMessages.filter((message) => message.role === "user"),
  });
  const onCancelWorktreeSetupStable = useStableCallback(() => void cancelWorktreeSetup());
  const [dockedDraftHeroThreadKey, setDockedDraftHeroThreadKey] = useState<string | null>(null);
  const draftHeroDockRequested =
    activeThreadKey !== null && dockedDraftHeroThreadKey === activeThreadKey;
  const isDraftHeroState = resolveDraftHeroState({
    isLocalDraftThread,
    hasTimelineEntries: draftTimelineEntries.length > 0,
    isWorking,
    draftHeroDockRequested,
    backgroundSubmissionPending,
    hasWorktreeSetupCard: worktreeSetup !== null,
  });
  const {
    transitionGroupRef: draftHeroTransitionGroupRef,
    composerAnchorRef: draftHeroComposerAnchorRef,
    captureComposerRect: captureDraftHeroComposerRect,
  } = useDraftHeroLayoutTransition(
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadDetailRef);
  // The revert dialog reads only checkpoints, which keep their identity through tool updates.
  const checkpoints = serverProjection?.checkpoints;
  const checkpointScopes = serverProjection?.checkpointScopes;
  const availableRevertTurnCounts = deriveAvailableRevertTurnCounts(serverProjection);
  const threadStartCheckpointAvailable = hasThreadStartCheckpoint(
    serverProjection,
    serverThreadHistory.hasMoreHistory,
  );

  const workspaceMutationId = deriveWorkspaceMutationId(
    serverVisibleTurnItems,
    turnDiffSummaries.at(-1)?.completedAt ?? null,
  );

  const gitStatusCwd = activeThread?.worktreePath ?? gitCwd;
  const gitStatusAtom =
    gitStatusCwd === null
      ? null
      : vcsEnvironment.status({
          environmentId,
          input: { cwd: gitStatusCwd },
        });
  const workspaceRevision = useWorkspaceRevision({
    threadKey: activeThreadKey,
    // A running thread can change the workspace after this visit's reads began.
    unloaded:
      routeThreadDetailRef !== null &&
      threadStatus !== "live" &&
      threadStatus !== "deleted" &&
      !threadRuntimeIsActive(serverThreadShell?.runtime),
    mutationId: workspaceMutationId,
  });
  // Keyed by environment and checkout so threads sharing a checkout do not resubscribe status.
  const gitStatusRevision =
    workspaceRevision.revision === null || gitStatusCwd === null
      ? undefined
      : `${environmentId}\u0000${gitStatusCwd}\u0000${workspaceRevision.revision}`;
  const gitStatusQuery = {
    data: useAtomValue(
      gitStatusAtom
        ? chatGitStatusAtom(
            workspaceRevision.pending
              ? revisionedQuery(gitStatusAtom, undefined, { startedUnder: gitStatusRevision })
              : revisionedQuery(
                  gitStatusAtom,
                  workspaceMutationId === null ? undefined : gitStatusRevision,
                ),
          )
        : NO_CHAT_GIT_STATUS_ATOM,
    ),
    refresh: useEnvironmentQueryRefresh(gitStatusAtom).refresh,
  };
  // A checkout, reset or pull changes files without a workspace mutation, so Files also keys on
  // Git's HEAD commit, or on its branch from a server that does not send the commit.
  const filesHead = gitStatusQuery.data?.headSha ?? gitStatusQuery.data?.refName ?? null;
  const filesMutationId =
    filesHead === null ? workspaceMutationId : `${workspaceMutationId ?? ""}:${filesHead}`;
  const githubPullRequest = githubPullRequestFromStatus(gitStatusQuery.data);
  const linkedLinearIssueUrl = linearIssueLinks(serverThread?.issues).at(-1)?.url ?? LINEAR_APP_URL;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const backgroundThread = use(BackgroundThreadContext);
  const ownerDocument = view.document;
  const scriptKeybindings =
    environmentById.get(environmentId)?.serverConfig?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS;
  const openInEnvironmentId = activeThread?.environmentId ?? environmentId;
  const availableEditors =
    environmentById.get(openInEnvironmentId)?.serverConfig?.availableEditors ?? [];
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(openInEnvironmentId);
  const showOpenInPicker = shouldShowOpenInPicker({
    activeProjectName: activeProject?.title,
    activeThreadEnvironmentId: openInEnvironmentId,
    primaryEnvironmentId: primaryEnvironment?.environmentId ?? null,
    hostEnvironmentId,
    remoteOpenMode: remoteOpenState.mode,
  });
  useOpenFavoriteEditorShortcut({
    enabled: showOpenInPicker && !backgroundThread,
    environmentId: openInEnvironmentId,
    keybindings,
    availableEditors,
    openInCwd: gitCwd,
  });
  const manualCompactionProviderAvailable = hasAvailableCompactionProvider({
    providers: providerInstanceEntries,
    driverKind: selectedProvider,
    instanceId: activeProviderInstanceId,
    lockedInstanceId: lockedProvider
      ? (activeRuntime?.providerInstanceId ?? activeThread?.modelSelection.instanceId ?? null)
      : null,
  });
  const [resumeCompactionPermanentlyDismissed, setResumeCompactionPermanentlyDismissed] =
    useLocalStorage(
      `t3code:resume-compaction-dismissed:${environmentId}:${activeProviderInstanceId ?? "claudeAgent"}`,
      false,
      Schema.Boolean,
    );
  const nativeResumeCompactionDismissed = hasDismissedResumeCompaction(
    (serverProjection?.runtimeRequests ?? [])
      .filter((request) => request.kind === "user_input" && request.status === "resolved")
      .map((request) => ({
        kind: "user-input.resolved",
        payload: { answers: request.answers },
      })),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the server-reported resume compaction dismissal to localStorage
  useEffect(() => {
    if (nativeResumeCompactionDismissed && !resumeCompactionPermanentlyDismissed) {
      setResumeCompactionPermanentlyDismissed(true);
    }
  }, [
    nativeResumeCompactionDismissed,
    resumeCompactionPermanentlyDismissed,
    setResumeCompactionPermanentlyDismissed,
  ]);
  const [dismissedFallbackWindow, setDismissedFallbackWindow] = useLocalStorage(
    `t3code:fallback-notice-dismissed:${environmentId}`,
    null,
    DismissedFallbackWindowSchema,
  );
  const providerStatusDismissalKey = getProviderStatusDismissalKey(
    providerEnvironmentId,
    activeProviderStatus,
  );
  const providerStatusDismissed = useProviderStatusBannerDismissed(providerStatusDismissalKey);
  const visibleProviderStatus = shouldShowProviderStatusBanner(
    activeProviderStatus,
    providerStatusDismissed,
  )
    ? activeProviderStatus
    : null;
  const hasTimelineTopBanner = Boolean(timelineThreadError) || visibleProviderStatus !== null;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProjectCwd ?? undefined;
  const liveIsGitRepo = gitStatusQuery.data?.isRepo;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records live git repo status in the session cache read while the status query is unavailable
  useEffect(() => {
    if (gitStatusCwd !== null && liveIsGitRepo !== undefined) {
      rememberCheckoutIsRepo(environmentId, gitStatusCwd, liveIsGitRepo);
    }
  }, [environmentId, gitStatusCwd, liveIsGitRepo]);
  const knownIsGitRepo = liveIsGitRepo ?? recallCheckoutIsRepo(environmentId, gitStatusCwd);
  const isGitRepo = knownIsGitRepo ?? true;
  // Fallback scope for a checkout diff with no stored selection: the working
  // tree when it has changes, otherwise the branch. Remounts once status resolves.
  const initialDiffPanelGitScope =
    gitStatusQuery.data?.hasWorkingTreeChanges === true ? "unstaged" : "branch";
  const diffPanelGitStatusResolutionKey = gitStatusQuery.data ? "resolved" : "pending";
  // A plain folder holding tracked repositories has turn diffs without being a Git repository.
  const diffAvailable =
    isGitRepo ||
    (activeProject?.trackedFolders?.length ?? 0) > 0 ||
    turnDiffSummaries.some((summary) => summary.repositories !== undefined);
  // Provider-native subagents cannot take messages; approvals and questions go to the top-level parent.
  const showProviderSubagentBar = isProviderSubagent;
  const composerMounted = !showProviderSubagentBar;
  const providerSubagentModels = selectedProviderEntry?.models ?? EMPTY_PROVIDER_MODELS;
  // Providers can report dated model ids or aliases.
  const providerSubagentModelSlug = selectedProviderEntry
    ? resolveSelectableModel(
        selectedProviderEntry.driverKind,
        activeThread?.modelSelection.model,
        providerSubagentModels,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentModels.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const providerSubagentModelLabel = providerSubagentCatalogModel
    ? getTriggerDisplayModelName(providerSubagentCatalogModel, selectedProviderEntry?.driverKind)
    : formatModelSlugName(activeThread?.modelSelection.model ?? "");
  const providerSubagentEffortLabel =
    activeThread === undefined
      ? null
      : formatModelSelectionEffort(
          activeThread.modelSelection,
          providerSubagentModels,
          reportedModelSelection,
        );
  const showComposerContextStrip =
    !embedded &&
    shouldShowComposerContextStrip({
      isDraftHeroState,
      persistInActiveThreads: settings.persistComposerContextStrip,
      hasActiveProject: activeProject !== null && !showProviderSubagentBar,
      isGitRepo,
      showEnvironmentIndicator: showComposerEnvironmentIndicator,
    });
  const terminalShortcutLabelOptions = {
    context: {
      terminalFocus: true,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
    },
  };
  const toggleTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.toggle",
    terminalShortcutLabelOptions,
  );
  const splitTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.split",
    terminalShortcutLabelOptions,
  );
  const splitTerminalVerticalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.splitVertical",
    terminalShortcutLabelOptions,
  );
  const newTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.new",
    terminalShortcutLabelOptions,
  );
  const closeTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.close",
    terminalShortcutLabelOptions,
  );

  const {
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    onAutoEnvironmentStable,
    autoEnvironmentLabel,
    isEnvironmentChanging,
    readPendingEnvironmentChange,
    onEnvironmentChangeStable,
  } = useDraftEnvironmentRouting({
    draftId,
    draftThread,
    envLocked,
    automaticEnvironment,
    logicalProjectEnvironments,
    environmentById,
    providersByEnvironment,
    loadBalancingSettings,
    referencedThreadContexts,
    activeProviderInstanceId,
    selectedProvider,
    composerHasAttachments,
    activeProjectKey,
    activeProjectIsScratch,
    projectGroupingSettings,
    sendInFlightRef,
  });

  const { focusComposer: focusComposerStable, scheduleComposerFocus: scheduleComposerFocusStable } =
    useComposerFocus(composerRef);
  const canInterruptRunningThread =
    canOperateThread && deriveCanInterruptRunningThread(activeThread !== undefined, activeRuntime);
  const onInterrupt = async () => {
    if (
      !activeThread ||
      !readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const result = await interruptThreadTurn({
      environmentId,
      input: { threadId: activeThread.id },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThread.id,
        thrownErrorMessage(error, messages) ?? gt`Failed to interrupt the current turn.`,
      );
    }
  };
  const onInterruptStable = useStableCallback(onInterrupt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listener for the desktop snapshot event that focuses the composer
  useEffect(
    () => (embedded || poppedOut ? undefined : subscribeSnapShotComposerFocus(focusComposerStable)),
    [embedded, poppedOut, focusComposerStable],
  );
  const insertArtifactTemplate = (template: CodexArtifactTemplate) => {
    const composer = composerRef.current;
    if (!composer) return;

    const currentDraft = composer.getSendContext().prompt;
    const prompt = codexArtifactTemplatePromptToAppend(currentDraft, template);
    if (prompt !== null && !composer.insertTextAtEnd(prompt, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
      return;
    }
    scheduleComposerFocusStable();
  };
  const insertArtifactTemplateStable = useStableCallback(insertArtifactTemplate);
  const sendAppMessage = async (text: string) => {
    if (!isServerThread || activeThreadId === null) {
      throw new Error(gt`Messages from apps need a started thread.`);
    }
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: activeThreadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error(gt`Could not send the app's message.`);
    }
  };
  const sendAppMessageStable = useStableCallback(sendAppMessage);
  const queuedRunsControlRef = useRef<QueuedRunsControlHandle>(null);
  const steerNextQueuedMessage = (repeat = false) =>
    routeKind !== "draft" && queuedRunsControlRef.current?.steerNext(repeat) === true;
  const steerNextQueuedMessageStable = useStableCallback(steerNextQueuedMessage);

  const {
    activateTerminalInSurface,
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    closeSurfaceTerminals,
    closeTerminalInSurface,
    lastInvokedScriptByProjectId,
    runProjectScriptStable,
    runShellCommandStable,
    splitTerminalSurface,
    setTerminalOpenStable,
    toggleTerminalVisibilityStable,
    shortcuts: terminalShortcuts,
  } = useChatTerminalActions({
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setThreadError,
  });
  const {
    saveProjectScript: saveProjectScriptStable,
    updateProjectScript: updateProjectScriptStable,
    deleteProjectScript: deleteProjectScriptStable,
  } = useProjectScriptEditing({
    environmentId,
    project: activeProject,
    settings,
  });
  const canOperatePreview = useEnvironmentScope(
    activeThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const createGitHubPullRequestSurface = () => {
    if (!githubPullRequest) return;
    openGitHubPullRequestSurface(githubPullRequest.url);
  };
  const createGitHubPullRequestSurfaceStable = useStableCallback(createGitHubPullRequestSurface);
  const openNewTabPage = (container: WorkspaceTabContainer) => {
    if (!activeThreadRef) return;
    const store = useRightPanelStore.getState();
    store.open(activeThreadRef, "new-tab");
    store.moveSurface(activeThreadRef, "new-tab", {
      container,
      index: Number.MAX_SAFE_INTEGER,
    });
  };
  const openNewTabPageStable = useStableCallback(openNewTabPage);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop new-tab event for this workspace
  useEffect(() => {
    const openNewMainTab = () => openNewTabPageStable("main");
    window.addEventListener(NEW_WORKSPACE_TAB_EVENT, openNewMainTab);
    return () => window.removeEventListener(NEW_WORKSPACE_TAB_EVENT, openNewMainTab);
  }, [openNewTabPageStable]);
  const shownPreviewMiniPlayer =
    activeThreadRef &&
    activePreviewMiniPlayer &&
    (activePreviewMiniPlayer.source.kind === "device" || canOperatePreview)
      ? activePreviewMiniPlayer
      : null;
  const canvasPreview = useThreadPreviewCanvasSource(activeThreadRef, shownPreviewMiniPlayer);
  const detailsCardThread = embedded ? null : activeThreadRef;
  const threadPanelInlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, detailsCardThread, "inline"),
  );
  // Selects only the mode, so canvas resizes rerender the chat view only when the
  // card switches presentation.
  const threadPanelPresentation = useStore(
    chatCanvasStore,
    (state) =>
      resolveChatCanvasModel({
        measurements: selectCanvasMeasurements(state, rightPanelOpen),
        detailsCardMeasurement: state.detailsCardMeasurement,
        threadRef: detailsCardThread,
        preview: canvasPreview,
        detailsCardInlineOpen: threadPanelInlineOpen,
      }).detailsCardMode,
  );
  const threadPanelOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(
      state.threadPanelVisibilityByThreadKey,
      activeThreadRef,
      threadPanelPresentation,
    ),
  );
  const supportsThreadPullRequests = serverConfig !== null;
  const visiblePullRequests = visibleThreadPullRequests(
    (activeThreadShell ?? activeThread)?.pullRequests ?? [],
  );
  const visiblePullRequestCount = visiblePullRequests.length;
  const pullRequestsSurfaceAvailable =
    isServerThread && supportsThreadPullRequests && visiblePullRequestCount > 0;
  const linkedItemsSurfaceAvailable =
    pullRequestsSurfaceAvailable ||
    (isServerThread && (activeThreadShell?.issues?.length ?? 0) > 0);
  const { eligible: projectedSubagents, rolledBackOnlyChildThreadIds } =
    partitionProjectionSubagents(serverProjection);
  const pendingSubagentTasks = (activeThreadShell?.pendingBackgroundTasks ?? []).flatMap((task) =>
    task.kind === "subagent" ? [task] : [],
  );
  // The shell carries server PR updates even while thread detail is still loading.
  const activeThreadMetadata = activeThreadShell ?? activeThread;
  const subagentsOwnerRef = isServerThread && !embedded ? activeThreadRef : null;
  const rawChildSubagentShells = useDescendantSubagentShells(subagentsOwnerRef);
  const childSubagentShells = filterNonRolledBackSubagentShells(
    rawChildSubagentShells,
    rolledBackOnlyChildThreadIds,
  );
  const reopenedRemoteTasks = useReopenedRemoteTasks(subagentsOwnerRef);
  const hasActiveSubagents = hasActiveFamilySubagents({
    projectedSubagents,
    pendingSubagentTasks,
    runningSubagentCount: activeThreadShell?.runningSubagentCount ?? 0,
    childSubagentShells,
    reopenedRemoteTaskIds: reopenedRemoteTasks,
  });
  const subagentsSurfaceAvailable =
    isServerThread &&
    activeThreadId !== null &&
    (pendingSubagentTasks.length > 0 ||
      (activeThreadShell?.runningSubagentCount ?? 0) > 0 ||
      hasAnyThreadSubagents({
        currentThreadId: activeThreadId,
        projection: serverProjection,
        shells: childSubagentShells,
      }));
  // Built only from hook outputs that keep their identity, so the compiler reuses the map and
  // timeline rows skip a render each time this view does.
  let subagentRequests: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
  if (rawChildSubagentShells.length > 0) {
    const runs = serverProjection?.runs;
    const subagents = serverProjection?.subagents;
    const rolledBack = partitionProjectionSubagents(
      runs && subagents ? { runs, subagents } : null,
    ).rolledBackOnlyChildThreadIds;
    const next = new Map<ThreadId, "approval" | "user_input">();
    for (const shell of filterNonRolledBackSubagentShells(rawChildSubagentShells, rolledBack)) {
      const request = subagentRequest(shell);
      if (request) next.set(shell.id, request);
    }
    if (next.size > 0) subagentRequests = next;
  }
  const subagentsTabStatus = [...(subagentRequests?.values() ?? [])].includes("approval")
    ? ("approval" as const)
    : subagentRequests !== undefined
      ? ("user_input" as const)
      : hasActiveSubagents
        ? ("running" as const)
        : null;
  const proactiveSubagents =
    isServerThread && !embedded
      ? deriveProactiveSubagentsKey({
          subagents: projectedSubagents,
          childSubagentShells,
          reopenedRemoteTaskIds: reopenedRemoteTasks,
        })
      : { key: null, activeKey: null };
  // The thread's own change request, placed against the project it belongs to. Without a
  // project there is nothing to resolve it against, so the caller falls back to the browser.
  const activeProjectRepository = sourceControlClients.repositorySelector(
    activeProject?.repositoryIdentity,
  );
  const {
    linked: linkedThreadPullRequest,
    linkedKey: linkedThreadPullRequestKey,
    hasDetail: hasLinkedPullRequestDetail,
    persistedStatus: persistedLinkedThreadPullRequestStatus,
    replacement: replacementLinkedThreadPullRequest,
  } = useThreadLinkedPullRequest({
    serverThreadRef: isServerThread ? activeThreadRef : null,
    environmentId: activeThreadRef?.environmentId ?? null,
    persisted: isServerThread
      ? (activeThreadShell?.linkedPullRequest ?? activeThread?.linkedPullRequest ?? null)
      : (activeThread?.linkedPullRequest ?? null),
    projectId: activeProject?.id ?? null,
    projectRepository: activeProjectRepository,
    threadBranch: activeThread?.branch ?? null,
    gitStatus: gitStatusQuery.data ?? null,
    pullRequests: activeThreadMetadata?.pullRequests,
    branchPullRequest: activeThreadMetadata?.branchPullRequest,
  });
  const threadRepository = linkedThreadPullRequest?.repository ?? activeProjectRepository;
  const activeThreadPr =
    replacementLinkedThreadPullRequest !== null
      ? (gitStatusQuery.data?.pr ?? null)
      : (persistedLinkedThreadPullRequestStatus?.pr ??
        (linkedThreadPullRequest === null && gitStatusQuery.data?.refName === activeThread?.branch
          ? (gitStatusQuery.data?.pr ?? null)
          : null));
  const proactivePullRequestsKey = pullRequestsSurfaceAvailable
    ? JSON.stringify(
        visiblePullRequests.map((link) => [link.host, link.repository, link.number]).sort(),
      )
    : linkedThreadPullRequestKey;
  const activeRunningTurnId = activeRuntime?.activeRunId ?? null;
  useProactivePanels({
    threadRef: isServerThread && !embedded ? activeThreadRef : null,
    enabled: settings.proactivePanelsEnabled && !shouldUsePlanSidebarSheet && !embedded,
    poppedOut,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    latestRun: activeLatestRun,
    latestRunSettled,
    turnDiffSummaries,
    isGitRepo: gitStatusQuery.data?.isRepo,
    linkedPullRequest: linkedThreadPullRequest,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
    subagentsKey: proactiveSubagents.key,
    activeSubagentsKey: proactiveSubagents.activeKey,
    hasActiveSubagents,
    onDiffPanelOpen,
  });
  const cleanupRightPanelSurfaces = (surfaces: readonly RightPanelSurface[]) => {
    if (!activeThreadRef) return;
    for (const surface of surfaces) {
      // Without preview access only the local surface goes away. The
      // server record is in-memory bookkeeping, not a live view, and stays
      // listed until a client with the scope closes it or the server restarts.
      if (
        canOperatePreview &&
        (surface.kind === "preview" || surface.kind === "linear" || surface.kind === "github-pr") &&
        surface.resourceId
      ) {
        void closePreviewSession({
          closePreview,
          snapshot: activePreviewState.sessions[surface.resourceId] ?? null,
          tabId: surface.resourceId,
          threadRef: activeThreadRef,
        });
      }
      if (
        surface.kind === "thread" &&
        canOperateThread &&
        readThreadShell(scopeThreadRef(activeThreadRef.environmentId, surface.threadId))?.lineage
          .sideChat === true
      ) {
        void deleteUnusedSideChat({
          environmentId: activeThreadRef.environmentId,
          input: { threadId: surface.threadId, onlyIfUnused: true },
        });
      }
      closeSurfaceTerminals(surface);
    }
  };
  const openLinearUrl = (url: string) => {
    if (!activeThreadRef || !canOperatePreview || !browserAvailable) return;
    openLinearUrlInPanel(activeThreadRef, url);
  };
  const createLinearSurface = () => openLinearUrl(linkedLinearIssueUrl);
  const createLinearSurfaceStable = useStableCallback(createLinearSurface);
  const openLinearUrlStable = useStableCallback(openLinearUrl);
  const syncActivePreviewSurface = () => {
    if (!activeThreadRef) return;
    const nextActiveSurface = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      activeThreadRef,
    );
    if (
      (nextActiveSurface?.kind === "preview" ||
        nextActiveSurface?.kind === "linear" ||
        nextActiveSurface?.kind === "github-pr") &&
      nextActiveSurface.resourceId
    ) {
      setActivePreviewTab(activeThreadRef, nextActiveSurface.resourceId);
    }
  };
  const finishRightPanelSurfaceClose = (surfaces: readonly RightPanelSurface[]) => {
    if (!activeThreadRef) return;
    const store = useRightPanelStore.getState();
    const activeId = selectThreadRightPanelState(
      store.byThreadKey,
      activeThreadRef,
    ).activeSurfaceId;
    const ordered = surfaces.toSorted(
      (left, right) => Number(left.id === activeId) - Number(right.id === activeId),
    );
    for (const surface of ordered) {
      store.closeSurface(activeThreadRef, surface.id);
      cleanupRightPanelSurfaces([surface]);
    }
    syncActivePreviewSurface();
    focusPanelTerminalAfterClose(activeThreadRef, activeId);
  };
  const terminalLabelFor = (terminalId: string) =>
    activeTerminalLabelsById.get(terminalId) ?? getTerminalLabel(terminalId, messages);
  const closeAfterTerminalConfirmation = (
    surfaces: readonly RightPanelSurface[],
    close: () => void,
  ) => {
    if (!activeThreadRef) return;
    const labels = readEnvironmentScope(activeThreadRef.environmentId, AuthTerminalOperateScope)
      ? surfaces.flatMap((surface) =>
          surface.kind === "terminal"
            ? [
                surface.activeTerminalId,
                ...surface.terminalIds.filter(
                  (terminalId) => terminalId !== surface.activeTerminalId,
                ),
              ].map(terminalLabelFor)
            : [],
        )
      : [];
    const [first, ...rest] = labels;
    if (first === undefined) {
      close();
      return;
    }
    void confirmTerminalClose([first, ...rest], view).then((confirmed) => {
      if (confirmed) close();
    });
  };
  const closeRightPanelSurface = (surface: RightPanelSurface) => {
    if (isNonClosableSurface(surface)) return;
    closeAfterTerminalConfirmation([surface], () => finishRightPanelSurfaceClose([surface]));
  };
  const closeRightPanelSurfaceStable = useStableCallback(closeRightPanelSurface);
  const closeActiveRightPanelSurfaceStable = useStableCallback(() => {
    if (activeRightPanelSurface) closeRightPanelSurface(activeRightPanelSurface);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to embedded browser close requests
  useEffect(() => {
    const preview = window.desktopBridge?.preview;
    if (!preview || !resolvePreviewRuntimeTabId) return;
    return preview.onCloseTabRequested((runtimeTabId) => {
      const surface = [...rightPanelState.mainSurfaces, ...rightPanelState.surfaces].find(
        (entry) =>
          (entry.kind === "preview" || entry.kind === "linear" || entry.kind === "github-pr") &&
          entry.resourceId !== null &&
          resolvePreviewRuntimeTabId(entry.resourceId) === runtimeTabId,
      );
      if (surface) closeRightPanelSurfaceStable(surface);
    });
  }, [
    closeRightPanelSurfaceStable,
    resolvePreviewRuntimeTabId,
    rightPanelState.mainSurfaces,
    rightPanelState.surfaces,
  ]);
  const settleChatAndOpenNewThread = () => {
    if (!isServerThread || !activeThreadRef || !activeProjectRef) return;
    const threadKey = scopedThreadKey(activeThreadRef);
    if (chatCloseInFlightThreadKeyRef.current === threadKey) return;
    chatCloseInFlightThreadKeyRef.current = threadKey;

    void (async () => {
      let didSettle = false;
      try {
        const result = await settleThread(activeThreadRef);
        if (result._tag === "Success") {
          // A chat switch made while the command was in flight wins. Do not
          // pull the user back into a fresh draft for a thread they left.
          if (activeThreadKeyRef.current === threadKey) {
            didSettle = true;
            await handleNewThread(activeProjectRef);
          }
        } else if (!isAtomCommandInterrupted(result)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: chatActionErrorMessage(squashAtomCommandFailure(result)),
            }),
          );
        }
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: didSettle ? gt`Failed to open new thread` : gt`Failed to settle thread`,
            description: chatActionErrorMessage(error),
          }),
        );
      }
      if (chatCloseInFlightThreadKeyRef.current === threadKey) {
        chatCloseInFlightThreadKeyRef.current = null;
      }
    })();
  };
  const closeActiveWorkspaceTab = (container: WorkspaceTabContainer) => {
    const surface =
      container === "panel" && rightPanelOpen ? selectedRightPanelSurface : activeMainSurface;
    if (!surface) {
      if (container === "main") settleChatAndOpenNewThread();
      return;
    }
    closeRightPanelSurface(surface);
  };
  const closeActiveWorkspaceTabStable = useStableCallback(closeActiveWorkspaceTab);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop close-tab event for this workspace
  useEffect(() => {
    const closeActiveTab = () => closeActiveWorkspaceTabStable(activeWorkspaceContainerRef.current);
    window.addEventListener(CLOSE_WORKSPACE_TAB_EVENT, closeActiveTab);
    return () => window.removeEventListener(CLOSE_WORKSPACE_TAB_EVENT, closeActiveTab);
  }, [closeActiveWorkspaceTabStable]);
  const surfacesInContainerOf = (surface: RightPanelSurface): readonly RightPanelSurface[] =>
    rightPanelState.mainSurfaces.some((entry) => entry.id === surface.id)
      ? rightPanelState.mainSurfaces
      : rightPanelState.surfaces;
  const closeOtherRightPanelSurfaces = (surface: RightPanelSurface) => {
    if (!activeThreadRef) return;
    const surfaces = surfacesInContainerOf(surface).filter(
      (entry) => entry.id !== surface.id && !isNonClosableSurface(entry),
    );
    if (surfaces.length === 0) return;
    closeAfterTerminalConfirmation(surfaces, () => {
      for (const entry of surfaces) {
        useRightPanelStore.getState().closeSurface(activeThreadRef, entry.id);
      }
      cleanupRightPanelSurfaces(surfaces);
      useRightPanelStore.getState().activateSurface(activeThreadRef, surface.id);
      syncActivePreviewSurface();
    });
  };
  const closeOtherRightPanelSurfacesStable = useStableCallback(closeOtherRightPanelSurfaces);
  const closeRightPanelSurfacesToRight = (surface: RightPanelSurface) => {
    if (!activeThreadRef) return;
    const containerSurfaces = surfacesInContainerOf(surface);
    const surfaceIndex = containerSurfaces.findIndex((entry) => entry.id === surface.id);
    if (surfaceIndex < 0) return;
    const surfaces = containerSurfaces
      .slice(surfaceIndex + 1)
      .filter((entry) => !isNonClosableSurface(entry));
    if (surfaces.length === 0) return;
    closeAfterTerminalConfirmation(surfaces, () => {
      for (const entry of surfaces) {
        useRightPanelStore.getState().closeSurface(activeThreadRef, entry.id);
      }
      cleanupRightPanelSurfaces(surfaces);
      syncActivePreviewSurface();
    });
  };
  const closeRightPanelSurfacesToRightStable = useStableCallback(closeRightPanelSurfacesToRight);
  const closeAllRightPanelSurfaces = () => {
    if (!activeThreadRef) return;
    const surfaces = rightPanelState.surfaces.filter((entry) => !isNonClosableSurface(entry));
    if (surfaces.length === 0) return;
    closeAfterTerminalConfirmation(surfaces, () => {
      for (const surface of surfaces) {
        useRightPanelStore.getState().closeSurface(activeThreadRef, surface.id);
      }
      cleanupRightPanelSurfaces(surfaces);
    });
  };
  const closeAllRightPanelSurfacesStable = useStableCallback(closeAllRightPanelSurfaces);
  const closeAllMainSurfaces = () => {
    if (!activeThreadRef) return;
    const surfaces = rightPanelState.mainSurfaces;
    closeAfterTerminalConfirmation(surfaces, () => {
      for (const surface of surfaces) {
        useRightPanelStore.getState().closeSurface(activeThreadRef, surface.id);
      }
      cleanupRightPanelSurfaces(surfaces);
    });
  };
  const closeAllMainSurfacesStable = useStableCallback(closeAllMainSurfaces);
  const persistThreadSettingsForNextTurn = async (input: {
    threadId: ThreadId;
    createdAt: string;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }): Promise<AtomCommandResult<void, unknown>> => {
    if (!serverThread) {
      return AsyncResult.success(undefined);
    }

    let result: AtomCommandResult<void, unknown> = AsyncResult.success(undefined);
    const metadataUpdate = resolveThreadMetadataUpdateForNextTurn({
      currentModelSelection: serverThread.modelSelection,
      currentBranch: serverThread.branch,
      ...(input.branch ? { nextBranch: input.branch } : {}),
    });
    if (metadataUpdate) {
      result = mapAtomCommandResult(
        await updateThreadMetadata({
          environmentId,
          input: {
            threadId: input.threadId,
            ...metadataUpdate,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.runtimeMode !== serverThread.runtimeMode) {
      result = mapAtomCommandResult(
        await setThreadRuntimeMode({
          environmentId,
          input: {
            threadId: input.threadId,
            runtimeMode: input.runtimeMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.interactionMode !== serverThread.interactionMode) {
      result = mapAtomCommandResult(
        await setThreadInteractionMode({
          environmentId,
          input: {
            threadId: input.threadId,
            interactionMode: input.interactionMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
    }
    return result;
  };

  const {
    showScrollToBottom,
    timelineLiveFollowEnabled,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onTimelineFooterGrowStable,
    onIsAtEndChangeStable,
    anchorNewTurn,
    attachTimelineViewport,
    attachComposerOverlay: attachFollowComposerOverlay,
  } = useTimelineFollow({
    legendListRef,
    loadOldestHistory: serverThreadHistory.hasMoreHistory ? loadOldestTimelineHistory : undefined,
    composerTimelineInset,
    routeThreadKey,
    activeThreadKey,
    isServerThread,
    serverProjection,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    setTimelineAnchor,
  });

  useFocusComposerOnThreadOpen(
    activeThreadRef,
    workspaceLayoutElement,
    !embedded,
    terminalUiState.terminalOpen,
    isCoarsePointer ? ignoreComposerFocus : focusComposerStable,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener that refocuses the composer after the window regains focus on a fine pointer
  useEffect(() => {
    if (
      embedded ||
      !activeThread?.id ||
      terminalUiState.terminalOpen ||
      isMobileViewport ||
      isCoarsePointer
    ) {
      return;
    }
    let frame: number | null = null;
    const doc = view.document;
    let focusedOnBlur = doc.activeElement;
    const onWindowBlur = () => {
      focusedOnBlur = doc.activeElement;
    };
    const onWindowFocus = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      // Wait an extra frame after window focus so the composer treats focus as an expansion request.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (doc.querySelector("[data-mcp-app-fullscreen]") !== null) return;
          // Tab in from the browser toolbar focuses a new control; switching windows back
          // restores the old one, which still yields to the composer.
          const active = doc.activeElement;
          if (active !== focusedOnBlur && active?.matches(":focus-visible")) return;
          if (
            !isInSideChatPane(doc.activeElement) &&
            shouldRefocusComposerOnWindowFocus(doc.activeElement, doc.getSelection())
          ) {
            focusComposerStable();
          }
        });
      });
    };
    view.addEventListener("blur", onWindowBlur);
    view.addEventListener("focus", onWindowFocus);
    return () => {
      view.removeEventListener("blur", onWindowBlur);
      view.removeEventListener("focus", onWindowFocus);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [
    activeThread?.id,
    embedded,
    focusComposerStable,
    isCoarsePointer,
    isMobileViewport,
    terminalUiState.terminalOpen,
    view,
  ]);

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
    preparingWorktree: isPreparingWorktree,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeMessageCount === 0 &&
    activeThread.worktreePath === null &&
    !envLocked,
  );
  if (
    !canOverrideServerThreadEnvMode &&
    (pendingServerThreadEnvModeEntry !== null || pendingServerThreadBranchEntry !== null)
  ) {
    setPendingServerThreadEnvModeEntry(null);
    setPendingServerThreadBranchEntry(null);
  }
  const pendingServerThreadEnvMode =
    pendingServerThreadEnvModeEntry !== null &&
    pendingServerThreadEnvModeEntry.threadId === activeThread?.id
      ? pendingServerThreadEnvModeEntry.mode
      : null;
  const pendingServerThreadBranchEntryForThread =
    pendingServerThreadBranchEntry?.threadId === activeThread?.id
      ? pendingServerThreadBranchEntry
      : null;
  // Read here so the compiler caches the setter on the id alone: activeThreadId sits behind hook calls and the
  // thread object changes with every update, either of which rebuilds the details panel and overlay hosts.
  // The closure, not a stable wrapper: a checkout resolving after a thread switch must write its own thread.
  const pendingBranchThreadId = activeThread?.id ?? null;
  const setPendingServerThreadBranch = (branch: string | null) => {
    if (pendingBranchThreadId !== null) {
      setPendingServerThreadBranchEntry({ threadId: pendingBranchThreadId, branch });
    }
  };
  const envMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranchEntryForThread !== null
      ? pendingServerThreadBranchEntryForThread.branch
      : (activeThread?.branch ?? null);
  const newBranchName = isLocalDraftThread
    ? (draftThread?.newBranchName ?? "")
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadNewBranchNameByThreadId[activeThread?.id ?? ""] ?? "")
      : "";
  const startFromOrigin = isLocalDraftThread
    ? (draftThread?.startFromOrigin ?? false)
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadStartFromOriginByThreadId[activeThread?.id ?? ""] ??
        activeProjectSettings.settings.newWorktreesStartFromOrigin)
      : false;
  const worktreeRepositoryChoices = useWorktreeRepositoryChoices(activeProject, {
    revalidateOnReturn: isLocalDraftThread || canOverrideServerThreadEnvMode,
  });
  const workspaceModesOffered = offersWorkspaceModes({
    isScratchProject: activeProjectIsScratch,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  const rememberedWorktreeRepositories = useRememberedWorktreeRepositories(activeProject ?? null);
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  // Only a new thread's draft holds a choice; anything else leaves it to the server's default.
  const worktreeRepositories = resolveWorktreeRepositorySelection({
    choices: worktreeRepositoryChoices.choices,
    chosen: isLocalDraftThread
      ? (draftThread?.worktreeRepositories ?? rememberedWorktreeRepositories)
      : undefined,
  }).strategyRepositories;
  const localCheckoutBranchMismatch = isServerThread
    ? resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: envMode,
        activeWorktreePath,
        activeThreadBranch,
        currentGitBranch: gitStatusQuery.data?.refName ?? null,
      })
    : null;
  const publishComposerOverlayHeight = (height: number) => {
    const nextHeight = Math.ceil(height);
    if (nextHeight <= 0) return;
    if (composerTimelineInsetRef.current !== nextHeight) {
      composerTimelineInsetRef.current = nextHeight;
      setComposerTimelineInset(nextHeight);
    }
    // Reserve the expanded composer height for the terminal drawer and empty placeholder.
    // Keep it while the mobile strip collapses, but allow growth from approvals or tasks.
    // A hero overlay fills the pane, so reserve only its stack.
    const stack = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-stack="true"]',
    );
    const expandedComposerHeight =
      isDraftHeroState && stack ? Math.ceil(stack.getBoundingClientRect().height) : nextHeight;
    const mobileCollapsed = Boolean(
      stack?.querySelector('[data-chat-composer-mobile-collapsed="true"]'),
    );
    if (!mobileCollapsed) composerExpandedHeightRef.current = expandedComposerHeight;
    const reservedHeight = Math.max(composerExpandedHeightRef.current, expandedComposerHeight);
    if (composerReservedHeightRef.current !== reservedHeight) {
      composerReservedHeightRef.current = reservedHeight;
      setComposerReservedHeight(reservedHeight);
    }
    const mainSurface = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-main-surface="true"]',
    );
    const button =
      composerOverlayElement?.parentElement?.querySelector<HTMLElement>("[data-scroll-to-end]");
    const clearance =
      composerOverlayElement && mainSurface && button
        ? resolveScrollToEndClearance({
            overlayHeight: nextHeight,
            mainSurfaceTop: mainSurface.getBoundingClientRect().top,
            button: button.getBoundingClientRect(),
            attachments: Array.from(
              composerOverlayElement.querySelectorAll<HTMLElement>(
                '[data-composer-banner-surface="attached"]',
              ),
              (element) => element.getBoundingClientRect(),
            ),
          })
        : nextHeight;
    setScrollToEndClearance(clearance);
  };
  const publishComposerOverlayHeightStable = useStableCallback(publishComposerOverlayHeight);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the composer overlay element before paint for a new thread or composer mount
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;
    composerTimelineInsetRef.current = 0;
    composerReservedHeightRef.current = 0;
    composerExpandedHeightRef.current = 0;
    publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A thread switch or a composer mount/unmount must re-measure the overlay for the new timeline.
    activeThreadKey,
    composerMounted,
    composerOverlayElement,
    publishComposerOverlayHeightStable,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the composer overlay element's size before paint and publishes its height
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;

    const updateHeight = () => {
      publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
    };

    updateHeight();
    // The hero overlay fills the pane, so the composer's own growth only shows on its stack.
    const stack = isDraftHeroState
      ? composerOverlayElement.querySelector<HTMLElement>('[data-chat-composer-stack="true"]')
      : null;
    return observeResize(
      stack ? [composerOverlayElement, stack] : composerOverlayElement,
      updateHeight,
    );
  }, [
    composerOverlayElement,
    isDraftHeroState,
    publishComposerOverlayHeightStable,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The scroll-to-bottom button changes the overlay's height without resizing the observed node first.
    showScrollToBottom,
  ]);
  const handlePullRequestTabStatusChange = (surfaceId: string, status: PullRequestTabStatus) => {
    setPullRequestTabStatuses((current) => updatePullRequestTabStatus(current, surfaceId, status));
    const source = threadPullRequestRefreshSource({
      panel: status,
      thread: {
        repository: threadRepository,
        number: linkedThreadPullRequest?.number ?? activeThreadPr?.number ?? null,
        state: activeThreadPr?.state ?? null,
        linked: linkedThreadPullRequest !== null,
      },
    });
    if (source === null) {
      sidebarPrRefreshKeyRef.current = null;
      return;
    }
    const refreshKey = `${activeThreadKey}:vcs:${status.repository}#${status.number}:${status.state}`;
    if (sidebarPrRefreshKeyRef.current === refreshKey) return;
    sidebarPrRefreshKeyRef.current = refreshKey;
    if (activeThreadRef === null || gitCwd === null) return;
    void refreshVcsStatus({
      environmentId: activeThreadRef.environmentId,
      input: { cwd: gitCwd },
    }).then(() => {
      if (sidebarPrRefreshKeyRef.current === refreshKey) {
        sidebarPrRefreshKeyRef.current = null;
      }
    });
  };
  const readActiveThreadReferenceCopyTarget = useActiveCopyReferenceReader({
    panelRef: embedded ? null : activeThreadRef,
    workspaceRoot: gitCwd ?? activeProjectCwd ?? null,
    thread:
      activeThreadRef === null || !isServerThread
        ? null
        : {
            threadRef: activeThreadRef,
            title: activeThread?.title ?? "",
            pullRequests: activeThread?.pullRequests,
            linkedPullRequestUrl: linkedThreadPullRequest?.url ?? null,
          },
  });
  const copyActiveThreadReference = () => {
    const target = readActiveThreadReferenceCopyTarget();
    if (target === null) return;
    void copyActiveReference(target, { notifySuccess: true });
  };
  const copyActiveThreadReferenceStable = useStableCallback(copyActiveThreadReference);
  const pullRequestPanelTarget = activeThread
    ? threadPullRequestPanelTarget({
        projectId: activeThread.projectId,
        pullRequests: visiblePullRequests,
        linkedPullRequest: linkedThreadPullRequest,
        branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
      })
    : null;
  const {
    activateMainChatTabStable,
    activateRightPanelSurface,
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    addSubagentsSurfaceStable,
    applySurfaceActivationEffects,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurfaceStable,
    duplicateBrowserSurfaceStable,
    keepFileSurfaceStable,
    moveRightPanelSurfacesStable,
    onOpenToolDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    toggleRightPanelStable,
    toggleThreadPanelStable,
    shortcuts: rightPanelShortcuts,
  } = useRightPanelActions({
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    serverSettings: serverConfig?.settings ?? null,
    pullRequestPanelTarget,
    threadPanelPresentation,
    isServerThread,
    embedded,
    diffAvailable,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    rightPanelOpen,
    mainSurfaces: rightPanelState.mainSurfaces,
    activeWorkspaceContainerRef,
    supportsPullRequests,
    pullRequestsSurfaceAvailable: linkedItemsSurfaceAvailable,
    subagentsSurfaceAvailable,
    gitCwd,
    activeProjectCwd,
    onDiffPanelOpen,
  });
  const pullRequestSurfaceAvailable = supportsPullRequests && pullRequestPanelTarget !== null;
  const activateWorkspaceTabSwitcherItem = (item: WorkspaceTabSwitcherItem) => {
    setIsTabSwitcherVisible(false);
    setWorkspaceTabSwitcher(null);
    if (item.surface) {
      activateRightPanelSurface(item.surface);
    } else {
      activateMainChatTabStable();
    }
  };
  const activateWorkspaceTabSwitcherItemStable = useStableCallback(
    activateWorkspaceTabSwitcherItem,
  );
  // Ctrl+Tab tab switcher for the current chat's tabs. Opens only with two
  // or more tabs. With just the chat tab, the shortcut does nothing.
  const openOrAdvanceWorkspaceTabSwitcher = (direction: "next" | "previous"): boolean => {
    if (workspaceTabSwitcher) {
      setWorkspaceTabSwitcher({
        items: workspaceTabSwitcher.items,
        selectedIndex: adjacentWorkspaceTabIndex(
          workspaceTabSwitcher.items.length,
          workspaceTabSwitcher.selectedIndex,
          direction,
        ),
      });
      return true;
    }
    if (!activeThread) return false;
    const items = buildWorkspaceTabSwitcherItems({
      threadTitle: (surface) => {
        if (surface.kind !== "thread") return undefined;
        const shell = readThreadShell(scopeThreadRef(environmentId, surface.threadId));
        return shell === null ? undefined : threadTabTitle(shell);
      },
      chatTitle:
        activeThread.title.trim().length > 0
          ? activeThread.title
          : gt({ context: "fallback title of an untitled chat tab" })`Chat`,
      mainSurfaces: rightPanelState.mainSurfaces,
      panelSurfaces: rightPanelState.surfaces,
      previewSessions: activePreviewState.sessions,
      terminalLabelsById: activeTerminalLabelsById,
    });
    if (items.length < 2) return false;
    const currentTabId =
      rightPanelOpen && activeRightPanelSurface
        ? activeRightPanelSurface.id
        : (activeMainSurface?.id ?? MAIN_CHAT_TAB_ID);
    const currentIndex = Math.max(
      0,
      items.findIndex((item) => item.id === currentTabId),
    );
    setIsTabSwitcherVisible(false);
    setWorkspaceTabSwitcher({
      items,
      selectedIndex: adjacentWorkspaceTabIndex(items.length, currentIndex, direction),
    });
    return true;
  };
  const openOrAdvanceWorkspaceTabSwitcherStable = useStableCallback(
    openOrAdvanceWorkspaceTabSwitcher,
  );
  // Reveal the overlay only while Ctrl stays held; a quick tap commits first.
  const tabSwitcherOpen = workspaceTabSwitcher !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and clears the delay before showing the held-key tab switcher
  useEffect(() => {
    if (!tabSwitcherOpen) return;
    const timeoutId = window.setTimeout(() => setIsTabSwitcherVisible(true), 100);
    return () => window.clearTimeout(timeoutId);
  }, [tabSwitcherOpen]);
  const [tabSwitcherThreadKey, setTabSwitcherThreadKey] = useState(routeThreadKey);
  if (tabSwitcherThreadKey !== routeThreadKey) {
    setTabSwitcherThreadKey(routeThreadKey);
    setWorkspaceTabSwitcher(null);
    setIsTabSwitcherVisible(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs keyboard listeners for the active workspace tab switcher
  useEffect(() => {
    if (!workspaceTabSwitcher) return;
    const onWindowKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Control") return;
      event.preventDefault();
      event.stopPropagation();
      const selected = workspaceTabSwitcher.items[workspaceTabSwitcher.selectedIndex];
      if (selected) {
        activateWorkspaceTabSwitcherItemStable(selected);
      } else {
        setIsTabSwitcherVisible(false);
        setWorkspaceTabSwitcher(null);
      }
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setIsTabSwitcherVisible(false);
      setWorkspaceTabSwitcher(null);
    };
    window.addEventListener("keyup", onWindowKeyUp, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("keyup", onWindowKeyUp, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [activateWorkspaceTabSwitcherItemStable, workspaceTabSwitcher]);
  const tabDragSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const handleTabDragStart = (event: DragStartEvent) => {
    // A completed drag must not fire the click that follows pointerup.
    workspaceTabDragState.suppressClickAfterDrag = true;
    const surfaceId = String(event.active.id);
    setDraggingTabSurface(
      rightPanelState.surfaces.find((entry) => entry.id === surfaceId) ??
        rightPanelState.mainSurfaces.find((entry) => entry.id === surfaceId) ??
        null,
    );
  };
  const handleTabDragStartStable = useStableCallback(handleTabDragStart);
  const handleTabDragCancel = () => {
    setDraggingTabSurface(null);
  };
  const handleTabDragCancelStable = useStableCallback(handleTabDragCancel);
  const handleTabDragEnd = (event: DragEndEvent) => {
    setDraggingTabSurface(null);
    if (!activeThreadRef) return;
    const surfaceId = String(event.active.id);
    const surface =
      rightPanelState.surfaces.find((entry) => entry.id === surfaceId) ??
      rightPanelState.mainSurfaces.find((entry) => entry.id === surfaceId);
    if (!surface) return;
    const overData = event.over?.data.current as
      | {
          type?: string;
          container?: "panel" | "main";
          sortable?: { index?: number };
        }
      | undefined;
    const target = resolveWorkspaceTabDrop({
      overId: event.over ? String(event.over.id) : null,
      overContainer: overData?.type === "workspace-tab" ? (overData.container ?? null) : null,
      overIndex: typeof overData?.sortable?.index === "number" ? overData.sortable.index : -1,
      panelSurfaceCount: rightPanelState.surfaces.length,
      mainSurfaceCount: rightPanelState.mainSurfaces.length,
    });
    if (!target) return;
    const sourceContainer = rightPanelState.mainSurfaces.some((entry) => entry.id === surfaceId)
      ? "main"
      : "panel";
    useRightPanelStore.getState().moveSurface(activeThreadRef, surfaceId, target);
    // Cross-container drops activate the moved tab in its new container.
    if (sourceContainer !== target.container) {
      applySurfaceActivationEffects(surface);
    }
  };
  const handleTabDragEndStable = useStableCallback(handleTabDragEnd);

  const {
    acknowledgeActiveThreadWoke,
    activeBranchMismatchKey,
    attentionNow,
    workNow,
    childInputNow,
    goalNow,
    handleSwitchCheckoutToThread,
    handleSwitchCheckoutToThreadStable,
    isRestoringThreadBranch,
    onOpenRelatedThreadStable,
    sendStandaloneCommand,
    setBranchMismatchDismissTick,
    showBranchMismatchBanner,
    threadStatusLine,
    shortcuts: threadLifecycleShortcuts,
  } = useThreadLifecycle({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    canOperateThread,
    clientSettingsHydrated,
    activeThread,
    activeThreadId,
    activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    activeThreadKey,
    activeThreadShell,
    threadDriver: lockedProvider,
    activeLatestRun,
    limitRecoveryHoldsSnooze,
    activeProjectCwd,
    serverConfig,
    runtimeMode,
    isWorking,
    // A waiting run is checkpoint drain; Stop there reaches its background work.
    runIsLive: (isWorking && activeRuntime?.status !== "waiting") || phase === "connecting",
    pendingBackgroundTasks,
    hideSubagentBackgroundWork: isSwarmOrchestratorThread,
    turnItems: serverProjection?.turnItems ?? EMPTY_TURN_ITEMS,
    activePendingApproval,
    activePendingUserInput,
    localCheckoutBranchMismatch,
    gitStatusQuery,
    composerRef,
    composerDraftTarget,
    sendInFlightRef,
    setOptimisticUserMessages,
    setThreadError,
    clearUsageLimitsFor,
    beginLocalDispatch,
    resetLocalDispatch,
    scrollToEnd,
    persistThreadSettingsForNextTurn,
  });
  const activeThreadHasCompactableConversation = hasCompactableConversation({
    visibleTurnItems: serverVisibleTurnItems,
    hasMoreHistory: serverThreadHistory.hasMoreHistory,
    latestUserMessageAt: serverThread?.latestUserMessageAt ?? null,
  });
  const freshSessionAvailable =
    activeMessageCount > 0 && serverConfig?.environment.capabilities.freshContext === true;
  const freshSessionArmed = useFreshSessionArmed(routeThreadKey);
  const freshSessionPending = freshSessionAvailable && freshSessionArmed;
  const pendingHandoffSelection =
    (composerModelSelectionApplies ? composerSelectedModelSelection : null) ??
    composerThreadModelSelection;
  const pendingHandoffSelectionUsable = providerInstanceEntries.some(
    (entry) =>
      entry.instanceId === pendingHandoffSelection?.instanceId &&
      entry.enabled &&
      entry.isAvailable,
  );
  const pendingHandoff = usePendingHandoffRow(
    environmentId,
    providerEnvironmentId,
    gitCwd,
    serverProjection,
    pendingHandoffSelectionUsable ? pendingHandoffSelection : null,
    freshSessionPending,
  );
  const compactThreadUnavailable =
    !canOperateThread ||
    !activeThread ||
    !activeThreadHasCompactableConversation ||
    !activeProject ||
    !isServerThread ||
    !manualCompactionProviderAvailable ||
    isRevertingCheckpoint ||
    threadDetailLoading ||
    isPreparingWorktree ||
    activeEnvironmentUnavailable ||
    feedbackUploading ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0;
  // A typed /compact queues behind a running turn, so only the immediate compaction waits for idle.
  const compactDisabled = compactThreadUnavailable || isWorking || missingWorkspace !== null;
  // The context window is the current conversation's, so neither a handoff destination nor
  // the fresh session armed by /clear inherits it.
  const resumeCompactionDeadlineMs =
    activeContextWindow &&
    pendingHandoff === null &&
    !freshSessionPending &&
    resolveIdleCompaction(
      settings,
      activeProviderInstanceId ?? ProviderInstanceId.make("claudeAgent"),
    ) !== "off" &&
    !resumeCompactionPermanentlyDismissed &&
    !nativeResumeCompactionDismissed &&
    !compactDisabled &&
    !hasHeldQueuedRuns &&
    multipleModelSelections === null
      ? resumeCompactionAvailableAtMs({
          provider: selectedProvider,
          usedTokens: activeContextWindow.usedTokens,
          updatedAt: activeContextWindow.updatedAt,
          promptCacheTtlMs: activeThreadLiveTokenUsage?.promptCacheTtlMs,
        })
      : null;
  const resumeCompactionAvailable = useDeadlinePassed(resumeCompactionDeadlineMs);
  const resumeCompactionTokens =
    activeContextWindow && resumeCompactionAvailable ? activeContextWindow.usedTokens : null;
  const [fullHistoryThreadKeys, setFullHistoryThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const keepFullHistory = fullHistoryThreadKeys.has(routeThreadKey);
  const setKeepFullHistory = (threadKey: string, keep: boolean) => {
    setFullHistoryThreadKeys((current) => {
      if (current.has(threadKey) === keep) return current;
      const next = new Set(current);
      if (keep) next.add(threadKey);
      else next.delete(threadKey);
      return next;
    });
  };
  // While a question, approval or queued edit owns the composer, its text belongs to that, not the next send.
  const freshSessionCommandAvailable =
    freshSessionAvailable &&
    activePendingApproval === null &&
    pendingUserInputs.length === 0 &&
    !queuedRunEdit.isEditing;
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const composerSendHeld = useComposerSendHeld(composerDraftTargetKey);
  const cancelHeldSendStable = useStableCallback(() => {
    cancelHeldComposerSend(composerDraftTargetKey);
    focusComposerStable();
  });
  const toggleKeepFullHistory = () => {
    cancelHeldComposerSend(composerDraftTargetKey);
    setKeepFullHistory(routeThreadKey, !keepFullHistory);
  };
  const toggleKeepFullHistoryStable = useStableCallback(toggleKeepFullHistory);
  const armFreshSessionStable = useStableCallback(() => armFreshSession(routeThreadKey));
  const handleRestoreThreadBranch = () => {
    if (!canWriteSourceControl) return;
    if (gitStatusQuery.data?.hasWorkingTreeChanges) {
      if (activeThreadKey !== null) openBranchRestoreConfirm(activeThreadKey);
      return;
    }
    void handleSwitchCheckoutToThread();
  };
  const handleRestoreThreadBranchStable = useStableCallback(handleRestoreThreadBranch);
  const feedbackBannerItems = feedbackSubmissions.flatMap((submission) => {
    const item = feedbackBannerItem(
      submission,
      () => {
        setFeedbackSubmissionsByThreadKey((current) => ({
          ...current,
          [routeThreadKey]: (current[routeThreadKey] ?? []).filter(
            (entry) => entry.id !== submission.id,
          ),
        }));
      },
      messages,
    );
    return item ? [item] : [];
  });
  const limitRecoveryBanner = useUsageLimitRecoveryBannerItem(
    limitRecoveryRun !== null && activeThreadShell !== null
      ? {
          runId: limitRecoveryRun.runId,
          errorCode: serverRuntime?.lastErrorCode ?? null,
          resetAt: serverRuntime?.usageLimitResetAt ?? null,
          stoppedAt: limitRecoveryRun.completedAt ?? activeThreadShell.updatedAt,
          settled: activeThreadShell.settledOverride === "settled",
          requestPending: pendingApprovals.length > 0 || pendingUserInputs.length > 0,
          recovery: activeThreadShell.limitRecovery ?? null,
          snoozedUntil: activeThreadShell.snoozedUntil,
          timestampFormat,
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: activeThreadShell.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
        }
      : null,
    messages,
  );
  const threadHandoffBannerItem = useThreadHandoffBannerItem(activeThreadShell);
  const composerBannerItems = (() => {
    const handoffItems = threadHandoffBannerItem === null ? [] : [threadHandoffBannerItem];
    const fallbackSelection = draftFallback?.selection;
    const defaultSelection =
      draftDefaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(
        providerStatuses,
        settings,
        draftThread?.projectId ?? null,
      );
    const fallback =
      !isServerThread &&
      multipleModelSelections === null &&
      !composerModelSelectionExplicit &&
      draftFallback?.fallback &&
      (!composerSelectedModelSelection ||
        (composerSelectedModelSelection.instanceId === fallbackSelection?.instanceId &&
          composerSelectedModelSelection.model === fallbackSelection?.model))
        ? draftFallback.fallback
        : null;
    const fallbackWindow = fallback
      ? `${fallback.provider.instanceId}:${fallback.resetsAt ?? ""}`
      : null;
    const fallbackItems: ComposerBannerStackItem[] =
      fallback &&
      fallbackSelection &&
      defaultSelection &&
      fallbackWindow !== dismissedFallbackWindow
        ? [
            modelFallbackBannerItem(
              {
                fallbackModelName:
                  providerStatuses
                    .find((provider) => provider.instanceId === fallbackSelection.instanceId)
                    ?.models.find((model) => model.slug === fallbackSelection.model)?.name ??
                  fallbackSelection.model,
                defaultProviderName: fallback.provider.displayName ?? fallback.provider.driver,
                defaultModelName:
                  fallback.provider.models.find((model) => model.slug === defaultSelection.model)
                    ?.name ?? defaultSelection.model,
                resetsAt: fallback.resetsAt,
                timestampFormat,
                onUseDefault: () =>
                  onProviderModelSelectStable(defaultSelection.instanceId, defaultSelection.model),
                onDismiss: () => setDismissedFallbackWindow(fallbackWindow),
              },
              messages,
            ),
          ]
        : [];
    const limitRecoveryItems = limitRecoveryBanner === null ? [] : [limitRecoveryBanner];
    const extensionStatusBanner = extensionStatusBannerItem(
      deriveProviderExtensionStatuses(serverProjection),
    );
    const extensionStatusItems = extensionStatusBanner === null ? [] : [extensionStatusBanner];
    const usageLimitsItems = usageLimitsBanner === null ? [] : [usageLimitsBanner];
    const projectCloneItems = projectCloneBannerItem === null ? [] : [projectCloneBannerItem];
    // An approval's feedback goes to that approval; the armed session waits for the next message.
    const freshSessionItems =
      freshSessionPending && activePendingApproval === null
        ? [freshSessionBannerItem(() => disarmFreshSession(routeThreadKey), messages)]
        : [];
    const heldSendItems = composerSendHeld
      ? [
          heldComposerSendBannerItem(
            { draftTarget: composerDraftTarget, onCancel: cancelHeldSendStable },
            messages,
          ),
        ]
      : [];
    if (!localCheckoutBranchMismatch || !showBranchMismatchBanner || !activeBranchMismatchKey) {
      return [
        ...feedbackBannerItems,
        ...fallbackItems,
        ...limitRecoveryItems,
        ...extensionStatusItems,
        ...usageLimitsItems,
        ...projectCloneItems,
        ...freshSessionItems,
        ...heldSendItems,
        ...systemComposerBannerItems,
        ...handoffItems,
      ];
    }
    return [
      ...feedbackBannerItems,
      ...fallbackItems,
      ...limitRecoveryItems,
      ...extensionStatusItems,
      ...usageLimitsItems,
      ...projectCloneItems,
      ...freshSessionItems,
      ...heldSendItems,
      ...systemComposerBannerItems,
      ...handoffItems,
      branchMismatchBannerItem(
        {
          mismatchKey: activeBranchMismatchKey,
          mismatch: localCheckoutBranchMismatch,
          restoreDisabled: !canWriteSourceControl || isRestoringThreadBranch,
          restoring: isRestoringThreadBranch,
          onRestore: handleRestoreThreadBranchStable,
          onDismiss: () => {
            dismissBranchMismatchForSession(activeBranchMismatchKey);
            setBranchMismatchDismissTick((tick) => tick + 1);
          },
        },
        messages,
      ),
    ];
  })() as ComposerBannerStackItem[];

  const getShortcutContext = (target?: EventTarget | null) => {
    // Each window has its own focus: a thread pop-out's terminal and panel are in its window.
    const activeElement = ownerDocument.activeElement;
    const eventTarget = target === undefined ? activeElement : target;
    return {
      terminalFocus: getTerminalFocusOwner(ownerDocument) !== null,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
      previewFocus: isPreviewFocused(ownerDocument),
      browserFocus: isBrowserTabFocused(ownerDocument),
      previewOpen: previewPanelOpen,
      rightPanelOpen,
      editableFocus: isEditableFocused(eventTarget),
      modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
      composerFocus:
        activeElement?.getAttribute("data-testid") === "composer-editor" &&
        isInSideChatPane(activeElement) === embedded,
      draftThreadRoute: routeKind === "draft",
      turnRunning: phase === "running" || phase === "connecting",
      // A queued-message edit, question answer, active dictation, or resolving attachment owns the composer.
      composerEmpty:
        !queuedRunEdit.isEditing &&
        pendingUserInputs.length === 0 &&
        !composerDraftHasNonPromptContent(
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        ) &&
        countPreparingComposerImages(composerDraftTargetKey) === 0 &&
        !pendingDraftWork.has(composerDraftTargetKey) &&
        !(composerRef.current?.isVoiceInputActive() ?? false) &&
        promptRef.current.trim().length === 0,
      composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
      isWeb: !isElectron,
      isDesktop: isElectron,
    };
  };
  const getShortcutContextStable = useStableCallback(getShortcutContext);
  const retainedSkillMentions = useAtomValue(serverEnvironment.skillMentionsAtom(environmentId));
  const timelineSkills = activeProviderStatus
    ? resolveProviderMentionSkillsForCwd(activeProviderStatus, gitCwd, retainedSkillMentions)
    : EMPTY_PROVIDER_SKILLS;
  const threadFindEnabled = isServerThread && serverConfig?.threadFind === true;
  const isThreadFindActive = useThreadFindOpen(activeThreadRef, threadFindEnabled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals the chat tab when the find store requests focus
  useEffect(
    () =>
      threadFindStoreOf(view).subscribe((state, previous) => {
        if (state.threadKey !== null && state.focusRequestId !== previous.focusRequestId) {
          activateMainChatTabStable();
        }
      }),
    [activateMainChatTabStable, view],
  );
  const openThreadFindStable = useStableCallback((threadRef: ScopedThreadRef) => {
    if (threadFindEnabled && scopedThreadKey(threadRef) === activeThreadKey) {
      openThreadFind(activeThreadKey);
    }
  });

  const interceptWorkspaceTabShortcut = (event: KeyboardEvent) => {
    const panelContainer =
      event.target instanceof Element &&
      event.target.closest("[data-right-panel-tabbar], [data-right-panel-surface-content]") !==
        null;
    if (isCloseWorkspaceTabShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        closeActiveWorkspaceTabStable(
          panelContainer ? "panel" : activeWorkspaceContainerRef.current,
        );
      }
      return true;
    }
    if (!activeThreadId || isCommandPaletteOpen() || !isNewWorkspaceTabShortcut(event)) {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    openNewTabPageStable(panelContainer ? "panel" : "main");
    return true;
  };
  const turnNavigationRef = useRef<TimelineTurnNavigation>(null);
  const findStepRef = useChatShortcuts({
    enabled: activeThreadId !== null && !backgroundThread,
    embedded,
    composerElement: composerOverlayElement,
    keybindings,
    scriptKeybindings,
    getShortcutContext,
    threadFindActive: isThreadFindActive,
    intercept: interceptWorkspaceTabShortcut,
    threadFindKey: threadFindEnabled ? activeThreadKey : null,
    composerRef,
    branchToolbarRef,
    closeThreadFind: () => {
      if (activeThreadKey !== null) closeThreadFindIn(activeThreadKey);
      focusComposerStable();
    },
    commands: {
      ...terminalShortcuts,
      ...rightPanelShortcuts,
      ...threadLifecycleShortcuts,
      "rightPanel.close": ({ event }) => {
        if (!activeRightPanelSurface) return false;
        if (!event.repeat) closeActiveRightPanelSurfaceStable();
      },
      "thread.copyReference": ({ event }) => {
        if (!event.repeat) copyActiveThreadReference();
      },
      "thread.previousTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("previous") === true,
      "thread.nextTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("next") === true,
      "chat.find": () => {
        if (
          activeMainSurface !== null ||
          !isServerThread ||
          serverConfig?.threadFind !== true ||
          activeThreadKey === null
        ) {
          return false;
        }
        openThreadFind(activeThreadKey);
      },
      "rightPanel.nextTab": () => {
        openOrAdvanceWorkspaceTabSwitcherStable("next");
      },
      "rightPanel.previousTab": () => {
        openOrAdvanceWorkspaceTabSwitcherStable("previous");
      },
      "composer.cycleHost": ({ event }) => {
        if (!canChangeEnvironment) return false;
        if (event.repeat) return;
        const currentId = readPendingEnvironmentChange()?.environmentId ?? environmentId;
        const index = logicalProjectEnvironments.findIndex(
          (env) => env.environmentId === currentId,
        );
        const next = logicalProjectEnvironments[(index + 1) % logicalProjectEnvironments.length];
        if (next) onEnvironmentChangeStable(next.environmentId);
      },
      "thread.steerQueuedMessage": ({ event }) => {
        if (event.isComposing || event.keyCode === 229) return false;
        // Leave Ctrl+Enter to dictation submission on non-Mac platforms.
        if (
          (composerRef.current?.isVoiceInputActive() || hasPresentedActiveVoiceInput()) &&
          event.key === "Enter" &&
          event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey &&
          !isMacPlatform(navigator.platform)
        ) {
          return false;
        }
        return steerNextQueuedMessage(event.repeat);
      },
      "thread.editQueuedMessage": ({ event }) =>
        routeKind !== "draft" &&
        composerRef.current?.isCaretAtStart() === true &&
        queuedRunsControlRef.current?.editLatest(event.repeat) === true,
      "thread.stop": ({ event }) => {
        if (!canInterruptRunningThread) return false;
        // Leave Escape to dictation while it runs.
        if (
          event.key === "Escape" &&
          (composerRef.current?.isVoiceInputActive() ||
            hasPresentedActiveVoiceInput() ||
            backgroundVoiceInput())
        ) {
          return false;
        }
        if (!event.repeat && composerRef.current?.requestStop() !== true) void onInterruptStable();
      },
    },
    fallback: (command) => {
      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject || !canOperateTerminal) return undefined;
      const script = activeProjectScripts.find((entry) => entry.id === scriptId);
      return script ? () => void runProjectScriptStable(script) : undefined;
    },
  });

  // A focused desktop browser page forwards these chords as menu actions. The page is in the
  // main window, so they are the main chat's.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop bridge menu actions that toggle or close the right panel
  useEffect(() => {
    if (embedded || backgroundThread || poppedOut) return;
    return window.desktopBridge?.onMenuAction((action) => {
      if (action === "rightPanel.toggle") toggleRightPanelStable();
      else if (action === "rightPanel.close") closeActiveRightPanelSurfaceStable();
      else if (action === "thread.copyReference" && !isCommandPaletteOpen()) {
        copyActiveThreadReferenceStable();
      }
    });
  }, [
    embedded,
    backgroundThread,
    poppedOut,
    toggleRightPanelStable,
    closeActiveRightPanelSurfaceStable,
    copyActiveThreadReferenceStable,
  ]);

  usePasteToFocusComposer(embedded ? null : activeThreadId, composerRef);
  // A delegated task is a remote thread's subagent.
  const isSubagentThread =
    activeThread?.lineage.relationshipToParent === "subagent" || delegatedFrom !== null;
  // Side chats do not nest or start from subagents, and older servers would fork a listed thread.
  const sideChatsOffered =
    !embedded &&
    // A pop-out shows one conversation.
    !poppedOut &&
    canOperateThread &&
    activeThread?.lineage.sideChat !== true &&
    !isSubagentThread &&
    serverConfig?.environment.capabilities.sideChats === true;
  const sideChat = useSideChat({
    threadRef: sideChatsOffered && isServerThread ? activeThreadRef : null,
    readSettings: () => ({
      runtimeMode,
      modelSelection: composerRef.current?.getSendContext().selectedModelSelection,
    }),
    onError: (message) => {
      if (activeThread) setThreadError(activeThread.id, message);
    },
  });
  // An embedded thread's commands run in its host's terminal, which is the host's checkout.
  const runsOutsideHostCheckout =
    embedded && (activeThread?.worktreePath ?? null) !== (panelHostWorktreePath ?? null);
  // Main-thread surfaces show this reason; `/side` sent anyway gets it as a toast.
  const sideChatDisabledReason =
    activeThread?.lineage.sideChat === true
      ? gt`Side chats cannot start side chats.`
      : isSubagentThread
        ? gt`Subagent threads cannot start side chats.`
        : serverConfig === null
          ? gt`Side chats are not ready yet. Try again in a moment.`
          : serverConfig.environment.capabilities.sideChats !== true
            ? gt`Update this environment's T3 Code server to use side chats.`
            : poppedOut
              ? gt`Return to the main window to start a side chat.`
              : sideChatsOffered && !isServerThread
                ? gt`Side chats start after the first message.`
                : sideChat.available &&
                    orchestrationV2WorktreePending(
                      activeThread?.worktreePath ?? null,
                      serverProjection?.runs ?? [],
                    )
                  ? gt`Available once the thread's worktree is set up.`
                  : null;
  const sideChatParentPanel: SideChatParentPanel = {
    hostRef: scopeThreadRef(environmentId, threadId),
    openToolDiff: onOpenToolDiffStable,
    runShellCommand: runShellCommandStable,
  };
  const openSideChatStable = useStableCallback(() => void sideChat.open());
  // The citation goes to the side chat's own draft, unsent; this thread's draft stays as it is.
  const askInSideChatStable = useStableCallback((citation: AssistantCitation) =>
    sideChat.openDraft(formatAssistantCitationForComposer(citation)),
  );
  const openSurfaceInMainView = useOpenSurfaceInMainView(activeThreadRef);
  const sendSideChatStable = useStableCallback(sideChat.open);
  const { onConfirmRevertStable, onForkFromRunStable, onRevertTimelineTurnStable } =
    useTimelineRewind({
      environmentId,
      routeThreadRef,
      routeThreadKey,
      currentRouteThreadKeyRef,
      serverProjection,
      activeThread,
      timelineMessages,
      phase,
      isSendBusy,
      isRevertingCheckpoint,
      supportsConversationRollback,
      activeEnvironmentUnavailable,
      activeEnvironmentUnavailableLabel,
      promptRef,
      composerRef,
      composerDraftTarget,
      setThreadError,
    });
  const onCompactContext = () => {
    if (compactDisabled) return;
    void sendStandaloneCommand("/compact", gt`Failed to compact context.`);
  };

  const {
    getModelDisabledReason,
    handleRuntimeModeChangeStable,
    onEnvModeChangeStable,
    onNewBranchNameChangeStable,
    onProviderModelSelectStable,
    onStartFromOriginChange,
    openProviderSetupStable,
  } = useComposerSelection({
    environmentId,
    composerDraftTarget,
    draftThread,
    activeThread,
    activeRuntime,
    activeProjectSettings,
    settings,
    providerStatuses,
    lockedProvider,
    supportsProviderSwitchingViaHandoff,
    multipleModelSelections,
    runtimeMode,
    isLocalDraftThread,
    canOverrideServerThreadEnvMode,
    setPendingServerThreadEnvModeEntry,
    setPendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadNewBranchNameByThreadId,
    scheduleComposerFocus: scheduleComposerFocusStable,
  });
  const { onResume, isResuming } = useComposerResume({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId,
    hasHeldQueuedRuns,
    canResume: canResume && missingWorkspace === null,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
  });
  const { onSend, captureDetachedSend } = useComposerSend({
    environmentId,
    workspaceMissing: missingWorkspace !== null,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    draftThread,
    activeThread,
    activeThreadKey,
    activeThreadBranch,
    activeProject,
    activeProjectDefaultModelSelection,
    activeMessageCount,
    isServerThread,
    isLocalDraftThread,
    isGitRepo,
    activeProjectIsScratch,
    knownIsGitRepo,
    phase,
    runtimeMode,
    sendEnvMode,
    worktreeRepositories,
    startFromOrigin,
    newBranchName,
    localCheckoutBranchMismatch,
    logicalProjectEnvironments,
    providerInstanceEntries,
    composerRef,
    composerDraftTarget,
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    feedbackUploadsInFlightRef,
    queuedRunEdit,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    isSendBusy,
    sendQueuesBehindSetup,
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
    keepFullHistory,
    freshSessionAvailable: freshSessionCommandAvailable,
    resumeCompactionTokens,
    usageLimitsKey,
    usageLimitsOffered,
    openUsageLimits,
    clearUsageLimitsFor,
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    readPendingEnvironmentChange,
    pendingApprovals,
    respondingRequestIds,
    activePendingUserInput,
    onAdvanceActivePendingUserInput,
    onRespondToApproval: onRespondToApprovalStable,
    beginLocalDispatch,
    resetLocalDispatch,
    beginWorktreeSetup,
    captureDraftHeroComposerRect,
    setDockedDraftHeroThreadKey,
    setSetupQueueSendThreadKey,
    setOptimisticUserMessages,
    optimisticBlobPreviews: {
      track: (message) => optimisticBlobPreviews.track(threadId, message),
      release: (message) => optimisticBlobPreviews.release(threadId, message),
    },
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    setKeepFullHistory,
    anchorNewTurn,
    acknowledgeActiveThreadWoke,
    onSideChat: sideChat.available ? sendSideChatStable : undefined,
    sideChatDisabledReason,
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
  });

  const onWorktreeSetupWorkLocally = () => {
    if (!worktreeSetup || worktreeSetup.phase !== "running" || !draftId) {
      return;
    }
    void cancelWorktreeSetup().then((cancelled) => {
      if (cancelled) setWorkLocallyResendDraftId(draftId);
    });
  };
  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);
  const onComposerSendStable = useStableCallback(onSend);
  const sendPreviewAnnotation = (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => {
    void onSend(undefined, "auto", "foreground", { annotation, image });
  };
  const sendPreviewAnnotationStable = useStableCallback(sendPreviewAnnotation);
  const onComposerResumeStable = useStableCallback(onResume);
  const onComposerCompactContextStable = useStableCallback(onCompactContext);
  // Rebuilt on every item update but only read from key handlers, so the composer can skip those.
  const readPromptHistoryStable = useStableCallback(readPromptHistory);
  // Read from the projection the footer renders, so the scroll below sees the new message.
  const pendingGuestMessageIds =
    serverProjection?.thread.guestShare?.messages.flatMap((message) =>
      message.status === "pending" ? [message.id] : [],
    ) ?? [];
  const pendingGuestMessageCount = pendingGuestMessageIds.length;
  const pendingGuestMessageKey = pendingGuestMessageIds.join(",");
  const previousPendingGuestMessagesRef = useRef({
    threadKey: routeThreadKey,
    key: pendingGuestMessageKey,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the timeline list to the end when a new pending guest message joins its footer
  useEffect(() => {
    const previous = previousPendingGuestMessagesRef.current;
    previousPendingGuestMessagesRef.current = {
      threadKey: routeThreadKey,
      key: pendingGuestMessageKey,
    };
    // Opening another thread is not a new message; its own scroll position wins.
    if (previous.threadKey !== routeThreadKey) return;
    // Pending guest messages sit in the list footer, which the list does not follow on its own.
    // The follow flag reflects the owner's position before the footer grew; a live measure may not.
    // Any new id counts, even when another one was resolved in the same update.
    const previousIds = new Set(previous.key.split(","));
    const hasNewMessage = pendingGuestMessageKey
      .split(",")
      .some((id) => id !== "" && !previousIds.has(id));
    if (hasNewMessage && timelineLiveFollowEnabled) scrollToEnd(true);
  }, [routeThreadKey, pendingGuestMessageKey, timelineLiveFollowEnabled, scrollToEnd]);
  const onExpandTimelineImage = (preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview, true);
  };
  const onExpandTimelineImageStable = useStableCallback(onExpandTimelineImage);
  const onExpandDraftImage = useStableCallback((preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview);
  });
  const canAttachPreviewFile =
    canOperateThread &&
    supportsAttachmentUploads &&
    !isProviderSubagent &&
    activeThreadRef !== null;
  const onAttachPreviewFile = useStableCallback(async (readFile: () => Promise<File>) => {
    const composer = composerRef.current;
    if (!canAttachPreviewFile || !composer?.acceptsNewAttachments) return;
    const draftKey = composer.getAttachmentTargetKey();
    // Claims the clicked draft so it cannot be sent or stashed while the file is read.
    pendingDraftWork.begin(draftKey);
    let staged = false;
    const attach = async () => {
      const file = await readFile();
      if (
        currentRouteThreadKeyRef.current !== routeThreadKey ||
        composerRef.current?.getAttachmentTargetKey() !== draftKey ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      )
        return;
      const staging = composerRef.current?.attachFilesToThread(routeThreadRef, [file], {
        focus: false,
        reservedDraftKey: draftKey,
      });
      if (staging) {
        staged = await staging;
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The chat isn't ready to accept input right now.`,
      });
    };
    // A .finally() call, since the React Compiler cannot compile try/finally.
    await attach()
      .catch((error: unknown) => {
        if (
          currentRouteThreadKeyRef.current !== routeThreadKey ||
          composerRef.current?.getAttachmentTargetKey() !== draftKey
        )
          return;
        toastManager.add({
          type: "error",
          title: gt`Unable to add to chat`,
          description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
        });
      })
      .finally(() => {
        if (!staged) invalidatePendingSubmit(draftKey);
        pendingDraftWork.end(draftKey);
      });
  });
  const steerShortcuts = effectiveShortcutsForCommand(keybindings, "thread.steerQueuedMessage", {
    context: { terminalFocus: false },
  });
  const steerShortcut =
    (steerShortcuts[0]?.key === "enter" &&
    steerShortcuts[0].modKey &&
    steerShortcuts[0].shiftKey &&
    !steerShortcuts[0].altKey &&
    !steerShortcuts[0].ctrlKey &&
    !steerShortcuts[0].metaKey
      ? steerShortcuts.find(
          (shortcut) =>
            shortcut.key === "enter" &&
            shortcut.ctrlKey &&
            !shortcut.metaKey &&
            !shortcut.shiftKey &&
            !shortcut.altKey,
        )
      : undefined) ??
    steerShortcuts[0] ??
    null;
  const queuedRunsControl =
    isServerThread && activeThread ? (
      <>
        <QueuedRunsControl
          ref={queuedRunsControlRef}
          canOperateThread={canOperateThread}
          steerShortcut={steerShortcut}
          editShortcutLabel={shortcutLabelForCommand(keybindings, "thread.editQueuedMessage", {
            context: { composerFocus: true },
          })}
          environmentId={activeThread.environmentId}
          threadId={activeThread.id}
          optimisticMessages={optimisticUserMessages}
          editingRunId={queuedRunEdit.editingRunId}
          workspaceMissing={missingWorkspace !== null}
          editBlockedReason={queuedRunEditBlockedReason(
            { openQuestionCount: pendingUserInputs.length },
            messages,
          )}
          onEditQueuedRun={queuedRunEdit.beginEdit}
          onCancelEdit={queuedRunEdit.cancelEdit}
          timestampFormat={timestampFormat}
          onOpenThread={onOpenRelatedThreadStable}
          onImageExpand={onExpandDraftImage}
        />
      </>
    ) : null;
  const resendAfterWorkLocally = () => {
    setWorkLocallyResendDraftId(null);
    void onComposerSendStable();
  };
  const resendAfterWorkLocallyStable = useStableCallback(resendAfterWorkLocally);
  const workLocallyResendReady =
    workLocallyResendDraftId !== null &&
    workLocallyResendDraftId === draftId &&
    isLocalDraftThread &&
    !isSendBusy &&
    !isRevertingCheckpoint &&
    !threadDetailLoading &&
    clientSettingsHydrated &&
    !needsLoadBalancing &&
    !activeEnvironmentUnavailable &&
    !activePendingUserInput &&
    !feedbackUploading;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switches the draft to local mode, then resends the waiting message once sending is idle
  useEffect(() => {
    if (
      !workLocallyResendReady ||
      sendInFlightRef.current ||
      feedbackUploadsInFlightRef.current.has(routeThreadKey)
    ) {
      return;
    }
    if (sendEnvMode !== "local") {
      setDraftThreadContext(composerDraftTarget, { envMode: "local", startFromOrigin: false });
      return;
    }
    resendAfterWorkLocallyStable();
  }, [
    composerDraftTarget,
    feedbackUploadsInFlightRef,
    resendAfterWorkLocallyStable,
    sendInFlightRef,
    routeThreadKey,
    sendEnvMode,
    setDraftThreadContext,
    workLocallyResendReady,
  ]);

  const shownThreadSyncPhase = activeEnvironmentUnavailable ? null : delayedThreadSyncPhase;
  const hasThreadNow = attentionNow !== null || workNow !== null || goalNow !== null;
  const showSwarmThreadNow = isSwarmRootThread && !isWorking;
  const queuedRunCount = serverProjection ? getUserQueuedThreadRuns(serverProjection).length : 0;
  // The queue control is mounted for every server thread but joins the footer only while it shows
  // something, by its own rule: an optimistic message stops counting once the server has it.
  const hasQueuedTurns =
    queuedRunCount > 0 ||
    optimisticUserMessages.some(
      (message) =>
        message.inputIntent === "queued_turn" &&
        !serverProjection?.messages.some((committed) => committed.id === message.id),
    );
  const scrollToEndSummary =
    [
      childInputNow?.waitingLabel ?? null,
      queuedRunCount === 0
        ? null
        : gt`${plural(
            { count: queuedRunCount },
            {
              one: gtPart`${{ count: queuedRunCount }} queued`,
              other: gtPart`${{ count: queuedRunCount }} queued`,
            },
          )}`,
    ]
      .filter((part) => part !== null)
      .join(" · ") || null;
  // The end of the timeline holds the thread's present and next turns: what it is doing now,
  // its lifecycle status, guest messages awaiting you, then your queued messages.
  const timelineFooter =
    !hasThreadNow &&
    !showSwarmThreadNow &&
    threadStatusLine === null &&
    pendingGuestMessageCount === 0 &&
    !hasQueuedTurns &&
    missingWorkspace === null ? (
      pendingHandoff
    ) : (
      <>
        {pendingHandoff}
        <ThreadNow key={routeThreadKey} attention={attentionNow} work={workNow} goal={goalNow} />
        {showSwarmThreadNow && activeThreadRef ? (
          <SwarmThreadNowLine threadRef={activeThreadRef} />
        ) : null}
        {threadStatusLine}
        {pendingGuestMessageCount > 0 && isServerThread && activeThread ? (
          <GuestPendingMessages
            threadRef={scopeThreadRef(activeThread.environmentId, activeThread.id)}
            onImageExpand={onExpandTimelineImageStable}
            onFileOpen={openFileAttachmentStable}
          />
        ) : null}
        {hasQueuedTurns ? queuedRunsControl : null}
        {missingWorkspace !== null && activeThreadRef !== null ? (
          <MissingWorkspaceWarning
            thread={activeThreadRef}
            {...missingWorkspace}
            checking={workspaceRecovery.isPending}
            onCheck={workspaceRecovery.refresh}
          />
        ) : null}
      </>
    );

  const pendingSidebarFileDrops = useSidebarPendingFileDropStore((state) => state.pending);
  const consumePendingFileDrop = useSidebarPendingFileDropStore(
    (state) => state.consumePendingFileDrop,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands pending sidebar file drops to the composer's imperative API once it mounts
  useEffect(() => {
    if (pendingSidebarFileDrops.length === 0) return;
    if (
      !pendingSidebarFileDrops.some((drop) =>
        isSameFileDropTarget(composerDraftTarget, drop.target),
      )
    ) {
      return;
    }
    if (!activeThread) return;
    if (!composerRef.current) {
      const raf = window.requestAnimationFrame(() => {
        if (!composerRef.current) return;
        const files = consumePendingFileDrop(composerDraftTarget);
        if (files !== null) composerRef.current?.addDroppedFiles(files);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    const files = consumePendingFileDrop(composerDraftTarget);
    if (files !== null) composerRef.current.addDroppedFiles(files);
  }, [
    activeThread,
    composerDraftTarget,
    composerRef,
    consumePendingFileDrop,
    pendingSidebarFileDrops,
  ]);

  const addDroppedFilesToComposer = useStableCallback(
    (files: Parameters<ChatComposerHandle["addDroppedFiles"]>[0]) =>
      composerRef.current?.addDroppedFiles(files),
  );
  const addDroppedFoldersToComposer = useStableCallback(
    (folders: Parameters<ChatComposerHandle["addDroppedFolders"]>[0]) =>
      composerRef.current?.addDroppedFolders(folders),
  );
  const handleUnreadyDroppedImages = () => {
    if (activeThreadId) {
      setThreadError(
        activeThreadId,
        messages(msg("The pasted image has not finished copying. Paste again in a moment.")),
      );
    }
  };
  const handleUnreadyDroppedImagesStable = useStableCallback(handleUnreadyDroppedImages);
  // Above the early return, where React Compiler can cache it for the side chat pane.

  if (!activeThread) {
    return embedded ? null : <NoActiveThreadState />;
  }

  const panelToggleControlProps = {
    terminalAvailable: activeProject !== null,
    terminalOpen: terminalUiState.terminalOpen,
    terminalShortcutLabel: shortcutLabelForCommand(keybindings, "terminal.toggle"),
    threadPanelOpen,
    threadPanelPresentation,
    threadPanelPopoverHandle,
    threadPanelShortcutLabel: shortcutLabelForCommand(keybindings, "threadPanel.toggle"),
    rightPanelAvailable: activeThreadRef !== null,
    rightPanelOpen,
    onToggleTerminal: toggleTerminalVisibilityStable,
    onToggleThreadPanel: toggleThreadPanelStable,
    onToggleRightPanel: toggleRightPanelStable,
  } satisfies PanelLayoutControlsProps;
  const mainPanelLayoutControls = (
    <WorkspaceTitlebarControls besideRightSurface={rightPanelOpen}>
      <PanelLayoutControls {...panelToggleControlProps} showRightPanelControl={!rightPanelOpen} />
    </WorkspaceTitlebarControls>
  );
  const rightPanelLayoutControls = (
    <div className="ml-auto flex h-full items-center [-webkit-app-region:no-drag]">
      <PanelLayoutControls
        {...panelToggleControlProps}
        showThreadPanelControl={false}
        showTerminalControl={false}
      />
    </div>
  );
  // The details fragment's compiler cache depends on these values instead of the whole thread.
  const {
    environmentId: detailsEnvironmentId,
    id: detailsThreadId,
    projectId: detailsProjectId,
    worktreePath: detailsWorktreePath,
  } = activeThread;
  const detailsTaskList = embedded ? null : findLatestTaskList(serverProjection);
  const threadDetailsPanel = (
    <ThreadDetailsPanel
      anchor={threadPanelPopoverAnchorRef}
      handle={threadPanelPopoverHandle}
      forceNewWorktree={multipleModelSelections !== null}
      environmentId={detailsEnvironmentId}
      threadId={detailsThreadId}
      projectId={detailsProjectId}
      worktreePath={detailsWorktreePath}
      isServerThread={isServerThread}
      {...(draftId ? { draftId } : {})}
      composerDraftTarget={composerDraftTarget}
      activeProjectName={activeProject?.title}
      activeProjectScripts={activeProject && !isQuickChat ? activeProjectScripts : undefined}
      preferredScriptId={
        activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
      }
      keybindings={keybindings}
      availableEditors={availableEditors}
      showOpenInPicker={showOpenInPicker}
      openInShortcutEnabled={
        ![rightPanelOpen ? selectedRightPanelSurface : null, activeMainSurface].some(
          (surface) => surface?.kind === "file" && surface.attachment === undefined,
        )
      }
      gitCwd={gitCwd}
      workspaceMutationId={workspaceRevision.revision}
      isGitRepo={isGitRepo}
      offersWorkspaceModes={workspaceModesOffered}
      envLocked={envLocked}
      availableEnvironments={logicalProjectEnvironments}
      autoEnvironmentLabel={autoEnvironmentLabel}
      onAutoEnvironment={
        draftId &&
        !envLocked &&
        canAutoBalanceEnvironments &&
        loadBalancingSettings.loadBalancingEnabled
          ? onAutoEnvironmentStable
          : undefined
      }
      {...(canChangeEnvironment ? { onEnvironmentChange: onEnvironmentChangeStable } : {})}
      onEnvModeChange={onEnvModeChangeStable}
      envMode={envMode}
      {...(canOverrideServerThreadEnvMode
        ? {
            activeThreadBranchOverride: activeThreadBranch,
            onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
          }
        : {})}
      startFromOrigin={startFromOrigin}
      onStartFromOriginChange={onStartFromOriginChange}
      newBranchName={newBranchName}
      onNewBranchNameChange={onNewBranchNameChangeStable}
      {...(canCheckoutPullRequestIntoThread
        ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
        : {})}
      onComposerFocusRequest={scheduleComposerFocusStable}
      {...(canOperatePreview && browserAvailable ? { onOpenLinearUrl: openLinearUrlStable } : {})}
      {...(isServerThread && isGitRepo ? { onOpenChanges: openChangesFromThreadPanelStable } : {})}
      onRunProjectScript={runProjectScriptStable}
      onAddProjectScript={saveProjectScriptStable}
      onUpdateProjectScript={updateProjectScriptStable}
      onDeleteProjectScript={deleteProjectScriptStable}
      usage={{
        providerInstanceId: activeProviderInstanceId,
        model: activeUsageModel,
        providers: providerStatuses,
        sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
        contextWindow: activeContextWindow,
      }}
      taskList={detailsTaskList}
    />
  );
  // Shared between the two tab containers so a surface renders identically
  // wherever its tab currently lives.
  const renderSurfaceContent = (
    surface: RightPanelSurface,
    container: WorkspaceTabContainer,
    visible = true,
  ) => {
    if (!activeThreadRef) return null;
    switch (surface.kind) {
      case "new-tab": {
        const choose = (action: () => void) => () => {
          closeRightPanelSurface(surface);
          action();
        };
        return (
          <NewTabPage
            onAddBrowser={choose(createBrowserSurfaceStable)}
            onAddLinear={choose(createLinearSurfaceStable)}
            onAddGitHubPullRequest={choose(createGitHubPullRequestSurfaceStable)}
            onAddTerminal={choose(addTerminalSurfaceStable)}
            onAddFiles={choose(addFilesSurfaceStable)}
            onAddDiff={choose(addDiffSurfaceStable)}
            onAddPullRequest={choose(addPullRequestSurfaceStable)}
            {...(sideChatsOffered ? { onAddSideChat: choose(openSideChatStable) } : {})}
            sideChatAvailable={sideChat.available}
            sideChatDisabledReason={sideChatDisabledReason}
            browserAvailable={canOperatePreview && browserAvailable}
            linearAvailable={canOperatePreview && browserAvailable}
            githubPullRequestDetected={githubPullRequest !== null}
            githubPullRequestAvailable={
              githubPullRequest !== null && canOperatePreview && browserAvailable
            }
            terminalAvailable={activeProject !== null && canOperateTerminal}
            filesAvailable={activeProject !== null}
            diffAvailable={isServerThread && diffAvailable}
            pullRequestAvailable={pullRequestSurfaceAvailable}
          />
        );
      }
      case "preview":
        return (
          <Suspense fallback={null}>
            <PreviewPanel
              mode="embedded"
              threadRef={activeThreadRef}
              tabId={surface.resourceId}
              configuredUrls={getConfiguredPreviewUrls(activeProjectScripts)}
              visible={visible}
              onSendAnnotation={sendPreviewAnnotationStable}
            />
          </Suspense>
        );
      case "linear":
      case "github-pr":
        return (
          <Suspense fallback={null}>
            <PreviewPanel
              mode="embedded"
              threadRef={activeThreadRef}
              tabId={surface.resourceId}
              homeUrl={surface.kind === "linear" ? linkedLinearIssueUrl : null}
              visible={visible}
            />
          </Suspense>
        );
      case "thread":
        return (
          <SideThreadPane
            key={surface.id}
            parentRef={activeThreadRef}
            surface={surface}
            parentPanel={sideChatParentPanel}
            onBackToSubagents={subagentsSurfaceAvailable ? addSubagentsSurfaceStable : undefined}
            onClose={() => closeRightPanelSurface(surface)}
          />
        );
      case "linked-thread":
        return (
          <LinkedThreadPane
            key={surface.id}
            panelRef={activeThreadRef}
            surface={surface}
            visible={visible}
          />
        );
      case "swarm":
        return (
          <SwarmTabView
            key={surface.id}
            environmentId={activeThreadRef.environmentId}
            threadRef={activeThreadRef}
            rootThreadId={surface.rootThreadId}
            cwd={activeWorkspaceRoot}
          />
        );
      case "terminal":
        return (
          <PersistentThreadTerminalPanel
            visible
            threadRef={activeThreadRef}
            surface={surface}
            keybindings={keybindings}
            onAddTerminalContext={addTerminalContextToDraftStable}
            onSplitTerminal={() => splitTerminalSurface(surface)}
            onSplitTerminalVertical={() => splitTerminalSurface(surface, "vertical")}
            onNewTerminal={addTerminalSurfaceStable}
            onActiveTerminalChange={(terminalId) => activateTerminalInSurface(surface, terminalId)}
            onCloseTerminal={(terminalId) => closeTerminalInSurface(surface, terminalId)}
            splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
            splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
            newShortcutLabel={newTerminalShortcutLabel ?? undefined}
            closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
          />
        );
      case "diff":
        return (
          <Suspense fallback={null}>
            <DiffPanel
              key={`${activeThreadKey}:${surface.id}:${diffPanelGitStatusResolutionKey}`}
              mode="embedded"
              threadRef={activeThreadRef}
              composerDraftTarget={composerDraftTarget}
              initialGitScope={initialDiffPanelGitScope}
              workspaceMutationId={workspaceRevision.revision}
              visible={visible}
            />
          </Suspense>
        );
      case "pull-request":
        if (!pullRequestsCapabilityKnown) return <PullRequestDetailGhost />;
        if (!supportsPullRequests) {
          return (
            <PullRequestsUnavailableState
              title={gt`Pull requests unavailable`}
              error={gt`Update this environment's T3 Code server to browse pull requests.`}
            />
          );
        }
        // No onClose: the surface tab's own X owns closing here. The thread context drops the
        // checkout button, so it is only right for the thread's own pull request (linked on the
        // thread or detected on its current branch); any other one stays checkable out.
        const isBranchPullRequest =
          activeThreadPr !== null &&
          threadRepository === surface.repository &&
          activeThreadPr.number === surface.number &&
          (linkedThreadPullRequest?.projectId ?? activeProject?.id ?? null) === surface.projectId;
        return (
          <PullRequestDetailPanel
            getShortcutContext={getShortcutContextStable}
            shortcutsEnabled={
              visible &&
              (activeRightPanelSurface?.id === surface.id || activeMainSurface?.id === surface.id)
            }
            key={`${scopedThreadKey(activeThreadRef)}:${surface.id}`}
            environmentId={
              (surface.environmentId as EnvironmentId | undefined) ?? activeThread.environmentId
            }
            onSelectPullRequest={(reference) => {
              useRightPanelStore.getState().openPullRequest(activeThreadRef, {
                ...(surface.environmentId === undefined
                  ? {}
                  : { environmentId: surface.environmentId }),
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
                ...(reference.host ? { host: reference.host } : {}),
              });
            }}
            reference={{
              projectId: surface.projectId as ProjectId,
              ...(surface.host ? { host: surface.host } : {}),
              repository: surface.repository,
              number: surface.number,
            }}
            initialTab={surface.detailTab ?? "summary"}
            revealUrl={surface.revealUrl}
            onRevealSettled={(revealUrl) => {
              useRightPanelStore
                .getState()
                .settlePullRequestReveal(activeThreadRef, surface.id, revealUrl);
            }}
            onTabChange={(tab) => {
              useRightPanelStore
                .getState()
                .setPullRequestDetailTab(activeThreadRef, surface.id, tab);
            }}
            context={
              isBranchPullRequest
                ? "thread"
                : pullRequestPanelContext(
                    {
                      projectId: activeThread.projectId,
                      pullRequests: visiblePullRequests,
                      linkedPullRequest: linkedThreadPullRequest,
                      branchPullRequest:
                        activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
                    },
                    surface,
                  )
            }
            composerDraftTarget={composerDraftTarget}
            threadRef={activeThreadRef}
            onBack={
              pullRequestsSurfaceAvailable && visiblePullRequestCount > 1
                ? addPullRequestsSurfaceStable
                : undefined
            }
            onStateChange={(status) =>
              handlePullRequestTabStatusChange(surface.id, {
                ...status,
                projectId: surface.projectId,
                isDraft: pullRequestTabStatuses[surface.id]?.isDraft ?? false,
              })
            }
          />
        );
      case "issue":
        if (!pullRequestsCapabilityKnown) return <PullRequestDetailGhost />;
        if (serverConfig?.environment.capabilities.issues !== true) {
          return (
            <PullRequestsUnavailableState
              title={gt`Issues unavailable`}
              error={gt`Update this environment's T3 Code server to browse issues.`}
            />
          );
        }
        return (
          <IssueDetailPanel
            key={`${surface.environmentId ?? activeThread.environmentId}:${surface.id}`}
            environmentId={
              (surface.environmentId as EnvironmentId | undefined) ?? activeThread.environmentId
            }
            reference={{
              projectId: surface.projectId as ProjectId,
              tracker: surface.tracker as IssueTrackerKind,
              ...(surface.host ? { host: surface.host } : {}),
              scope: surface.scope,
              key: surface.key,
            }}
            threadRef={activeThreadRef}
            onSelectPullRequest={(reference) => {
              useRightPanelStore.getState().openPullRequest(activeThreadRef, {
                ...(surface.environmentId === undefined
                  ? {}
                  : { environmentId: surface.environmentId }),
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
                ...(reference.host ? { host: reference.host } : {}),
              });
            }}
            onSelectIssue={({ host, ...reference }) => {
              useRightPanelStore.getState().openIssue(activeThreadRef, {
                ...(surface.environmentId === undefined
                  ? {}
                  : { environmentId: surface.environmentId }),
                ...reference,
                ...(host ? { host } : {}),
              });
            }}
          />
        );
      case "pull-requests":
        return <ThreadPullRequestsPanel threadRef={activeThreadRef} />;
      case "subagents":
        return <ThreadSubagentsPanel threadRef={activeThreadRef} />;
      case "device":
        return (
          <Suspense fallback={null}>
            <DevicePanel
              mode="embedded"
              threadRef={activeThreadRef}
              key={surface.id}
              surface={surface}
              visible={visible}
              onDismissSetup={() => {
                closeRightPanelSurface(surface);
                useRightPanelStore.getState().show(activeThreadRef);
              }}
            />
          </Suspense>
        );
      case "files":
      case "file": {
        const attachment = surface.kind === "file" ? surface.attachment : undefined;
        if (!attachment && (!activeProject || !activeWorkspaceRoot)) return null;
        return (
          <Suspense fallback={null}>
            <FilePreviewPanel
              key={`${activeThread.environmentId}:${
                attachment ? `attachment:${attachment.id}` : activeWorkspaceRoot
              }`}
              environmentId={activeThread.environmentId}
              cwd={activeWorkspaceRoot ?? ""}
              projectName={activeProject?.title ?? ""}
              projectId={activeProject?.id}
              threadRef={activeThreadRef}
              composerDraftTarget={composerDraftTarget}
              keybindings={keybindings}
              availableEditors={availableEditors}
              openInShortcutEnabled={visible}
              relativePath={surface.kind === "file" ? surface.relativePath : null}
              {...(attachment ? { attachment } : {})}
              revealLine={surface.kind === "file" ? (surface.revealLine ?? null) : null}
              revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}
              contentRevision={projectFileCheckpointRevision(
                turnDiffSummaries,
                surface.kind === "file" ? surface.relativePath : null,
              )}
              onOpenFile={openFileSurfaceStable}
              onAttachFile={canAttachPreviewFile ? onAttachPreviewFile : undefined}
              onNavigateFolder={(relativePath, folderTrail, keepSource) =>
                useRightPanelStore
                  .getState()
                  .navigateFolder(
                    activeThreadRef,
                    surface.id,
                    relativePath,
                    folderTrail,
                    keepSource,
                  )
              }
              folderTrail={surface.folderTrail}
              onPendingChange={handleFilePendingChangeStable}
              selectedFilePending={surface.kind === "file" && pendingFileSurfaceIds.has(surface.id)}
              workspaceMutationId={filesMutationId}
            />
          </Suspense>
        );
      }
    }
  };
  const rightPanelContent = selectedRightPanelSurface
    ? renderSurfaceContent(selectedRightPanelSurface, "panel", rightPanelOpen)
    : null;
  // The main-area strip lives in the chat header: the chat tab carries the
  // thread title (replacing the old project/title header text) and stays the
  // drop target for tabs dragged into the main area.
  const chatTabTitle = activeThread.title.trim().length > 0 ? activeThread.title : "Chat";
  const mainTabStrip = (
    <div className="flex h-full min-w-0 items-center gap-1">
      <WorkspaceTabStrip
        container="main"
        environmentId={activeThreadRef?.environmentId ?? null}
        surfaces={rightPanelState.mainSurfaces}
        activeSurfaceId={activeMainSurface?.id ?? null}
        pendingSurfaceIds={pendingFileSurfaceIds}
        previewSessions={activePreviewState.sessions}
        desktopByTabId={activePreviewState.desktopByTabId}
        {...(resolvePreviewRuntimeTabId !== undefined
          ? { previewRuntimeTabId: resolvePreviewRuntimeTabId }
          : {})}
        terminalLabelsById={activeTerminalLabelsById}
        pullRequestStatuses={pullRequestTabStatuses}
        onActivate={activateRightPanelSurfaceStable}
        onCloseSurface={closeRightPanelSurfaceStable}
        onOpenInMainView={openSurfaceInMainView}
        onCloseOtherSurfaces={closeOtherRightPanelSurfacesStable}
        onCloseSurfacesToRight={closeRightPanelSurfacesToRightStable}
        onCloseAllSurfaces={closeAllMainSurfacesStable}
        onCopyFilePath={copyRightPanelFilePathStable}
        onKeepFile={keepFileSurfaceStable}
        onDuplicateBrowser={duplicateBrowserSurfaceStable}
        chatTab={{
          label: chatTabTitle,
          active: activeMainSurface === null,
          renameKey: routeThreadKey,
          onActivate: activateMainChatTabStable,
          ...(isServerThread ? { onRename: handleRenameActiveThreadStable } : {}),
          ...(threadFindEnabled && activeThreadRef
            ? { onFind: () => openThreadFindStable(activeThreadRef) }
            : {}),
        }}
      />
      <NewTabButton ariaLabel={gt`New tab`} onClick={() => openNewTabPage("main")} />
    </div>
  );

  const workspaceFileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setIsWorkspaceFileDragActive,
    addFiles: addDroppedFilesToComposer,
    addFolders: addDroppedFoldersToComposer,
    onUnreadyImages: handleUnreadyDroppedImagesStable,
  });

  const content = (
    <DndContext
      sensors={tabDragSensors}
      collisionDetection={workspaceTabCollisionDetection}
      onDragStart={handleTabDragStartStable}
      onDragEnd={handleTabDragEndStable}
      onDragCancel={handleTabDragCancelStable}
    >
      {canOperatePreview &&
      activeThreadRef &&
      !embedded &&
      (activeEnvironmentServerBrowser || isPreviewSupportedInRuntime()) ? (
        <PreviewSessionSync threadRef={activeThreadRef} />
      ) : null}
      {activeThreadRef &&
      isServerThread &&
      activeThread?.tags?.includes(SWARM_ROOT_TAG) === true &&
      !embedded ? (
        <ActiveSwarmTabSync threadRef={activeThreadRef} />
      ) : null}
      {embedded ? null : (
        <DeviceSetupDialogHost threadKey={activeThreadKey} threadRef={activeThreadRef} />
      )}
      <div
        ref={setWorkspaceLayoutElement}
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
        data-preview-panel-resize-container
      >
        <div
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden"
          data-chat-column
          onMouseUp={preventMiddleClickPasteOutsideEditable}
        >
          {embedded ? null : (
            <header
              ref={threadPanelPopoverAnchorRef}
              data-chat-header
              className={cn(
                "bg-background transition-[padding-left] duration-200 ease-linear motion-reduce:transition-none",
                isElectron
                  ? cn(
                      "drag-region relative flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center px-3 sm:px-5",
                      reserveTitleBarControlInset &&
                        !inlineRightPanelOwnsTitleBar &&
                        "wco:pr-[var(--workspace-native-controls-inset)]",
                    )
                  : "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center pl-[calc(env(safe-area-inset-left)+0.75rem)] pr-[calc(env(safe-area-inset-right)+0.75rem)] sm:pl-[calc(env(safe-area-inset-left)+1.25rem)] sm:pr-[calc(env(safe-area-inset-right)+1.25rem)]",
                COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
              )}
            >
              {mainPanelLayoutControls}
              <ChatHeader
                activeThreadEnvironmentId={activeThread.environmentId}
                activeThreadId={activeThread.id}
                activeThreadProjectId={activeThread.projectId}
                activeThreadLinkOrigin={
                  activeThreadShell?.linkOrigin == null
                    ? null
                    : (delegatedFromEnvironment?.label ?? activeThreadShell.linkOrigin.label)
                }
                isServerThread={isServerThread}
                pullRequests={
                  pullRequestsSurfaceAvailable ? visiblePullRequests : EMPTY_PULL_REQUESTS
                }
                activeProjectCwd={activeProject?.workspaceRoot ?? null}
                activeProjectScripts={activeProjectScripts}
                showProjectActions={!isQuickChat}
                preferredScriptId={
                  activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
                }
                rightPanelOpen={rightPanelOpen}
                leading={mainTabStrip}
                onRunProjectScript={runProjectScriptStable}
                onAddProjectScript={saveProjectScriptStable}
                onUpdateProjectScript={updateProjectScriptStable}
                onDeleteProjectScript={deleteProjectScriptStable}
              />
            </header>
          )}

          {/* Main content area with optional plan sidebar. The chat stays
            mounted while a main-area tab is active so its state survives tab
            switches. It keeps its layout because a long timeline measured under
            display: none never settles and exceeds React's update depth. */}
          <div
            className={cn(
              "relative flex min-h-0 min-w-0 flex-1",
              activeMainSurface && !embedded && "invisible absolute inset-0",
            )}
          >
            <ThreadFindCanvas
              findOptions={{
                skills: timelineSkills,
                progressive: serverConfig?.threadFindProgressive === true,
                serverSkills: serverConfig?.threadFindServerSkills === true,
                providerInstanceId: activeProviderInstanceId,
                thread: activeThreadRef,
                enabled: threadFindEnabled,
              }}
              store={chatCanvasStore}
              rightPanelOpen={rightPanelOpen}
              threadRef={activeThreadRef}
              preview={canvasPreview}
              detailsCardTopInset={isThreadFindActive ? THREAD_FIND_BAR_RESERVED_HEIGHT : 0}
              composerOverlayElement={isDraftHeroState ? null : composerOverlayElement}
              data-chat-workspace-drop-target="true"
              onDragEnter={workspaceFileDropHandlers.onDragEnter}
              onDragOver={workspaceFileDropHandlers.onDragOver}
              onDragLeave={workspaceFileDropHandlers.onDragLeave}
              onDrop={workspaceFileDropHandlers.onDrop}
            >
              <ThreadFind stepRef={findStepRef} onClose={focusComposerStable} />
              {isWorkspaceFileDragActive ? <WorkspaceFileDropOverlay /> : null}
              <ChatBannerLane
                environmentId={activeThread.environmentId}
                providerStatus={visibleProviderStatus}
                providerStatusDismissalKey={providerStatusDismissalKey}
                onOpenProviderSetup={openProviderSetupStable}
                threadId={activeThread.id}
                threadError={
                  workspaceError && threadErrorIsServerRuntimeError ? null : timelineThreadError
                }
                threadErrorClass={
                  threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorClass ?? null) : null
                }
                threadErrorCode={
                  threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorCode ?? null) : null
                }
                threadErrorBannerKey={threadErrorBannerKey}
                setThreadError={setThreadError}
                setThreadErrorBannerDismissTick={setThreadErrorBannerDismissTick}
              />
              <div
                className="relative flex min-h-0 flex-1 flex-col bg-background"
                {...conversationArea}
              >
                <WorkspaceMutationIdContext value={workspaceMutationId}>
                  <ThreadTimeline
                    turnNavigationRef={turnNavigationRef}
                    pendingApprovals={pendingApprovals}
                    heldApprovalRequestIds={heldApprovalRequestIds}
                    respondingRequestIds={respondingRequestIds}
                    onRespondToApproval={onRespondToApprovalStable}
                    canOperateThread={canOperateThread}
                    threadDetailRef={routeThreadDetailRef}
                    entriesInput={timelineEntriesInput}
                    draftEntries={isServerThread ? null : draftTimelineEntries}
                    activeThreadKey={activeThreadKey}
                    syncing={threadSyncPhase !== null}
                    detailLoading={threadDetailLoading}
                    hideSubagents={isSwarmOrchestratorThread}
                    citationRequest={citationRequest}
                    citationHistory={citationHistory}
                    onCiteAssistantText={citeAssistantTextStable}
                    {...(sideChat.available && sideChatDisabledReason === null
                      ? { onAskAssistantTextInSideChat: askInSideChatStable }
                      : {})}
                    onReplyToResponse={replyToResponseStable}
                    {...(activeProject && !runsOutsideHostCheckout
                      ? { onRunShellCommand: parentPanel?.runShellCommand ?? runShellCommandStable }
                      : {})}
                    isWorking={isWorking}
                    runlessWorkActive={runlessWorkStartedAt !== null}
                    isCompacting={isCompacting}
                    awaitingUser={
                      activePendingApproval !== null
                        ? "approval"
                        : activePendingUserInput !== null ||
                            // A secret request has no runtime request; the shell carries it.
                            activeThreadShell?.hasPendingUserInput === true
                          ? "input"
                          : null
                    }
                    awaitingRequestId={
                      activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? null
                    }
                    activeTurnStartedAt={activeWorkStartedAt}
                    providerStartingLabel={
                      providerStartingRun?.providerStartingLabelMsg
                        ? messages(providerStartingRun.providerStartingLabelMsg)
                        : null
                    }
                    providerStarting={
                      providerStartingRun?.providerStartingLabelMsg
                        ? (providerStartingRun.providerStarting ?? null)
                        : null
                    }
                    worktreeSetup={worktreeSetup}
                    onCancelWorktreeSetup={onCancelWorktreeSetupStable}
                    retryableWorkspacePreparationRunIds={retryableWorkspacePreparationRunIds}
                    onRetryWorkspacePreparation={onRetryWorkspacePreparationStable}
                    {...(draftId
                      ? { onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocallyStable }
                      : {})}
                    {...(onOpenWorktreeSetupTerminal ? { onOpenWorktreeSetupTerminal } : {})}
                    isPreparingWorktree={isPreparingWorktree}
                    footer={timelineFooter}
                    footerStatus={
                      shownThreadSyncPhase === null ? null : (
                        <ThreadSyncStatus phase={shownThreadSyncPhase} />
                      )
                    }
                    listRef={legendListRef}
                    runs={serverProjection?.runs ?? []}
                    latestRun={activeActivityRun}
                    announcedRun={announcedRun(activeActivityRun, serverProjection?.runs ?? [])}
                    detailBehindShell={isDetailBehindShell(
                      activeLatestRun,
                      activeThreadShell?.latestRun ?? null,
                    )}
                    runningRunId={activeRunningTurnId}
                    turnDiffSummaries={turnDiffSummaries}
                    activeThreadEnvironmentId={
                      displayedThreadRef?.environmentId ?? activeThread.environmentId
                    }
                    routeThreadKey={displayedTimelineKey}
                    displayThreadKey={displayedTimelineKey}
                    announceTurnStatus={!isProviderSubagent}
                    onOpenToolDiff={parentPanel?.openToolDiff ?? onOpenToolDiffStable}
                    // A fork would promote the side chat.
                    {...(embedded ? {} : { onForkFromRun: onForkFromRunStable })}
                    onOpenThread={onOpenRelatedThreadStable}
                    parentThreadLink={parentThreadLink}
                    workflowOpening={workflowOpening}
                    supportsConversationRollback={supportsConversationRollback}
                    threadStartCheckpointAvailable={threadStartCheckpointAvailable}
                    availableRevertTurnCounts={availableRevertTurnCounts}
                    onRevertToTurnCount={onRevertTimelineTurnStable}
                    onUseArtifactTemplate={insertArtifactTemplateStable}
                    onSendAppMessage={sendAppMessageStable}
                    isRevertingCheckpoint={isRevertingCheckpoint}
                    onImageExpand={onExpandTimelineImageStable}
                    onFileOpen={openFileAttachmentStable}
                    onFileDownload={downloadFileAttachmentStable}
                    markdownCwd={gitCwd ?? undefined}
                    resolvedTheme={resolvedTheme}
                    timestampFormat={timestampFormat}
                    workspaceRoot={activeWorkspaceRoot}
                    skills={timelineSkills}
                    anchorMessageId={timelineAnchorMessageId}
                    onAnchorReady={onTimelineAnchorReadyStable}
                    onAnchorSizeChanged={onTimelineAnchorSizeChangedStable}
                    contentInsetEndAdjustment={composerTimelineInset}
                    liveFollowEnabled={timelineLiveFollowEnabled}
                    onIsAtEndChange={onIsAtEndChangeStable}
                    onViewportAttach={attachTimelineViewport}
                    onFooterGrow={onTimelineFooterGrowStable}
                    hideEmptyPlaceholder={isDraftHeroState || threadDetailLoading}
                    emptyPlaceholderInset={composerReservedHeight}
                    topFadeEnabled={!hasTimelineTopBanner}
                    {...(threadHistoryControls === undefined
                      ? {}
                      : { historyControls: threadHistoryControls })}
                  />
                </WorkspaceMutationIdContext>

                {showScrollToBottom && !isThreadFindActive && (
                  <ScrollToEndButton
                    bottom={scrollToEndClearance + 4}
                    summary={scrollToEndSummary}
                    onScrollToEnd={() => {
                      scrollToEnd(true);
                    }}
                  />
                )}
              </div>

              <div
                ref={(overlay: HTMLDivElement | null) => {
                  setComposerOverlayElement(overlay);
                  attachFollowComposerOverlay(overlay);
                }}
                inert={isRevertingCheckpoint}
                {...workspaceAreaProps(
                  "composer",
                  2,
                  showProviderSubagentBar ? "Subagent" : undefined,
                )}
                data-chat-composer-overlay="true"
                className={
                  isDraftHeroState
                    ? "pointer-events-none absolute inset-0 z-20 flex items-center [@media(max-height:34rem)]:items-end"
                    : "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2"
                }
              >
                <div ref={draftHeroTransitionGroupRef} className="chat-composer-lane w-full">
                  <div
                    data-chat-composer-stack="true"
                    className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
                  >
                    {isDraftHeroState ? (
                      <div className="absolute inset-x-0 bottom-full">
                        <div
                          className="pb-4 group-has-data-[composer-shoulder-tab]/composer-stack:pb-0"
                          style={
                            forceExpandedMobileComposer
                              ? { viewTransitionName: MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME }
                              : undefined
                          }
                        >
                          <DraftHeroHeadline
                            draftId={draftId}
                            activeProjectRef={activeProjectRef}
                            activeProjectTitle={activeProject?.title ?? null}
                          />
                        </div>
                      </div>
                    ) : null}
                    <div
                      ref={draftHeroComposerAnchorRef}
                      className="relative z-10"
                      style={
                        forceExpandedMobileComposer
                          ? { viewTransitionName: MOBILE_COMPOSER_VIEW_TRANSITION_NAME }
                          : undefined
                      }
                    >
                      <ChildThreadApprovals threadRef={activeThreadRef} />
                      <div className="relative">
                        <ComposerSurface.Shell contextRow={showComposerContextStrip}>
                          <ComposerSurface.Host
                            inert={queuedRunEdit.isSaving}
                            aria-busy={queuedRunEdit.isSaving}
                          >
                            <div className="relative z-10">
                              {showProviderSubagentBar ? (
                                <ProviderSubagentBar
                                  provider={selectedProviderEntry ?? null}
                                  showInstanceBadge={
                                    selectedProviderEntry !== undefined &&
                                    shouldShowInstanceBadge(
                                      selectedProviderEntry,
                                      providerInstanceEntries,
                                    )
                                  }
                                  modelLabel={providerSubagentModelLabel}
                                  effortLabel={providerSubagentEffortLabel}
                                  status={providerSubagentStatus}
                                  onOpenParent={parentThreadLink?.open ?? null}
                                  actions={
                                    selectedProviderEntry?.driverKind === "antigravity" ? (
                                      <NativeChildWorkDialog
                                        environmentId={environmentId}
                                        threadId={threadId}
                                      />
                                    ) : null
                                  }
                                />
                              ) : null}
                              {!composerMounted ? null : (
                                <ChatComposer
                                  canOperateThread={canOperateThread}
                                  onSteerNextQueuedMessage={steerNextQueuedMessageStable}
                                  reportedModelSelection={reportedModelSelection}
                                  multipleModelSelections={multipleModelSelections}
                                  supportsMultipleModels={
                                    serverConfig?.environment.capabilities
                                      .requiredWorktreeBootstrap === true
                                  }
                                  onMultipleModelSelectionsChange={setMultipleModelSelectionsStable}
                                  composerRef={composerRef}
                                  composerDraftTarget={composerDraftTarget}
                                  environmentId={environmentId}
                                  attachmentUploadsCapabilityKnown={
                                    attachmentUploadsCapabilityKnown
                                  }
                                  supportsAttachmentUploads={supportsAttachmentUploads}
                                  supportsQuestionAttachments={supportsQuestionAttachments}
                                  maxFileAttachmentBytes={maxFileAttachmentBytes}
                                  routeKind={routeKind}
                                  routeThreadRef={routeThreadRef}
                                  draftId={draftId}
                                  activeThreadId={activeThreadId}
                                  activeThread={activeThread}
                                  activeThreadRuns={serverProjection?.runs ?? EMPTY_RUNS}
                                  readPromptHistory={readPromptHistoryStable}
                                  forceExpandedOnMobile={
                                    forceExpandedMobileComposer && isDraftHeroState
                                  }
                                  projectSelectionRequired={
                                    isLocalDraftThread && activeProject === null
                                  }
                                  phase={phase}
                                  canSteer={canSteer}
                                  canInterrupt={canInterruptRunningThread}
                                  isSendBusy={
                                    (isSendBusy && !sendQueuesBehindSetup) ||
                                    (setupQueueSendThreadKey !== null &&
                                      setupQueueSendThreadKey === activeThreadKey) ||
                                    queuedRunEdit.isSaving ||
                                    isResuming
                                  }
                                  canResume={canResume && missingWorkspace === null}
                                  isRevertingCheckpoint={isRevertingCheckpoint}
                                  sendDisabledReason={
                                    !canOperateThread
                                      ? gt`This connection cannot change threads.`
                                      : ((missingWorkspace && !queuedRunEdit.isEditing
                                          ? gt`Workspace folder missing`
                                          : null) ??
                                        threadHandoffSendBlockReason(activeThreadShell, messages) ??
                                        (isEnvironmentChanging
                                          ? gt`Preparing machine`
                                          : isRevertingCheckpoint
                                            ? gt`Rewinding conversation`
                                            : feedbackUploading
                                              ? gt`Sending feedback`
                                              : threadDetailLoading
                                                ? gt`Messages loading`
                                                : worktreeSetupBlocksSend
                                                  ? gt`Preparing worktree`
                                                  : projectCloneSendBlockReason))
                                  }
                                  isPreparingWorktree={
                                    isPreparingWorktree && !sendQueuesBehindSetup
                                  }
                                  bannerItems={
                                    isDraftHeroState || composerBannerItems.length === 0
                                      ? EMPTY_COMPOSER_BANNER_ITEMS
                                      : composerBannerItems
                                  }
                                  resumeCompactionTokens={resumeCompactionTokens}
                                  keepFullHistory={keepFullHistory}
                                  onToggleKeepFullHistory={toggleKeepFullHistoryStable}
                                  sideChatAvailable={sideChat.available}
                                  sideChatDisabledReason={sideChatDisabledReason}
                                  onFreshSession={
                                    freshSessionCommandAvailable ? armFreshSessionStable : undefined
                                  }
                                  onUsageLimitsCommand={
                                    usageLimitsOffered && usageLimitsKey !== null
                                      ? openUsageLimits
                                      : undefined
                                  }
                                  environmentUnavailable={activeEnvironmentUnavailableState}
                                  activePendingApproval={activePendingApproval}
                                  pendingApprovals={pendingApprovals}
                                  onHeldRequestIdsChange={onHeldRequestIdsChange}
                                  pendingUserInputs={pendingUserInputs}
                                  activePendingIsResponding={activePendingIsResponding}
                                  respondingRequestIds={respondingRequestIds}
                                  runtimeMode={runtimeMode}
                                  defaultRuntimeMode={defaultRuntimeMode}
                                  lockedProvider={modelPickerLockedProvider}
                                  providerStatuses={providerStatuses as ServerProvider[]}
                                  providerCatalogKnown={serverConfig !== null}
                                  activeProjectDefaultModelSelection={
                                    activeProjectDefaultModelSelection
                                  }
                                  activeThreadModelSelection={activeThread?.modelSelection}
                                  activeProjectId={activeProject?.id ?? null}
                                  projectName={activeProject?.title}
                                  compactThreadUnavailable={compactThreadUnavailable}
                                  compactDisabled={compactDisabled}
                                  resolvedTheme={resolvedTheme}
                                  settings={settings}
                                  keybindings={keybindings}
                                  getShortcutContext={getShortcutContextStable}
                                  terminalOpen={Boolean(terminalUiState.terminalOpen)}
                                  gitCwd={gitCwd}
                                  pullRequestProjectId={
                                    supportsPullRequests ? (activeProject?.id ?? null) : null
                                  }
                                  pullRequestRepository={
                                    supportsPullRequests ? activeProjectRepository : null
                                  }
                                  threadPullRequests={
                                    (activeThreadShell ?? activeThread)?.pullRequests
                                  }
                                  onComposerOverlayHeightChange={publishComposerOverlayHeightStable}
                                  permissionsShownInStrip={false}
                                  promptRef={promptRef}
                                  composerImagesRef={composerImagesRef}
                                  composerFilesRef={composerFilesRef}
                                  composerTerminalContextsRef={composerTerminalContextsRef}
                                  onPageScrollKeyDown={onComposerPageScrollKeyDownStable}
                                  onPageScrollKeyUp={onComposerPageScrollKeyUpStable}
                                  onPageScrollRelease={onComposerPageScrollReleaseStable}
                                  onCompactContext={onComposerCompactContextStable}
                                  onSend={onComposerSendStable}
                                  captureDetachedSend={captureDetachedSend}
                                  onResume={onComposerResumeStable}
                                  onInterrupt={onInterruptStable}
                                  onSelectActivePendingUserInputOption={
                                    onSelectActivePendingUserInputOptionStable
                                  }
                                  onAdvanceActivePendingUserInput={
                                    onAdvanceActivePendingUserInputStable
                                  }
                                  onDismissActivePendingUserInput={onDismissUserInputStable}
                                  onPreviousActivePendingUserInputQuestion={
                                    onPreviousActivePendingUserInputQuestionStable
                                  }
                                  onChangeActivePendingUserInputCustomAnswer={
                                    onChangeActivePendingUserInputCustomAnswer
                                  }
                                  onProviderModelSelect={onProviderModelSelectStable}
                                  onOpenProviderSetup={openProviderSetupStable}
                                  getModelDisabledReason={getModelDisabledReason}
                                  handleRuntimeModeChange={handleRuntimeModeChangeStable}
                                  focusComposer={focusComposerStable}
                                  scheduleComposerFocus={scheduleComposerFocusStable}
                                  setThreadError={setThreadError}
                                  onExpandImage={onExpandDraftImage}
                                  onFileOpen={openFileAttachmentStable}
                                  editingQueuedAttachments={queuedRunEdit.editingAttachments}
                                  removedEditingQueuedAttachments={
                                    queuedRunEdit.removedEditingAttachments
                                  }
                                  onRemoveEditingQueuedAttachment={
                                    queuedRunEdit.removeEditingAttachment
                                  }
                                  onRestoreEditingQueuedAttachment={
                                    queuedRunEdit.restoreEditingAttachment
                                  }
                                  canMoveEditingQueuedMessageToStash={
                                    queuedRunEdit.canMoveEditToStash
                                  }
                                  onMoveEditingQueuedMessageToStash={queuedRunEdit.removeEditedRun}
                                />
                              )}
                            </div>
                          </ComposerSurface.Host>
                          <div className="min-h-0">
                            <div
                              data-terminal-open={terminalUiState.terminalOpen ? "true" : undefined}
                              className="relative z-0"
                            >
                              {showComposerContextStrip && (
                                <div className="pointer-events-auto">
                                  <BranchToolbar
                                    forceNewWorktree={multipleModelSelections !== null}
                                    ref={branchToolbarRef}
                                    environmentId={activeThread.environmentId}
                                    threadId={activeThread.id}
                                    projectId={activeThread.projectId}
                                    worktreePath={activeThread.worktreePath}
                                    isServerThread={isServerThread}
                                    showGitControls={workspaceModesOffered}
                                    showBranchControls={isGitRepo}
                                    {...(routeKind === "draft" && draftId ? { draftId } : {})}
                                    onEnvModeChange={onEnvModeChangeStable}
                                    startFromOrigin={startFromOrigin}
                                    onStartFromOriginChange={onStartFromOriginChange}
                                    newBranchName={newBranchName}
                                    onNewBranchNameChange={onNewBranchNameChangeStable}
                                    envMode={envMode}
                                    {...(canOverrideServerThreadEnvMode
                                      ? {
                                          activeThreadBranchOverride: activeThreadBranch,
                                          onActiveThreadBranchOverrideChange:
                                            setPendingServerThreadBranch,
                                        }
                                      : {})}
                                    envLocked={envLocked}
                                    onOpenPullRequestRequest={createGitHubPullRequestSurfaceStable}
                                    onComposerFocusRequest={scheduleComposerFocusStable}
                                    {...(canOperatePreview && browserAvailable
                                      ? { onOpenLinearUrl: openLinearUrlStable }
                                      : {})}
                                    {...(canCheckoutPullRequestIntoThread
                                      ? {
                                          onCheckoutPullRequestRequest: openPullRequestDialogStable,
                                        }
                                      : {})}
                                    {...(canChangeEnvironment
                                      ? { onEnvironmentChange: onEnvironmentChangeStable }
                                      : {})}
                                    autoEnvironmentLabel={autoEnvironmentLabel}
                                    onAutoEnvironment={
                                      draftId &&
                                      !envLocked &&
                                      canAutoBalanceEnvironments &&
                                      loadBalancingSettings.loadBalancingEnabled
                                        ? onAutoEnvironmentStable
                                        : undefined
                                    }
                                    availableEnvironments={logicalProjectEnvironments}
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        </ComposerSurface.Shell>
                        {isDraftHeroState && composerBannerItems.length > 0 ? (
                          // Out of flow, like the headline, so a notice never moves the centered composer.
                          // Short windows pin the composer to the bottom, where an out-of-flow notice
                          // would fall off-screen, so there it takes space and lifts the composer.
                          <div className="absolute inset-x-0 top-full flex flex-col gap-1 pt-4 [@media(max-height:34rem)]:static">
                            <ComposerBannerStack items={composerBannerItems} detached />
                          </div>
                        ) : null}
                      </div>
                      <div
                        aria-hidden
                        className="pointer-events-none relative mx-auto h-[calc(env(safe-area-inset-bottom)+1rem)] w-full max-w-3xl sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
                      >
                        {!isDraftHeroState && (
                          <div
                            className={cn(
                              "absolute inset-x-0 bottom-0 -z-1 bg-background",
                              // Cover the shell's bottom curves and the context strip down to the chat edge.
                              showComposerContextStrip
                                ? "-top-[calc(2.25rem+1.375rem)] sm:-top-[calc(2rem+1.375rem)]"
                                : "-top-[22px]",
                            )}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {activeThreadRef && shownPreviewMiniPlayer && !embedded ? (
                <ThreadPreviewMiniPlayerHost
                  key={`${activeThreadKey}:${previewMiniPlayerSourceKey(shownPreviewMiniPlayer.source)}`}
                  threadRef={activeThreadRef}
                  miniPlayer={shownPreviewMiniPlayer}
                />
              ) : null}

              {embedded ? null : (
                <>
                  <BranchRestoreConfirmHost
                    threadKey={activeThreadKey}
                    threadBranch={localCheckoutBranchMismatch?.threadBranch ?? ""}
                    canWriteSourceControl={canWriteSourceControl}
                    onConfirm={handleSwitchCheckoutToThreadStable}
                  />

                  {threadDetailsPanel}

                  <PullRequestThreadDialogHost
                    threadKey={activeThreadKey}
                    environmentId={detailsEnvironmentId}
                    threadId={detailsThreadId}
                    cwd={activeProject?.workspaceRoot ?? null}
                    onPrepared={handlePreparedPullRequestThreadStable}
                  />
                </>
              )}
            </ThreadFindCanvas>
          </div>
          {activeMainSurface && !embedded ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-main-surface-content>
              {renderSurfaceContent(activeMainSurface, "main")}
            </div>
          ) : null}

          {embedded ? null : (
            <ChatTerminalDrawers
              launchContext={null}
              onTerminalOpenChange={setTerminalOpenStable}
              toggleShortcutLabel={toggleTerminalShortcutLabel ?? undefined}
              activeThreadKey={activeThreadKey}
              activeTerminalOpen={Boolean(terminalUiState.terminalOpen)}
              composerHeight={composerReservedHeight}
              splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
              splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
              newShortcutLabel={newTerminalShortcutLabel ?? undefined}
              closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
              keybindings={keybindings}
              onAddTerminalContext={addTerminalContextToDraftStable}
            />
          )}
          {activeThreadRef && !embedded ? (
            <RightPanelTerminalReconciler threadRef={activeThreadRef} />
          ) : null}

          {draggingTabSurface && !rightPanelOpen && !shouldUsePlanSidebarSheet ? (
            <PanelEdgeDropZone />
          ) : null}
        </div>

        <AnimatedRightSurface
          key={`${activeThreadKey}:right-panel`}
          animateOnMount={false}
          open={
            !embedded && !shouldUsePlanSidebarSheet && rightPanelOpen && activeThreadRef !== null
          }
        >
          {activeThreadRef ? (
            <RightPanelTabs
              mode="inline"
              environmentId={activeThreadRef.environmentId}
              layoutControls={rightPanelLayoutControls}
              surfaces={rightPanelState.surfaces}
              activeSurfaceId={selectedRightPanelSurface?.id ?? null}
              pendingSurfaceIds={pendingFileSurfaceIds}
              previewSessions={activePreviewState.sessions}
              desktopByTabId={activePreviewState.desktopByTabId}
              {...(resolvePreviewRuntimeTabId !== undefined
                ? { previewRuntimeTabId: resolvePreviewRuntimeTabId }
                : {})}
              terminalLabelsById={activeTerminalLabelsById}
              pullRequestStatuses={pullRequestTabStatuses}
              onActivate={activateRightPanelSurfaceStable}
              onKeepFile={keepFileSurfaceStable}
              onCloseSurface={closeRightPanelSurfaceStable}
              onOpenInMainView={openSurfaceInMainView}
              onRenameDevice={(surfaceId, title) => {
                if (activeThreadRef)
                  useRightPanelStore
                    .getState()
                    .renameDevice(activeThreadRef, surfaceId, title, gt`Device`);
              }}
              onCloseOtherSurfaces={closeOtherRightPanelSurfacesStable}
              onCloseSurfacesToRight={closeRightPanelSurfacesToRightStable}
              onCloseAllSurfaces={closeAllRightPanelSurfacesStable}
              onMoveSurfaces={moveRightPanelSurfacesStable}
              onCopyFilePath={copyRightPanelFilePathStable}
              onDuplicateBrowser={duplicateBrowserSurfaceStable}
              onOpenNewTab={() => openNewTabPage("panel")}
              onAddBrowser={createBrowserSurfaceStable}
              onAddLinear={createLinearSurfaceStable}
              onAddGitHubPullRequest={createGitHubPullRequestSurfaceStable}
              onAddTerminal={addTerminalSurfaceStable}
              onAddDiff={addDiffSurfaceStable}
              onAddFiles={addFilesSurfaceStable}
              onAddPullRequest={addPullRequestSurfaceStable}
              onAddPullRequests={addPullRequestsSurfaceStable}
              onAddDevice={addDeviceSurfaceStable}
              onAddSubagents={isServerThread ? addSubagentsSurfaceStable : undefined}
              onAddSideChat={sideChatsOffered ? openSideChatStable : undefined}
              browserAvailable={canOperatePreview && browserAvailable}
              linearAvailable={canOperatePreview && browserAvailable}
              githubPullRequestDetected={githubPullRequest !== null}
              githubPullRequestAvailable={
                githubPullRequest !== null && canOperatePreview && browserAvailable
              }
              terminalAvailable={activeProject !== null && canOperateTerminal}
              diffAvailable={isServerThread && diffAvailable}
              filesAvailable={activeProject !== null}
              pullRequestAvailable={pullRequestSurfaceAvailable}
              pullRequestsAvailable={linkedItemsSurfaceAvailable}
              deviceAvailable
              subagentsAvailable={subagentsSurfaceAvailable}
              subagentsStatus={subagentsTabStatus}
              sideChatAvailable={sideChat.available}
              sideChatDisabledReason={sideChatDisabledReason}
            >
              {rightPanelContent}
            </RightPanelTabs>
          ) : null}
        </AnimatedRightSurface>
        {shouldUsePlanSidebarSheet && activeThreadRef && !embedded ? (
          <RightPanelSheet
            open={rightPanelOpen}
            animationDurationMs={panelAnimationDurationMs}
            onClose={closePreviewPanelStable}
          >
            <RightPanelTabs
              mode="sheet"
              environmentId={activeThreadRef.environmentId}
              layoutControls={rightPanelLayoutControls}
              surfaces={rightPanelState.surfaces}
              activeSurfaceId={activeRightPanelSurface?.id ?? null}
              pendingSurfaceIds={pendingFileSurfaceIds}
              previewSessions={activePreviewState.sessions}
              desktopByTabId={activePreviewState.desktopByTabId}
              {...(resolvePreviewRuntimeTabId !== undefined
                ? { previewRuntimeTabId: resolvePreviewRuntimeTabId }
                : {})}
              terminalLabelsById={activeTerminalLabelsById}
              pullRequestStatuses={pullRequestTabStatuses}
              onActivate={activateRightPanelSurfaceStable}
              onKeepFile={keepFileSurfaceStable}
              onCloseSurface={closeRightPanelSurfaceStable}
              onOpenInMainView={openSurfaceInMainView}
              onRenameDevice={(surfaceId, title) => {
                if (activeThreadRef)
                  useRightPanelStore
                    .getState()
                    .renameDevice(activeThreadRef, surfaceId, title, gt`Device`);
              }}
              onCloseOtherSurfaces={closeOtherRightPanelSurfacesStable}
              onCloseSurfacesToRight={closeRightPanelSurfacesToRightStable}
              onCloseAllSurfaces={closeAllRightPanelSurfacesStable}
              onMoveSurfaces={moveRightPanelSurfacesStable}
              onCopyFilePath={copyRightPanelFilePathStable}
              onDuplicateBrowser={duplicateBrowserSurfaceStable}
              onOpenNewTab={() => openNewTabPage("panel")}
              onAddBrowser={createBrowserSurfaceStable}
              onAddLinear={createLinearSurfaceStable}
              onAddGitHubPullRequest={createGitHubPullRequestSurfaceStable}
              onAddTerminal={addTerminalSurfaceStable}
              onAddDiff={addDiffSurfaceStable}
              onAddFiles={addFilesSurfaceStable}
              onAddPullRequest={addPullRequestSurfaceStable}
              onAddPullRequests={addPullRequestsSurfaceStable}
              onAddDevice={addDeviceSurfaceStable}
              onAddSubagents={isServerThread ? addSubagentsSurfaceStable : undefined}
              onAddSideChat={sideChatsOffered ? openSideChatStable : undefined}
              browserAvailable={canOperatePreview && browserAvailable}
              linearAvailable={canOperatePreview && browserAvailable}
              githubPullRequestDetected={githubPullRequest !== null}
              githubPullRequestAvailable={
                githubPullRequest !== null && canOperatePreview && browserAvailable
              }
              terminalAvailable={activeProject !== null && canOperateTerminal}
              diffAvailable={isServerThread && diffAvailable}
              filesAvailable={activeProject !== null}
              pullRequestAvailable={pullRequestSurfaceAvailable}
              pullRequestsAvailable={linkedItemsSurfaceAvailable}
              deviceAvailable
              subagentsAvailable={subagentsSurfaceAvailable}
              subagentsStatus={subagentsTabStatus}
              sideChatAvailable={sideChat.available}
              sideChatDisabledReason={sideChatDisabledReason}
            >
              {rightPanelContent}
            </RightPanelTabs>
          </RightPanelSheet>
        ) : null}

        <RevertConfirmHost
          threadKey={routeThreadKey}
          environmentId={environmentId}
          taskFolderPath={activeThreadWorktreePath}
          projection={serverProjection}
          worktreePath={activeWorktreePath}
          onConfirm={onConfirmRevertStable}
        />
        {embedded ? null : <LinkPullRequestDialogHost />}
        {embedded || backgroundThread ? null : <ThreadHandoffFollower shell={activeThreadShell} />}
        <ThreadVisitWatermark threadRef={routeThreadRef} />
        <ExpandedImageDialogHost
          threadKey={routeThreadKey}
          onAttachFile={canAttachPreviewFile ? onAttachPreviewFile : undefined}
        />

        {workspaceTabSwitcher && isTabSwitcherVisible && !embedded ? (
          <WorkspaceTabSwitcherOverlay
            state={workspaceTabSwitcher}
            previewSessions={activePreviewState.sessions}
            onSelect={activateWorkspaceTabSwitcherItemStable}
          />
        ) : null}
      </div>
      <DragOverlay dropAnimation={null}>
        {draggingTabSurface ? (
          <WorkspaceTabDragPreview
            surface={draggingTabSurface}
            previewSessions={activePreviewState.sessions}
            desktopByTabId={activePreviewState.desktopByTabId}
            terminalLabelsById={activeTerminalLabelsById}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
  return (
    <FileMetadataThreadProvider
      threadRef={activeThreadRef}
      cwd={activeWorkspaceRoot}
      checkpoints={checkpoints}
      checkpointScopes={checkpointScopes}
    >
      {content}
    </FileMetadataThreadProvider>
  );
}

/**
 * Right-edge drop target shown while a tab drag is active and the right panel
 * is closed; dropping here moves the tab into the panel and opens it.
 */
function PanelEdgeDropZone() {
  const { setNodeRef, isOver } = useDroppable({ id: PANEL_EDGE_DROP_ID });
  return (
    <div
      ref={setNodeRef}
      data-panel-edge-drop-zone
      className={cn(
        "absolute inset-y-0 right-0 z-40 flex w-20 items-center justify-center border-l-2 border-dashed border-border/70 bg-background/60 backdrop-blur-sm transition-colors",
        isOver && "border-primary/70 bg-accent/60",
      )}
    >
      <PanelRightIcon className={cn("size-5 text-muted-foreground", isOver && "text-foreground")} />
    </div>
  );
}

// Keep a standalone handoff footer stable when provider checks only change timestamps.
function usePendingHandoffRow(
  environmentId: EnvironmentId,
  providerEnvironmentId: EnvironmentId | undefined,
  cwd: string | null,
  projection: ThreadStructure | null,
  selection: ModelSelection | null | undefined,
  freshSession: boolean,
) {
  const providers = useAtomValue(
    providersIgnoringCheckedAtAtom(providerEnvironmentId ?? environmentId),
  );
  const available = providerEnvironmentId === undefined ? EMPTY_PROVIDERS : providers;
  const endpoints = resolvePendingHandoff(projection, selection, available, freshSession);
  if (endpoints === null) return null;
  return (
    <div className="chat-content-lane">
      <HandoffRow
        environmentId={environmentId}
        endpoints={endpoints}
        providers={resolveProvidersForCwd(available, cwd)}
        pending
      />
    </div>
  );
}

// Chromium on Linux pastes PRIMARY into the focused editable unless the middle mouseup is cancelled.
function preventMiddleClickPasteOutsideEditable(event: ReactMouseEvent) {
  if (event.button !== 1 || isEditableFocused(event.target)) return;
  event.preventDefault();
}

function PreviewSessionSync(props: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(props.threadRef);
  return null;
}

const ActiveSwarmTabSync = memo(function ActiveSwarmTabSync(props: {
  readonly threadRef: ScopedThreadRef;
}) {
  const snapshotResult = useAtomValue(
    swarmEnvironment.byRootThread({
      environmentId: props.threadRef.environmentId,
      input: { rootThreadId: props.threadRef.threadId },
    }),
  );
  const snapshot = snapshotResult._tag === "Success" ? snapshotResult.value : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins the Swarm tab when a server thread belongs to an active swarm
  useEffect(() => {
    if (!snapshot) return;
    useRightPanelStore
      .getState()
      .ensureSwarmSurface(props.threadRef, snapshot.swarm.id, snapshot.swarm.rootThreadId);
  }, [props.threadRef, snapshot]);

  return null;
});
