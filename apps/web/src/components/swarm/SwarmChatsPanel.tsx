import { useAtomValue } from "@effect/atom-react";
import type { BoardTask, EnvironmentId, SwarmChatSummary, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { GitBranchIcon } from "lucide-react";

import { deriveProviderInstanceEntries } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";
import { type SwarmAgentStatusFilter } from "~/swarmTabStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SwarmFilterTabs } from "./SwarmFilterTabs";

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
  filter,
  onFilterChange,
  onOpenChat,
  onOpenTask,
}: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly chats: ReadonlyArray<SwarmChatSummary>;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly filter: SwarmAgentStatusFilter;
  readonly onFilterChange: (next: SwarmAgentStatusFilter) => void;
  readonly onOpenChat: (threadId: ThreadId) => void;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const gt = useGT();
  const countByBucket: Record<ConcreteAgentBucket, number> = {
    running: 0,
    waiting: 0,
    completed: 0,
    failed: 0,
    idle: 0,
  };
  const visibleChats: SwarmChatSummary[] = [];
  for (const chat of chats) {
    const bucket = agentStatusBucket(chat.status);
    countByBucket[bucket] += 1;
    if (filter === "all" || bucket === filter) {
      visibleChats.push(chat);
    }
  }

  visibleChats.sort(compareAgentsNewestFirst);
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
    <div className="@container min-w-0">
      <h3 className="mb-2 text-sm font-medium text-foreground">{gt`Agents`}</h3>
      <SwarmFilterTabs
        data-swarm-agent-tabs
        label={gt`Agent status`}
        value={filter}
        onChange={onFilterChange}
        options={AGENT_FILTER_TABS.map((tab) => ({
          value: tab,
          label: agentFilterLabel(tab, gt),
          count: tab === "all" ? chats.length : countByBucket[tab],
        }))}
      />

      {visibleChats.length === 0 ? (
        <p className="p-6 text-center text-xs text-muted-foreground">
          {chats.length === 0 ? gt`No agents yet.` : gt`No agents match this filter.`}
        </p>
      ) : (
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] mt-3 gap-x-3 gap-y-1.5 @lg:grid-cols-[auto_minmax(0,1fr)_auto_fit-content(35%)]">
          {visibleChats.map((chat) => {
            const assignedTasks = tasksByThreadId.get(chat.threadId);
            return (
              <div
                key={chat.threadId}
                className="relative col-span-full grid grid-cols-subgrid items-center rounded-lg border border-border/75 bg-card/60 px-2.5 transition-colors hover:border-foreground/20 hover:bg-accent/60"
              >
                <button
                  type="button"
                  data-swarm-agent-row={chat.threadId}
                  onClick={() => onOpenChat(chat.threadId)}
                  className="col-span-3 grid cursor-pointer grid-cols-subgrid items-baseline gap-y-1 py-2.5 text-left text-xs focus-visible:outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                >
                  <span className="inline-flex items-center gap-2 font-mono font-medium">
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${chatStatusColor(chat.status)}`}
                    />
                    {chat.workerKey}
                  </span>
                  <span className="line-clamp-2 font-medium wrap-anywhere text-foreground">
                    {chat.title}
                  </span>
                  <span className="text-right text-2xs text-muted-foreground">
                    {chat.status !== filter ? agentStatusText(chat.status, gt) : null}
                  </span>
                  <span className="col-start-2 col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1 truncate">
                      {environmentId && chat.providerInstanceId ? (
                        <AgentProvider
                          environmentId={environmentId}
                          instanceId={chat.providerInstanceId}
                        />
                      ) : null}
                      <span className="truncate">{chat.modelLabel}</span>
                    </span>
                    {chat.branch ? (
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono">
                        <GitBranchIcon className="size-3 shrink-0" />
                        <span className="truncate">{chat.branch}</span>
                      </span>
                    ) : null}
                  </span>
                </button>
                {assignedTasks ? (
                  <div className="col-span-2 col-start-2 flex min-w-0 flex-wrap pb-1.5 @lg:col-span-1 @lg:col-start-4 @lg:justify-end @lg:py-1.5">
                    {assignedTasks.slice(0, 2).map((task) => (
                      <Tooltip key={task.id}>
                        <TooltipTrigger
                          render={
                            <Button
                              data-swarm-agent-task={task.id}
                              variant={task.status === "done" ? "ghost-muted" : "link"}
                              size="xs"
                              aria-label={`${task.key} ${task.title}`}
                              onClick={() => onOpenTask(task)}
                            />
                          }
                        >
                          <span className="font-mono">{task.key}</span>
                        </TooltipTrigger>
                        <TooltipPopup>{task.title}</TooltipPopup>
                      </Tooltip>
                    ))}
                    {assignedTasks.length > 2 ? (
                      <Menu>
                        <MenuTrigger
                          render={<Button size="xs" variant="ghost-muted" />}
                          aria-label={gt`More assigned tasks`}
                        >
                          +{assignedTasks.length - 2}
                        </MenuTrigger>
                        <MenuPopup align="end">
                          {assignedTasks.slice(2).map((task) => (
                            <MenuItem
                              key={task.id}
                              data-swarm-agent-task={task.id}
                              onClick={() => onOpenTask(task)}
                            >
                              <span className="font-mono text-2xs">{task.key}</span>
                              <MenuItemLabel>{task.title}</MenuItemLabel>
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
