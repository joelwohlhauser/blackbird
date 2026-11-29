import {
  type BoardTaskPriority,
  type BoardTaskStatus,
  type EnvironmentId,
  type ScopedThreadRef,
  type SwarmControlAction,
  type SwarmLimits,
  type SwarmSnapshot,
  type SwarmStatus,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import {
  BotIcon,
  CpuIcon,
  GaugeIcon,
  HashIcon,
  KanbanIcon,
  NetworkIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import { useRightPanelStore } from "~/rightPanelStore";
import { swarmEnvironment } from "~/state/swarm";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SwarmChannelsPanel } from "./SwarmChannelsPanel";
import { SwarmChatsPanel } from "./SwarmChatsPanel";
import { SwarmComputePanel } from "./SwarmComputePanel";
import { SwarmQuotaPanel } from "./SwarmQuotaPanel";
import { SwarmTasksPanel } from "./SwarmTasksPanel";

export type SwarmRailSection =
  | { readonly kind: "quota" }
  | { readonly kind: "compute" }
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
  readonly onCreateChannel: (name: string) => Promise<void>;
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
}

export function SwarmTabViewContent({
  snapshot,
  onControl,
  onUpdateLimits,
  onCreateChannel,
  onPostMessage,
  onCreateTask,
  onUpdateTask,
  onAddComment,
  onOpenChat,
}: SwarmTabViewContentProps) {
  const gt = useGT();
  const [section, setSection] = useState<SwarmRailSection>({ kind: "tasks" });
  const [addingChannel, setAddingChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const { swarm, channels, messages, tasks, comments, chats, quotas, compute, samples } = snapshot;

  const statusInfo = swarmStatusMeta(swarm.status, gt);
  const openTaskCount = tasks.filter(
    (t) => t.status === "open" || t.status === "in_progress" || t.status === "blocked",
  ).length;
  const activeChannel =
    section.kind === "channel"
      ? (channels.find((c) => c.id === section.channelId) ?? channels[0] ?? null)
      : null;

  const handleAddChannel = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = newChannelName.trim();
    if (!trimmed) return;
    await onCreateChannel(trimmed);
    setNewChannelName("");
    setAddingChannel(false);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <NetworkIcon className="size-4 shrink-0 text-warning" />
          <h2 className="truncate text-sm font-semibold">{swarm.title}</h2>
          <Badge variant={statusInfo.variant} size="sm">
            {statusInfo.label}
          </Badge>
        </div>

        <div className="flex items-center gap-1.5">
          {swarm.status === "running" ? (
            <>
              <Button size="xs" variant="outline" onClick={() => void onControl("drain")}>
                {gt("Drain")}
              </Button>
              <Button size="xs" variant="outline" onClick={() => void onControl("pause")}>
                <PauseIcon className="size-3" />
                {gt("Pause")}
              </Button>
            </>
          ) : swarm.status === "paused_user" ||
            swarm.status === "paused_budget" ||
            swarm.status === "draining" ? (
            <Button size="xs" variant="outline" onClick={() => void onControl("resume")}>
              <PlayIcon className="size-3" />
              {gt("Resume")}
            </Button>
          ) : null}
          {swarm.status !== "stopped" && swarm.status !== "completed" ? (
            <Button size="xs" variant="ghost" onClick={() => void onControl("stop")}>
              <SquareIcon className="size-3" />
              {gt("Stop")}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Strict rail section order: RESOURCES -> BOARD -> CHANNELS -> CHATS */}
        <aside
          aria-label={gt("Swarm navigation")}
          className="flex w-52 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border/60 bg-card/20 p-3 text-xs"
        >
          <section data-swarm-rail-section="RESOURCES" className="space-y-1">
            <div className="px-2 text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
              {gt("RESOURCES")}
            </div>
            <button
              type="button"
              onClick={() => setSection({ kind: "quota" })}
              className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors ${
                section.kind === "quota"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <GaugeIcon className="size-3.5" />
                {gt("Quota")}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSection({ kind: "compute" })}
              className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors ${
                section.kind === "compute"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <CpuIcon className="size-3.5" />
                {gt("Compute")}
              </span>
            </button>
          </section>

          <section data-swarm-rail-section="BOARD" className="space-y-1">
            <div className="px-2 text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
              {gt("BOARD")}
            </div>
            <button
              type="button"
              onClick={() => setSection({ kind: "tasks" })}
              className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors ${
                section.kind === "tasks"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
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
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label={gt("Add channel")}
              >
                <PlusIcon className="size-3" />
              </button>
            </div>
            {addingChannel ? (
              <form onSubmit={(e) => void handleAddChannel(e)} className="flex gap-1 px-1 py-1">
                <Input
                  size="sm"
                  placeholder="channel-name"
                  value={newChannelName}
                  onChange={(e) => setNewChannelName(e.target.value)}
                />
              </form>
            ) : null}
            {channels.map((channel) => {
              const selected = section.kind === "channel" && section.channelId === channel.id;
              return (
                <button
                  key={channel.id}
                  type="button"
                  onClick={() => setSection({ kind: "channel", channelId: channel.id })}
                  className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors ${
                    selected
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
                  }`}
                >
                  <HashIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{channel.name}</span>
                </button>
              );
            })}
          </section>

          <section data-swarm-rail-section="CHATS" className="space-y-1">
            <button
              type="button"
              onClick={() => setSection({ kind: "chats" })}
              className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left ${
                section.kind === "chats" ? "bg-accent/70 text-foreground" : "text-muted-foreground"
              }`}
            >
              <span className="text-3xs font-semibold tracking-wider uppercase">{gt("CHATS")}</span>
              <span className="text-3xs">{chats.length}</span>
            </button>
            <div className="space-y-0.5">
              {chats.map((chat) => (
                <button
                  key={chat.threadId}
                  type="button"
                  onClick={() => onOpenChat(chat.threadId)}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
                >
                  {chat.isOrchestrator ? (
                    <NetworkIcon className="size-3 shrink-0 text-warning" />
                  ) : (
                    <BotIcon className="size-3 shrink-0" />
                  )}
                  <span className="truncate">{chat.title}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>

        <main className="min-h-0 flex-1 overflow-y-auto p-4">
          {section.kind === "quota" ? (
            <SwarmQuotaPanel
              quotas={quotas}
              limits={swarm.limits}
              samples={samples}
              onUpdateLimits={onUpdateLimits}
            />
          ) : section.kind === "compute" ? (
            <SwarmComputePanel
              compute={compute}
              limits={swarm.limits}
              samples={samples}
              onUpdateLimits={onUpdateLimits}
            />
          ) : section.kind === "tasks" ? (
            <SwarmTasksPanel
              tasks={tasks}
              comments={comments}
              chats={chats}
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
            <SwarmChatsPanel chats={chats} tasks={tasks} onOpenChat={onOpenChat} />
          )}
        </main>
      </div>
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
  const controlSwarm = useAtomCommand(swarmEnvironment.control);
  const createChannel = useAtomCommand(swarmEnvironment.createChannel);
  const postMessage = useAtomCommand(swarmEnvironment.postMessage);
  const createTask = useAtomCommand(swarmEnvironment.createTask);
  const updateTask = useAtomCommand(swarmEnvironment.updateTask);
  const addComment = useAtomCommand(swarmEnvironment.addTaskComment);

  const snapshot = snapshotResult._tag === "Success" ? snapshotResult.value : null;
  if (!snapshot) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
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
      onCreateChannel={async (name) => {
        await createChannel({
          environmentId,
          input: { swarmId: snapshot.swarm.id, name, description: null },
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
            notify: true,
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
      onOpenChat={(chatThreadId) => {
        if (chatThreadId === rootThreadId) {
          useRightPanelStore.getState().activateMainChat(threadRef);
          return;
        }
        useRightPanelStore.getState().openThread(threadRef, chatThreadId, "panel");
      }}
    />
  );
}
