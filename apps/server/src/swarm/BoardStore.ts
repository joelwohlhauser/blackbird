import {
  type BoardChannel,
  type BoardLockWaiter,
  type BoardMessage,
  type BoardResourceLock,
  type BoardSubscription,
  type BoardSubscriptionKind,
  type BoardSubscriptionMode,
  type BoardTask,
  type BoardTaskComment,
  type BoardTaskPriority,
  type BoardTaskStatus,
  type BoardThreadCursor,
  DEFAULT_SWARM_ADVISOR_INTERVAL_SEC,
  IsoDateTime,
  ProjectId,
  type SwarmAdvisorRun,
  type SwarmAdvisorRunOutcome,
  type SwarmAdvisorRunStatus,
  type SwarmAdvisorRunTrigger,
  SwarmId,
  defaultSwarmLimits,
  SwarmLimits,
  type SwarmMetricSample,
  type SwarmProviderPauseState,
  type SwarmQuotaBurnTarget,
  type SwarmRecord,
  SwarmRequestError,
  type SwarmStatus,
  ThreadId,
  DEFAULT_SWARM_CONTEXT,
  SwarmContext,
  truncateSwarmBrief,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { BoardSqlClient } from "./BoardSqlite.ts";

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const DEFAULT_LEASE_TTL_MS = 5 * 60_000;
const DEFAULT_LOCK_TTL_MS = 5 * 60_000;
const METRIC_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const METRIC_MAX_SAMPLES_PER_SWARM = 25_000;
const SNAPSHOT_MESSAGE_LIMIT = 500;
const SNAPSHOT_RECENT_WINDOW_MS = 2 * 60 * 60 * 1000;
const SNAPSHOT_TOTAL_SAMPLE_BUDGET = 480;
const CHANNEL_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const RESOURCE_NAME_PATTERN = /^[a-z0-9][a-z0-9:._/-]{0,63}$/;

function pickEvenlySpaced<T>(items: ReadonlyArray<T>, maxCount: number): ReadonlyArray<T> {
  if (maxCount <= 0) return [];
  if (items.length <= maxCount) return items;
  if (maxCount === 1) return [items[items.length - 1]!];
  const result: Array<T> = [];
  const lastIndex = items.length - 1;
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i * lastIndex) / (maxCount - 1));
    result.push(items[idx]!);
  }
  return result;
}

function downsampleMetricSampleRows(
  rowsAsc: ReadonlyArray<MetricSampleRow>,
): ReadonlyArray<MetricSampleRow> {
  if (rowsAsc.length <= SNAPSHOT_TOTAL_SAMPLE_BUDGET) {
    return rowsAsc;
  }
  const latestMs = Date.parse(rowsAsc[rowsAsc.length - 1]!.sampled_at);
  if (!Number.isFinite(latestMs)) {
    return pickEvenlySpaced(rowsAsc, SNAPSHOT_TOTAL_SAMPLE_BUDGET);
  }
  const recentCutoffMs = latestMs - SNAPSHOT_RECENT_WINDOW_MS;
  const older: Array<MetricSampleRow> = [];
  const recent: Array<MetricSampleRow> = [];
  for (const row of rowsAsc) {
    const ms = Date.parse(row.sampled_at);
    if (Number.isFinite(ms) && ms >= recentCutoffMs) {
      recent.push(row);
    } else {
      older.push(row);
    }
  }
  const recentBudget =
    recent.length <= SNAPSHOT_TOTAL_SAMPLE_BUDGET ? recent.length : SNAPSHOT_TOTAL_SAMPLE_BUDGET;
  const historyBudget = Math.max(0, SNAPSHOT_TOTAL_SAMPLE_BUDGET - recentBudget);
  const sampledOlder = pickEvenlySpaced(older, historyBudget);
  const sampledRecent = pickEvenlySpaced(recent, recentBudget);
  return [...sampledOlder, ...sampledRecent];
}

export interface BoardChangeEvent {
  readonly swarmId: SwarmId;
  readonly kind:
    | "swarm"
    | "channel"
    | "message"
    | "task"
    | "comment"
    | "metrics"
    | "subscription"
    | "lock"
    | "advisor"
    | "purged";
}

export interface SwarmStoredData {
  readonly swarm: SwarmRecord;
  readonly channels: ReadonlyArray<BoardChannel>;
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly comments: ReadonlyArray<BoardTaskComment>;
  readonly samples: ReadonlyArray<SwarmMetricSample>;
  readonly locks?: ReadonlyArray<BoardResourceLock>;
  readonly subscriptions?: ReadonlyArray<BoardSubscription>;
  readonly advisorRuns?: ReadonlyArray<SwarmAdvisorRun>;
  readonly orchestratorDirectEditCount?: number;
}

export interface SwarmPromptContextData {
  readonly swarm: SwarmRecord;
  readonly channels: ReadonlyArray<BoardChannel>;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly locks: ReadonlyArray<BoardResourceLock>;
  readonly subscriptions: ReadonlyArray<BoardSubscription>;
  readonly orchestratorDirectEditCount: number;
}

export interface BoardLockHandoff {
  readonly resource: string;
  readonly grantedTo: BoardLockWaiter | null;
  readonly lock: BoardResourceLock | null;
}

interface SwarmRow {
  readonly swarm_id: string;
  readonly root_thread_id: string;
  readonly project_id: string;
  readonly title: string;
  readonly context_json: string | null;
  readonly brief: string;
  readonly status: string;
  readonly limits_json: string;
  readonly heartbeat_interval_sec: number;
  readonly next_heartbeat_at: string | null;
  readonly advisor_interval_sec?: number | undefined;
  readonly next_advisor_at?: string | null | undefined;
  readonly paused_providers_json: string;
  readonly completion_summary: string | null;
  readonly next_task_seq: number;
  readonly next_worker_seq?: number | undefined;
  readonly dashboard_html?: string | null | undefined;
  readonly dashboard_updated_at?: string | null | undefined;
  readonly dashboard_last_duration_ms?: number | null | undefined;
  readonly dashboard_update_count?: number | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ChannelRow {
  readonly channel_id: string;
  readonly swarm_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly created_at: string;
}

interface MessageRow {
  readonly message_id: string;
  readonly swarm_id: string;
  readonly channel_id: string;
  readonly parent_message_id: string | null;
  readonly author_thread_id: string | null;
  readonly author_label: string;
  readonly body: string;
  readonly notify: number;
  readonly created_at: string;
}

interface TaskRow {
  readonly task_id: string;
  readonly swarm_id: string;
  readonly task_key: string;
  readonly title: string;
  readonly description: string;
  readonly status: string;
  readonly priority: string;
  readonly labels_json: string;
  readonly blocked_by_json?: string | undefined;
  readonly assignee_thread_id: string | null;
  readonly lease_expires_at: string | null;
  readonly claim_epoch: number;
  readonly branch_name: string | null;
  readonly worktree_path: string | null;
  readonly soft_timeout_minutes?: number | null | undefined;
  readonly claimed_at?: string | null | undefined;
  readonly conclude_sent_at?: string | null | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SubscriptionRow {
  readonly subscription_id: string;
  readonly swarm_id: string;
  readonly thread_id: string;
  readonly kind: string;
  readonly target: string;
  readonly mode: string;
  readonly one_shot: number;
  readonly created_at: string;
}

interface LockRow {
  readonly swarm_id: string;
  readonly resource: string;
  readonly holder_thread_id: string;
  readonly holder_label: string;
  readonly reason: string;
  readonly lease_expires_at: string;
  readonly waiters_json: string;
  readonly acquired_at: string;
  readonly updated_at: string;
}

interface TaskCommentRow {
  readonly comment_id: string;
  readonly task_id: string;
  readonly swarm_id: string;
  readonly author_thread_id: string | null;
  readonly author_label: string;
  readonly body: string;
  readonly created_at: string;
}

interface MetricSampleRow {
  readonly sample_id: string;
  readonly swarm_id: string;
  readonly sampled_at: string;
  readonly cpu_percent: number | null;
  readonly swarm_cpu_percent?: number | null;
  readonly memory_percent: number;
  readonly provider_weekly_percent_json: string;
}

interface AdvisorRunRow {
  readonly run_id: string;
  readonly swarm_id: string;
  readonly thread_id: string;
  readonly trigger: string;
  readonly status: string;
  readonly outcome: string | null;
  readonly posted_message_id: string | null;
  readonly summary: string | null;
  readonly duration_ms: number | null;
  readonly started_at: string;
  readonly completed_at: string | null;
}

const ADVISOR_CHANNEL_DESCRIPTION =
  "Periodic read-only retrospective and strategic advice from the Swarm Advisor";

const sortChannels = (channels: ReadonlyArray<BoardChannel>): ReadonlyArray<BoardChannel> => {
  const rank = (name: string): number => (name === "general" ? 0 : name === "advisor" ? 1 : 2);
  return channels.toSorted((a, b) => {
    const rankDiff = rank(a.name) - rank(b.name);
    if (rankDiff !== 0) return rankDiff;
    return a.createdAt.localeCompare(b.createdAt);
  });
};

const nowIso = (): Effect.Effect<IsoDateTime> =>
  Effect.map(Clock.currentTimeMillis, (ms) =>
    IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms))),
  );

const addMsIso = (baseIso: string, deltaMs: number): IsoDateTime =>
  IsoDateTime.make(
    DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(baseIso), { milliseconds: deltaMs })),
  );

const normalizeChannelName = (rawName: string): Effect.Effect<string, SwarmRequestError> => {
  const normalized = rawName.trim().replace(/^#+/, "").toLowerCase();
  if (!CHANNEL_NAME_PATTERN.test(normalized)) {
    return Effect.fail(
      new SwarmRequestError({
        code: "invalid_input",
        message: `Invalid channel name "${rawName}". Use 1-48 lowercase letters, numbers, '.', '-', or '_'.`,
      }),
    );
  }
  return Effect.succeed(normalized);
};

const normalizeResourceName = (rawResource: string): Effect.Effect<string, SwarmRequestError> => {
  const normalized = rawResource.trim().toLowerCase();
  if (!RESOURCE_NAME_PATTERN.test(normalized)) {
    return Effect.fail(
      new SwarmRequestError({
        code: "invalid_input",
        message: `Invalid resource name "${rawResource}". Use 1-64 lowercase letters, numbers, ':', '.', '_', '/', or '-'.`,
      }),
    );
  }
  return Effect.succeed(normalized);
};

const normalizeBlockedBy = (
  raw: ReadonlyArray<string> | undefined,
  selfKey?: string,
): ReadonlyArray<string> => {
  if (!raw || raw.length === 0) return [];
  const selfUpper = selfKey?.trim().toUpperCase();
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const item of raw) {
    const normalized = item.trim().toUpperCase();
    if (!normalized || normalized === selfUpper || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
};

const normalizeSubscriptionTarget = (
  kind: BoardSubscriptionKind,
  rawTarget: string,
): Effect.Effect<string, SwarmRequestError> => {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return Effect.fail(
      new SwarmRequestError({
        code: "invalid_input",
        message: "Subscription target cannot be empty.",
      }),
    );
  }
  if (kind === "channel") {
    return Effect.succeed(trimmed.replace(/^#+/, "").toLowerCase());
  }
  if (kind === "task") {
    return Effect.succeed(trimmed.toUpperCase());
  }
  return Effect.succeed(trimmed);
};

const parseJsonRecord = <T>(raw: string, fallback: T): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const decodeSwarmContext = Schema.decodeUnknownOption(Schema.fromJsonString(SwarmContext));
const decodeSwarmLimitsJson = Schema.decodeUnknownOption(Schema.fromJsonString(SwarmLimits));

const decodeSwarmRow = (row: SwarmRow): SwarmRecord => ({
  id: SwarmId.make(row.swarm_id),
  rootThreadId: ThreadId.make(row.root_thread_id),
  projectId: ProjectId.make(row.project_id),
  title: row.title,
  ...(row.context_json == null
    ? {}
    : {
        context: Option.getOrElse(
          decodeSwarmContext(row.context_json),
          () => DEFAULT_SWARM_CONTEXT,
        ),
      }),
  brief: row.brief,
  status: row.status as SwarmStatus,
  limits: Option.getOrElse(decodeSwarmLimitsJson(row.limits_json), () => defaultSwarmLimits()),
  heartbeatIntervalSec: Number(row.heartbeat_interval_sec),
  nextHeartbeatAt: row.next_heartbeat_at === null ? null : IsoDateTime.make(row.next_heartbeat_at),
  advisorIntervalSec: Number(row.advisor_interval_sec ?? DEFAULT_SWARM_ADVISOR_INTERVAL_SEC),
  nextAdvisorAt: row.next_advisor_at == null ? null : IsoDateTime.make(row.next_advisor_at),
  pausedProviders: parseJsonRecord<Record<string, SwarmProviderPauseState>>(
    row.paused_providers_json,
    {},
  ),
  completionSummary: row.completion_summary,
  dashboardHtml: row.dashboard_html ?? null,
  dashboardUpdatedAt:
    row.dashboard_updated_at == null ? null : IsoDateTime.make(row.dashboard_updated_at),
  dashboardLastDurationMs:
    row.dashboard_last_duration_ms == null ? null : Number(row.dashboard_last_duration_ms),
  dashboardUpdateCount: Number(row.dashboard_update_count ?? 0),
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const decodeChannelRow = (row: ChannelRow): BoardChannel => ({
  id: row.channel_id,
  swarmId: SwarmId.make(row.swarm_id),
  name: row.name,
  description: row.description,
  createdAt: IsoDateTime.make(row.created_at),
});

const decodeMessageRow = (row: MessageRow): BoardMessage => ({
  id: row.message_id,
  swarmId: SwarmId.make(row.swarm_id),
  channelId: row.channel_id,
  parentMessageId: row.parent_message_id,
  authorThreadId: row.author_thread_id === null ? null : ThreadId.make(row.author_thread_id),
  authorLabel: row.author_label,
  body: row.body,
  notify: Boolean(row.notify),
  createdAt: IsoDateTime.make(row.created_at),
});

const decodeAdvisorRunRow = (row: AdvisorRunRow): SwarmAdvisorRun => ({
  id: row.run_id,
  swarmId: SwarmId.make(row.swarm_id),
  threadId: ThreadId.make(row.thread_id),
  trigger: row.trigger as SwarmAdvisorRunTrigger,
  status: row.status as SwarmAdvisorRunStatus,
  outcome: row.outcome === null ? null : (row.outcome as SwarmAdvisorRunOutcome),
  postedMessageId: row.posted_message_id,
  summary: row.summary,
  durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
  startedAt: IsoDateTime.make(row.started_at),
  completedAt: row.completed_at === null ? null : IsoDateTime.make(row.completed_at),
});

const decodeTaskRow = (row: TaskRow): BoardTask => {
  const blockedBy = parseJsonRecord<ReadonlyArray<string>>(row.blocked_by_json ?? "[]", []);
  return {
    id: row.task_id,
    swarmId: SwarmId.make(row.swarm_id),
    key: row.task_key,
    title: row.title,
    description: row.description,
    status: (row.status === "backlog" ? "open" : row.status) as BoardTaskStatus,
    priority: row.priority as BoardTaskPriority,
    labels: parseJsonRecord<ReadonlyArray<string>>(row.labels_json, []),
    ...(blockedBy.length > 0 ? { blockedBy } : {}),
    assigneeThreadId:
      row.assignee_thread_id === null ? null : ThreadId.make(row.assignee_thread_id),
    leaseExpiresAt: row.lease_expires_at === null ? null : IsoDateTime.make(row.lease_expires_at),
    claimEpoch: Number(row.claim_epoch),
    branchName: row.branch_name,
    worktreePath: row.worktree_path,
    ...(row.soft_timeout_minutes != null
      ? { softTimeoutMinutes: Number(row.soft_timeout_minutes) }
      : {}),
    ...(row.claimed_at != null ? { claimedAt: IsoDateTime.make(row.claimed_at) } : {}),
    ...(row.conclude_sent_at != null
      ? { concludeSentAt: IsoDateTime.make(row.conclude_sent_at) }
      : {}),
    createdAt: IsoDateTime.make(row.created_at),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
};

const decodeSubscriptionRow = (row: SubscriptionRow): BoardSubscription => ({
  id: row.subscription_id,
  swarmId: SwarmId.make(row.swarm_id),
  threadId: ThreadId.make(row.thread_id),
  kind: row.kind as BoardSubscriptionKind,
  target: row.target,
  mode: row.mode as BoardSubscriptionMode,
  oneShot: Boolean(row.one_shot),
  createdAt: IsoDateTime.make(row.created_at),
});

const decodeLockRow = (row: LockRow): BoardResourceLock => ({
  swarmId: SwarmId.make(row.swarm_id),
  resource: row.resource,
  holderThreadId: ThreadId.make(row.holder_thread_id),
  holderLabel: row.holder_label,
  reason: row.reason,
  leaseExpiresAt: IsoDateTime.make(row.lease_expires_at),
  waiters: parseJsonRecord<ReadonlyArray<BoardLockWaiter>>(row.waiters_json, []),
  acquiredAt: IsoDateTime.make(row.acquired_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

export const listUnresolvedDependencies = (
  task: Pick<BoardTask, "blockedBy">,
  allTasks: ReadonlyArray<Pick<BoardTask, "key" | "status">>,
): ReadonlyArray<string> => {
  const deps = task.blockedBy;
  if (!deps || deps.length === 0) return [];
  const statusByKey = new Map(allTasks.map((t) => [t.key.toUpperCase(), t.status]));
  return deps.filter((dep) => {
    const status = statusByKey.get(dep.toUpperCase());
    return status !== undefined && status !== "done" && status !== "cancelled";
  });
};

export const hasUnresolvedDependencies = (
  task: Pick<BoardTask, "blockedBy">,
  allTasks: ReadonlyArray<Pick<BoardTask, "key" | "status">>,
): boolean => listUnresolvedDependencies(task, allTasks).length > 0;

const decodeTaskCommentRow = (row: TaskCommentRow): BoardTaskComment => ({
  id: row.comment_id,
  taskId: row.task_id,
  swarmId: SwarmId.make(row.swarm_id),
  authorThreadId: row.author_thread_id === null ? null : ThreadId.make(row.author_thread_id),
  authorLabel: row.author_label,
  body: row.body,
  createdAt: IsoDateTime.make(row.created_at),
});

const decodeMetricSampleRow = (row: MetricSampleRow): SwarmMetricSample => ({
  sampledAt: IsoDateTime.make(row.sampled_at),
  cpuPercent: row.cpu_percent === null ? null : Number(row.cpu_percent),
  swarmCpuPercent: row.swarm_cpu_percent == null ? null : Number(row.swarm_cpu_percent),
  memoryPercent: Number(row.memory_percent),
  providerWeeklyPercent: parseJsonRecord<Record<string, number>>(
    row.provider_weekly_percent_json,
    {},
  ),
});

export class BoardStore extends Context.Service<
  BoardStore,
  {
    readonly changes: Stream.Stream<BoardChangeEvent>;
    readonly createSwarm: (input: {
      readonly swarmId?: SwarmId | undefined;
      readonly rootThreadId: ThreadId;
      readonly projectId: ProjectId;
      readonly title: string;
      readonly context?: SwarmContext | undefined;
      readonly brief?: string | undefined;
      readonly limits: SwarmLimits;
      readonly heartbeatIntervalSec: number;
      readonly advisorIntervalSec?: number | undefined;
      readonly initialTaskTitle?: string | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<
      {
        readonly swarm: SwarmRecord;
        readonly generalChannel: BoardChannel;
        readonly advisorChannel: BoardChannel;
        readonly initialTask: BoardTask | null;
      },
      SwarmRequestError
    >;
    readonly getSwarm: (swarmId: SwarmId) => Effect.Effect<Option.Option<SwarmRecord>>;
    readonly requireSwarm: (swarmId: SwarmId) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly getSwarmByRootThread: (
      rootThreadId: ThreadId,
    ) => Effect.Effect<Option.Option<SwarmRecord>>;
    readonly listSwarms: (input?: {
      readonly includeEnded?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<SwarmRecord>>;
    readonly listSwarmData: (swarmId: SwarmId) => Effect.Effect<SwarmStoredData, SwarmRequestError>;
    readonly getSwarmPromptContext: (
      swarmId: SwarmId,
    ) => Effect.Effect<SwarmPromptContextData, SwarmRequestError>;
    readonly recordOrchestratorDirectEdit: (swarmId: SwarmId) => Effect.Effect<number>;
    readonly resetOrchestratorDirectEdits: (swarmId: SwarmId) => Effect.Effect<void>;
    readonly getOrchestratorDirectEditCount: (swarmId: SwarmId) => Effect.Effect<number>;
    readonly updateSwarmLimits: (input: {
      readonly swarmId: SwarmId;
      readonly limits: SwarmLimits;
    }) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly clearExpiredBurnTargets: (input: {
      readonly swarmId: SwarmId;
      readonly expectedTargets: ReadonlyArray<{
        readonly providerInstanceId: string;
        readonly burnTarget: SwarmQuotaBurnTarget;
      }>;
    }) => Effect.Effect<boolean, SwarmRequestError>;
    readonly updateSwarmBrief: (input: {
      readonly swarmId: SwarmId;
      readonly brief: string;
    }) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly updateSwarmDashboard: (input: {
      readonly swarmId: SwarmId;
      readonly html: string;
      readonly updatedAt?: IsoDateTime | undefined;
      readonly durationMs?: number | null | undefined;
    }) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly allocateWorkerKey: (swarmId: SwarmId) => Effect.Effect<string, SwarmRequestError>;
    readonly updateSwarmState: (input: {
      readonly swarmId: SwarmId;
      readonly context?: SwarmContext | undefined;
      readonly status?: SwarmStatus | undefined;
      readonly heartbeatIntervalSec?: number | undefined;
      readonly nextHeartbeatAt?: string | null | undefined;
      readonly advisorIntervalSec?: number | undefined;
      readonly nextAdvisorAt?: string | null | undefined;
      readonly pausedProviders?: Readonly<Record<string, SwarmProviderPauseState>> | undefined;
      readonly completionSummary?: string | null | undefined;
    }) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly ensureAdvisorChannel: (
      swarmId: SwarmId,
    ) => Effect.Effect<BoardChannel, SwarmRequestError>;
    readonly createChannel: (input: {
      readonly swarmId: SwarmId;
      readonly name: string;
      readonly description?: string | null | undefined;
    }) => Effect.Effect<BoardChannel, SwarmRequestError>;
    readonly listChannels: (
      swarmId: SwarmId,
    ) => Effect.Effect<ReadonlyArray<BoardChannel>, SwarmRequestError>;
    readonly findChannel: (
      swarmId: SwarmId,
      channelIdOrName: string,
    ) => Effect.Effect<BoardChannel, SwarmRequestError>;
    readonly getChannelById: (
      swarmId: SwarmId,
      channelId: string,
    ) => Effect.Effect<BoardChannel, SwarmRequestError>;
    readonly getMessage: (
      swarmId: SwarmId,
      messageId: string,
    ) => Effect.Effect<BoardMessage, SwarmRequestError>;
    readonly postMessage: (input: {
      readonly swarmId: SwarmId;
      readonly channelId: string;
      readonly authorThreadId?: ThreadId | null | undefined;
      readonly authorLabel: string;
      readonly body: string;
      readonly parentMessageId?: string | null | undefined;
      readonly notify?: boolean | undefined;
    }) => Effect.Effect<BoardMessage, SwarmRequestError>;
    readonly listMessages: (input: {
      readonly swarmId: SwarmId;
      readonly channelId?: string | undefined;
      readonly limit?: number | undefined;
      readonly afterIso?: string | undefined;
    }) => Effect.Effect<ReadonlyArray<BoardMessage>, SwarmRequestError>;
    readonly listMessagesPage: (input: {
      readonly swarmId: SwarmId;
      readonly channelId?: string | undefined;
      readonly limit?: number | undefined;
      readonly afterIso?: string | undefined;
      readonly topLevelOnly?: boolean | undefined;
    }) => Effect.Effect<
      { readonly messages: ReadonlyArray<BoardMessage>; readonly hasMore: boolean },
      SwarmRequestError
    >;
    readonly listThreadReplies: (input: {
      readonly swarmId: SwarmId;
      readonly parentMessageId: string;
      readonly limit?: number | undefined;
      readonly afterIso?: string | undefined;
      readonly afterMessageId?: string | undefined;
      readonly afterSeq?: number | undefined;
      readonly latest?: boolean | undefined;
    }) => Effect.Effect<
      {
        readonly parent: BoardMessage;
        readonly replies: ReadonlyArray<BoardMessage>;
        readonly hasMore: boolean;
        readonly nextCursor: BoardThreadCursor | null;
      },
      SwarmRequestError
    >;
    readonly listThreadParticipantThreadIds: (
      swarmId: SwarmId,
      parentMessageId: string,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, SwarmRequestError>;
    readonly createTask: (input: {
      readonly swarmId: SwarmId;
      readonly title: string;
      readonly description?: string | undefined;
      readonly status?: BoardTaskStatus | undefined;
      readonly priority?: BoardTaskPriority | undefined;
      readonly labels?: ReadonlyArray<string> | undefined;
      readonly blockedBy?: ReadonlyArray<string> | undefined;
      readonly softTimeoutMinutes?: number | null | undefined;
    }) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly getTask: (
      swarmId: SwarmId,
      taskIdOrKey: string,
    ) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly listTasks: (
      swarmId: SwarmId,
      status?: BoardTaskStatus,
    ) => Effect.Effect<ReadonlyArray<BoardTask>, SwarmRequestError>;
    readonly listTasksFiltered: (input: {
      readonly swarmId: SwarmId;
      readonly status?: BoardTaskStatus | undefined;
      readonly limit?: number | undefined;
      readonly updatedAfterIso?: string | undefined;
      readonly includeDescriptions?: boolean | undefined;
    }) => Effect.Effect<
      {
        readonly tasks: ReadonlyArray<BoardTask>;
        readonly totalCount: number;
        readonly hasMore: boolean;
      },
      SwarmRequestError
    >;
    readonly listNewlyUnblockedDependents: (
      swarmId: SwarmId,
      completedTaskKey: string,
    ) => Effect.Effect<ReadonlyArray<BoardTask>, SwarmRequestError>;
    readonly updateTask: (input: {
      readonly swarmId: SwarmId;
      readonly taskId: string;
      readonly title?: string | undefined;
      readonly description?: string | undefined;
      readonly status?: BoardTaskStatus | undefined;
      readonly priority?: BoardTaskPriority | undefined;
      readonly labels?: ReadonlyArray<string> | undefined;
      readonly blockedBy?: ReadonlyArray<string> | undefined;
      readonly assigneeThreadId?: ThreadId | null | undefined;
      readonly branchName?: string | null | undefined;
      readonly worktreePath?: string | null | undefined;
      readonly softTimeoutMinutes?: number | null | undefined;
      readonly expectedClaimEpoch?: number | undefined;
    }) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly markTaskConcludeSent: (input: {
      readonly swarmId: SwarmId;
      readonly taskId: string;
      readonly sentAt?: IsoDateTime | undefined;
    }) => Effect.Effect<void>;
    readonly claimTask: (input: {
      readonly swarmId: SwarmId;
      readonly taskId: string;
      readonly threadId: ThreadId;
      readonly expectedClaimEpoch?: number | undefined;
      readonly leaseTtlMs?: number | undefined;
      readonly branchName?: string | null | undefined;
      readonly worktreePath?: string | null | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly syncThreadWorktree: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly branchName: string | null;
      readonly worktreePath: string | null;
    }) => Effect.Effect<ReadonlyArray<BoardTask>>;
    readonly renewLeasesForThread: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly leaseTtlMs?: number | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<number>;
    readonly releaseLeasesForThread: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly resetStatusToOpen?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<BoardTask>>;
    readonly reclaimExpiredLeases: (
      swarmId: SwarmId,
      nowIso?: IsoDateTime,
    ) => Effect.Effect<ReadonlyArray<BoardTask>>;
    readonly addTaskComment: (input: {
      readonly swarmId: SwarmId;
      readonly taskId: string;
      readonly authorThreadId?: ThreadId | null | undefined;
      readonly authorLabel: string;
      readonly body: string;
    }) => Effect.Effect<
      { readonly comment: BoardTaskComment; readonly task: BoardTask },
      SwarmRequestError
    >;
    readonly listTaskComments: (
      swarmId: SwarmId,
      taskId?: string,
    ) => Effect.Effect<ReadonlyArray<BoardTaskComment>, SwarmRequestError>;
    readonly subscribe: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly kind: BoardSubscriptionKind;
      readonly target: string;
      readonly mode?: BoardSubscriptionMode | undefined;
      readonly oneShot?: boolean | undefined;
    }) => Effect.Effect<BoardSubscription, SwarmRequestError>;
    readonly unsubscribe: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly kind?: BoardSubscriptionKind | undefined;
      readonly target?: string | undefined;
    }) => Effect.Effect<number, SwarmRequestError>;
    readonly listSubscriptions: (
      swarmId: SwarmId,
      filter?: {
        readonly threadId?: ThreadId | undefined;
        readonly kind?: BoardSubscriptionKind | undefined;
        readonly target?: string | undefined;
      },
    ) => Effect.Effect<ReadonlyArray<BoardSubscription>, SwarmRequestError>;
    readonly removeSubscriptionsByIds: (
      swarmId: SwarmId,
      subscriptionIds: ReadonlyArray<string>,
    ) => Effect.Effect<void>;
    readonly acquireLock: (input: {
      readonly swarmId: SwarmId;
      readonly resource: string;
      readonly threadId: ThreadId;
      readonly label: string;
      readonly reason?: string | undefined;
      readonly leaseTtlMs?: number | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<
      {
        readonly acquired: boolean;
        readonly queued: boolean;
        readonly lock: BoardResourceLock;
      },
      SwarmRequestError
    >;
    readonly releaseLock: (input: {
      readonly swarmId: SwarmId;
      readonly resource: string;
      readonly threadId: ThreadId;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<{ readonly released: boolean } & BoardLockHandoff, SwarmRequestError>;
    readonly releaseLocksForThread: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<ReadonlyArray<BoardLockHandoff>>;
    readonly renewLocksForThread: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly leaseTtlMs?: number | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<number>;
    readonly reclaimExpiredLocks: (
      swarmId: SwarmId,
      nowIso?: IsoDateTime,
    ) => Effect.Effect<ReadonlyArray<BoardLockHandoff>>;
    readonly listLocks: (
      swarmId: SwarmId,
    ) => Effect.Effect<ReadonlyArray<BoardResourceLock>, SwarmRequestError>;
    readonly appendMetricSample: (
      swarmId: SwarmId,
      sample: SwarmMetricSample,
    ) => Effect.Effect<void>;
    readonly createAdvisorRun: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly trigger: SwarmAdvisorRunTrigger;
      readonly startedAt?: IsoDateTime | undefined;
    }) => Effect.Effect<SwarmAdvisorRun, SwarmRequestError>;
    readonly markAdvisorRunPosted: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly messageId: string;
      readonly summary: string;
    }) => Effect.Effect<SwarmAdvisorRun | null, SwarmRequestError>;
    readonly completeAdvisorRun: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly status: Exclude<SwarmAdvisorRunStatus, "running">;
      readonly outcome: SwarmAdvisorRunOutcome | null;
      readonly postedMessageId?: string | null | undefined;
      readonly summary?: string | null | undefined;
      readonly durationMs?: number | null | undefined;
      readonly completedAt?: IsoDateTime | undefined;
    }) => Effect.Effect<SwarmAdvisorRun | null, SwarmRequestError>;
    readonly listAdvisorRuns: (
      swarmId: SwarmId,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<SwarmAdvisorRun>, SwarmRequestError>;
    readonly countAdvisorRuns: (swarmId: SwarmId) => Effect.Effect<number, SwarmRequestError>;
    readonly purgeByRootThreadIds: (
      rootThreadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ReadonlyArray<SwarmId>>;
  }
>()("t3/swarm/BoardStore") {}

const make = Effect.gen(function* () {
  const sql = yield* BoardSqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const changesPubSub = yield* PubSub.unbounded<BoardChangeEvent>();
  const directEditCountsRef = yield* Ref.make(new Map<SwarmId, number>());

  const emit = (event: BoardChangeEvent) =>
    PubSub.publish(changesPubSub, event).pipe(Effect.asVoid);

  const mapTxError = <A>(
    effect: Effect.Effect<A, SwarmRequestError | SqlError>,
  ): Effect.Effect<A, SwarmRequestError> => effect.pipe(Effect.catchTags({ SqlError: Effect.die }));

  const promoteOrDeleteLockRow = Effect.fn("BoardStore.promoteOrDeleteLockRow")(function* (
    row: LockRow,
    now: IsoDateTime,
    leaseTtlMs: number,
  ) {
    const waiters = parseJsonRecord<ReadonlyArray<BoardLockWaiter>>(row.waiters_json, []);
    const [nextWaiter, ...remainingWaiters] = waiters;
    if (!nextWaiter) {
      yield* sql`
        DELETE FROM board_locks WHERE swarm_id = ${row.swarm_id} AND resource = ${row.resource}
      `;
      return {
        resource: row.resource,
        grantedTo: null,
        lock: null,
      } satisfies BoardLockHandoff;
    }
    const nextLease = addMsIso(now, leaseTtlMs);
    const waitersJson = encodeUnknownJson(remainingWaiters);
    const updatedRows = yield* sql<LockRow>`
      UPDATE board_locks
      SET holder_thread_id = ${nextWaiter.threadId},
          holder_label = ${nextWaiter.label},
          reason = ${nextWaiter.reason},
          lease_expires_at = ${nextLease},
          waiters_json = ${waitersJson},
          acquired_at = ${now},
          updated_at = ${now}
      WHERE swarm_id = ${row.swarm_id} AND resource = ${row.resource}
      RETURNING *
    `;
    return {
      resource: row.resource,
      grantedTo: nextWaiter,
      lock: updatedRows[0] ? decodeLockRow(updatedRows[0]) : null,
    } satisfies BoardLockHandoff;
  });

  const requireSwarmRow = Effect.fn("BoardStore.requireSwarmRow")(function* (swarmId: SwarmId) {
    const rows = yield* sql<SwarmRow>`
      SELECT * FROM swarms WHERE swarm_id = ${swarmId}
    `.pipe(Effect.orDie);
    const row = rows[0];
    if (!row) {
      return yield* new SwarmRequestError({
        code: "not_found",
        message: `Swarm "${swarmId}" was not found.`,
      });
    }
    return row;
  });

  const requireSwarm: (swarmId: SwarmId) => Effect.Effect<SwarmRecord, SwarmRequestError> =
    Effect.fn("BoardStore.requireSwarm")(function* (swarmId: SwarmId) {
      const row = yield* requireSwarmRow(swarmId).pipe(NodeSqliteClient.readOnly);
      return decodeSwarmRow(row);
    });

  const enrichTopLevelMessages = Effect.fn("BoardStore.enrichTopLevelMessages")(function* (
    swarmId: SwarmId,
    messages: ReadonlyArray<BoardMessage>,
  ) {
    const topLevelIds = Array.from(
      new Set(messages.filter((m) => m.parentMessageId === null).map((m) => m.id)),
    );
    if (topLevelIds.length === 0) {
      return messages;
    }
    const statsByParent = new Map<
      string,
      {
        readonly count: number;
        readonly lastReplyAt: IsoDateTime;
        readonly participants: Array<string>;
      }
    >();
    const CHUNK_SIZE = 400;
    for (let offset = 0; offset < topLevelIds.length; offset += CHUNK_SIZE) {
      const chunk = topLevelIds.slice(offset, offset + CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(", ");
      const aggRows = yield* sql.unsafe<{
        readonly parent_message_id: string;
        readonly reply_count: number;
        readonly last_reply_at: string;
      }>(
        `SELECT parent_message_id, COUNT(*) AS reply_count, MAX(created_at) AS last_reply_at
         FROM board_messages
         WHERE swarm_id = ? AND parent_message_id IN (${placeholders})
         GROUP BY parent_message_id`,
        [swarmId, ...chunk],
      );
      for (const row of aggRows) {
        statsByParent.set(row.parent_message_id, {
          count: Number(row.reply_count),
          lastReplyAt: IsoDateTime.make(row.last_reply_at),
          participants: [],
        });
      }
      if (aggRows.length > 0) {
        const participantRows = yield* sql.unsafe<{
          readonly parent_message_id: string;
          readonly author_label: string;
        }>(
          `SELECT parent_message_id, author_label
           FROM board_messages
           WHERE swarm_id = ? AND parent_message_id IN (${placeholders})
           GROUP BY parent_message_id, author_label
           ORDER BY MIN(created_at) ASC, MIN(rowid) ASC`,
          [swarmId, ...chunk],
        );
        for (const row of participantRows) {
          statsByParent.get(row.parent_message_id)?.participants.push(row.author_label);
        }
      }
    }
    return messages.map((msg): BoardMessage => {
      if (msg.parentMessageId !== null) return msg;
      const stats = statsByParent.get(msg.id);
      if (!stats) return msg;
      return {
        ...msg,
        replyCount: stats.count,
        lastReplyAt: stats.lastReplyAt,
        replyParticipantLabels: stats.participants,
      };
    });
  });

  const createSwarm: BoardStore["Service"]["createSwarm"] = Effect.fn("BoardStore.createSwarm")(
    function* (input) {
      const title = input.title.trim() || "Swarm";
      const brief = truncateSwarmBrief(input.brief ?? "");
      const createdAt = input.nowIso ?? (yield* nowIso());
      const swarmId = input.swarmId ?? SwarmId.make(yield* random.uuidV4());
      const generalChannelId = yield* random.uuidV4();
      const advisorChannelId = yield* random.uuidV4();
      const nextHeartbeatAt = addMsIso(createdAt, input.heartbeatIntervalSec * 1000);
      const advisorIntervalSec = input.advisorIntervalSec ?? DEFAULT_SWARM_ADVISOR_INTERVAL_SEC;
      const nextAdvisorAt =
        advisorIntervalSec > 0 ? addMsIso(createdAt, advisorIntervalSec * 1000) : null;
      const initialTaskTitle = input.initialTaskTitle?.trim();
      const initialTaskId = initialTaskTitle ? yield* random.uuidV4() : null;

      const created = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const existingByRoot = yield* sql<{ readonly swarm_id: string }>`
              SELECT swarm_id FROM swarms WHERE root_thread_id = ${input.rootThreadId}
            `;
            if (existingByRoot.length > 0) {
              return yield* new SwarmRequestError({
                code: "conflict",
                message: `Thread "${input.rootThreadId}" already owns a swarm.`,
              });
            }

            const limitsJson = encodeUnknownJson(input.limits);
            const nextTaskSeq = initialTaskTitle ? 2 : 1;

            const swarmRows = yield* sql<SwarmRow>`
              INSERT INTO swarms (
                swarm_id,
                root_thread_id,
                project_id,
                title,
                context_json,
                brief,
                status,
                limits_json,
                heartbeat_interval_sec,
                next_heartbeat_at,
                advisor_interval_sec,
                next_advisor_at,
                paused_providers_json,
                completion_summary,
                next_task_seq,
                created_at,
                updated_at
              )
              VALUES (
                ${swarmId},
                ${input.rootThreadId},
                ${input.projectId},
                ${title},
                ${encodeUnknownJson(input.context ?? DEFAULT_SWARM_CONTEXT)},
                ${brief},
                'running',
                ${limitsJson},
                ${input.heartbeatIntervalSec},
                ${nextHeartbeatAt},
                ${advisorIntervalSec},
                ${nextAdvisorAt},
                '{}',
                NULL,
                ${nextTaskSeq},
                ${createdAt},
                ${createdAt}
              )
              RETURNING *
            `;

            const generalRows = yield* sql<ChannelRow>`
              INSERT INTO board_channels (
                channel_id,
                swarm_id,
                name,
                description,
                created_at
              )
              VALUES (
                ${generalChannelId},
                ${swarmId},
                'general',
                'Main swarm coordination channel',
                ${createdAt}
              )
              RETURNING *
            `;

            const advisorRows = yield* sql<ChannelRow>`
              INSERT INTO board_channels (
                channel_id,
                swarm_id,
                name,
                description,
                created_at
              )
              VALUES (
                ${advisorChannelId},
                ${swarmId},
                'advisor',
                ${ADVISOR_CHANNEL_DESCRIPTION},
                ${createdAt}
              )
              RETURNING *
            `;

            let initialTask: BoardTask | null = null;
            if (initialTaskTitle && initialTaskId) {
              const taskRows = yield* sql<TaskRow>`
                INSERT INTO board_tasks (
                  task_id,
                  swarm_id,
                  task_key,
                  title,
                  description,
                  status,
                  priority,
                  labels_json,
                  assignee_thread_id,
                  lease_expires_at,
                  claim_epoch,
                  branch_name,
                  worktree_path,
                  created_at,
                  updated_at
                )
                VALUES (
                  ${initialTaskId},
                  ${swarmId},
                  'TASK-1',
                  ${initialTaskTitle},
                  '',
                  'open',
                  'medium',
                  '[]',
                  NULL,
                  NULL,
                  0,
                  NULL,
                  NULL,
                  ${createdAt},
                  ${createdAt}
                )
                RETURNING *
              `;
              if (taskRows[0]) {
                initialTask = decodeTaskRow(taskRows[0]);
              }
            }

            return {
              swarm: decodeSwarmRow(swarmRows[0]!),
              generalChannel: decodeChannelRow(generalRows[0]!),
              advisorChannel: decodeChannelRow(advisorRows[0]!),
              initialTask,
            };
          }),
        ),
      );

      yield* emit({ swarmId: created.swarm.id, kind: "swarm" });
      return created;
    },
  );

  return BoardStore.of({
    changes: Stream.fromPubSub(changesPubSub),

    createSwarm,

    getSwarm: Effect.fn("BoardStore.getSwarm")(function* (swarmId) {
      const rows = yield* sql<SwarmRow>`
        SELECT * FROM swarms WHERE swarm_id = ${swarmId}
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      return rows[0] ? Option.some(decodeSwarmRow(rows[0])) : Option.none();
    }),

    requireSwarm,

    getSwarmByRootThread: Effect.fn("BoardStore.getSwarmByRootThread")(function* (rootThreadId) {
      const rows = yield* sql<SwarmRow>`
        SELECT * FROM swarms WHERE root_thread_id = ${rootThreadId}
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      return rows[0] ? Option.some(decodeSwarmRow(rows[0])) : Option.none();
    }),

    listSwarms: Effect.fn("BoardStore.listSwarms")(function* (input) {
      const includeEnded = input?.includeEnded ?? false;
      const rows = yield* (
        includeEnded
          ? sql<SwarmRow>`SELECT * FROM swarms ORDER BY updated_at DESC`
          : sql<SwarmRow>`
            SELECT * FROM swarms
            WHERE status NOT IN ('completed', 'stopped')
            ORDER BY updated_at DESC
          `
      ).pipe(NodeSqliteClient.readOnly, Effect.orDie);
      return rows.map(decodeSwarmRow);
    }),

    listSwarmData: Effect.fn("BoardStore.listSwarmData")(function* (swarmId) {
      const editCounts = yield* Ref.get(directEditCountsRef);
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              const swarmRow = yield* requireSwarmRow(swarmId);
              const [
                channels,
                messagesDesc,
                tasks,
                comments,
                samplesAsc,
                subscriptions,
                locks,
                advisorRunRows,
              ] = yield* Effect.all([
                sql<ChannelRow>`
                  SELECT * FROM board_channels WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
                `,
                sql<MessageRow>`
                  SELECT * FROM board_messages WHERE swarm_id = ${swarmId}
                  ORDER BY created_at DESC, rowid DESC
                  LIMIT ${SNAPSHOT_MESSAGE_LIMIT}
                `,
                sql<TaskRow>`
                  SELECT * FROM board_tasks WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
                `,
                sql<TaskCommentRow>`
                  SELECT * FROM board_task_comments WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
                `,
                sql<MetricSampleRow>`
                  SELECT * FROM swarm_metric_samples WHERE swarm_id = ${swarmId}
                  ORDER BY sampled_at ASC, rowid ASC
                `,
                sql<SubscriptionRow>`
                  SELECT * FROM board_subscriptions WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
                `,
                sql<LockRow>`
                  SELECT * FROM board_locks WHERE swarm_id = ${swarmId} ORDER BY acquired_at ASC, rowid ASC
                `,
                sql<AdvisorRunRow>`
                  SELECT * FROM swarm_advisor_runs WHERE swarm_id = ${swarmId}
                  ORDER BY started_at DESC, rowid DESC
                  LIMIT 500
                `,
              ]);
              const sortedChannels = sortChannels(channels.map(decodeChannelRow));
              const advisorChannel = sortedChannels.find((c) => c.name === "advisor");
              const loadedMessages = messagesDesc.toReversed().map(decodeMessageRow);
              const messageById = new Map<string, BoardMessage>(
                loadedMessages.map((m) => [m.id, m]),
              );

              // Always retain #advisor history (and messages referenced by advisor runs) even past 500 newer #general messages.
              if (advisorChannel) {
                const advisorMessageRows = yield* sql<MessageRow>`
                  SELECT * FROM board_messages
                  WHERE swarm_id = ${swarmId} AND channel_id = ${advisorChannel.id}
                  ORDER BY created_at DESC, rowid DESC
                  LIMIT ${SNAPSHOT_MESSAGE_LIMIT}
                `;
                for (const row of advisorMessageRows) {
                  if (!messageById.has(row.message_id)) {
                    messageById.set(row.message_id, decodeMessageRow(row));
                  }
                }
              }

              const referencedAdvisorMsgIds = Array.from(
                new Set(
                  advisorRunRows
                    .map((r) => r.posted_message_id)
                    .filter((id): id is string => id !== null),
                ),
              );
              const advisorReplyStatsByPostId = new Map<
                string,
                { readonly replyCount: number; readonly orchestratorReplied: boolean }
              >();
              if (referencedAdvisorMsgIds.length > 0) {
                const placeholders = referencedAdvisorMsgIds.map(() => "?").join(", ");
                const statsRows = yield* sql.unsafe<{
                  readonly parent_message_id: string;
                  readonly reply_count: number;
                  readonly orchestrator_replied: number;
                }>(
                  `SELECT
                     parent_message_id,
                     COUNT(*) AS reply_count,
                     MAX(CASE WHEN author_thread_id = ? OR author_label = 'Orchestrator' THEN 1 ELSE 0 END) AS orchestrator_replied
                   FROM board_messages
                   WHERE swarm_id = ? AND parent_message_id IN (${placeholders})
                   GROUP BY parent_message_id`,
                  [swarmRow.root_thread_id, swarmId, ...referencedAdvisorMsgIds],
                );
                for (const stat of statsRows) {
                  advisorReplyStatsByPostId.set(stat.parent_message_id, {
                    replyCount: Number(stat.reply_count),
                    orchestratorReplied: Number(stat.orchestrator_replied) > 0,
                  });
                }
              }

              const missingParentIds = Array.from(
                new Set(
                  Array.from(messageById.values())
                    .map((m) => m.parentMessageId)
                    .filter((id): id is string => id !== null && !messageById.has(id)),
                ),
              );
              if (missingParentIds.length > 0) {
                const CHUNK_SIZE = 400;
                for (let offset = 0; offset < missingParentIds.length; offset += CHUNK_SIZE) {
                  const chunk = missingParentIds.slice(offset, offset + CHUNK_SIZE);
                  const placeholders = chunk.map(() => "?").join(", ");
                  const parentRows = yield* sql.unsafe<MessageRow>(
                    `SELECT * FROM board_messages
                     WHERE swarm_id = ? AND message_id IN (${placeholders})`,
                    [swarmId, ...chunk],
                  );
                  for (const row of parentRows) {
                    messageById.set(row.message_id, decodeMessageRow(row));
                  }
                }
              }

              const combinedMessages = Array.from(messageById.values()).toSorted(
                (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
              );
              const enrichedMessages = yield* enrichTopLevelMessages(swarmId, combinedMessages);
              return {
                swarm: decodeSwarmRow(swarmRow),
                channels: sortedChannels,
                messages: enrichedMessages,
                tasks: tasks.map(decodeTaskRow),
                comments: comments.map(decodeTaskCommentRow),
                samples: downsampleMetricSampleRows(samplesAsc).map(decodeMetricSampleRow),
                locks: locks.map(decodeLockRow),
                subscriptions: subscriptions.map(decodeSubscriptionRow),
                advisorRuns: advisorRunRows.map((row) => {
                  const decoded = decodeAdvisorRunRow(row);
                  const stats =
                    row.posted_message_id !== null
                      ? advisorReplyStatsByPostId.get(row.posted_message_id)
                      : undefined;
                  return {
                    ...decoded,
                    replyCount: stats?.replyCount ?? 0,
                    orchestratorReplied: stats?.orchestratorReplied ?? false,
                  };
                }),
                orchestratorDirectEditCount: editCounts.get(swarmId) ?? 0,
              };
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    getSwarmPromptContext: Effect.fn("BoardStore.getSwarmPromptContext")(function* (swarmId) {
      const editCounts = yield* Ref.get(directEditCountsRef);
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              const swarmRow = yield* requireSwarmRow(swarmId);
              const [channels, tasks, locks, subscriptions] = yield* Effect.all([
                sql<ChannelRow>`
                  SELECT * FROM board_channels WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
                `,
                sql<TaskRow>`
                  SELECT
                    task_id,
                    swarm_id,
                    task_key,
                    title,
                    '' AS description,
                    status,
                    priority,
                    labels_json,
                    blocked_by_json,
                    assignee_thread_id,
                    lease_expires_at,
                    claim_epoch,
                    branch_name,
                    worktree_path,
                    soft_timeout_minutes,
                    claimed_at,
                    conclude_sent_at,
                    created_at,
                    updated_at
                  FROM board_tasks
                  WHERE swarm_id = ${swarmId}
                  ORDER BY created_at ASC, rowid ASC
                `,
                sql<LockRow>`
                  SELECT * FROM board_locks WHERE swarm_id = ${swarmId} ORDER BY acquired_at ASC, rowid ASC
                `,
                sql<SubscriptionRow>`
                  SELECT * FROM board_subscriptions WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
                `,
              ]);
              return {
                swarm: decodeSwarmRow(swarmRow),
                channels: channels.map(decodeChannelRow),
                tasks: tasks.map(decodeTaskRow),
                locks: locks.map(decodeLockRow),
                subscriptions: subscriptions.map(decodeSubscriptionRow),
                orchestratorDirectEditCount: editCounts.get(swarmId) ?? 0,
              } satisfies SwarmPromptContextData;
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    recordOrchestratorDirectEdit: Effect.fn("BoardStore.recordOrchestratorDirectEdit")(
      function* (swarmId) {
        return yield* Ref.modify(directEditCountsRef, (current) => {
          const nextCount = (current.get(swarmId) ?? 0) + 1;
          const next = new Map(current);
          next.set(swarmId, nextCount);
          return [nextCount, next];
        });
      },
    ),

    resetOrchestratorDirectEdits: Effect.fn("BoardStore.resetOrchestratorDirectEdits")(
      function* (swarmId) {
        yield* Ref.update(directEditCountsRef, (current) => {
          if (!current.has(swarmId)) return current;
          const next = new Map(current);
          next.delete(swarmId);
          return next;
        });
      },
    ),

    getOrchestratorDirectEditCount: Effect.fn("BoardStore.getOrchestratorDirectEditCount")(
      function* (swarmId) {
        return (yield* Ref.get(directEditCountsRef)).get(swarmId) ?? 0;
      },
    ),

    updateSwarmLimits: Effect.fn("BoardStore.updateSwarmLimits")(function* (input) {
      const updatedAt = yield* nowIso();
      const limitsJson = encodeUnknownJson(input.limits);
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* sql<SwarmRow>`
              UPDATE swarms
              SET limits_json = ${limitsJson},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
              RETURNING *
            `;
            return decodeSwarmRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: updated.id, kind: "swarm" });
      return updated;
    }),

    clearExpiredBurnTargets: Effect.fn("BoardStore.clearExpiredBurnTargets")(function* (input) {
      if (input.expectedTargets.length === 0) return false;
      const updatedAt = yield* nowIso();
      const { changed, allMatched } = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const row = yield* requireSwarmRow(input.swarmId);
            const current = decodeSwarmRow(row);
            const nextProviderQuotas = { ...current.limits.providerQuotas };
            let matchedCount = 0;
            for (const entry of input.expectedTargets) {
              const policy = nextProviderQuotas[entry.providerInstanceId];
              const stored = policy?.burnTarget;
              if (
                !policy ||
                !stored ||
                stored.accountKey !== entry.burnTarget.accountKey ||
                stored.resetsAt !== entry.burnTarget.resetsAt ||
                (stored.scope ?? "account") !== (entry.burnTarget.scope ?? "account") ||
                stored.afterBurn !== entry.burnTarget.afterBurn
              ) {
                continue;
              }
              const { burnTarget: _cleared, ...rest } = policy;
              nextProviderQuotas[entry.providerInstanceId] =
                stored.afterBurn === "disable" ? { ...rest, enabled: false } : rest;
              matchedCount += 1;
            }
            if (matchedCount === 0) return { changed: false, allMatched: false };
            const limitsJson = encodeUnknownJson({
              ...current.limits,
              providerQuotas: nextProviderQuotas,
            });
            yield* sql<SwarmRow>`
              UPDATE swarms
              SET limits_json = ${limitsJson},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
            `;
            return {
              changed: true,
              allMatched: matchedCount === input.expectedTargets.length,
            };
          }),
        ),
      );
      if (changed) {
        yield* emit({ swarmId: input.swarmId, kind: "swarm" });
      }
      return allMatched;
    }),

    updateSwarmBrief: Effect.fn("BoardStore.updateSwarmBrief")(function* (input) {
      const updatedAt = yield* nowIso();
      const brief = truncateSwarmBrief(input.brief);
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* sql<SwarmRow>`
              UPDATE swarms
              SET brief = ${brief},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
              RETURNING *
            `;
            return decodeSwarmRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: updated.id, kind: "swarm" });
      return updated;
    }),

    updateSwarmDashboard: Effect.fn("BoardStore.updateSwarmDashboard")(function* (input) {
      const updatedAt = input.updatedAt ?? (yield* nowIso());
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const durationMs =
              input.durationMs == null || !Number.isFinite(input.durationMs)
                ? null
                : Math.max(0, Math.round(input.durationMs));
            const rows = yield* sql<SwarmRow>`
              UPDATE swarms
              SET dashboard_html = ${input.html},
                  dashboard_updated_at = ${updatedAt},
                  dashboard_last_duration_ms = ${durationMs},
                  dashboard_update_count = dashboard_update_count + 1,
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
              RETURNING *
            `;
            return decodeSwarmRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: updated.id, kind: "swarm" });
      return updated;
    }),

    allocateWorkerKey: Effect.fn("BoardStore.allocateWorkerKey")(function* (swarmId) {
      const updatedAt = yield* nowIso();
      return yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const swarmRow = yield* requireSwarmRow(swarmId);
            const seq = Number(swarmRow.next_worker_seq ?? 1);
            yield* sql`
              UPDATE swarms
              SET next_worker_seq = ${seq + 1},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${swarmId}
            `;
            return `W-${seq}`;
          }),
        ),
      );
    }),

    updateSwarmState: Effect.fn("BoardStore.updateSwarmState")(function* (input) {
      const updatedAt = yield* nowIso();
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const current = decodeSwarmRow(yield* requireSwarmRow(input.swarmId));
            const nextStatus = input.status ?? current.status;
            const nextInterval = input.heartbeatIntervalSec ?? current.heartbeatIntervalSec;
            const nextHeartbeatAt =
              input.nextHeartbeatAt === undefined ? current.nextHeartbeatAt : input.nextHeartbeatAt;
            const nextAdvisorInterval =
              input.advisorIntervalSec ??
              current.advisorIntervalSec ??
              DEFAULT_SWARM_ADVISOR_INTERVAL_SEC;
            const nextAdvisorAt =
              input.nextAdvisorAt === undefined
                ? (current.nextAdvisorAt ?? null)
                : input.nextAdvisorAt;
            const nextPausedProviders = input.pausedProviders ?? current.pausedProviders;
            const pausedProvidersJson = encodeUnknownJson(nextPausedProviders);
            const nextCompletionSummary =
              input.completionSummary === undefined
                ? current.completionSummary
                : input.completionSummary;

            const rows = yield* sql<SwarmRow>`
              UPDATE swarms
              SET status = ${nextStatus},
                  context_json = COALESCE(${input.context ? encodeUnknownJson(input.context) : null}, context_json),
                  heartbeat_interval_sec = ${nextInterval},
                  next_heartbeat_at = ${nextHeartbeatAt},
                  advisor_interval_sec = ${nextAdvisorInterval},
                  next_advisor_at = ${nextAdvisorAt},
                  paused_providers_json = ${pausedProvidersJson},
                  completion_summary = ${nextCompletionSummary},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
              RETURNING *
            `;
            return decodeSwarmRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: updated.id, kind: "swarm" });
      return updated;
    }),

    ensureAdvisorChannel: Effect.fn("BoardStore.ensureAdvisorChannel")(function* (swarmId) {
      const createdAt = yield* nowIso();
      const channelId = yield* random.uuidV4();
      const result = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(swarmId);
            const existing = yield* sql<ChannelRow>`
              SELECT * FROM board_channels WHERE swarm_id = ${swarmId} AND name = 'advisor' LIMIT 1
            `;
            if (existing[0]) {
              return { channel: decodeChannelRow(existing[0]), created: false };
            }
            const rows = yield* sql<ChannelRow>`
              INSERT INTO board_channels (channel_id, swarm_id, name, description, created_at)
              VALUES (${channelId}, ${swarmId}, 'advisor', ${ADVISOR_CHANNEL_DESCRIPTION}, ${createdAt})
              RETURNING *
            `;
            return { channel: decodeChannelRow(rows[0]!), created: true };
          }),
        ),
      );
      if (result.created) {
        yield* emit({ swarmId, kind: "channel" });
      }
      return result.channel;
    }),

    createChannel: Effect.fn("BoardStore.createChannel")(function* (input) {
      const name = yield* normalizeChannelName(input.name);
      const description = input.description?.trim() ? input.description.trim() : null;
      const createdAt = yield* nowIso();
      const channelId = yield* random.uuidV4();

      const channel = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const existing = yield* sql<ChannelRow>`
              SELECT * FROM board_channels WHERE swarm_id = ${input.swarmId} AND name = ${name}
            `;
            if (existing[0]) {
              return yield* new SwarmRequestError({
                code: "conflict",
                message: `Channel "#${name}" already exists in this swarm.`,
              });
            }
            const rows = yield* sql<ChannelRow>`
              INSERT INTO board_channels (channel_id, swarm_id, name, description, created_at)
              VALUES (${channelId}, ${input.swarmId}, ${name}, ${description}, ${createdAt})
              RETURNING *
            `;
            return decodeChannelRow(rows[0]!);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "channel" });
      return channel;
    }),

    listChannels: Effect.fn("BoardStore.listChannels")(function* (swarmId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* sql<ChannelRow>`
              SELECT * FROM board_channels WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
            `;
              return sortChannels(rows.map(decodeChannelRow));
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    findChannel: Effect.fn("BoardStore.findChannel")(function* (swarmId, channelIdOrName) {
      const normalized = channelIdOrName.trim().replace(/^#+/, "").toLowerCase();
      const rows = yield* sql<ChannelRow>`
        SELECT * FROM board_channels
        WHERE swarm_id = ${swarmId} AND (channel_id = ${channelIdOrName} OR name = ${normalized})
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      const row = rows[0];
      if (!row) {
        return yield* new SwarmRequestError({
          code: "not_found",
          message: `Channel "${channelIdOrName}" was not found in swarm "${swarmId}".`,
        });
      }
      return decodeChannelRow(row);
    }),

    getChannelById: Effect.fn("BoardStore.getChannelById")(function* (swarmId, channelId) {
      const rows = yield* sql<ChannelRow>`
        SELECT * FROM board_channels
        WHERE swarm_id = ${swarmId} AND channel_id = ${channelId}
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      const row = rows[0];
      if (!row) {
        return yield* new SwarmRequestError({
          code: "not_found",
          message: `Channel "${channelId}" was not found in swarm "${swarmId}".`,
        });
      }
      return decodeChannelRow(row);
    }),

    getMessage: Effect.fn("BoardStore.getMessage")(function* (swarmId, messageId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* sql<MessageRow>`
                SELECT * FROM board_messages
                WHERE swarm_id = ${swarmId} AND message_id = ${messageId}
                LIMIT 1
              `;
              if (!rows[0]) {
                return yield* new SwarmRequestError({
                  code: "not_found",
                  message: `Message "${messageId}" was not found in swarm "${swarmId}".`,
                });
              }
              const enriched = yield* enrichTopLevelMessages(swarmId, [decodeMessageRow(rows[0])]);
              return enriched[0]!;
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    postMessage: Effect.fn("BoardStore.postMessage")(function* (input) {
      const body = input.body.trim();
      if (!body) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Message body cannot be empty.",
        });
      }
      const createdAt = yield* nowIso();
      const messageId = yield* random.uuidV4();
      const notify = input.notify ?? true;

      const message = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const channelRows = yield* sql<ChannelRow>`
              SELECT * FROM board_channels WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId}
            `;
            if (channelRows.length === 0) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Channel "${input.channelId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            let resolvedParentId: string | null = null;
            if (input.parentMessageId) {
              let currentId = input.parentMessageId;
              const visited = new Set<string>();
              while (!visited.has(currentId)) {
                visited.add(currentId);
                const parentRows = yield* sql<{
                  readonly message_id: string;
                  readonly parent_message_id: string | null;
                }>`
                  SELECT message_id, parent_message_id FROM board_messages
                  WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId} AND message_id = ${currentId}
                  LIMIT 1
                `;
                const parentRow = parentRows[0];
                if (!parentRow) {
                  if (visited.size === 1) {
                    return yield* new SwarmRequestError({
                      code: "not_found",
                      message: `Parent message "${input.parentMessageId}" was not found in channel "${input.channelId}".`,
                    });
                  }
                  break;
                }
                resolvedParentId = parentRow.message_id;
                if (parentRow.parent_message_id === null) {
                  break;
                }
                currentId = parentRow.parent_message_id;
              }
            }
            const rows = yield* sql<MessageRow>`
              INSERT INTO board_messages (
                message_id,
                swarm_id,
                channel_id,
                parent_message_id,
                author_thread_id,
                author_label,
                body,
                notify,
                created_at
              )
              VALUES (
                ${messageId},
                ${input.swarmId},
                ${input.channelId},
                ${resolvedParentId},
                ${input.authorThreadId ?? null},
                ${input.authorLabel},
                ${body},
                ${notify ? 1 : 0},
                ${createdAt}
              )
              RETURNING *
            `;
            yield* sql`
              UPDATE swarms SET updated_at = ${createdAt} WHERE swarm_id = ${input.swarmId}
            `;
            return decodeMessageRow(rows[0]!);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "message" });
      return message;
    }),

    listMessages: Effect.fn("BoardStore.listMessages")(function* (input) {
      const limit = Math.max(1, Math.min(input.limit ?? 200, 1000));
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(input.swarmId);
              const rows = yield* input.channelId && input.afterIso
                ? sql<MessageRow>`
                  SELECT * FROM board_messages
                  WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId} AND created_at > ${input.afterIso}
                  ORDER BY created_at ASC, rowid ASC
                  LIMIT ${limit}
                `
                : input.channelId
                  ? sql<MessageRow>`
                    SELECT * FROM board_messages
                    WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId}
                    ORDER BY created_at ASC, rowid ASC
                    LIMIT ${limit}
                  `
                  : input.afterIso
                    ? sql<MessageRow>`
                      SELECT * FROM board_messages
                      WHERE swarm_id = ${input.swarmId} AND created_at > ${input.afterIso}
                      ORDER BY created_at ASC, rowid ASC
                      LIMIT ${limit}
                    `
                    : sql<MessageRow>`
                      SELECT * FROM board_messages
                      WHERE swarm_id = ${input.swarmId}
                      ORDER BY created_at ASC, rowid ASC
                      LIMIT ${limit}
                    `;
              return rows.map(decodeMessageRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    listMessagesPage: Effect.fn("BoardStore.listMessagesPage")(function* (input) {
      const limit = Math.max(1, Math.min(input.limit ?? 20, 200));
      const fetchLimit = limit + 1;
      const topLevelOnly = input.topLevelOnly === true;
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(input.swarmId);
              const rowsDesc = yield* topLevelOnly
                ? input.channelId && input.afterIso
                  ? sql<MessageRow>`
                    SELECT * FROM board_messages
                    WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId} AND parent_message_id IS NULL AND created_at > ${input.afterIso}
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ${fetchLimit}
                  `
                  : input.channelId
                    ? sql<MessageRow>`
                      SELECT * FROM board_messages
                      WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId} AND parent_message_id IS NULL
                      ORDER BY created_at DESC, rowid DESC
                      LIMIT ${fetchLimit}
                    `
                    : input.afterIso
                      ? sql<MessageRow>`
                        SELECT * FROM board_messages
                        WHERE swarm_id = ${input.swarmId} AND parent_message_id IS NULL AND created_at > ${input.afterIso}
                        ORDER BY created_at DESC, rowid DESC
                        LIMIT ${fetchLimit}
                      `
                      : sql<MessageRow>`
                        SELECT * FROM board_messages
                        WHERE swarm_id = ${input.swarmId} AND parent_message_id IS NULL
                        ORDER BY created_at DESC, rowid DESC
                        LIMIT ${fetchLimit}
                      `
                : input.channelId && input.afterIso
                  ? sql<MessageRow>`
                    SELECT * FROM board_messages
                    WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId} AND created_at > ${input.afterIso}
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ${fetchLimit}
                  `
                  : input.channelId
                    ? sql<MessageRow>`
                      SELECT * FROM board_messages
                      WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId}
                      ORDER BY created_at DESC, rowid DESC
                      LIMIT ${fetchLimit}
                    `
                    : input.afterIso
                      ? sql<MessageRow>`
                        SELECT * FROM board_messages
                        WHERE swarm_id = ${input.swarmId} AND created_at > ${input.afterIso}
                        ORDER BY created_at DESC, rowid DESC
                        LIMIT ${fetchLimit}
                      `
                      : sql<MessageRow>`
                        SELECT * FROM board_messages
                        WHERE swarm_id = ${input.swarmId}
                        ORDER BY created_at DESC, rowid DESC
                        LIMIT ${fetchLimit}
                      `;
              const hasMore = rowsDesc.length > limit;
              const page = yield* enrichTopLevelMessages(
                input.swarmId,
                rowsDesc.slice(0, limit).toReversed().map(decodeMessageRow),
              );
              return { messages: page, hasMore };
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    listThreadReplies: Effect.fn("BoardStore.listThreadReplies")(function* (input) {
      const limit = Math.max(1, Math.min(input.limit ?? 50, 200));
      const fetchLimit = limit + 1;
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(input.swarmId);
              const initialRows = yield* sql<MessageRow>`
                SELECT * FROM board_messages
                WHERE swarm_id = ${input.swarmId} AND message_id = ${input.parentMessageId}
                LIMIT 1
              `;
              const initialRow = initialRows[0];
              if (!initialRow) {
                return yield* new SwarmRequestError({
                  code: "not_found",
                  message: `Thread parent message "${input.parentMessageId}" was not found in swarm "${input.swarmId}".`,
                });
              }
              let parentRow = initialRow;
              const visited = new Set<string>([parentRow.message_id]);
              while (
                parentRow.parent_message_id !== null &&
                !visited.has(parentRow.parent_message_id)
              ) {
                visited.add(parentRow.parent_message_id);
                const nextRows = yield* sql<MessageRow>`
                  SELECT * FROM board_messages
                  WHERE swarm_id = ${input.swarmId} AND message_id = ${parentRow.parent_message_id}
                  LIMIT 1
                `;
                if (!nextRows[0]) break;
                parentRow = nextRows[0];
              }
              const rootParentId = parentRow.message_id;
              const cursorSeq =
                input.afterSeq !== undefined
                  ? input.afterSeq
                  : input.afterIso && input.afterMessageId
                    ? ((yield* sql<{ readonly row_id: number }>`
                          SELECT rowid AS row_id FROM board_messages
                          WHERE swarm_id = ${input.swarmId} AND message_id = ${input.afterMessageId}
                          LIMIT 1
                        `)[0]?.row_id ?? null)
                    : null;
              type SequencedMessageRow = MessageRow & { readonly row_id: number };
              const replyRows = yield* input.afterIso
                ? cursorSeq !== null
                  ? sql<SequencedMessageRow>`
                      SELECT rowid AS row_id, * FROM board_messages
                      WHERE swarm_id = ${input.swarmId}
                        AND parent_message_id = ${rootParentId}
                        AND (
                          created_at > ${input.afterIso}
                          OR (created_at = ${input.afterIso} AND rowid > ${cursorSeq})
                        )
                      ORDER BY created_at ASC, rowid ASC
                      LIMIT ${fetchLimit}
                    `
                  : sql<SequencedMessageRow>`
                      SELECT rowid AS row_id, * FROM board_messages
                      WHERE swarm_id = ${input.swarmId}
                        AND parent_message_id = ${rootParentId}
                        AND created_at > ${input.afterIso}
                      ORDER BY created_at ASC, rowid ASC
                      LIMIT ${fetchLimit}
                    `
                : input.latest === true
                  ? sql<SequencedMessageRow>`
                      SELECT rowid AS row_id, * FROM board_messages
                      WHERE swarm_id = ${input.swarmId} AND parent_message_id = ${rootParentId}
                      ORDER BY created_at DESC, rowid DESC
                      LIMIT ${fetchLimit}
                    `
                  : sql<SequencedMessageRow>`
                      SELECT rowid AS row_id, * FROM board_messages
                      WHERE swarm_id = ${input.swarmId} AND parent_message_id = ${rootParentId}
                      ORDER BY created_at ASC, rowid ASC
                      LIMIT ${fetchLimit}
                    `;
              const hasMore = replyRows.length > limit;
              const sliced = replyRows.slice(0, limit);
              const orderedRows =
                input.latest === true && !input.afterIso ? sliced.toReversed() : sliced;
              const replies = orderedRows.map(decodeMessageRow);
              const lastOrderedRow = orderedRows.at(-1);
              const nextCursor: BoardThreadCursor | null =
                hasMore && lastOrderedRow
                  ? {
                      afterIso: IsoDateTime.make(lastOrderedRow.created_at),
                      afterMessageId: lastOrderedRow.message_id,
                      afterSeq: Number(lastOrderedRow.row_id),
                    }
                  : null;
              const enrichedParent = (yield* enrichTopLevelMessages(input.swarmId, [
                decodeMessageRow(parentRow),
              ]))[0]!;
              return { parent: enrichedParent, replies, hasMore, nextCursor };
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    listThreadParticipantThreadIds: Effect.fn("BoardStore.listThreadParticipantThreadIds")(
      function* (swarmId, parentMessageId) {
        return yield* mapTxError(
          sql
            .withTransaction(
              Effect.gen(function* () {
                yield* requireSwarmRow(swarmId);
                const rows = yield* sql<{ readonly author_thread_id: string }>`
                  SELECT DISTINCT author_thread_id
                  FROM board_messages
                  WHERE swarm_id = ${swarmId}
                    AND (message_id = ${parentMessageId} OR parent_message_id = ${parentMessageId})
                    AND author_thread_id IS NOT NULL
                `;
                return rows.map((row) => ThreadId.make(row.author_thread_id));
              }),
            )
            .pipe(NodeSqliteClient.readOnly),
        );
      },
    ),

    createTask: Effect.fn("BoardStore.createTask")(function* (input) {
      const title = input.title.trim();
      if (!title) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Task title cannot be empty.",
        });
      }
      if (
        input.softTimeoutMinutes !== undefined &&
        input.softTimeoutMinutes !== null &&
        (!Number.isInteger(input.softTimeoutMinutes) ||
          input.softTimeoutMinutes < 1 ||
          input.softTimeoutMinutes > 1440)
      ) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Task softTimeoutMinutes must be an integer between 1 and 1440.",
        });
      }
      const createdAt = yield* nowIso();
      const taskId = yield* random.uuidV4();
      const status = input.status ?? "open";
      const priority = input.priority ?? "medium";
      const labelsJson = encodeUnknownJson(input.labels ?? []);
      const description = input.description ?? "";
      const softTimeoutMinutes = input.softTimeoutMinutes ?? null;

      const task = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const swarmRow = yield* requireSwarmRow(input.swarmId);
            const seq = Number(swarmRow.next_task_seq);
            const taskKey = `TASK-${seq}`;
            const blockedByJson = encodeUnknownJson(normalizeBlockedBy(input.blockedBy, taskKey));
            yield* sql`
              UPDATE swarms
              SET next_task_seq = ${seq + 1},
                  updated_at = ${createdAt}
              WHERE swarm_id = ${input.swarmId}
            `;
            const rows = yield* sql<TaskRow>`
              INSERT INTO board_tasks (
                task_id,
                swarm_id,
                task_key,
                title,
                description,
                status,
                priority,
                labels_json,
                blocked_by_json,
                assignee_thread_id,
                lease_expires_at,
                claim_epoch,
                branch_name,
                worktree_path,
                soft_timeout_minutes,
                claimed_at,
                conclude_sent_at,
                created_at,
                updated_at
              )
              VALUES (
                ${taskId},
                ${input.swarmId},
                ${taskKey},
                ${title},
                ${description},
                ${status},
                ${priority},
                ${labelsJson},
                ${blockedByJson},
                NULL,
                NULL,
                0,
                NULL,
                NULL,
                ${softTimeoutMinutes},
                NULL,
                NULL,
                ${createdAt},
                ${createdAt}
              )
              RETURNING *
            `;
            return decodeTaskRow(rows[0]!);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "task" });
      return task;
    }),

    getTask: Effect.fn("BoardStore.getTask")(function* (swarmId, taskIdOrKey) {
      const rows = yield* sql<TaskRow>`
        SELECT * FROM board_tasks
        WHERE swarm_id = ${swarmId}
          AND (task_id = ${taskIdOrKey} OR UPPER(task_key) = UPPER(${taskIdOrKey}))
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      const row = rows[0];
      if (!row) {
        return yield* new SwarmRequestError({
          code: "not_found",
          message: `Task "${taskIdOrKey}" was not found in swarm "${swarmId}".`,
        });
      }
      return decodeTaskRow(row);
    }),

    listTasks: Effect.fn("BoardStore.listTasks")(function* (swarmId, status) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* status
                ? sql<TaskRow>`
                  SELECT * FROM board_tasks
                  WHERE swarm_id = ${swarmId} AND status = ${status}
                  ORDER BY created_at ASC, rowid ASC
                `
                : sql<TaskRow>`
                  SELECT * FROM board_tasks
                  WHERE swarm_id = ${swarmId}
                  ORDER BY created_at ASC, rowid ASC
                `;
              return rows.map(decodeTaskRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    listTasksFiltered: Effect.fn("BoardStore.listTasksFiltered")(function* (input) {
      const limit = Math.max(1, Math.min(input.limit ?? 30, 200));
      const fetchLimit = limit + 1;
      const includeDescriptions = input.includeDescriptions === true;
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(input.swarmId);
              const countRows = yield* input.status
                ? sql<{ readonly cnt: number }>`
                  SELECT COUNT(*) AS cnt FROM board_tasks
                  WHERE swarm_id = ${input.swarmId} AND status = ${input.status}
                `
                : sql<{ readonly cnt: number }>`
                  SELECT COUNT(*) AS cnt FROM board_tasks
                  WHERE swarm_id = ${input.swarmId}
                `;
              const totalCount = Number(countRows[0]?.cnt ?? 0);
              const rows = yield* input.status && input.updatedAfterIso
                ? sql<TaskRow>`
                  SELECT * FROM board_tasks
                  WHERE swarm_id = ${input.swarmId} AND status = ${input.status} AND updated_at > ${input.updatedAfterIso}
                  ORDER BY
                    CASE WHEN status = 'open' THEN
                      CASE priority
                        WHEN 'urgent' THEN 0
                        WHEN 'high' THEN 1
                        WHEN 'medium' THEN 2
                        ELSE 3
                      END
                    ELSE 0 END ASC,
                    updated_at DESC,
                    rowid DESC
                  LIMIT ${fetchLimit}
                `
                : input.status
                  ? sql<TaskRow>`
                    SELECT * FROM board_tasks
                    WHERE swarm_id = ${input.swarmId} AND status = ${input.status}
                    ORDER BY
                      CASE WHEN status = 'open' THEN
                        CASE priority
                          WHEN 'urgent' THEN 0
                          WHEN 'high' THEN 1
                          WHEN 'medium' THEN 2
                          ELSE 3
                        END
                      ELSE 0 END ASC,
                      updated_at DESC,
                      rowid DESC
                    LIMIT ${fetchLimit}
                  `
                  : input.updatedAfterIso
                    ? sql<TaskRow>`
                      SELECT * FROM board_tasks
                      WHERE swarm_id = ${input.swarmId} AND updated_at > ${input.updatedAfterIso}
                      ORDER BY
                        CASE status
                          WHEN 'in_progress' THEN 0
                          WHEN 'blocked' THEN 1
                          WHEN 'open' THEN 2
                          ELSE 3
                        END ASC,
                        CASE WHEN status = 'open' THEN
                          CASE priority
                            WHEN 'urgent' THEN 0
                            WHEN 'high' THEN 1
                            WHEN 'medium' THEN 2
                            ELSE 3
                          END
                        ELSE 0 END ASC,
                        updated_at DESC,
                        rowid DESC
                      LIMIT ${fetchLimit}
                    `
                    : sql<TaskRow>`
                      SELECT * FROM board_tasks
                      WHERE swarm_id = ${input.swarmId}
                      ORDER BY
                        CASE status
                          WHEN 'in_progress' THEN 0
                          WHEN 'blocked' THEN 1
                          WHEN 'open' THEN 2
                          ELSE 3
                        END ASC,
                        CASE WHEN status = 'open' THEN
                          CASE priority
                            WHEN 'urgent' THEN 0
                            WHEN 'high' THEN 1
                            WHEN 'medium' THEN 2
                            ELSE 3
                          END
                        ELSE 0 END ASC,
                        updated_at DESC,
                        rowid DESC
                      LIMIT ${fetchLimit}
                    `;
              const hasMore = rows.length > limit;
              const tasks = rows.slice(0, limit).map((row) => {
                const decoded = decodeTaskRow(row);
                return includeDescriptions ? decoded : { ...decoded, description: "" };
              });
              return { tasks, totalCount, hasMore };
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    listNewlyUnblockedDependents: Effect.fn("BoardStore.listNewlyUnblockedDependents")(
      function* (swarmId, completedTaskKey) {
        const normalizedCompleted = completedTaskKey.trim().toUpperCase();
        return yield* mapTxError(
          sql
            .withTransaction(
              Effect.gen(function* () {
                yield* requireSwarmRow(swarmId);
                const rows = yield* sql<TaskRow>`
                SELECT * FROM board_tasks WHERE swarm_id = ${swarmId}
              `;
                const allTasks = rows.map(decodeTaskRow);
                return allTasks.filter((task) => {
                  if (task.status !== "open" || task.assigneeThreadId !== null) return false;
                  const deps = task.blockedBy ?? [];
                  if (deps.length === 0) return false;
                  const referencesCompleted = deps.some(
                    (dep) => dep.toUpperCase() === normalizedCompleted,
                  );
                  if (!referencesCompleted) return false;
                  return !hasUnresolvedDependencies(task, allTasks);
                });
              }),
            )
            .pipe(NodeSqliteClient.readOnly),
        );
      },
    ),

    updateTask: Effect.fn("BoardStore.updateTask")(function* (input) {
      if (input.title !== undefined && !input.title.trim()) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Task title cannot be empty.",
        });
      }
      if (
        input.softTimeoutMinutes !== undefined &&
        input.softTimeoutMinutes !== null &&
        (!Number.isInteger(input.softTimeoutMinutes) ||
          input.softTimeoutMinutes < 1 ||
          input.softTimeoutMinutes > 1440)
      ) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Task softTimeoutMinutes must be an integer between 1 and 1440.",
        });
      }
      const updatedAt = yield* nowIso();

      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<TaskRow>`
              SELECT * FROM board_tasks
              WHERE swarm_id = ${input.swarmId}
                AND (task_id = ${input.taskId} OR UPPER(task_key) = UPPER(${input.taskId}))
              LIMIT 1
            `;
            const existingRow = rows[0];
            if (!existingRow) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Task "${input.taskId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            const existing = decodeTaskRow(existingRow);
            if (
              input.expectedClaimEpoch !== undefined &&
              existing.claimEpoch !== input.expectedClaimEpoch
            ) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" claim epoch mismatch (expected ${input.expectedClaimEpoch}, actual ${existing.claimEpoch}).`,
              });
            }

            const nextStatus = input.status ?? existing.status;
            const nextAssignee =
              input.assigneeThreadId !== undefined
                ? input.assigneeThreadId
                : nextStatus === "open"
                  ? null
                  : existing.assigneeThreadId;
            const shouldClearLease =
              nextStatus === "done" ||
              nextStatus === "cancelled" ||
              nextStatus === "open" ||
              nextStatus === "blocked" ||
              nextAssignee === null;
            const nextLease = shouldClearLease ? null : existing.leaseExpiresAt;
            const nextSoftTimeoutMinutes =
              input.softTimeoutMinutes === undefined
                ? (existing.softTimeoutMinutes ?? null)
                : input.softTimeoutMinutes;
            const assigneeChanged = nextAssignee !== existing.assigneeThreadId;
            const nextClaimedAt = shouldClearLease
              ? null
              : nextStatus === "in_progress"
                ? assigneeChanged || !existing.claimedAt
                  ? updatedAt
                  : existing.claimedAt
                : (existing.claimedAt ?? null);
            const nextConcludeSentAt = shouldClearLease
              ? null
              : assigneeChanged
                ? null
                : (existing.concludeSentAt ?? null);
            const labelsJson = encodeUnknownJson(input.labels ?? existing.labels);
            const blockedByJson = encodeUnknownJson(
              input.blockedBy === undefined
                ? (existing.blockedBy ?? [])
                : normalizeBlockedBy(input.blockedBy, existing.key),
            );

            const savedRows = yield* sql<TaskRow>`
              UPDATE board_tasks
              SET title = ${input.title !== undefined ? input.title.trim() : existing.title},
                  description = ${input.description ?? existing.description},
                  status = ${nextStatus},
                  priority = ${input.priority ?? existing.priority},
                  labels_json = ${labelsJson},
                  blocked_by_json = ${blockedByJson},
                  assignee_thread_id = ${nextAssignee},
                  lease_expires_at = ${nextLease},
                  branch_name = ${
                    input.branchName === undefined ? existing.branchName : input.branchName
                  },
                  worktree_path = ${
                    input.worktreePath === undefined ? existing.worktreePath : input.worktreePath
                  },
                  soft_timeout_minutes = ${nextSoftTimeoutMinutes},
                  claimed_at = ${nextClaimedAt},
                  conclude_sent_at = ${nextConcludeSentAt},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
                AND task_id = ${existing.id}
                AND claim_epoch = ${existing.claimEpoch}
              RETURNING *
            `;
            if (!savedRows[0]) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" was modified concurrently.`,
              });
            }
            yield* sql`
              UPDATE swarms SET updated_at = ${updatedAt} WHERE swarm_id = ${input.swarmId}
            `;
            return decodeTaskRow(savedRows[0]);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "task" });
      return updated;
    }),

    markTaskConcludeSent: Effect.fn("BoardStore.markTaskConcludeSent")(function* (input) {
      const sentAt = input.sentAt ?? (yield* nowIso());
      yield* sql`
        UPDATE board_tasks
        SET conclude_sent_at = ${sentAt}
        WHERE swarm_id = ${input.swarmId}
          AND task_id = ${input.taskId}
      `.pipe(Effect.orDie);
      yield* emit({ swarmId: input.swarmId, kind: "task" });
    }),

    claimTask: Effect.fn("BoardStore.claimTask")(function* (input) {
      const now = input.nowIso ?? (yield* nowIso());
      const leaseTtlMs = Math.max(5_000, input.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS);
      const leaseExpiresAt = addMsIso(now, leaseTtlMs);

      const claimed = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<TaskRow>`
              SELECT * FROM board_tasks
              WHERE swarm_id = ${input.swarmId}
                AND (task_id = ${input.taskId} OR UPPER(task_key) = UPPER(${input.taskId}))
              LIMIT 1
            `;
            const existingRow = rows[0];
            if (!existingRow) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Task "${input.taskId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            const existing = decodeTaskRow(existingRow);
            if (existing.status === "done" || existing.status === "cancelled") {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" is already ${existing.status}.`,
              });
            }
            if (
              input.expectedClaimEpoch !== undefined &&
              existing.claimEpoch !== input.expectedClaimEpoch
            ) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" claim epoch mismatch (expected ${input.expectedClaimEpoch}, actual ${existing.claimEpoch}).`,
              });
            }
            // Same-thread re-claim is an idempotent lease renewal without bumping claim_epoch.
            if (existing.status === "in_progress" && existing.assigneeThreadId === input.threadId) {
              const renewedRows = yield* sql<TaskRow>`
                UPDATE board_tasks
                SET lease_expires_at = ${leaseExpiresAt},
                    branch_name = ${
                      input.branchName === undefined ? existing.branchName : input.branchName
                    },
                    worktree_path = ${
                      input.worktreePath === undefined ? existing.worktreePath : input.worktreePath
                    },
                    updated_at = ${now}
                WHERE swarm_id = ${input.swarmId}
                  AND task_id = ${existing.id}
                  AND claim_epoch = ${existing.claimEpoch}
                RETURNING *
              `;
              return decodeTaskRow(renewedRows[0] ?? existingRow);
            }
            if (
              existing.assigneeThreadId !== null &&
              existing.assigneeThreadId !== input.threadId &&
              existing.leaseExpiresAt !== null &&
              existing.leaseExpiresAt > now
            ) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" is currently claimed by thread "${existing.assigneeThreadId}".`,
              });
            }

            const updatedRows = yield* sql<TaskRow>`
              UPDATE board_tasks
              SET status = 'in_progress',
                  assignee_thread_id = ${input.threadId},
                  claim_epoch = claim_epoch + 1,
                  lease_expires_at = ${leaseExpiresAt},
                  branch_name = ${
                    input.branchName === undefined ? existing.branchName : input.branchName
                  },
                  worktree_path = ${
                    input.worktreePath === undefined ? existing.worktreePath : input.worktreePath
                  },
                  claimed_at = ${now},
                  conclude_sent_at = NULL,
                  updated_at = ${now}
              WHERE swarm_id = ${input.swarmId}
                AND task_id = ${existing.id}
                AND claim_epoch = ${existing.claimEpoch}
              RETURNING *
            `;
            if (!updatedRows[0]) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" was claimed concurrently by another thread.`,
              });
            }
            yield* sql`
              UPDATE swarms SET updated_at = ${now} WHERE swarm_id = ${input.swarmId}
            `;
            return decodeTaskRow(updatedRows[0]);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "task" });
      return claimed;
    }),

    syncThreadWorktree: Effect.fn("BoardStore.syncThreadWorktree")(function* (input) {
      const updatedAt = yield* nowIso();
      const updatedRows = yield* sql<TaskRow>`
        UPDATE board_tasks
        SET branch_name = ${input.branchName},
            worktree_path = ${input.worktreePath},
            updated_at = ${updatedAt}
        WHERE swarm_id = ${input.swarmId}
          AND assignee_thread_id = ${input.threadId}
          AND status IN ('open', 'in_progress', 'blocked')
          AND (branch_name IS NOT ${input.branchName} OR worktree_path IS NOT ${input.worktreePath})
        RETURNING *
      `.pipe(Effect.orDie);
      const tasks = updatedRows.map(decodeTaskRow);
      if (tasks.length > 0) {
        yield* emit({ swarmId: input.swarmId, kind: "task" });
      }
      return tasks;
    }),

    renewLeasesForThread: Effect.fn("BoardStore.renewLeasesForThread")(function* (input) {
      const now = input.nowIso ?? (yield* nowIso());
      const leaseTtlMs = Math.max(5_000, input.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS);
      const nextLeaseIso = addMsIso(now, leaseTtlMs);
      const rows = yield* sql<{ readonly task_id: string }>`
        UPDATE board_tasks
        SET lease_expires_at = ${nextLeaseIso}
        WHERE swarm_id = ${input.swarmId}
          AND assignee_thread_id = ${input.threadId}
          AND status = 'in_progress'
        RETURNING task_id
      `.pipe(Effect.orDie);
      return rows.length;
    }),

    releaseLeasesForThread: Effect.fn("BoardStore.releaseLeasesForThread")(function* (input) {
      const updatedAt = yield* nowIso();
      const resetStatusToOpen = input.resetStatusToOpen ?? true;
      const releasedRows = yield* sql
        .withTransaction(
          resetStatusToOpen
            ? sql<TaskRow>`
                UPDATE board_tasks
                SET status = 'open',
                    assignee_thread_id = NULL,
                    lease_expires_at = NULL,
                    claimed_at = NULL,
                    conclude_sent_at = NULL,
                    claim_epoch = claim_epoch + 1,
                    updated_at = ${updatedAt}
                WHERE swarm_id = ${input.swarmId}
                  AND assignee_thread_id = ${input.threadId}
                  AND status = 'in_progress'
                RETURNING *
              `
            : sql<TaskRow>`
                UPDATE board_tasks
                SET lease_expires_at = NULL,
                    claimed_at = NULL,
                    conclude_sent_at = NULL,
                    claim_epoch = claim_epoch + 1,
                    updated_at = ${updatedAt}
                WHERE swarm_id = ${input.swarmId}
                  AND assignee_thread_id = ${input.threadId}
                  AND status = 'in_progress'
                RETURNING *
              `,
        )
        .pipe(Effect.orDie);
      const tasks = releasedRows.map(decodeTaskRow);
      if (tasks.length > 0) {
        yield* emit({ swarmId: input.swarmId, kind: "task" });
      }
      return tasks;
    }),

    reclaimExpiredLeases: Effect.fn("BoardStore.reclaimExpiredLeases")(
      function* (swarmId, nowOverride) {
        const now = nowOverride ?? (yield* nowIso());
        const reclaimedRows = yield* sql<TaskRow>`
        UPDATE board_tasks
        SET status = 'open',
            assignee_thread_id = NULL,
            lease_expires_at = NULL,
            claimed_at = NULL,
            conclude_sent_at = NULL,
            claim_epoch = claim_epoch + 1,
            updated_at = ${now}
        WHERE swarm_id = ${swarmId}
          AND status = 'in_progress'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at <= ${now}
        RETURNING *
      `.pipe(Effect.orDie);
        const tasks = reclaimedRows.map(decodeTaskRow);
        if (tasks.length > 0) {
          yield* emit({ swarmId, kind: "task" });
        }
        return tasks;
      },
    ),

    addTaskComment: Effect.fn("BoardStore.addTaskComment")(function* (input) {
      const body = input.body.trim();
      if (!body) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Comment body cannot be empty.",
        });
      }
      const createdAt = yield* nowIso();
      const commentId = yield* random.uuidV4();

      const result = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const taskRows = yield* sql<TaskRow>`
              SELECT * FROM board_tasks
              WHERE swarm_id = ${input.swarmId}
                AND (task_id = ${input.taskId} OR UPPER(task_key) = UPPER(${input.taskId}))
              LIMIT 1
            `;
            if (!taskRows[0]) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Task "${input.taskId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            const task = decodeTaskRow(taskRows[0]);
            const rows = yield* sql<TaskCommentRow>`
              INSERT INTO board_task_comments (
                comment_id,
                task_id,
                swarm_id,
                author_thread_id,
                author_label,
                body,
                created_at
              )
              VALUES (
                ${commentId},
                ${task.id},
                ${input.swarmId},
                ${input.authorThreadId ?? null},
                ${input.authorLabel},
                ${body},
                ${createdAt}
              )
              RETURNING *
            `;
            yield* sql`
              UPDATE board_tasks SET updated_at = ${createdAt} WHERE task_id = ${task.id}
            `;
            yield* sql`
              UPDATE swarms SET updated_at = ${createdAt} WHERE swarm_id = ${input.swarmId}
            `;
            return {
              comment: decodeTaskCommentRow(rows[0]!),
              task,
            };
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "comment" });
      return result;
    }),

    listTaskComments: Effect.fn("BoardStore.listTaskComments")(function* (swarmId, taskId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* taskId
                ? sql<TaskCommentRow>`
                  SELECT * FROM board_task_comments
                  WHERE swarm_id = ${swarmId} AND task_id = ${taskId}
                  ORDER BY created_at ASC, rowid ASC
                `
                : sql<TaskCommentRow>`
                  SELECT * FROM board_task_comments
                  WHERE swarm_id = ${swarmId}
                  ORDER BY created_at ASC, rowid ASC
                `;
              return rows.map(decodeTaskCommentRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    subscribe: Effect.fn("BoardStore.subscribe")(function* (input) {
      const target = yield* normalizeSubscriptionTarget(input.kind, input.target);
      const mode = input.mode ?? "all";
      const oneShot = input.oneShot ?? input.kind !== "channel";
      const createdAt = yield* nowIso();
      const subscriptionId = yield* random.uuidV4();

      const sub = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            if (input.kind === "channel") {
              const ch = yield* sql<{ readonly channel_id: string }>`
                SELECT channel_id FROM board_channels
                WHERE swarm_id = ${input.swarmId} AND (channel_id = ${input.target} OR name = ${target})
                LIMIT 1
              `;
              if (ch.length === 0) {
                return yield* new SwarmRequestError({
                  code: "not_found",
                  message: `Channel "${input.target}" was not found in swarm "${input.swarmId}".`,
                });
              }
            }
            const rows = yield* sql<SubscriptionRow>`
              INSERT INTO board_subscriptions (
                subscription_id,
                swarm_id,
                thread_id,
                kind,
                target,
                mode,
                one_shot,
                created_at
              )
              VALUES (
                ${subscriptionId},
                ${input.swarmId},
                ${input.threadId},
                ${input.kind},
                ${target},
                ${mode},
                ${oneShot ? 1 : 0},
                ${createdAt}
              )
              ON CONFLICT (swarm_id, thread_id, kind, target) DO UPDATE SET
                mode = excluded.mode,
                one_shot = excluded.one_shot
              RETURNING *
            `;
            return decodeSubscriptionRow(rows[0]!);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "subscription" });
      return sub;
    }),

    unsubscribe: Effect.fn("BoardStore.unsubscribe")(function* (input) {
      const normalizedTarget =
        input.kind && input.target
          ? yield* normalizeSubscriptionTarget(input.kind, input.target)
          : input.target?.trim();
      const deletedCount = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* input.kind && normalizedTarget
              ? sql<{ readonly subscription_id: string }>`
                DELETE FROM board_subscriptions
                WHERE swarm_id = ${input.swarmId}
                  AND thread_id = ${input.threadId}
                  AND kind = ${input.kind}
                  AND target = ${normalizedTarget}
                RETURNING subscription_id
              `
              : input.kind
                ? sql<{ readonly subscription_id: string }>`
                  DELETE FROM board_subscriptions
                  WHERE swarm_id = ${input.swarmId}
                    AND thread_id = ${input.threadId}
                    AND kind = ${input.kind}
                  RETURNING subscription_id
                `
                : sql<{ readonly subscription_id: string }>`
                  DELETE FROM board_subscriptions
                  WHERE swarm_id = ${input.swarmId} AND thread_id = ${input.threadId}
                  RETURNING subscription_id
                `;
            return rows.length;
          }),
        ),
      );
      if (deletedCount > 0) {
        yield* emit({ swarmId: input.swarmId, kind: "subscription" });
      }
      return deletedCount;
    }),

    listSubscriptions: Effect.fn("BoardStore.listSubscriptions")(function* (swarmId, filter) {
      const normalizedTarget =
        filter?.kind && filter.target
          ? yield* normalizeSubscriptionTarget(filter.kind, filter.target)
          : filter?.target?.trim();
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* filter?.threadId && filter.kind && normalizedTarget
                ? sql<SubscriptionRow>`
                  SELECT * FROM board_subscriptions
                  WHERE swarm_id = ${swarmId} AND thread_id = ${filter.threadId} AND kind = ${filter.kind} AND target = ${normalizedTarget}
                  ORDER BY created_at ASC, rowid ASC
                `
                : filter?.threadId
                  ? sql<SubscriptionRow>`
                    SELECT * FROM board_subscriptions
                    WHERE swarm_id = ${swarmId} AND thread_id = ${filter.threadId}
                    ORDER BY created_at ASC, rowid ASC
                  `
                  : filter?.kind && normalizedTarget
                    ? sql<SubscriptionRow>`
                      SELECT * FROM board_subscriptions
                      WHERE swarm_id = ${swarmId} AND kind = ${filter.kind} AND target = ${normalizedTarget}
                      ORDER BY created_at ASC, rowid ASC
                    `
                    : sql<SubscriptionRow>`
                      SELECT * FROM board_subscriptions
                      WHERE swarm_id = ${swarmId}
                      ORDER BY created_at ASC, rowid ASC
                    `;
              return rows.map(decodeSubscriptionRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    removeSubscriptionsByIds: Effect.fn("BoardStore.removeSubscriptionsByIds")(
      function* (swarmId, subscriptionIds) {
        if (subscriptionIds.length === 0) return;
        let removed = 0;
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              for (const subId of subscriptionIds) {
                const rows = yield* sql<{ readonly subscription_id: string }>`
                DELETE FROM board_subscriptions
                WHERE swarm_id = ${swarmId} AND subscription_id = ${subId}
                RETURNING subscription_id
              `;
                removed += rows.length;
              }
            }),
          )
          .pipe(Effect.orDie);
        if (removed > 0) {
          yield* emit({ swarmId, kind: "subscription" });
        }
      },
    ),

    acquireLock: Effect.fn("BoardStore.acquireLock")(function* (input) {
      const resource = yield* normalizeResourceName(input.resource);
      const now = input.nowIso ?? (yield* nowIso());
      const leaseTtlMs = Math.max(5_000, input.leaseTtlMs ?? DEFAULT_LOCK_TTL_MS);
      const leaseExpiresAt = addMsIso(now, leaseTtlMs);
      const reason = input.reason?.trim() ?? "";

      const outcome = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* sql<LockRow>`
              SELECT * FROM board_locks WHERE swarm_id = ${input.swarmId} AND resource = ${resource}
            `;
            const existing = rows[0];
            if (!existing) {
              const inserted = yield* sql<LockRow>`
                INSERT INTO board_locks (
                  swarm_id,
                  resource,
                  holder_thread_id,
                  holder_label,
                  reason,
                  lease_expires_at,
                  waiters_json,
                  acquired_at,
                  updated_at
                )
                VALUES (
                  ${input.swarmId},
                  ${resource},
                  ${input.threadId},
                  ${input.label},
                  ${reason},
                  ${leaseExpiresAt},
                  '[]',
                  ${now},
                  ${now}
                )
                RETURNING *
              `;
              return {
                acquired: true,
                queued: false,
                lock: decodeLockRow(inserted[0]!),
              };
            }

            const existingWaiters = parseJsonRecord<ReadonlyArray<BoardLockWaiter>>(
              existing.waiters_json,
              [],
            );
            const canClaim =
              existing.holder_thread_id === input.threadId || existing.lease_expires_at <= now;

            if (canClaim) {
              const remainingWaiters = existingWaiters.filter((w) => w.threadId !== input.threadId);
              const waitersJson = encodeUnknownJson(remainingWaiters);
              const updated = yield* sql<LockRow>`
                UPDATE board_locks
                SET holder_thread_id = ${input.threadId},
                    holder_label = ${input.label},
                    reason = ${reason || existing.reason},
                    lease_expires_at = ${leaseExpiresAt},
                    waiters_json = ${waitersJson},
                    acquired_at = ${existing.holder_thread_id === input.threadId ? existing.acquired_at : now},
                    updated_at = ${now}
                WHERE swarm_id = ${input.swarmId} AND resource = ${resource}
                RETURNING *
              `;
              return {
                acquired: true,
                queued: false,
                lock: decodeLockRow(updated[0]!),
              };
            }

            const alreadyQueued = existingWaiters.some((w) => w.threadId === input.threadId);
            const nextWaiters: ReadonlyArray<BoardLockWaiter> = alreadyQueued
              ? existingWaiters
              : [
                  ...existingWaiters,
                  {
                    threadId: input.threadId,
                    label: input.label,
                    reason,
                    queuedAt: now,
                  },
                ];
            const waitersJson = encodeUnknownJson(nextWaiters);
            const queuedRows = yield* sql<LockRow>`
              UPDATE board_locks
              SET waiters_json = ${waitersJson},
                  updated_at = ${now}
              WHERE swarm_id = ${input.swarmId} AND resource = ${resource}
              RETURNING *
            `;
            return {
              acquired: false,
              queued: true,
              lock: decodeLockRow(queuedRows[0]!),
            };
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "lock" });
      return outcome;
    }),

    releaseLock: Effect.fn("BoardStore.releaseLock")(function* (input) {
      const resource = yield* normalizeResourceName(input.resource);
      const now = input.nowIso ?? (yield* nowIso());
      const outcome = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* sql<LockRow>`
              SELECT * FROM board_locks WHERE swarm_id = ${input.swarmId} AND resource = ${resource}
            `;
            const existing = rows[0];
            if (!existing) {
              return {
                released: false,
                resource,
                grantedTo: null,
                lock: null,
              };
            }
            if (existing.holder_thread_id === input.threadId) {
              const handoff = yield* promoteOrDeleteLockRow(existing, now, DEFAULT_LOCK_TTL_MS);
              return { released: true, ...handoff };
            }
            const waiters = parseJsonRecord<ReadonlyArray<BoardLockWaiter>>(
              existing.waiters_json,
              [],
            );
            const filtered = waiters.filter((w) => w.threadId !== input.threadId);
            if (filtered.length !== waiters.length) {
              const waitersJson = encodeUnknownJson(filtered);
              const updatedRows = yield* sql<LockRow>`
                UPDATE board_locks
                SET waiters_json = ${waitersJson},
                    updated_at = ${now}
                WHERE swarm_id = ${input.swarmId} AND resource = ${resource}
                RETURNING *
              `;
              return {
                released: false,
                resource,
                grantedTo: null,
                lock: updatedRows[0] ? decodeLockRow(updatedRows[0]) : null,
              };
            }
            return {
              released: false,
              resource,
              grantedTo: null,
              lock: decodeLockRow(existing),
            };
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "lock" });
      return outcome;
    }),

    releaseLocksForThread: Effect.fn("BoardStore.releaseLocksForThread")(function* (input) {
      const now = input.nowIso ?? (yield* nowIso());
      const handoffs = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const heldRows = yield* sql<LockRow>`
              SELECT * FROM board_locks WHERE swarm_id = ${input.swarmId}
            `;
            const results: Array<BoardLockHandoff> = [];
            for (const row of heldRows) {
              if (row.holder_thread_id === input.threadId) {
                results.push(yield* promoteOrDeleteLockRow(row, now, DEFAULT_LOCK_TTL_MS));
              } else {
                const waiters = parseJsonRecord<ReadonlyArray<BoardLockWaiter>>(
                  row.waiters_json,
                  [],
                );
                const filtered = waiters.filter((w) => w.threadId !== input.threadId);
                if (filtered.length !== waiters.length) {
                  const waitersJson = encodeUnknownJson(filtered);
                  yield* sql`
                    UPDATE board_locks
                    SET waiters_json = ${waitersJson},
                        updated_at = ${now}
                    WHERE swarm_id = ${input.swarmId} AND resource = ${row.resource}
                  `;
                }
              }
            }
            return results;
          }),
        )
        .pipe(Effect.orDie);
      if (handoffs.length > 0) {
        yield* emit({ swarmId: input.swarmId, kind: "lock" });
      }
      return handoffs;
    }),

    renewLocksForThread: Effect.fn("BoardStore.renewLocksForThread")(function* (input) {
      const now = input.nowIso ?? (yield* nowIso());
      const leaseTtlMs = Math.max(5_000, input.leaseTtlMs ?? DEFAULT_LOCK_TTL_MS);
      const nextLeaseIso = addMsIso(now, leaseTtlMs);
      const rows = yield* sql<{ readonly resource: string }>`
        UPDATE board_locks
        SET lease_expires_at = ${nextLeaseIso},
            updated_at = ${now}
        WHERE swarm_id = ${input.swarmId}
          AND holder_thread_id = ${input.threadId}
        RETURNING resource
      `.pipe(Effect.orDie);
      return rows.length;
    }),

    reclaimExpiredLocks: Effect.fn("BoardStore.reclaimExpiredLocks")(
      function* (swarmId, nowOverride) {
        const now = nowOverride ?? (yield* nowIso());
        const handoffs = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const expiredRows = yield* sql<LockRow>`
              SELECT * FROM board_locks
              WHERE swarm_id = ${swarmId} AND lease_expires_at <= ${now}
            `;
              const results: Array<BoardLockHandoff> = [];
              for (const row of expiredRows) {
                results.push(yield* promoteOrDeleteLockRow(row, now, DEFAULT_LOCK_TTL_MS));
              }
              return results;
            }),
          )
          .pipe(Effect.orDie);
        if (handoffs.length > 0) {
          yield* emit({ swarmId, kind: "lock" });
        }
        return handoffs;
      },
    ),

    listLocks: Effect.fn("BoardStore.listLocks")(function* (swarmId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* sql<LockRow>`
                SELECT * FROM board_locks WHERE swarm_id = ${swarmId} ORDER BY acquired_at ASC, rowid ASC
              `;
              return rows.map(decodeLockRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    appendMetricSample: Effect.fn("BoardStore.appendMetricSample")(function* (swarmId, sample) {
      const sampleId = yield* random.uuidV4();
      const cutoffIso = addMsIso(sample.sampledAt, -METRIC_RETENTION_MS);
      const providerWeeklyPercentJson = encodeUnknownJson(sample.providerWeeklyPercent);
      const exists = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const swarmRows = yield* sql<{ readonly swarm_id: string }>`
              SELECT swarm_id FROM swarms WHERE swarm_id = ${swarmId}
            `;
            if (swarmRows.length === 0) {
              return false;
            }
            yield* sql`
              INSERT INTO swarm_metric_samples (
                sample_id,
                swarm_id,
                sampled_at,
                cpu_percent,
                swarm_cpu_percent,
                memory_percent,
                provider_weekly_percent_json
              )
              VALUES (
                ${sampleId},
                ${swarmId},
                ${sample.sampledAt},
                ${sample.cpuPercent},
                ${sample.swarmCpuPercent ?? null},
                ${sample.memoryPercent},
                ${providerWeeklyPercentJson}
              )
            `;
            yield* sql`
              DELETE FROM swarm_metric_samples
              WHERE swarm_id = ${swarmId} AND sampled_at < ${cutoffIso}
            `;
            yield* sql`
              DELETE FROM swarm_metric_samples
              WHERE swarm_id = ${swarmId}
                AND sample_id NOT IN (
                  SELECT sample_id
                  FROM swarm_metric_samples
                  WHERE swarm_id = ${swarmId}
                  ORDER BY sampled_at DESC, rowid DESC
                  LIMIT ${METRIC_MAX_SAMPLES_PER_SWARM}
                )
            `;
            return true;
          }),
        )
        .pipe(Effect.orDie);

      if (exists) {
        yield* emit({ swarmId, kind: "metrics" });
      }
    }),

    createAdvisorRun: Effect.fn("BoardStore.createAdvisorRun")(function* (input) {
      const runId = yield* random.uuidV4();
      const startedAt = input.startedAt ?? (yield* nowIso());
      const run = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* sql<AdvisorRunRow>`
              INSERT INTO swarm_advisor_runs (
                run_id,
                swarm_id,
                thread_id,
                trigger,
                status,
                outcome,
                posted_message_id,
                summary,
                duration_ms,
                started_at,
                completed_at
              )
              VALUES (
                ${runId},
                ${input.swarmId},
                ${input.threadId},
                ${input.trigger},
                'running',
                NULL,
                NULL,
                NULL,
                NULL,
                ${startedAt},
                NULL
              )
              RETURNING *
            `;
            return decodeAdvisorRunRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: input.swarmId, kind: "advisor" });
      return run;
    }),

    markAdvisorRunPosted: Effect.fn("BoardStore.markAdvisorRunPosted")(function* (input) {
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const existing = yield* sql<AdvisorRunRow>`
              SELECT * FROM swarm_advisor_runs
              WHERE swarm_id = ${input.swarmId} AND thread_id = ${input.threadId}
              ORDER BY started_at DESC, rowid DESC
              LIMIT 1
            `;
            if (!existing[0]) return null;
            const rows = yield* sql<AdvisorRunRow>`
              UPDATE swarm_advisor_runs
              SET outcome = 'posted',
                  posted_message_id = ${input.messageId},
                  summary = ${input.summary}
              WHERE run_id = ${existing[0].run_id}
              RETURNING *
            `;
            return rows[0] ? decodeAdvisorRunRow(rows[0]) : null;
          }),
        ),
      );
      if (updated) {
        yield* emit({ swarmId: input.swarmId, kind: "advisor" });
      }
      return updated;
    }),

    completeAdvisorRun: Effect.fn("BoardStore.completeAdvisorRun")(function* (input) {
      const completedAt = input.completedAt ?? (yield* nowIso());
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const existing = yield* sql<AdvisorRunRow>`
              SELECT * FROM swarm_advisor_runs
              WHERE swarm_id = ${input.swarmId} AND thread_id = ${input.threadId}
              ORDER BY started_at DESC, rowid DESC
              LIMIT 1
            `;
            const current = existing[0];
            if (!current) return null;
            const finalPostedMessageId =
              input.postedMessageId === undefined
                ? current.posted_message_id
                : input.postedMessageId;
            const finalOutcome =
              input.status === "failed"
                ? null
                : input.outcome !== null
                  ? input.outcome
                  : current.posted_message_id !== null
                    ? "posted"
                    : null;
            const finalSummary = input.summary === undefined ? current.summary : input.summary;
            const durationMs =
              input.durationMs === undefined ? current.duration_ms : input.durationMs;
            const rows = yield* sql<AdvisorRunRow>`
              UPDATE swarm_advisor_runs
              SET status = ${input.status},
                  outcome = ${finalOutcome},
                  posted_message_id = ${finalPostedMessageId},
                  summary = ${finalSummary},
                  duration_ms = ${durationMs},
                  completed_at = ${completedAt}
              WHERE run_id = ${current.run_id}
              RETURNING *
            `;
            return rows[0] ? decodeAdvisorRunRow(rows[0]) : null;
          }),
        ),
      );
      if (updated) {
        yield* emit({ swarmId: input.swarmId, kind: "advisor" });
      }
      return updated;
    }),

    listAdvisorRuns: Effect.fn("BoardStore.listAdvisorRuns")(function* (swarmId, limit = 100) {
      const clampedLimit = Math.max(1, Math.min(limit, 500));
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* sql<AdvisorRunRow>`
                SELECT * FROM swarm_advisor_runs
                WHERE swarm_id = ${swarmId}
                ORDER BY started_at DESC, rowid DESC
                LIMIT ${clampedLimit}
              `;
              return rows.map(decodeAdvisorRunRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    countAdvisorRuns: Effect.fn("BoardStore.countAdvisorRuns")(function* (swarmId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count FROM swarm_advisor_runs WHERE swarm_id = ${swarmId}
              `;
              return Number(rows[0]?.count ?? 0);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    purgeByRootThreadIds: Effect.fn("BoardStore.purgeByRootThreadIds")(function* (rootThreadIds) {
      if (rootThreadIds.length === 0) {
        return [];
      }
      const deletedSwarmIds = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const ids: Array<SwarmId> = [];
            for (const rootThreadId of rootThreadIds) {
              const rows = yield* sql<{ readonly swarm_id: string }>`
                DELETE FROM swarms
                WHERE root_thread_id = ${rootThreadId}
                RETURNING swarm_id
              `;
              for (const row of rows) {
                ids.push(SwarmId.make(row.swarm_id));
              }
            }
            return ids;
          }),
        )
        .pipe(Effect.orDie);

      for (const swarmId of deletedSwarmIds) {
        yield* Ref.update(directEditCountsRef, (current) => {
          if (!current.has(swarmId)) return current;
          const next = new Map(current);
          next.delete(swarmId);
          return next;
        });
        yield* emit({ swarmId, kind: "purged" });
      }
      return deletedSwarmIds;
    }),
  });
});

export const layer = Layer.effect(BoardStore, make);
