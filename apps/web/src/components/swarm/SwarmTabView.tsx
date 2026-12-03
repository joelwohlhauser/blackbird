import {
  type BoardTaskPriority,
  type BoardTaskStatus,
  DEFAULT_SWARM_DEFAULTS,
  type EnvironmentId,
  type ScopedThreadRef,
  type SwarmControlAction,
  type SwarmLimits,
  type SwarmModelBucketEntry,
  type SwarmSnapshot,
  type SwarmStatus,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  CpuIcon,
  FileTextIcon,
  GaugeIcon,
  HashIcon,
  KanbanIcon,
  LayoutDashboardIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { swarmEnvironment } from "~/state/swarm";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SwarmBriefPanel } from "./SwarmBriefPanel";
import { SwarmChannelsPanel } from "./SwarmChannelsPanel";
import { SwarmChatsPanel } from "./SwarmChatsPanel";
import { SwarmComputePanel } from "./SwarmComputePanel";
import { SwarmDashboardPanel } from "./SwarmDashboardPanel";
import { SwarmQuotaPanel } from "./SwarmQuotaPanel";
import { SwarmTasksPanel } from "./SwarmTasksPanel";

export type SwarmRailSection =
  | { readonly kind: "quota" }
  | { readonly kind: "compute" }
  | { readonly kind: "dashboard" }
  | { readonly kind: "brief" }
  | { readonly kind: "tasks" }
  | { readonly kind: "channel"; readonly channelId: string }
  | { readonly kind: "chats" };

function swarmStatusMeta(status: SwarmStatus, gt: ReturnType<typeof useGT>) {
  switch (status) {
    case "running":
      return { label: gt("Running"), variant: "success" as const };
    case "draining":
      return { label: gt("Draining"), variant: "warning" as const };
    case "paused_user":
      return { label: gt("Paused"), variant: "outline" as const };
    case "paused_budget":
      return { label: gt("Paused (Quota)"), variant: "error" as const };
    case "completed":
      return { label: gt("Completed"), variant: "info" as const };
    case "stopped":
      return { label: gt("Stopped"), variant: "outline" as const };
  }
}

export interface SwarmTabViewContentProps {
  readonly snapshot: SwarmSnapshot;
  readonly onControl: (action: SwarmControlAction) => Promise<void>;
  readonly onUpdateLimits: (limits: SwarmLimits) => void;
  readonly onUpdateBrief: (brief: string) => Promise<void>;
  readonly onCreateChannel: (input: {
    readonly name: string;
    readonly description: string | null;
  }) => Promise<void>;
  readonly onPostMessage: (input: {
    readonly channelId: string;
    readonly body: string;
  }) => Promise<void>;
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
  readonly modelBuckets?: ReadonlyArray<SwarmModelBucketEntry> | undefined;
  readonly modelPolicyNote?: string | undefined;
}

export function SwarmTabViewContent({
  snapshot,
  onControl,
  onUpdateLimits,
  onUpdateBrief,
  onCreateChannel,
  onPostMessage,
  onCreateTask,
  onUpdateTask,
  onAddComment,
  onOpenChat,
  onRefreshDashboard,
  modelBuckets,
  modelPolicyNote,
}: SwarmTabViewContentProps) {
  const gt = useGT();
  const [section, setSection] = useState<SwarmRailSection>({ kind: "tasks" });
  const [addingChannel, setAddingChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelDescription, setNewChannelDescription] = useState("");
  const [creatingChannel, setCreatingChannel] = useState(false);
  const { swarm, channels, messages, tasks, comments, chats, quotas, compute, samples } = snapshot;

  const statusInfo = swarmStatusMeta(swarm.status, gt);
  const openTaskCount = tasks.filter(
    (t) => t.status === "open" || t.status === "in_progress" || t.status === "blocked",
  ).length;
  const activeQuotaCount = quotas.filter((q) => q.enabled).length;
  const participantChats = chats.filter((chat) => !chat.isOrchestrator);
  const activeChannel =
    section.kind === "channel"
      ? (channels.find((c) => c.id === section.channelId) ?? channels[0] ?? null)
      : null;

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

  return (
    <div className="flex h-full min-h-0 min-w-0 overflow-hidden border-t border-border/60 bg-background text-foreground">
      {/* Strict rail section order: RESOURCES -> BOARD -> CHANNELS -> CHATS */}
      <aside
        aria-label={gt("Swarm navigation")}
        className="flex w-56 shrink-0 flex-col border-r border-border/60 bg-card/20 text-xs"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden p-3">
          <section data-swarm-rail-section="RESOURCES" className="space-y-1">
            <div className="px-2 text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
              {gt("RESOURCES")}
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
                {gt("Quota")}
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
                {gt("Compute")}
              </span>
              {compute.cpuPercent !== null ? (
                <span aria-hidden="true" className="font-mono text-3xs text-muted-foreground">
                  {compute.cpuPercent.toFixed(0)}%
                </span>
              ) : null}
            </button>
          </section>

          <section data-swarm-rail-section="BOARD" className="space-y-1">
            <div className="px-2 text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
              {gt("BOARD")}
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
                {gt("Dashboard")}
              </span>
              {snapshot.dashboardUpdating ? (
                <span
                  aria-hidden="true"
                  className="size-1.5 animate-pulse rounded-full bg-warning"
                />
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => setSection({ kind: "brief" })}
              className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                section.kind === "brief"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <FileTextIcon className="size-3.5" />
                {gt("Brief")}
              </span>
            </button>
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
                {gt("Tasks")}
              </span>
              {openTaskCount > 0 ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-3xs font-medium text-foreground">
                  {openTaskCount}
                </span>
              ) : null}
            </button>
          </section>

          <section data-swarm-rail-section="CHANNELS" className="space-y-1">
            <div className="flex items-center justify-between px-2">
              <span className="text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
                {gt("CHANNELS")}
              </span>
              <button
                type="button"
                onClick={() => setAddingChannel((v) => !v)}
                className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                aria-label={gt("Add channel")}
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
                  placeholder={gt("channel-name")}
                  value={newChannelName}
                  onChange={(e) => setNewChannelName(e.target.value)}
                />
                <Input
                  size="sm"
                  maxLength={120}
                  placeholder={gt("Short description (optional)")}
                  value={newChannelDescription}
                  onChange={(e) => setNewChannelDescription(e.target.value)}
                />
                <div className="flex justify-end gap-1">
                  <Button type="button" size="xs" variant="ghost" onClick={closeAddChannel}>
                    {gt("Cancel")}
                  </Button>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={!newChannelName.trim() || creatingChannel}
                  >
                    {gt("Create")}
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
                  {channel.description ? (
                    <span className="block w-full truncate pl-5 text-3xs font-normal text-muted-foreground/80">
                      {channel.description}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </section>

          <section data-swarm-rail-section="CHATS" className="space-y-1">
            <button
              type="button"
              onClick={() => setSection({ kind: "chats" })}
              className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-left transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                section.kind === "chats" ? "bg-accent text-foreground" : "text-muted-foreground"
              }`}
            >
              <span className="text-3xs font-semibold tracking-wider uppercase">{gt("CHATS")}</span>
              <span className="font-mono text-3xs">{participantChats.length}</span>
            </button>
            <div className="space-y-0.5">
              {participantChats.length === 0 ? (
                <div className="px-2 py-1 text-2xs text-muted-foreground/70">
                  {gt("No chats yet")}
                </div>
              ) : (
                participantChats.map((chat) => (
                  <button
                    key={chat.threadId}
                    type="button"
                    onClick={() => onOpenChat(chat.threadId)}
                    className="group flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-md px-2 py-1 text-left text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <BotIcon className="size-3 shrink-0" />
                      {chat.workerKey ? (
                        <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                          {chat.workerKey}
                        </span>
                      ) : null}
                      <span className="truncate">{chat.title}</span>
                    </span>
                    <ArrowUpRightIcon className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
                  </button>
                ))
              )}
            </div>
          </section>
        </div>

        <div className="shrink-0 space-y-2 border-t border-border/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-muted-foreground">{gt("Status")}</span>
            <Badge variant={statusInfo.variant} size="sm">
              {statusInfo.label}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {swarm.status === "running" ? (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  className="flex-1"
                  onClick={() => void onControl("drain")}
                >
                  {gt("Drain")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  className="flex-1"
                  onClick={() => void onControl("pause")}
                >
                  <PauseIcon className="size-3" />
                  {gt("Pause")}
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="outline"
                className="flex-1"
                onClick={() => void onControl("resume")}
              >
                <PlayIcon className="size-3" />
                {gt("Resume")}
              </Button>
            )}
            {swarm.status !== "stopped" && swarm.status !== "completed" ? (
              <Button size="xs" variant="ghost" onClick={() => void onControl("stop")}>
                <SquareIcon className="size-3" />
                {gt("Stop")}
              </Button>
            ) : null}
          </div>
          {swarm.status === "running" ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="w-full justify-center"
              onClick={() => void onControl("reset_session")}
            >
              <RotateCcwIcon className="size-3" />
              {gt("Reset context")}
            </Button>
          ) : null}
        </div>
      </aside>

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-4">
        {section.kind === "quota" ? (
          <SwarmQuotaPanel
            quotas={quotas}
            limits={swarm.limits}
            samples={samples}
            modelBuckets={modelBuckets}
            modelPolicyNote={modelPolicyNote}
            onUpdateLimits={onUpdateLimits}
          />
        ) : section.kind === "compute" ? (
          <SwarmComputePanel
            compute={compute}
            limits={swarm.limits}
            samples={samples}
            onUpdateLimits={onUpdateLimits}
          />
        ) : section.kind === "dashboard" ? (
          <SwarmDashboardPanel
            html={swarm.dashboardHtml}
            updatedAt={swarm.dashboardUpdatedAt}
            updateCount={swarm.dashboardUpdateCount}
            updating={snapshot.dashboardUpdating === true}
            onRefresh={onRefreshDashboard}
          />
        ) : section.kind === "brief" ? (
          <SwarmBriefPanel brief={swarm.brief} onUpdateBrief={onUpdateBrief} />
        ) : section.kind === "tasks" ? (
          <SwarmTasksPanel
            tasks={tasks}
            comments={comments}
            chats={chats}
            locks={snapshot.locks ?? []}
            onCreateTask={onCreateTask}
            onUpdateTask={onUpdateTask}
            onAddComment={onAddComment}
            onOpenChat={onOpenChat}
          />
        ) : section.kind === "channel" ? (
          <SwarmChannelsPanel
            channel={activeChannel}
            messages={messages}
            onPostMessage={onPostMessage}
          />
        ) : (
          <SwarmChatsPanel chats={participantChats} tasks={tasks} onOpenChat={onOpenChat} />
        )}
      </main>
    </div>
  );
}

export function SwarmTabView({
  environmentId,
  threadRef,
  rootThreadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly rootThreadId: ThreadId;
}) {
  const gt = useGT();
  const snapshotResult = useAtomValue(
    swarmEnvironment.byRootThread({ environmentId, input: { rootThreadId } }),
  );
  const updateLimits = useAtomCommand(swarmEnvironment.updateLimits);
  const updateBrief = useAtomCommand(swarmEnvironment.updateBrief);
  const controlSwarm = useAtomCommand(swarmEnvironment.control);
  const createChannel = useAtomCommand(swarmEnvironment.createChannel);
  const postMessage = useAtomCommand(swarmEnvironment.postMessage);
  const createTask = useAtomCommand(swarmEnvironment.createTask);
  const updateTask = useAtomCommand(swarmEnvironment.updateTask);
  const addComment = useAtomCommand(swarmEnvironment.addTaskComment);
  const refreshDashboard = useAtomCommand(swarmEnvironment.refreshDashboard);
  const swarmDefaults = useEnvironmentSettings(
    environmentId,
    (s) => s.swarmDefaults ?? DEFAULT_SWARM_DEFAULTS,
  );

  const snapshot = snapshotResult._tag === "Success" ? snapshotResult.value : null;
  if (!snapshot) {
    return (
      <div className="flex h-full items-center justify-center border-t border-border/60 text-xs text-muted-foreground">
        {snapshotResult._tag === "Initial" ? gt("Loading swarm…") : gt("Swarm not found.")}
      </div>
    );
  }

  return (
    <SwarmTabViewContent
      snapshot={snapshot}
      onControl={async (action) => {
        await controlSwarm({ environmentId, input: { swarmId: snapshot.swarm.id, action } });
      }}
      onUpdateLimits={(limits) => {
        void updateLimits({ environmentId, input: { swarmId: snapshot.swarm.id, limits } });
      }}
      onUpdateBrief={async (brief) => {
        await updateBrief({ environmentId, input: { swarmId: snapshot.swarm.id, brief } });
      }}
      onCreateChannel={async ({ name, description }) => {
        await createChannel({
          environmentId,
          input: { swarmId: snapshot.swarm.id, name, description },
        });
      }}
      onPostMessage={async ({ channelId, body }) => {
        await postMessage({
          environmentId,
          input: {
            swarmId: snapshot.swarm.id,
            channelId,
            body,
            parentMessageId: null,
          },
        });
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
      modelBuckets={swarmDefaults.modelBuckets}
      modelPolicyNote={swarmDefaults.modelPolicyNote}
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
