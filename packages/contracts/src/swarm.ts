import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const SwarmId = TrimmedNonEmptyString.pipe(Schema.brand("SwarmId"));
export type SwarmId = typeof SwarmId.Type;

export const SWARM_ROOT_TAG = "swarm:root" as const;
export const SWARM_RUNNING_TAG = "swarm:running" as const;
export const SWARM_COORDINATOR_TAG = "swarm:coordinator" as const;
export const SWARM_DASHBOARD_TAG = "swarm:dashboard" as const;
export const SWARM_ADVISOR_TAG = "swarm:advisor" as const;
const SWARM_DEPTH_TAG_PREFIX = "swarm:depth:" as const;
const SWARM_WORKER_KEY_TAG_PREFIX = "swarm:worker:" as const;
export const SWARM_MAX_SPAWN_DEPTH = 2 as const;
const SWARM_TAG_PREFIX = "swarm:" as const;

export const swarmTagForId = (swarmId: string): string => `${SWARM_TAG_PREFIX}${swarmId}`;

export const swarmDepthTag = (depth: number): string =>
  `${SWARM_DEPTH_TAG_PREFIX}${Math.max(0, Math.floor(depth))}`;

export const swarmWorkerKeyTag = (workerKey: string): string =>
  `${SWARM_WORKER_KEY_TAG_PREFIX}${workerKey.trim().toUpperCase()}`;

export const withoutSwarmRootTags = <T extends string>(tags: ReadonlyArray<T>): Array<T> =>
  tags.filter((tag) => tag !== SWARM_ROOT_TAG && tag !== SWARM_RUNNING_TAG);

export const withoutSwarmTags = <T extends string>(tags: ReadonlyArray<T>): Array<T> =>
  tags.filter((tag) => !tag.startsWith(SWARM_TAG_PREFIX));

export const hasRunningSwarmTag = (tags: ReadonlyArray<string> | undefined): boolean =>
  tags?.includes(SWARM_RUNNING_TAG) === true;

export const hasSwarmCoordinatorTag = (tags: ReadonlyArray<string> | undefined): boolean =>
  tags?.includes(SWARM_COORDINATOR_TAG) === true;

export const hasSwarmDashboardTag = (tags: ReadonlyArray<string> | undefined): boolean =>
  tags?.includes(SWARM_DASHBOARD_TAG) === true;

export const hasSwarmAdvisorTag = (tags: ReadonlyArray<string> | undefined): boolean =>
  tags?.includes(SWARM_ADVISOR_TAG) === true;

export const extractSwarmWorkerKeyFromTags = (
  tags: ReadonlyArray<string> | undefined,
): string | null => {
  for (const tag of tags ?? []) {
    if (tag.startsWith(SWARM_WORKER_KEY_TAG_PREFIX)) {
      const candidate = tag.slice(SWARM_WORKER_KEY_TAG_PREFIX.length).trim().toUpperCase();
      if (candidate.length > 0) return candidate;
    }
  }
  return null;
};

export const extractSwarmDepthFromTags = (tags: ReadonlyArray<string> | undefined): number => {
  if (tags?.includes(SWARM_ROOT_TAG)) return 0;
  for (const tag of tags ?? []) {
    if (tag.startsWith(SWARM_DEPTH_TAG_PREFIX)) {
      const parsed = Number.parseInt(tag.slice(SWARM_DEPTH_TAG_PREFIX.length), 10);
      if (Number.isInteger(parsed) && parsed >= 0) {
        return parsed;
      }
    }
  }
  return 1;
};

export const isSwarmThreadTag = (tag: string): boolean =>
  tag === SWARM_ROOT_TAG || tag.startsWith(SWARM_TAG_PREFIX);

export const extractSwarmIdFromTags = (tags: ReadonlyArray<string> | undefined): SwarmId | null => {
  for (const tag of tags ?? []) {
    if (
      tag !== SWARM_ROOT_TAG &&
      tag !== SWARM_RUNNING_TAG &&
      tag !== SWARM_COORDINATOR_TAG &&
      tag !== SWARM_DASHBOARD_TAG &&
      tag !== SWARM_ADVISOR_TAG &&
      !tag.startsWith(SWARM_DEPTH_TAG_PREFIX) &&
      !tag.startsWith(SWARM_WORKER_KEY_TAG_PREFIX) &&
      tag.startsWith(SWARM_TAG_PREFIX)
    ) {
      const candidate = tag.slice(SWARM_TAG_PREFIX.length).trim();
      if (candidate.length > 0) return SwarmId.make(candidate);
    }
  }
  return null;
};

/** Workers, legacy coordinators, Advisor, and Dashboard threads belonging to a swarm (everything except root). */
export const isSwarmChildThreadTags = (tags: ReadonlyArray<string> | undefined): boolean =>
  extractSwarmIdFromTags(tags) !== null && !tags?.includes(SWARM_ROOT_TAG);

function isDisallowedSwarmModelOption(option: {
  readonly id: string;
  readonly value: string | boolean;
}): boolean {
  if (option.id === "fastMode") return true;
  if (
    option.id === "serviceTier" &&
    typeof option.value === "string" &&
    option.value.trim().toLowerCase() === "fast"
  ) {
    return true;
  }
  if (
    option.id === "fast" &&
    (option.value === true ||
      (typeof option.value === "string" && option.value.trim().toLowerCase() === "true"))
  ) {
    return true;
  }
  return false;
}

export function stripSwarmFastModeOptions(selection: ModelSelection): ModelSelection {
  if (!selection.options || selection.options.length === 0) {
    return selection;
  }
  const filtered = selection.options.filter((option) => !isDisallowedSwarmModelOption(option));
  if (filtered.length === selection.options.length) {
    return selection;
  }
  const { options: _removed, ...rest } = selection;
  return filtered.length > 0 ? { ...rest, options: filtered } : rest;
}

export const SwarmStatus = Schema.Literals([
  "running",
  "draining",
  "paused_user",
  "paused_budget",
  "completed",
  "stopped",
]);
export type SwarmStatus = typeof SwarmStatus.Type;

export const SwarmPercent = Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
export const SwarmComputePercent = Schema.Finite.check(
  Schema.isBetween({ minimum: 5, maximum: 100 }),
);
export const SwarmHeartbeatIntervalSec = Schema.Int.check(
  Schema.isBetween({ minimum: 30, maximum: 3600 }),
);
export const SwarmAdvisorIntervalSec = Schema.Union([
  Schema.Literal(0),
  Schema.Int.check(Schema.isBetween({ minimum: 900, maximum: 86_400 })),
]);
const DEFAULT_SWARM_MAX_CPU_PERCENT = 50;
const DEFAULT_SWARM_MAX_MEMORY_PERCENT = 50;
export const DEFAULT_SWARM_SOFT_QUOTA_PERCENT = 65;
export const DEFAULT_SWARM_HARD_QUOTA_PERCENT = 70;
export const DEFAULT_SWARM_BURN_STOP_PERCENT = 99;
export const DEFAULT_SWARM_AUTO_RESUME_ON_RESET = true;
export const DEFAULT_SWARM_HEARTBEAT_INTERVAL_SEC = 180;
export const DEFAULT_SWARM_ADVISOR_INTERVAL_SEC = 7_200;
export const isSwarmAdvisorEnabled = (intervalSec: number | undefined): boolean =>
  (intervalSec ?? DEFAULT_SWARM_ADVISOR_INTERVAL_SEC) > 0;

export const SwarmQuotaBurnScope = Schema.Literals(["account", "provider"]);
export type SwarmQuotaBurnScope = typeof SwarmQuotaBurnScope.Type;

export const SwarmQuotaBurnTarget = Schema.Struct({
  accountKey: Schema.NullOr(TrimmedNonEmptyString),
  resetsAt: IsoDateTime,
  scope: Schema.optionalKey(SwarmQuotaBurnScope),
  afterBurn: Schema.optionalKey(Schema.Literals(["limits", "disable"])),
});
export type SwarmQuotaBurnTarget = typeof SwarmQuotaBurnTarget.Type;

export const SwarmProviderQuotaPolicy = Schema.Struct({
  enabled: Schema.Boolean,
  softLimitPercent: SwarmPercent,
  hardLimitPercent: SwarmPercent,
  burnTarget: Schema.optionalKey(Schema.NullOr(SwarmQuotaBurnTarget)),
  autoResumeOnReset: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SWARM_AUTO_RESUME_ON_RESET)),
  ),
});
export type SwarmProviderQuotaPolicy = typeof SwarmProviderQuotaPolicy.Type;

export const SwarmComputeLimits = Schema.Struct({
  maxCpuPercent: SwarmComputePercent,
  maxMemoryPercent: SwarmComputePercent,
});
export type SwarmComputeLimits = typeof SwarmComputeLimits.Type;

export const SwarmLimits = Schema.Struct({
  compute: SwarmComputeLimits,
  providerQuotas: Schema.Record(Schema.String, SwarmProviderQuotaPolicy),
});
export type SwarmLimits = typeof SwarmLimits.Type;

export const SwarmModelTier = Schema.Literals(["primary", "rare", "specialized"]);
export type SwarmModelTier = typeof SwarmModelTier.Type;

export const SwarmModelBucketEntry = Schema.Struct({
  instanceId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  tier: SwarmModelTier,
  note: Schema.optionalKey(Schema.String),
});
export type SwarmModelBucketEntry = typeof SwarmModelBucketEntry.Type;

export const SwarmDashboardModelConfig = Schema.Struct({
  instanceId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
});
export type SwarmDashboardModelConfig = typeof SwarmDashboardModelConfig.Type;

export const SwarmDefaults = Schema.Struct({
  modelBuckets: Schema.Array(SwarmModelBucketEntry).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  modelPolicyNote: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  dashboardModel: Schema.NullOr(SwarmDashboardModelConfig).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  burnStopPercent: SwarmPercent.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SWARM_BURN_STOP_PERCENT)),
  ),
});
export type SwarmDefaults = typeof SwarmDefaults.Type;

export const SwarmDefaultsPatch = Schema.Struct({
  modelBuckets: Schema.optionalKey(Schema.Array(SwarmModelBucketEntry)),
  modelPolicyNote: Schema.optionalKey(Schema.String),
  dashboardModel: Schema.optionalKey(Schema.NullOr(SwarmDashboardModelConfig)),
  burnStopPercent: Schema.optionalKey(SwarmPercent),
});
export type SwarmDefaultsPatch = typeof SwarmDefaultsPatch.Type;

export const DEFAULT_SWARM_DEFAULTS: SwarmDefaults = Schema.decodeSync(SwarmDefaults)({});

export function defaultSwarmLimits(orchestratorInstanceId?: string | null): SwarmLimits {
  const providerQuotas: Record<string, SwarmProviderQuotaPolicy> = {};
  if (orchestratorInstanceId) {
    providerQuotas[orchestratorInstanceId] = {
      enabled: true,
      softLimitPercent: DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
      hardLimitPercent: DEFAULT_SWARM_HARD_QUOTA_PERCENT,
      autoResumeOnReset: DEFAULT_SWARM_AUTO_RESUME_ON_RESET,
    };
  }
  return {
    compute: {
      maxCpuPercent: DEFAULT_SWARM_MAX_CPU_PERCENT,
      maxMemoryPercent: DEFAULT_SWARM_MAX_MEMORY_PERCENT,
    },
    providerQuotas,
  };
}

export const SwarmProviderPauseState = Schema.Struct({
  reason: Schema.Literals(["hard_limit", "rate_limit"]),
  resetsAt: Schema.NullOr(IsoDateTime),
  pausedAt: IsoDateTime,
});
export type SwarmProviderPauseState = typeof SwarmProviderPauseState.Type;

export const SWARM_BRIEF_MAX_CHARS = 1500;

export function truncateSwarmBrief(raw: string, maxChars = SWARM_BRIEF_MAX_CHARS): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

export const SwarmContextSettings = Schema.Struct({
  instructions: Schema.String,
  projectInstructions: Schema.Boolean,
  personalInstructions: Schema.Boolean,
  teamInstructions: Schema.Boolean,
  skills: Schema.Array(Schema.String),
  mcpServers: Schema.Array(Schema.String),
});
export type SwarmContextSettings = typeof SwarmContextSettings.Type;

export const SwarmContextOverride = Schema.Struct({
  instructions: Schema.optionalKey(Schema.String),
  projectInstructions: Schema.optionalKey(Schema.Boolean),
  personalInstructions: Schema.optionalKey(Schema.Boolean),
  teamInstructions: Schema.optionalKey(Schema.Boolean),
  skills: Schema.optionalKey(Schema.Array(Schema.String)),
  mcpServers: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SwarmContextOverride = typeof SwarmContextOverride.Type;

export const SwarmContext = Schema.Struct({
  shared: SwarmContextSettings,
  orchestrator: Schema.optionalKey(SwarmContextOverride),
  worker: Schema.optionalKey(SwarmContextOverride),
  advisor: Schema.optionalKey(SwarmContextOverride),
});
export type SwarmContext = typeof SwarmContext.Type;

export const DEFAULT_SWARM_CONTEXT: SwarmContext = {
  shared: {
    instructions: "",
    projectInstructions: true,
    personalInstructions: false,
    teamInstructions: false,
    skills: [],
    mcpServers: [],
  },
};

export const SwarmRoleContext = Schema.Struct({
  ...SwarmContextSettings.fields,
  role: Schema.Literals(["orchestrator", "worker", "advisor", "dashboard"]),
});
export type SwarmRoleContext = typeof SwarmRoleContext.Type;

export function resolveSwarmContext(
  context: SwarmContext | undefined,
  role: SwarmRoleContext["role"],
): SwarmRoleContext | undefined {
  if (!context) return undefined;
  const override = role === "dashboard" ? undefined : context[role];
  const settings = { ...context.shared, ...override };
  const readOnly = role === "advisor" || role === "dashboard";
  return {
    ...settings,
    role,
    instructions: [context.shared.instructions, override?.instructions]
      .filter(Boolean)
      .join("\n\n"),
    skills: readOnly
      ? []
      : settings.skills.filter((name) => !name.toLowerCase().startsWith("autopilot-")),
    mcpServers: readOnly ? [] : settings.mcpServers,
  };
}

export const SwarmRecord = Schema.Struct({
  context: Schema.optionalKey(SwarmContext),
  id: SwarmId,
  rootThreadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  brief: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  status: SwarmStatus,
  limits: SwarmLimits,
  heartbeatIntervalSec: SwarmHeartbeatIntervalSec,
  nextHeartbeatAt: Schema.NullOr(IsoDateTime),
  advisorIntervalSec: Schema.optionalKey(SwarmAdvisorIntervalSec),
  nextAdvisorAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  pausedProviders: Schema.Record(Schema.String, SwarmProviderPauseState),
  completionSummary: Schema.NullOr(Schema.String),
  dashboardHtml: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  dashboardUpdatedAt: Schema.NullOr(IsoDateTime).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  dashboardLastDurationMs: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  dashboardUpdateCount: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SwarmRecord = typeof SwarmRecord.Type;

export const BoardChannel = Schema.Struct({
  id: TrimmedNonEmptyString,
  swarmId: SwarmId,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
export type BoardChannel = typeof BoardChannel.Type;

export const BoardMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  swarmId: SwarmId,
  channelId: TrimmedNonEmptyString,
  parentMessageId: Schema.NullOr(TrimmedNonEmptyString),
  authorThreadId: Schema.NullOr(ThreadId),
  authorLabel: Schema.String,
  body: Schema.String,
  notify: Schema.Boolean,
  replyCount: Schema.optionalKey(NonNegativeInt),
  lastReplyAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  replyParticipantLabels: Schema.optionalKey(Schema.Array(Schema.String)),
  createdAt: IsoDateTime,
});
export type BoardMessage = typeof BoardMessage.Type;

export const SwarmAdvisorRunTrigger = Schema.Literals(["scheduled", "manual"]);
export type SwarmAdvisorRunTrigger = typeof SwarmAdvisorRunTrigger.Type;

export const SwarmAdvisorRunStatus = Schema.Literals(["running", "completed", "failed"]);
export type SwarmAdvisorRunStatus = typeof SwarmAdvisorRunStatus.Type;

export const SwarmAdvisorRunOutcome = Schema.Literals(["silent", "posted"]);
export type SwarmAdvisorRunOutcome = typeof SwarmAdvisorRunOutcome.Type;

export const SwarmAdvisorRun = Schema.Struct({
  id: TrimmedNonEmptyString,
  swarmId: SwarmId,
  threadId: ThreadId,
  trigger: SwarmAdvisorRunTrigger,
  status: SwarmAdvisorRunStatus,
  outcome: Schema.NullOr(SwarmAdvisorRunOutcome),
  postedMessageId: Schema.NullOr(TrimmedNonEmptyString),
  summary: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(NonNegativeInt),
  startedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
  replyCount: Schema.optionalKey(NonNegativeInt),
  orchestratorReplied: Schema.optionalKey(Schema.Boolean),
});
export type SwarmAdvisorRun = typeof SwarmAdvisorRun.Type;

export const BoardTaskStatus = Schema.Literals([
  "open",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
]);
export type BoardTaskStatus = typeof BoardTaskStatus.Type;

export const BoardTaskPriority = Schema.Literals(["low", "medium", "high", "urgent"]);
export type BoardTaskPriority = typeof BoardTaskPriority.Type;

const BOARD_TASK_PRIORITY_RANK: Record<BoardTaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export function compareBoardTaskPriority(
  left: BoardTaskPriority,
  right: BoardTaskPriority,
): number {
  return BOARD_TASK_PRIORITY_RANK[left] - BOARD_TASK_PRIORITY_RANK[right];
}

export const SwarmTaskSoftTimeoutMinutes = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 1440 }),
);

export const BoardTask = Schema.Struct({
  id: TrimmedNonEmptyString,
  swarmId: SwarmId,
  key: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  description: Schema.String,
  status: BoardTaskStatus,
  priority: BoardTaskPriority,
  labels: Schema.Array(Schema.String),
  blockedBy: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  assigneeThreadId: Schema.NullOr(ThreadId),
  leaseExpiresAt: Schema.NullOr(IsoDateTime),
  claimEpoch: NonNegativeInt,
  branchName: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  softTimeoutMinutes: Schema.optionalKey(Schema.NullOr(SwarmTaskSoftTimeoutMinutes)),
  claimedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  concludeSentAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BoardTask = typeof BoardTask.Type;

export const BoardTaskComment = Schema.Struct({
  id: TrimmedNonEmptyString,
  taskId: TrimmedNonEmptyString,
  swarmId: SwarmId,
  authorThreadId: Schema.NullOr(ThreadId),
  authorLabel: Schema.String,
  body: Schema.String,
  createdAt: IsoDateTime,
});
export type BoardTaskComment = typeof BoardTaskComment.Type;

export const BoardSubscriptionKind = Schema.Literals(["channel", "task", "thread"]);
export type BoardSubscriptionKind = typeof BoardSubscriptionKind.Type;

export const BoardSubscriptionMode = Schema.Literals(["all", "mentions"]);
export type BoardSubscriptionMode = typeof BoardSubscriptionMode.Type;

export const BoardSubscription = Schema.Struct({
  id: TrimmedNonEmptyString,
  swarmId: SwarmId,
  threadId: ThreadId,
  kind: BoardSubscriptionKind,
  target: TrimmedNonEmptyString,
  mode: BoardSubscriptionMode,
  oneShot: Schema.Boolean,
  createdAt: IsoDateTime,
});
export type BoardSubscription = typeof BoardSubscription.Type;

export const BoardLockWaiter = Schema.Struct({
  threadId: ThreadId,
  label: Schema.String,
  reason: Schema.String,
  queuedAt: IsoDateTime,
});
export type BoardLockWaiter = typeof BoardLockWaiter.Type;

export const BoardResourceLock = Schema.Struct({
  swarmId: SwarmId,
  resource: TrimmedNonEmptyString,
  holderThreadId: ThreadId,
  holderLabel: Schema.String,
  reason: Schema.String,
  leaseExpiresAt: IsoDateTime,
  waiters: Schema.Array(BoardLockWaiter),
  acquiredAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BoardResourceLock = typeof BoardResourceLock.Type;

export const SwarmProviderQuotaState = Schema.Literals([
  "ok",
  "soft_limited",
  "hard_limited",
  "blocked",
  "unavailable",
]);
export type SwarmProviderQuotaState = typeof SwarmProviderQuotaState.Type;

export const SwarmProviderQuotaAccount = Schema.Struct({
  key: TrimmedNonEmptyString,
  label: Schema.String,
  email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  weeklyUsedPercent: Schema.Number,
  weeklyResetsAt: Schema.NullOr(IsoDateTime),
  sessionUsedPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  sessionResetsAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  resetCreditExpiresAt: Schema.optionalKey(IsoDateTime),
  restoresPercent: Schema.optionalKey(Schema.Number),
  capacityWeight: Schema.optionalKey(Schema.Number),
});
export type SwarmProviderQuotaAccount = typeof SwarmProviderQuotaAccount.Type;

export const SwarmProviderLiveQuota = Schema.Struct({
  providerInstanceId: TrimmedNonEmptyString,
  driver: ProviderDriverKind,
  label: Schema.String,
  enabled: Schema.Boolean,
  softLimitPercent: SwarmPercent,
  hardLimitPercent: SwarmPercent,
  weeklyUsedPercent: Schema.NullOr(Schema.Number),
  weeklyResetsAt: Schema.NullOr(IsoDateTime),
  weeklyBurnRatePerHour: Schema.NullOr(Schema.Number),
  sessionUsedPercent: Schema.NullOr(Schema.Number),
  sessionResetsAt: Schema.NullOr(IsoDateTime),
  state: SwarmProviderQuotaState,
  accounts: Schema.optionalKey(Schema.Array(SwarmProviderQuotaAccount)),
  burnTarget: Schema.optionalKey(Schema.NullOr(SwarmQuotaBurnTarget)),
  burnActive: Schema.optionalKey(Schema.Boolean),
  burnPaused: Schema.optionalKey(Schema.Literals(["session", "routing"])),
  burnModels: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  burnStopPercent: Schema.optionalKey(SwarmPercent),
});
export type SwarmProviderLiveQuota = typeof SwarmProviderLiveQuota.Type;

export const SwarmComputeLiveState = Schema.Struct({
  cpuPercent: Schema.NullOr(Schema.Number),
  swarmCpuPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  memoryPercent: Schema.Number,
  cpuCount: NonNegativeInt,
  totalMemoryBytes: NonNegativeInt,
  availableMemoryBytes: NonNegativeInt,
  maxCpuPercent: SwarmComputePercent,
  effectiveMaxCpuPercent: Schema.optionalKey(SwarmPercent),
  maxMemoryPercent: SwarmComputePercent,
  sliceName: Schema.NullOr(Schema.String),
  linuxCgroupActive: Schema.Boolean,
});
export type SwarmComputeLiveState = typeof SwarmComputeLiveState.Type;

export const SwarmMetricSample = Schema.Struct({
  sampledAt: IsoDateTime,
  cpuPercent: Schema.NullOr(Schema.Number),
  swarmCpuPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  memoryPercent: Schema.Number,
  providerWeeklyPercent: Schema.Record(Schema.String, Schema.NullOr(Schema.Number)),
});
export type SwarmMetricSample = typeof SwarmMetricSample.Type;

export const SwarmChatRole = Schema.Literals(["orchestrator", "coordinator", "worker"]);
export type SwarmChatRole = typeof SwarmChatRole.Type;

export const SwarmChatSummary = Schema.Struct({
  threadId: ThreadId,
  workerKey: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  title: Schema.String,
  status: Schema.String,
  modelLabel: Schema.String,
  providerInstanceId: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  isOrchestrator: Schema.Boolean,
  role: Schema.optionalKey(SwarmChatRole),
  depth: Schema.optionalKey(NonNegativeInt),
  createdAt: Schema.optionalKey(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type SwarmChatSummary = typeof SwarmChatSummary.Type;

export const SwarmSnapshot = Schema.Struct({
  swarm: SwarmRecord,
  channels: Schema.Array(BoardChannel),
  messages: Schema.Array(BoardMessage),
  tasks: Schema.Array(BoardTask),
  comments: Schema.Array(BoardTaskComment),
  chats: Schema.Array(SwarmChatSummary),
  quotas: Schema.Array(SwarmProviderLiveQuota),
  compute: SwarmComputeLiveState,
  samples: Schema.Array(SwarmMetricSample),
  locks: Schema.optionalKey(Schema.Array(BoardResourceLock)),
  subscriptions: Schema.optionalKey(Schema.Array(BoardSubscription)),
  orchestratorDirectEditCount: Schema.optionalKey(NonNegativeInt),
  dashboardUpdating: Schema.optionalKey(Schema.Boolean),
  advisorRuns: Schema.optionalKey(Schema.Array(SwarmAdvisorRun)),
  advisorRunning: Schema.optionalKey(Schema.Boolean),
});
export type SwarmSnapshot = typeof SwarmSnapshot.Type;

export const SwarmDirtyWorktree = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  worktreePath: Schema.String,
  branch: Schema.NullOr(Schema.String),
  changedFileCount: NonNegativeInt,
});
export type SwarmDirtyWorktree = typeof SwarmDirtyWorktree.Type;

export class SwarmRequestError extends Schema.TaggedError<SwarmRequestError>()(
  "SwarmRequestError",
  {
    code: Schema.optionalKey(
      Schema.Literals([
        "not_found",
        "claim_lost",
        "invalid_input",
        "budget_exceeded",
        "provider_blocked",
        "conflict",
      ]),
    ),
    message: Schema.String,
  },
) {}

export const SwarmCreateInput = Schema.Struct({
  context: Schema.optionalKey(SwarmContext),
  rootThreadId: ThreadId,
  projectId: ProjectId,
  title: Schema.optionalKey(Schema.String),
  brief: Schema.optionalKey(Schema.String),
  limits: Schema.optionalKey(SwarmLimits),
  initialTaskTitle: Schema.optionalKey(Schema.String),
});
export type SwarmCreateInput = typeof SwarmCreateInput.Type;

export const SwarmGetInput = Schema.Struct({ swarmId: SwarmId });
export const SwarmGetByRootThreadInput = Schema.Struct({ rootThreadId: ThreadId });
export const SwarmListInput = Schema.Struct({
  includeEnded: Schema.optionalKey(Schema.Boolean),
});
export const SwarmListResult = Schema.Struct({
  swarms: Schema.Array(SwarmRecord),
});
export const SwarmUpdateLimitsInput = Schema.Struct({
  swarmId: SwarmId,
  limits: SwarmLimits,
});
export type SwarmUpdateLimitsInput = typeof SwarmUpdateLimitsInput.Type;

export const SwarmUpdateContextInput = Schema.Struct({
  swarmId: SwarmId,
  context: SwarmContext,
});
export type SwarmUpdateContextInput = typeof SwarmUpdateContextInput.Type;

export const SwarmUpdateBriefInput = Schema.Struct({
  swarmId: SwarmId,
  brief: Schema.String,
});
export type SwarmUpdateBriefInput = typeof SwarmUpdateBriefInput.Type;

export const SwarmControlAction = Schema.Literals([
  "drain",
  "pause",
  "resume",
  "stop",
  "finish",
  "check_now",
  "reset_session",
]);
export type SwarmControlAction = typeof SwarmControlAction.Type;

export const SwarmControlInput = Schema.Struct({
  swarmId: SwarmId,
  action: SwarmControlAction,
  summary: Schema.optionalKey(Schema.String),
});
export type SwarmControlInput = typeof SwarmControlInput.Type;

export const SwarmListDirtyWorktreesInput = Schema.Struct({
  rootThreadId: ThreadId,
});
export const SwarmListDirtyWorktreesResult = Schema.Struct({
  dirtyWorktrees: Schema.Array(SwarmDirtyWorktree),
});
export type SwarmListDirtyWorktreesResult = typeof SwarmListDirtyWorktreesResult.Type;

export const SwarmRemoveWorktreesInput = Schema.Struct({
  rootThreadId: ThreadId,
  worktreePaths: Schema.Array(TrimmedNonEmptyString),
});
export type SwarmRemoveWorktreesInput = typeof SwarmRemoveWorktreesInput.Type;
export const SwarmRemoveWorktreesResult = Schema.Struct({
  removedCount: NonNegativeInt,
});
export type SwarmRemoveWorktreesResult = typeof SwarmRemoveWorktreesResult.Type;
export const SwarmSubscribeInput = Schema.Struct({
  rootThreadId: ThreadId,
});

export const SwarmRefreshDashboardInput = Schema.Struct({
  swarmId: SwarmId,
});
export type SwarmRefreshDashboardInput = typeof SwarmRefreshDashboardInput.Type;

export const SwarmRefreshQuotasInput = Schema.Struct({
  swarmId: SwarmId,
});
export type SwarmRefreshQuotasInput = typeof SwarmRefreshQuotasInput.Type;

export const SwarmRunAdvisorInput = Schema.Struct({
  swarmId: SwarmId,
});
export type SwarmRunAdvisorInput = typeof SwarmRunAdvisorInput.Type;

export const SwarmSetAdvisorIntervalInput = Schema.Struct({
  swarmId: SwarmId,
  intervalSec: SwarmAdvisorIntervalSec,
});
export type SwarmSetAdvisorIntervalInput = typeof SwarmSetAdvisorIntervalInput.Type;

export const BoardCreateChannelInput = Schema.Struct({
  swarmId: SwarmId,
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type BoardCreateChannelInput = typeof BoardCreateChannelInput.Type;

export const BoardPostMessageInput = Schema.Struct({
  swarmId: SwarmId,
  channelId: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString,
  parentMessageId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  notify: Schema.optionalKey(Schema.Boolean),
});
export type BoardPostMessageInput = typeof BoardPostMessageInput.Type;

export const BoardCreateTaskInput = Schema.Struct({
  swarmId: SwarmId,
  title: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(BoardTaskStatus),
  priority: Schema.optionalKey(BoardTaskPriority),
  labels: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  blockedBy: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  softTimeoutMinutes: Schema.optionalKey(Schema.NullOr(SwarmTaskSoftTimeoutMinutes)),
});
export type BoardCreateTaskInput = typeof BoardCreateTaskInput.Type;

export const BoardUpdateTaskInput = Schema.Struct({
  swarmId: SwarmId,
  taskId: TrimmedNonEmptyString,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(BoardTaskStatus),
  priority: Schema.optionalKey(BoardTaskPriority),
  labels: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  blockedBy: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  assigneeThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  branchName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  worktreePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  softTimeoutMinutes: Schema.optionalKey(Schema.NullOr(SwarmTaskSoftTimeoutMinutes)),
});
export type BoardUpdateTaskInput = typeof BoardUpdateTaskInput.Type;

export const BoardAddTaskCommentInput = Schema.Struct({
  swarmId: SwarmId,
  taskId: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString,
});
export type BoardAddTaskCommentInput = typeof BoardAddTaskCommentInput.Type;

export const BoardThreadCursor = Schema.Struct({
  afterIso: IsoDateTime,
  afterMessageId: TrimmedNonEmptyString,
  afterSeq: Schema.optionalKey(PositiveInt),
});
export type BoardThreadCursor = typeof BoardThreadCursor.Type;

export const BoardGetThreadInput = Schema.Struct({
  swarmId: SwarmId,
  parentMessageId: TrimmedNonEmptyString,
  afterIso: Schema.optionalKey(IsoDateTime),
  afterMessageId: Schema.optionalKey(TrimmedNonEmptyString),
  afterSeq: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(PositiveInt),
});
export type BoardGetThreadInput = typeof BoardGetThreadInput.Type;

export const BoardGetThreadResult = Schema.Struct({
  parent: BoardMessage,
  replies: Schema.Array(BoardMessage),
  hasMore: Schema.Boolean,
  nextCursor: Schema.optionalKey(Schema.NullOr(BoardThreadCursor)),
});
export type BoardGetThreadResult = typeof BoardGetThreadResult.Type;
