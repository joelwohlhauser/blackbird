import { useAtomValue } from "@effect/atom-react";
import type { BoardTask, EnvironmentId, SwarmChatSummary, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { deriveProviderInstanceEntries } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";
import { type SwarmAgentStatusFilter } from "~/swarmTabStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

type ConcreteAgentBucket = Exclude<SwarmAgentStatusFilter, "all">;

const AGENT_FILTER_TABS: ReadonlyArray<SwarmAgentStatusFilter> = [
  "running",
  "waiting",
  "completed",
  "failed",
  "idle",
  "all",
];

export function agentStatusBucket(status: SwarmChatSummary["status"]): ConcreteAgentBucket {
  switch (status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "failed";
    case "idle":
    default:
      return "idle";
  }
}

function chatStatusColor(status: SwarmChatSummary["status"]): string {
  switch (agentStatusBucket(status)) {
    case "running":
      return "bg-success";
    case "waiting":
      return "bg-warning";
    case "completed":
      return "bg-info";
    case "failed":
      return "bg-error";
    case "idle":
      return "bg-muted-foreground";
  }
}

function agentFilterLabel(filter: SwarmAgentStatusFilter, gt: ReturnType<typeof useGT>): string {
  switch (filter) {
    case "running":
      return gt`Running`;
    case "waiting":
      return gt`Waiting`;
    case "completed":
      return gt`Completed`;
    case "failed":
      return gt`Failed`;
    case "idle":
      return gt`Idle`;
    case "all":
      return gt`All`;
  }
}

function agentStatusText(status: SwarmChatSummary["status"], gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "preparing":
      return gt`Preparing`;
    case "queued":
      return gt`Queued`;
    case "starting":
      return gt`Starting`;
    case "running":
      return gt`Running`;
    case "waiting":
      return gt`Waiting`;
    case "completed":
      return gt`Completed`;
    case "failed":
      return gt`Failed`;
    case "interrupted":
      return gt`Interrupted`;
    case "cancelled":
      return gt`Cancelled`;
    case "rolled_back":
      return gt`Rolled back`;
    case "idle":
      return gt`Idle`;
    default:
      return status;
  }
}

function parseWorkerKeyNumber(workerKey: string | null | undefined): number {
  if (!workerKey) return -1;
  const match = /^W-(\d+)$/i.exec(workerKey.trim());
  return match ? Number(match[1]) : -1;
}

function compareAgentsNewestFirst(a: SwarmChatSummary, b: SwarmChatSummary): number {
  if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  }
  const keyDiff = parseWorkerKeyNumber(b.workerKey) - parseWorkerKeyNumber(a.workerKey);
  if (keyDiff !== 0) return keyDiff;
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
}

function AgentProvider({
  environmentId,
  instanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string;
}) {
  const provider = useAtomValue(serverEnvironment.providersValueAtom(environmentId), (providers) =>
    providers?.find((candidate) => candidate.instanceId === instanceId),
  );
  const [entry] = deriveProviderInstanceEntries(provider ? [provider] : []);
  if (!entry) {
    return <span className="text-muted-foreground">{instanceId}</span>;
  }
  return (
    <>
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={entry.displayName}
        accentColor={entry.accentColor}
        acpRegistryAgentId={entry.acpRegistryAgentId}
        acpRegistryIconUrl={entry.acpRegistryIconUrl}
        iconClassName="size-3"
      />
      <span className="text-muted-foreground">{entry.displayName}</span>
    </>
  );
}

export function SwarmChatsPanel({
  environmentId,
  chats,
  tasks,
  filter: controlledFilter,
  onFilterChange,
  onOpenChat,
}: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly chats: ReadonlyArray<SwarmChatSummary>;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly filter?: SwarmAgentStatusFilter | undefined;
  readonly onFilterChange?: ((next: SwarmAgentStatusFilter) => void) | undefined;
  readonly onOpenChat: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [uncontrolledFilter, setUncontrolledFilter] = useState<SwarmAgentStatusFilter>("running");
  const filter = controlledFilter ?? uncontrolledFilter;
  const setFilter = (next: SwarmAgentStatusFilter) => {
    if (onFilterChange) onFilterChange(next);
    else setUncontrolledFilter(next);
  };

  const participantChats = chats
    .filter((chat) => !chat.isOrchestrator)
    .toSorted(compareAgentsNewestFirst);

  const countByBucket: Record<ConcreteAgentBucket, number> = {
    running: 0,
    waiting: 0,
    completed: 0,
    failed: 0,
    idle: 0,
  };
  const visibleChats: SwarmChatSummary[] = [];
  for (const chat of participantChats) {
    const bucket = agentStatusBucket(chat.status);
    countByBucket[bucket] += 1;
    if (filter === "all" || bucket === filter) {
      visibleChats.push(chat);
    }
  }

  const tasksByThreadId = new Map<ThreadId, BoardTask[]>();
  for (const task of tasks) {
    if (!task.assigneeThreadId || task.status === "cancelled") continue;
    const list = tasksByThreadId.get(task.assigneeThreadId);
    if (list) list.push(task);
    else tasksByThreadId.set(task.assigneeThreadId, [task]);
  }
  for (const list of tasksByThreadId.values()) {
    list.sort((a, b) => Number(a.status === "done") - Number(b.status === "done"));
  }

  return (
    <div className="min-w-0 space-y-3">
      <div>
        <h3 className="text-sm font-medium text-foreground">{gt`Agents`}</h3>
        <p className="text-xs text-muted-foreground">
          {gt`Spawned worker threads coordinated by this swarm.`}
        </p>
      </div>

      <ToggleGroup
        variant="segmented"
        value={[filter]}
        onValueChange={(next) => {
          const value = next[0];
          if (value) setFilter(value as SwarmAgentStatusFilter);
        }}
        className="max-w-full flex-wrap"
        data-swarm-agent-tabs
      >
        {AGENT_FILTER_TABS.map((tab) => {
          const count = tab === "all" ? participantChats.length : countByBucket[tab];
          return (
            <Toggle key={tab} value={tab}>
              <span className="inline-flex items-baseline gap-1.5">
                <span>{agentFilterLabel(tab, gt)}</span>
                <span className="text-2xs tabular-nums opacity-60">{count}</span>
              </span>
            </Toggle>
          );
        })}
      </ToggleGroup>

      {participantChats.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          {gt`No agents yet.`}
        </div>
      ) : visibleChats.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          {gt`No agents match this filter.`}
        </div>
      ) : (
        <div className="space-y-1.5">
          {visibleChats.map((chat) => {
            const assignedTasks = tasksByThreadId.get(chat.threadId) ?? [];
            return (
              <button
                key={chat.threadId}
                type="button"
                data-swarm-agent-row={chat.threadId}
                onClick={() => onOpenChat(chat.threadId)}
                className="flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-lg border border-border/70 bg-card/50 px-3 py-2 text-left transition-colors hover:border-border hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <div className="flex w-full min-w-0 items-center gap-2">
                  <span
                    className={`size-2 shrink-0 rounded-full ${chatStatusColor(chat.status)}`}
                  />
                  {chat.workerKey ? (
                    <Badge variant="outline" size="sm" className="shrink-0">
                      <span className="font-mono">{chat.workerKey}</span>
                    </Badge>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {chat.title}
                  </span>
                  <Badge variant="outline" size="sm" className="shrink-0">
                    {environmentId && chat.providerInstanceId ? (
                      <AgentProvider
                        environmentId={environmentId}
                        instanceId={chat.providerInstanceId}
                      />
                    ) : null}
                    <span>{chat.modelLabel}</span>
                  </Badge>
                </div>
                <div className="flex w-full min-w-0 items-center gap-2 overflow-hidden text-2xs text-muted-foreground">
                  <span className="shrink-0">{agentStatusText(chat.status, gt)}</span>
                  {chat.branch ? (
                    <span className="inline-flex min-w-0 items-center gap-1">
                      <GitBranchIcon className="size-3 shrink-0" />
                      <span className="truncate">{chat.branch}</span>
                    </span>
                  ) : null}
                  {assignedTasks.length > 0 ? (
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      {assignedTasks.slice(0, 2).map((t) => (
                        <Badge
                          key={t.id}
                          variant={t.status === "done" ? "outline" : "secondary"}
                          size="sm"
                          className="shrink-0"
                        >
                          <span
                            className={
                              t.status === "done" ? "font-mono text-muted-foreground" : "font-mono"
                            }
                          >
                            {t.key}
                          </span>
                        </Badge>
                      ))}
                      {assignedTasks.length > 2 ? (
                        <span className="font-mono text-3xs text-muted-foreground">
                          +{assignedTasks.length - 2}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
