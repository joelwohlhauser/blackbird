import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type BoardGetThreadResult,
  type BoardTaskPriority,
  type BoardTaskStatus,
  DEFAULT_SWARM_DEFAULTS,
  type EnvironmentId,
  type IsoDateTime,
  type ScopedThreadRef,
  type SwarmContext,
  type SwarmControlAction,
  type SwarmLimits,
  type SwarmModelBucketEntry,
  type SwarmSnapshot,
  type SwarmStatus,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react";
import {
  BotIcon,
  CompassIcon,
  CpuIcon,
  FileTextIcon,
  GaugeIcon,
  HashIcon,
  HourglassIcon,
  KanbanIcon,
  LayoutDashboardIcon,
  PanelLeftCloseIcon,
  PanelLeftIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { formatEnvironmentQueryError } from "~/state/query";
import { swarmEnvironment } from "~/state/swarm";
import { useAtomCommand } from "~/state/use-atom-command";
import { selectSwarmTabUiState, type SwarmRailSection, useSwarmTabStore } from "~/swarmTabStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SwarmAdvisorPanel } from "./SwarmAdvisorPanel";
import { SwarmBriefPanel } from "./SwarmBriefPanel";
import { SwarmChannelsPanel } from "./SwarmChannelsPanel";
import { SwarmChatsPanel, agentStatusBucket } from "./SwarmChatsPanel";
import { SwarmComputePanel } from "./SwarmComputePanel";
import { SwarmContextPanel } from "./SwarmContextPanel";
import { SwarmDashboardPanel } from "./SwarmDashboardPanel";
import { SwarmQuotaPanel } from "./SwarmQuotaPanel";
import { SwarmTasksPanel } from "./SwarmTasksPanel";

const NARROW_CONTAINER_PX = 560;
const COMPACT_MAIN_PX = 640;
const SIDEBAR_WIDTH_PX = 208;

function swarmStatusMeta(status: SwarmStatus, gt: ReturnType<typeof useGT>) {
  switch (status) {
    case "running":
      return { label: gt`Running`, variant: "success" as const, dotClass: "bg-success" };
    case "draining":
      return { label: gt`Draining`, variant: "warning" as const, dotClass: "bg-warning" };
    case "paused_user":
      return { label: gt`Paused`, variant: "outline" as const, dotClass: "bg-muted-foreground" };
    case "paused_budget":
      return { label: gt`Paused (Quota)`, variant: "error" as const, dotClass: "bg-error" };
    case "completed":
      return { label: gt`Completed`, variant: "info" as const, dotClass: "bg-info" };
    case "stopped":
      return { label: gt`Stopped`, variant: "outline" as const, dotClass: "bg-muted-foreground" };
  }
}

function sectionTitle(
  section: SwarmRailSection,
  activeChannelName: string | null,
  gt: ReturnType<typeof useGT>,
): string {
  switch (section.kind) {
    case "dashboard":
      return gt`Dashboard`;
    case "brief":
      return gt`Brief`;
    case "context":
      return gt`Context`;
    case "tasks":
      return gt`Tasks`;
    case "chats":
      return gt`Agents`;
    case "advisor":
      return gt`Advisor`;
    case "quota":
      return gt`Quota`;
    case "compute":
      return gt`Compute`;
    case "channel":
      return activeChannelName ? `#${activeChannelName}` : gt`Channel`;
  }
}

export interface SwarmTabViewContentProps {
  readonly snapshot: SwarmSnapshot;
  readonly onControl: (action: SwarmControlAction) => Promise<void>;
  readonly onUpdateLimits: (limits: SwarmLimits) => void | Promise<boolean | void>;
  readonly onUpdateContext?:
    | ((context: SwarmContext) => Promise<SwarmSnapshot["swarm"] | null>)
    | undefined;
  readonly onUpdateBrief: (brief: string) => Promise<void>;
  readonly onCreateChannel: (input: {
    readonly name: string;
    readonly description: string | null;
  }) => Promise<void>;
  readonly onPostMessage: (input: {
    readonly channelId: string;
    readonly body: string;
    readonly parentMessageId?: string | null | undefined;
  }) => Promise<void>;
  readonly onLoadThread?:
    | ((
        parentMessageId: string,
        options?: {
          readonly afterIso?: IsoDateTime | undefined;
          readonly afterMessageId?: string | undefined;
          readonly afterSeq?: number | undefined;
        },
      ) => Promise<BoardGetThreadResult | null>)
    | undefined;
  readonly onCreateTask: (input: {
    readonly title: string;
    readonly description: string;
    readonly priority: BoardTaskPriority;
  }) => Promise<void>;
  readonly onUpdateTask: (input: {
    readonly taskId: string;
    readonly status?: BoardTaskStatus | undefined;
    readonly priority?: BoardTaskPriority | undefined;
  }) => Promise<void>;
  readonly onAddComment: (taskId: string, body: string) => Promise<void>;
  readonly onOpenChat: (threadId: ThreadId) => void;
  readonly onRefreshDashboard?: (() => Promise<void>) | undefined;
  readonly onRefreshQuotas?: (() => Promise<void>) | undefined;
  readonly onRunAdvisor?: (() => Promise<void>) | undefined;
  readonly onSetAdvisorInterval?: ((intervalSec: number) => Promise<void>) | undefined;
  readonly modelBuckets?: ReadonlyArray<SwarmModelBucketEntry> | undefined;
  readonly modelPolicyNote?: string | undefined;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
}

export function SwarmTabViewContent({
  snapshot,
  onControl,
  onUpdateLimits,
  onUpdateBrief,
  onUpdateContext,
  onCreateChannel,
  onPostMessage,
  onLoadThread,
  onCreateTask,
  onUpdateTask,
  onAddComment,
  onOpenChat,
  onRefreshDashboard,
  onRefreshQuotas,
  onRunAdvisor,
  onSetAdvisorInterval,
  modelBuckets,
  modelPolicyNote,
  cwd,
  environmentId,
  threadRef,
}: SwarmTabViewContentProps) {
  const gt = useGT();
  const { swarm, channels, messages, tasks, comments, chats, quotas, compute, samples } = snapshot;
  const storageKey = threadRef ? scopedThreadKey(threadRef) : swarm.id;
  const uiState = useSwarmTabStore((s) => selectSwarmTabUiState(s.byKey, storageKey));
  const patchSwarmUiState = useSwarmTabStore((s) => s.patchSwarmUiState);

  const [addingChannel, setAddingChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelDescription, setNewChannelDescription] = useState("");
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const confirmSectionLeave = useRef<(() => boolean) | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks Swarm tab container width to auto-collapse sidebar, close the drawer when widening, and switch Tasks to full-screen details on narrow split panes
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = el.clientWidth;
      setContainerWidth((prev) => (prev === next ? prev : next));
      if (next >= NARROW_CONTAINER_PX) {
        setDrawerOpen(false);
        previousFocusRef.current = null;
      }
    };
    updateWidth();
    return observeResize(el, updateWidth);
  }, []);

  const openDrawer = () => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDrawerOpen(true);
  };

  const closeDrawer = (restoreFocus = true) => {
    setDrawerOpen(false);
    if (restoreFocus) {
      const target = previousFocusRef.current ?? drawerTriggerRef.current;
      previousFocusRef.current = null;
      window.requestAnimationFrame(() => {
        if (target?.isConnected) {
          target.focus({ preventScroll: true });
        } else {
          drawerTriggerRef.current?.focus({ preventScroll: true });
        }
      });
    } else {
      previousFocusRef.current = null;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus into the narrow navigation drawer while open so Escape closes only the drawer
  useEffect(() => {
    if (!drawerOpen) return;
    drawerRef.current?.focus({ preventScroll: true });
  }, [drawerOpen]);

  const section = uiState.section;
  const isNarrowContainer = containerWidth > 0 && containerWidth < NARROW_CONTAINER_PX;
  const sidebarVisibleInline = !isNarrowContainer && uiState.sidebarCollapsed !== true;
  const mainWidth =
    containerWidth > 0
      ? Math.max(0, containerWidth - (sidebarVisibleInline ? SIDEBAR_WIDTH_PX : 0))
      : 0;
  const isCompactMain = mainWidth > 0 && mainWidth < COMPACT_MAIN_PX;

  const setSection = (
    next: SwarmRailSection,
    options?: { readonly openThreadMessageId?: string | null | undefined },
  ) => {
    if (next.kind !== section.kind && confirmSectionLeave.current?.() === false) return;
    const wasDrawerOpen = drawerOpen;
    const channelChanged =
      next.kind === "channel" && section.kind === "channel" && next.channelId !== section.channelId;
    patchSwarmUiState(storageKey, {
      section: next,
      ...(options?.openThreadMessageId !== undefined
        ? { openThreadMessageId: options.openThreadMessageId }
        : channelChanged
          ? { openThreadMessageId: null }
          : {}),
    });
    if (wasDrawerOpen) {
      closeDrawer(false);
      window.requestAnimationFrame(() => {
        const panelFocusTarget =
          next.kind === "tasks"
            ? mainRef.current?.querySelector<HTMLElement>("[data-swarm-tasks-panel]")
            : null;
        if (panelFocusTarget) {
          panelFocusTarget.focus({ preventScroll: true });
        } else if (mainRef.current) {
          mainRef.current.focus({ preventScroll: true });
        } else {
          drawerTriggerRef.current?.focus({ preventScroll: true });
        }
      });
    }
  };

  const statusInfo = swarmStatusMeta(swarm.status, gt);
  let openTaskCount = 0;
  for (const task of tasks) {
    if (task.status === "open" || task.status === "in_progress" || task.status === "blocked") {
      openTaskCount += 1;
    }
  }
  let activeQuotaCount = 0;
  for (const quota of quotas) {
    if (quota.enabled) activeQuotaCount += 1;
  }
  const participantChats = chats.filter((chat) => !chat.isOrchestrator);
  const activeParticipantCount = participantChats.filter((chat) => {
    const bucket = agentStatusBucket(chat.status);
    return bucket === "running" || bucket === "waiting";
  }).length;
  const advisorRuns = snapshot.advisorRuns ?? [];
  const advisorChannel = channels.find((c) => c.name === "advisor") ?? null;
  const activeChannel =
    section.kind === "channel"
      ? (channels.find((c) => c.id === section.channelId) ?? channels[0] ?? null)
      : null;

  const openAdvisorMessage = (messageId: string) => {
    if (!advisorChannel) return;
    setSection(
      { kind: "channel", channelId: advisorChannel.id },
      { openThreadMessageId: messageId },
    );
  };

  const closeAddChannel = () => {
    setNewChannelName("");
    setNewChannelDescription("");
    setAddingChannel(false);
  };

  const handleAddChannel = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = newChannelName.trim();
    if (!trimmed || creatingChannel) return;
    setCreatingChannel(true);
    try {
      const description = newChannelDescription.trim() || null;
      await onCreateChannel({ name: trimmed, description });
      setCreatingChannel(false);
      closeAddChannel();
    } catch (error) {
      setCreatingChannel(false);
      throw error;
    }
  };

  const renderSidebarContent = (inDrawer: boolean) => (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden p-2.5">
        {/* Strict rail section order: RESOURCES -> BOARD -> CHANNELS */}
        <section data-swarm-rail-section="RESOURCES" className="space-y-0.5">
          <div className="flex items-center justify-between px-2 pb-0.5">
            <span className="text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
              {gt`RESOURCES`}
            </span>
            {inDrawer ? (
              <button
                type="button"
                onClick={() => closeDrawer(true)}
                className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                aria-label={gt`Close swarm menu`}
              >
                <XIcon className="size-3.5" />
              </button>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={() => patchSwarmUiState(storageKey, { sidebarCollapsed: true })}
                      className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={gt`Collapse sidebar`}
                    />
                  }
                >
                  <PanelLeftCloseIcon className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup>{gt`Collapse sidebar`}</TooltipPopup>
              </Tooltip>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSection({ kind: "quota" })}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
              section.kind === "quota"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <GaugeIcon className="size-3.5" />
              {gt`Quota`}
            </span>
            {activeQuotaCount > 0 ? (
              <span aria-hidden="true" className="font-mono text-3xs text-muted-foreground">
                {activeQuotaCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setSection({ kind: "compute" })}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
              section.kind === "compute"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <CpuIcon className="size-3.5" />
              {gt`Compute`}
            </span>
            {compute.cpuPercent !== null ? (
              <span aria-hidden="true" className="font-mono text-3xs text-muted-foreground">
                {compute.cpuPercent.toFixed(0)}%
              </span>
            ) : null}
          </button>
        </section>

        <section data-swarm-rail-section="BOARD" className="space-y-0.5">
          <div className="px-2 pb-0.5 text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
            {gt`BOARD`}
          </div>
          <button
            type="button"
            onClick={() => setSection({ kind: "dashboard" })}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
              section.kind === "dashboard"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <LayoutDashboardIcon className="size-3.5" />
              {gt`Dashboard`}
            </span>
            {snapshot.dashboardUpdating ? (
              <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-warning" />
            ) : null}
          </button>
          {(
            [
              ["brief", FileTextIcon],
              ["context", SlidersHorizontalIcon],
            ] as const
          ).map(([kind, Icon]) => (
            <button
              key={kind}
              type="button"
              onClick={() => setSection({ kind })}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                section.kind === kind
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" />
              {sectionTitle({ kind }, null, gt)}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setSection({ kind: "tasks" })}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
              section.kind === "tasks"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <KanbanIcon className="size-3.5" />
              {gt`Tasks`}
            </span>
            {openTaskCount > 0 ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs font-medium text-foreground">
                {openTaskCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setSection({ kind: "chats" })}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
              section.kind === "chats"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <BotIcon className="size-3.5" />
              {gt`Agents`}
            </span>
            {activeParticipantCount > 0 ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs font-medium text-foreground">
                {activeParticipantCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setSection({ kind: "advisor" })}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
              section.kind === "advisor"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <CompassIcon className="size-3.5" />
              {gt`Advisor`}
            </span>
            {snapshot.advisorRunning ? (
              <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-warning" />
            ) : (swarm.advisorIntervalSec ?? 1) <= 0 ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs font-medium text-muted-foreground">
                {gt`Off`}
              </span>
            ) : advisorRuns.length > 0 ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs font-medium text-foreground">
                {advisorRuns.length}
              </span>
            ) : null}
          </button>
        </section>

        <section data-swarm-rail-section="CHANNELS" className="space-y-0.5">
          <div className="flex items-center justify-between px-2 pb-0.5">
            <span className="text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
              {gt`CHANNELS`}
            </span>
            <button
              type="button"
              onClick={() => setAddingChannel((v) => !v)}
              className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-label={gt`Add channel`}
            >
              <PlusIcon className="size-3" />
            </button>
          </div>
          {addingChannel ? (
            <form
              onSubmit={(e) => void handleAddChannel(e)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  closeAddChannel();
                }
              }}
              className="space-y-1.5 rounded-md border border-border/70 bg-background/60 p-2"
            >
              <Input
                size="sm"
                autoFocus
                placeholder={gt`channel-name`}
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
              />
              <Input
                size="sm"
                maxLength={120}
                placeholder={gt`Short description (optional)`}
                value={newChannelDescription}
                onChange={(e) => setNewChannelDescription(e.target.value)}
              />
              <div className="flex justify-end gap-1">
                <Button type="button" size="xs" variant="ghost" onClick={closeAddChannel}>
                  {gt`Cancel`}
                </Button>
                <Button
                  type="submit"
                  size="xs"
                  disabled={!newChannelName.trim() || creatingChannel}
                >
                  {gt`Create`}
                </Button>
              </div>
            </form>
          ) : null}
          {channels.map((channel) => {
            const selected = section.kind === "channel" && section.channelId === channel.id;
            return (
              <button
                key={channel.id}
                type="button"
                onClick={() => setSection({ kind: "channel", channelId: channel.id })}
                className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                  selected
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                }`}
              >
                <span className="flex w-full min-w-0 items-center gap-1.5">
                  <HashIcon className="size-3.5 shrink-0" />
                  <span className="truncate font-medium">{channel.name}</span>
                </span>
              </button>
            );
          })}
        </section>
      </div>

      <div className="shrink-0 space-y-2 border-t border-border/60 bg-background/40 p-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="inline-flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
            <span className={`size-1.5 rounded-full ${statusInfo.dotClass}`} aria-hidden="true" />
            {gt`Status`}
          </span>
          <Badge variant={statusInfo.variant} size="sm">
            {statusInfo.label}
          </Badge>
        </div>

        {swarm.status === "running" ? (
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="outline"
                      className="w-full justify-center"
                      onClick={() => void onControl("drain")}
                    />
                  }
                >
                  <HourglassIcon className="size-3" />
                  {gt`Drain`}
                </TooltipTrigger>
                <TooltipPopup>
                  {gt`Stop launching new workers, give active workers 5 minutes to wrap up before interrupting any still running, and leave the swarm in draining.`}
                </TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="outline"
                      className="w-full justify-center"
                      onClick={() => void onControl("pause")}
                    />
                  }
                >
                  <PauseIcon className="size-3" />
                  {gt`Pause`}
                </TooltipTrigger>
                <TooltipPopup>
                  {gt`Immediately interrupt active orchestrator and worker runs, cancel queued runs, and pause the swarm until you resume.`}
                </TooltipPopup>
              </Tooltip>
            </div>
            <div className="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="outline"
                      className="min-w-0 flex-1 justify-center"
                      onClick={() => void onControl("reset_session")}
                    />
                  }
                >
                  <RotateCcwIcon className="size-3 shrink-0" />
                  <span className="truncate">{gt`Reset context`}</span>
                </TooltipTrigger>
                <TooltipPopup>
                  {gt`Start a fresh orchestrator session while keeping the visible chat transcript, brief, tasks, channels, and workers.`}
                </TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      className="shrink-0"
                      onClick={() => void onControl("stop")}
                    />
                  }
                >
                  <SquareIcon className="size-3" />
                  {gt`Stop`}
                </TooltipTrigger>
                <TooltipPopup>
                  {gt`Stop the swarm, cancel heartbeats, and immediately interrupt all active runs.`}
                </TooltipPopup>
              </Tooltip>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="outline"
                    className="min-w-0 flex-1 justify-center"
                    onClick={() => void onControl("resume")}
                  />
                }
              >
                <PlayIcon className="size-3" />
                {gt`Resume`}
              </TooltipTrigger>
              <TooltipPopup>
                {gt`Resume the swarm, re-enable heartbeats, and wake the orchestrator to continue scheduling workers.`}
              </TooltipPopup>
            </Tooltip>
            {swarm.status !== "stopped" && swarm.status !== "completed" ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      className="shrink-0"
                      onClick={() => void onControl("stop")}
                    />
                  }
                >
                  <SquareIcon className="size-3" />
                  {gt`Stop`}
                </TooltipTrigger>
                <TooltipPopup>
                  {gt`Stop the swarm, cancel heartbeats, and immediately interrupt all active runs.`}
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        )}
      </div>
    </>
  );

  return (
    <div
      ref={containerRef}
      className="relative flex h-full min-h-0 min-w-0 overflow-hidden border-t border-border/60 bg-background text-foreground"
    >
      {sidebarVisibleInline ? (
        <aside
          aria-label={gt`Swarm navigation`}
          className="flex w-52 shrink-0 flex-col border-r border-border/60 bg-card/20 text-xs"
        >
          {renderSidebarContent(false)}
        </aside>
      ) : null}

      {isNarrowContainer && drawerOpen ? (
        <>
          <button
            type="button"
            aria-label={gt`Close swarm menu`}
            onClick={() => closeDrawer(true)}
            className="absolute inset-0 z-10 cursor-default bg-background/60 backdrop-blur-xs"
          />
          <aside
            ref={drawerRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={gt`Swarm navigation`}
            data-swarm-rail-drawer
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeDrawer(true);
                return;
              }
              if (event.key === "Tab" && drawerRef.current) {
                const focusables = Array.from(
                  drawerRef.current.querySelectorAll<HTMLElement>(
                    'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
                  ),
                );
                if (focusables.length === 0) return;
                const first = focusables[0]!;
                const last = focusables[focusables.length - 1]!;
                if (
                  event.shiftKey &&
                  (document.activeElement === first || document.activeElement === drawerRef.current)
                ) {
                  event.preventDefault();
                  last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first.focus();
                }
              }
            }}
            className="absolute inset-y-0 left-0 z-20 flex w-56 flex-col border-r border-border/70 bg-background text-xs shadow-xl transition-transform duration-150 ease-out focus:outline-none starting:-translate-x-4"
          >
            {renderSidebarContent(true)}
          </aside>
        </>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {!sidebarVisibleInline ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Button
                ref={drawerTriggerRef}
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={isNarrowContainer ? gt`Open swarm menu` : gt`Expand sidebar`}
                onClick={() => {
                  if (isNarrowContainer) {
                    if (drawerOpen) closeDrawer(true);
                    else openDrawer();
                  } else {
                    patchSwarmUiState(storageKey, { sidebarCollapsed: false });
                  }
                }}
              >
                <PanelLeftIcon className="size-3.5" />
              </Button>
              <span className="truncate text-xs font-medium text-foreground">
                {sectionTitle(section, activeChannel?.name ?? null, gt)}
              </span>
            </div>
            <Badge variant={statusInfo.variant} size="sm" className="shrink-0">
              {statusInfo.label}
            </Badge>
          </div>
        ) : null}

        <main
          ref={mainRef}
          tabIndex={-1}
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-x-hidden scrollbar-gutter-both focus:outline-none",
            section.kind === "quota" ? "overflow-y-hidden py-4" : "overflow-y-auto p-4",
          )}
        >
          <div className="mx-auto h-full w-full max-w-6xl">
            {section.kind === "quota" ? (
              <SwarmQuotaPanel
                key={storageKey}
                confirmLeaveRef={confirmSectionLeave}
                threadKey={storageKey}
                surfaceId={`swarm:${swarm.id}`}
                environmentId={environmentId}
                onRefresh={onRefreshQuotas}
                quotas={quotas}
                limits={swarm.limits}
                samples={samples}
                timeRange={uiState.chartRange}
                onTimeRangeChange={(chartRange) => patchSwarmUiState(storageKey, { chartRange })}
                burnBucket={uiState.burnBucket}
                onBurnBucketChange={(burnBucket) => patchSwarmUiState(storageKey, { burnBucket })}
                burnChartKind={uiState.burnChartKind}
                onBurnChartKindChange={(burnChartKind) =>
                  patchSwarmUiState(storageKey, { burnChartKind })
                }
                hiddenQuotaProviders={uiState.hiddenQuotaProviders}
                onHiddenQuotaProvidersChange={(hiddenQuotaProviders) =>
                  patchSwarmUiState(storageKey, { hiddenQuotaProviders })
                }
                hiddenBurnProviders={uiState.hiddenBurnProviders}
                onHiddenBurnProvidersChange={(hiddenBurnProviders) =>
                  patchSwarmUiState(storageKey, { hiddenBurnProviders })
                }
                modelBuckets={modelBuckets}
                modelPolicyNote={modelPolicyNote}
                pausedProviders={swarm.pausedProviders}
                onResume={() => void onControl("resume")}
                onUpdateLimits={onUpdateLimits}
              />
            ) : section.kind === "compute" ? (
              <SwarmComputePanel
                compute={compute}
                limits={swarm.limits}
                samples={samples}
                timeRange={uiState.chartRange}
                onTimeRangeChange={(chartRange) => patchSwarmUiState(storageKey, { chartRange })}
                onUpdateLimits={onUpdateLimits}
              />
            ) : section.kind === "dashboard" ? (
              <SwarmDashboardPanel
                html={swarm.dashboardHtml}
                updatedAt={swarm.dashboardUpdatedAt}
                lastDurationMs={swarm.dashboardLastDurationMs}
                updating={snapshot.dashboardUpdating === true}
                onRefresh={onRefreshDashboard}
              />
            ) : section.kind === "brief" ? (
              <SwarmBriefPanel
                brief={swarm.brief}
                onUpdateBrief={onUpdateBrief}
                cwd={cwd}
                environmentId={environmentId}
                threadRef={threadRef}
              />
            ) : section.kind === "context" && environmentId ? (
              <SwarmContextPanel
                key={storageKey}
                confirmLeaveRef={confirmSectionLeave}
                threadKey={storageKey}
                environmentId={environmentId}
                swarm={swarm}
                onSave={onUpdateContext}
              />
            ) : section.kind === "tasks" ? (
              <SwarmTasksPanel
                tasks={tasks}
                comments={comments}
                chats={chats}
                locks={snapshot.locks ?? []}
                filter={uiState.taskFilter}
                onFilterChange={(taskFilter) => patchSwarmUiState(storageKey, { taskFilter })}
                selectedTaskId={uiState.selectedTaskId}
                onSelectTaskId={(selectedTaskId) =>
                  patchSwarmUiState(storageKey, { selectedTaskId })
                }
                isCompact={isCompactMain}
                onCreateTask={onCreateTask}
                onUpdateTask={onUpdateTask}
                onAddComment={onAddComment}
                onOpenChat={onOpenChat}
                cwd={cwd}
                environmentId={environmentId}
                threadRef={threadRef}
              />
            ) : section.kind === "advisor" ? (
              <SwarmAdvisorPanel
                swarmStatus={swarm.status}
                rootThreadId={swarm.rootThreadId}
                advisorIntervalSec={swarm.advisorIntervalSec}
                nextAdvisorAt={swarm.nextAdvisorAt}
                advisorRunning={snapshot.advisorRunning === true}
                advisorRuns={advisorRuns}
                messages={messages}
                onRunAdvisor={onRunAdvisor}
                onSetAdvisorInterval={onSetAdvisorInterval}
                onOpenAdvisorMessage={advisorChannel ? openAdvisorMessage : undefined}
                onOpenChat={onOpenChat}
              />
            ) : section.kind === "channel" ? (
              <SwarmChannelsPanel
                channel={activeChannel}
                messages={messages}
                onPostMessage={onPostMessage}
                onLoadThread={onLoadThread}
                openThreadMessageId={uiState.openThreadMessageId}
                onOpenThreadMessageIdChange={(openThreadMessageId) =>
                  patchSwarmUiState(storageKey, { openThreadMessageId })
                }
                isCompact={isCompactMain}
                cwd={cwd}
                environmentId={environmentId}
                threadRef={threadRef}
              />
            ) : (
              <SwarmChatsPanel
                environmentId={environmentId}
                chats={participantChats}
                tasks={tasks}
                filter={uiState.agentFilter}
                onFilterChange={(agentFilter) => patchSwarmUiState(storageKey, { agentFilter })}
                onOpenChat={onOpenChat}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export function SwarmTabView({
  environmentId,
  threadRef,
  rootThreadId,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly rootThreadId: ThreadId;
  readonly cwd?: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const snapshotResult = useAtomValue(
    swarmEnvironment.byRootThread({ environmentId, input: { rootThreadId } }),
  );
  const updateLimits = useAtomCommand(swarmEnvironment.updateLimits);
  const updateBrief = useAtomCommand(swarmEnvironment.updateBrief);
  const updateContext = useAtomCommand(swarmEnvironment.updateContext);
  const canUpdateContext = useAtomValue(
    swarmEnvironment.updateContext.permissionAtom(environmentId),
  );
  const controlSwarm = useAtomCommand(swarmEnvironment.control);
  const createChannel = useAtomCommand(swarmEnvironment.createChannel);
  const postMessage = useAtomCommand(swarmEnvironment.postMessage);
  const getThread = useAtomCommand(swarmEnvironment.getThread);
  const createTask = useAtomCommand(swarmEnvironment.createTask);
  const updateTask = useAtomCommand(swarmEnvironment.updateTask);
  const addComment = useAtomCommand(swarmEnvironment.addTaskComment);
  const refreshDashboard = useAtomCommand(swarmEnvironment.refreshDashboard);
  const refreshQuotas = useAtomCommand(swarmEnvironment.refreshQuotas);
  const runAdvisor = useAtomCommand(swarmEnvironment.runAdvisor);
  const setAdvisorInterval = useAtomCommand(swarmEnvironment.setAdvisorInterval);
  const swarmDefaults = useEnvironmentSettings(
    environmentId,
    (s) => s.swarmDefaults ?? DEFAULT_SWARM_DEFAULTS,
  );

  const snapshot = snapshotResult._tag === "Success" ? snapshotResult.value : null;
  if (!snapshot) {
    return (
      <div className="flex h-full items-center justify-center border-t border-border/60 text-xs text-muted-foreground">
        {snapshotResult._tag === "Initial" ? gt`Loading swarm…` : gt`Swarm not found.`}
      </div>
    );
  }

  return (
    <SwarmTabViewContent
      snapshot={snapshot}
      onControl={async (action) => {
        await controlSwarm({ environmentId, input: { swarmId: snapshot.swarm.id, action } });
      }}
      onUpdateLimits={async (limits) => {
        const result = await updateLimits({
          environmentId,
          input: { swarmId: snapshot.swarm.id, limits },
        });
        if (result._tag === "Failure") {
          const error = Cause.squash(result.cause);
          if (error instanceof Error && error.message.trim()) {
            toastManager.add({ type: "error", title: error.message });
          }
        }
        return result._tag === "Success";
      }}
      onUpdateContext={
        canUpdateContext
          ? async (context) => {
              const result = await updateContext({
                environmentId,
                input: { swarmId: snapshot.swarm.id, context },
              });
              if (result._tag === "Failure") {
                toastManager.add({
                  type: "error",
                  title: formatEnvironmentQueryError(result.cause, messages),
                });
              }
              return result._tag === "Success" ? result.value.swarm : null;
            }
          : undefined
      }
      onUpdateBrief={async (brief) => {
        await updateBrief({ environmentId, input: { swarmId: snapshot.swarm.id, brief } });
      }}
      onCreateChannel={async ({ name, description }) => {
        await createChannel({
          environmentId,
          input: { swarmId: snapshot.swarm.id, name, description },
        });
      }}
      onPostMessage={async ({ channelId, body, parentMessageId }) => {
        const result = await postMessage({
          environmentId,
          input: {
            swarmId: snapshot.swarm.id,
            channelId,
            body,
            parentMessageId: parentMessageId ?? null,
          },
        });
        if (result._tag !== "Success") {
          throw new Error("Failed to post message.");
        }
      }}
      onLoadThread={async (parentMessageId, options) => {
        const result = await getThread({
          environmentId,
          input: {
            swarmId: snapshot.swarm.id,
            parentMessageId,
            ...(options?.afterIso !== undefined ? { afterIso: options.afterIso } : {}),
            ...(options?.afterMessageId !== undefined
              ? { afterMessageId: options.afterMessageId }
              : {}),
            ...(options?.afterSeq !== undefined ? { afterSeq: options.afterSeq } : {}),
          },
        });
        return result._tag === "Success" ? result.value : null;
      }}
      onCreateTask={async ({ title, description, priority }) => {
        await createTask({
          environmentId,
          input: {
            swarmId: snapshot.swarm.id,
            title,
            description,
            status: "open",
            priority,
            labels: [],
          },
        });
      }}
      onUpdateTask={async ({ taskId, status, priority }) => {
        await updateTask({
          environmentId,
          input: {
            swarmId: snapshot.swarm.id,
            taskId,
            ...(status === undefined ? {} : { status }),
            ...(priority === undefined ? {} : { priority }),
          },
        });
      }}
      onAddComment={async (taskId, body) => {
        await addComment({
          environmentId,
          input: { swarmId: snapshot.swarm.id, taskId, body },
        });
      }}
      onRefreshDashboard={async () => {
        await refreshDashboard({
          environmentId,
          input: { swarmId: snapshot.swarm.id },
        });
      }}
      onRefreshQuotas={async () => {
        await refreshQuotas({
          environmentId,
          input: { swarmId: snapshot.swarm.id },
        });
      }}
      onRunAdvisor={async () => {
        const result = await runAdvisor({
          environmentId,
          input: { swarmId: snapshot.swarm.id },
        });
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          const description =
            err instanceof Error && err.message.trim().length > 0 ? err.message : undefined;
          toastManager.add({
            type: "error",
            title: gt`Could not run Advisor`,
            ...(description ? { description } : {}),
          });
        }
      }}
      onSetAdvisorInterval={async (intervalSec) => {
        const result = await setAdvisorInterval({
          environmentId,
          input: { swarmId: snapshot.swarm.id, intervalSec },
        });
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          const description =
            err instanceof Error && err.message.trim().length > 0 ? err.message : undefined;
          toastManager.add({
            type: "error",
            title: gt`Could not update Advisor cadence`,
            ...(description ? { description } : {}),
          });
        }
      }}
      modelBuckets={swarmDefaults.modelBuckets}
      modelPolicyNote={swarmDefaults.modelPolicyNote}
      cwd={cwd}
      environmentId={environmentId}
      threadRef={threadRef}
      onOpenChat={(chatThreadId) => {
        if (chatThreadId === rootThreadId) {
          useRightPanelStore.getState().activateMainChat(threadRef);
          return;
        }
        const store = useRightPanelStore.getState();
        const panelState = selectThreadRightPanelState(store.byThreadKey, threadRef);
        const surfaceId = `thread:${chatThreadId}`;
        if (panelState.mainSurfaces.some((surface) => surface.id === surfaceId)) {
          store.moveSurface(threadRef, surfaceId, {
            container: "panel",
            index: panelState.surfaces.length,
          });
          return;
        }
        store.openThread(threadRef, chatThreadId, "panel");
      }}
    />
  );
}
