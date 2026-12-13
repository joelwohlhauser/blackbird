import {
  BoardTask,
  compareBoardTaskPriority,
  SwarmComputeLiveState,
  SwarmId,
  SwarmProviderLiveQuota,
  SwarmProviderPauseState,
  type SwarmSnapshot,
  SwarmStatus,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

type Snapshot = Pick<SwarmSnapshot, "swarm" | "chats" | "quotas" | "compute" | "locks" | "tasks">;

const listLimit = 5;
const computeFields = [
  "cpuPercent",
  "swarmCpuPercent",
  "maxCpuPercent",
  "effectiveMaxCpuPercent",
  "linuxCgroupActive",
  "memoryPercent",
  "maxMemoryPercent",
] as const;
const quotaFields = [
  "providerInstanceId",
  "state",
  "weeklyUsedPercent",
  "softLimitPercent",
  "hardLimitPercent",
  "weeklyResetsAt",
  "sessionUsedPercent",
  "sessionResetsAt",
  "burnActive",
  "burnPaused",
] as const;

export const Capacity = Schema.Struct({
  swarmId: SwarmId,
  status: SwarmStatus,
  activeWorkers: Schema.Int,
  waitingWorkers: Schema.Int,
  totalWorkers: Schema.Int,
  compute: SwarmComputeLiveState.mapFields(Struct.pick(computeFields)),
  providers: Schema.Array(
    SwarmProviderLiveQuota.mapFields((fields) => ({
      ...Struct.pick(fields, quotaFields),
      available: Schema.Boolean,
      pause: Schema.optionalKey(SwarmProviderPauseState),
    })),
  ),
});

const Worker = Schema.Struct({
  worker: Schema.String,
  title: Schema.String,
  status: Schema.String,
  providerInstanceId: Schema.NullOr(Schema.String),
  waitingFor: Schema.optionalKey(Schema.Array(Schema.String)),
  updatedAt: Schema.String,
});
const Task = BoardTask.mapFields(Struct.pick(["key", "title", "priority", "status", "updatedAt"]));

export const StatusFields = {
  asOf: Schema.optional(Schema.String),
  workers: Schema.optional(Schema.Array(Worker)),
  recentWorkers: Schema.optional(Schema.Array(Worker)),
  readyTasks: Schema.optional(Schema.Array(Task)),
  needsAttention: Schema.optional(Schema.Array(Task)),
  recentTasks: Schema.optional(Schema.Array(Task)),
};

export function summarizeCapacity({ swarm, chats, locks, compute, quotas }: Snapshot) {
  const waitingFor = new Map<ThreadId, string[]>();
  for (const lock of locks ?? []) {
    for (const { threadId } of lock.waiters) {
      const resources = waitingFor.get(threadId) ?? [];
      resources.push(lock.resource);
      waitingFor.set(threadId, resources);
    }
  }

  const active = new Set<ThreadId>();
  let waitingWorkers = 0;
  let totalWorkers = 0;
  for (const chat of chats) {
    if (chat.isOrchestrator) continue;
    totalWorkers++;
    if (chat.status === "waiting" || waitingFor.has(chat.threadId)) {
      waitingWorkers++;
    } else if (!["preparing", "queued", "starting", "running"].includes(chat.status)) {
      continue;
    }
    active.add(chat.threadId);
  }

  const capacity = {
    swarmId: swarm.id,
    status: swarm.status,
    activeWorkers: active.size,
    waitingWorkers,
    totalWorkers,
    compute: Struct.pick(compute, computeFields),
    providers: quotas
      .filter((q) => q.enabled)
      .map((q) => {
        const pause = swarm.pausedProviders[q.providerInstanceId];
        return {
          ...Struct.pick(q, quotaFields),
          available: q.state === "ok" && !pause,
          ...(pause ? { pause } : {}),
        };
      }),
  };
  return { capacity, active, waitingFor };
}

export function newestFirst(a: { updatedAt: string }, b: { updatedAt: string }) {
  return b.updatedAt.localeCompare(a.updatedAt);
}

const preview = (title: string) => (title.length > 120 ? title.slice(0, 119) + "…" : title);

export function compactStatus(
  { chats, tasks }: Snapshot,
  { capacity, active, waitingFor }: ReturnType<typeof summarizeCapacity>,
  since = "",
) {
  const worker = (chat: Snapshot["chats"][number]) => {
    const resources = waitingFor.get(chat.threadId);
    return {
      worker: chat.workerKey ?? chat.threadId,
      title: preview(chat.title),
      status: resources ? "waiting" : chat.status,
      ...(resources ? { waitingFor: resources } : {}),
      providerInstanceId: chat.providerInstanceId,
      updatedAt: chat.updatedAt,
    };
  };
  const unfinished = new Set(
    tasks.filter((t) => t.status !== "done" && t.status !== "cancelled").map((t) => t.key),
  );
  const task = ({ key, title, priority, status, updatedAt }: BoardTask) => ({
    key,
    title: preview(title),
    priority,
    status,
    updatedAt,
  });
  const topTasks = (items: BoardTask[]) =>
    items
      .sort((a, b) => compareBoardTaskPriority(a.priority, b.priority) || newestFirst(a, b))
      .slice(0, listLimit)
      .map(task);
  return {
    capacity,
    totalChatCount: chats.length,
    workers: chats.filter((c) => active.has(c.threadId)).map(worker),
    recentWorkers: chats
      .filter((c) => !c.isOrchestrator && !active.has(c.threadId) && c.updatedAt > since)
      .sort(newestFirst)
      .slice(0, listLimit)
      .map(worker),
    readyTasks: topTasks(
      tasks.filter(
        (t) =>
          t.status === "open" &&
          !t.assigneeThreadId &&
          !t.blockedBy?.some((key) => unfinished.has(key)),
      ),
    ),
    needsAttention: topTasks(
      tasks.filter(
        (t) =>
          t.status === "blocked" ||
          (t.status === "in_progress" && (!t.assigneeThreadId || !active.has(t.assigneeThreadId))),
      ),
    ),
    recentTasks: tasks
      .filter((t) => !unfinished.has(t.key) && t.updatedAt > since)
      .sort(newestFirst)
      .slice(0, listLimit)
      .map(task),
  };
}
