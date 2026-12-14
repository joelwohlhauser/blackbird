import {
  BoardChannel,
  BoardLockWaiter,
  BoardMessage,
  BoardResourceLock,
  BoardSubscription,
  BoardSubscriptionKind,
  BoardSubscriptionMode,
  BoardTask,
  BoardTaskComment,
  BoardTaskPriority,
  BoardTaskStatus,
  ModelSelection,
  OrchestratorMcpFailure,
  ProviderInteractionMode,
  RuntimeMode,
  SwarmChatSummary,
  SwarmComputeLiveState,
  SwarmLimits,
  SwarmModelBucketEntry,
  SwarmProviderLiveQuota,
  SwarmRecord,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SwarmRuntimeService from "../../../swarm/SwarmRuntimeService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { Capacity, StatusFields } from "./status.ts";

export const SWARM_READ_ACTIONS = ["list", "status"] as const;
export const BOARD_READ_ACTIONS = ["read"] as const;

const SwarmTool = Tool.make("t3_swarm", {
  description:
    "Manage swarms. list: swarms. status: capacity, enabled providers, all active workers (including waiters), up to 5 each of ready tasks, tasks needing attention and recently settled workers/tasks. Set `since` to the previous `asOf` to filter recent lists. Use `full=true` for brief, model policy, quotas, compute and detailed chats or `includeSettledChats=true` for all chats. Orchestrator only: spawn_chat returns updated capacity and worker counts (`title`, optional `prompt` or `taskId`, `modelSelection`, `useWorktree`, `worktreePath`, `checkoutExisting`, `branch`, `baseBranch`), update_brief (`brief`), set_heartbeat (`intervalSec` 30-3600), control (`controlAction`: drain|pause|resume|stop|finish|reset_session, optional `summary`), update_limits (`limits`).",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...SWARM_READ_ACTIONS,
      "spawn_chat",
      "update_brief",
      "set_heartbeat",
      "control",
      "update_limits",
    ]),
    swarmId: Schema.optional(TrimmedNonEmptyString),
    includeEnded: Schema.optional(Schema.Boolean),
    full: Schema.optional(Schema.Boolean),
    since: Schema.optional(TrimmedNonEmptyString),
    includeSettledChats: Schema.optional(Schema.Boolean),
    title: Schema.optional(TrimmedNonEmptyString),
    prompt: Schema.optional(Schema.String),
    brief: Schema.optional(Schema.String),
    taskId: Schema.optional(TrimmedNonEmptyString),
    role: Schema.optional(Schema.Literals(["worker", "coordinator"])),
    modelSelection: Schema.optional(ModelSelection),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
    useWorktree: Schema.optional(Schema.Boolean),
    worktreePath: Schema.optional(TrimmedNonEmptyString),
    checkoutExisting: Schema.optional(Schema.Boolean),
    branch: Schema.optional(TrimmedNonEmptyString),
    baseBranch: Schema.optional(TrimmedNonEmptyString),
    intervalSec: Schema.optional(Schema.Finite),
    controlAction: Schema.optional(
      Schema.Literals(["drain", "pause", "resume", "stop", "finish", "reset_session"]),
    ),
    summary: Schema.optional(Schema.String),
    limits: Schema.optional(SwarmLimits),
  }),
  success: Schema.Struct({
    capacity: Schema.optional(Capacity),
    ...StatusFields,
    swarms: Schema.optional(Schema.Array(SwarmRecord)),
    swarm: Schema.optional(SwarmRecord),
    quotas: Schema.optional(Schema.Array(SwarmProviderLiveQuota)),
    compute: Schema.optional(SwarmComputeLiveState),
    chats: Schema.optional(Schema.Array(SwarmChatSummary)),
    totalChatCount: Schema.optional(Schema.Number),
    modelPolicy: Schema.optional(
      Schema.Struct({
        buckets: Schema.Array(SwarmModelBucketEntry),
        note: Schema.String,
      }),
    ),
    spawned: Schema.optional(
      Schema.Struct({
        threadId: Schema.String,
        workerKey: Schema.optional(Schema.String),
        title: Schema.String,
        branch: Schema.NullOr(Schema.String),
        worktreePath: Schema.NullOr(Schema.String),
        taskKey: Schema.NullOr(Schema.String),
        role: Schema.optional(Schema.Literals(["worker", "coordinator"])),
        depth: Schema.optional(Schema.Number),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    SwarmRuntimeService.SwarmRuntimeService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Agent swarms")
  .annotate(Tool.Destructive, true);

const BoardTool = Tool.make("t3_board", {
  description:
    "Swarm board (channels, 1-level channel threads, tasks, resource locks; defaults `swarmId` from thread). Worker identifiers accept full threadId, short worker ID (`W-1`), or unique title. read: compact/paginated channels, top-level messages with reply counts (`channel`, `since`, `full`), a single message thread (`parentMessageId`), tasks (`status`, `limit`, `includeDescriptions`; `open` sorts urgent->low), single task + comments (`taskId`), locks. create_channel, post (`channel` + `body`, plus optional `parentMessageId` to reply in a 1-level thread; `channel` can be omitted when `parentMessageId` is given; `@W-N` or `@TASK-N` reaches active peers even past the passive wake cap, `@orchestrator` for immediate attention as passive replies are grouped, `deliveryNote` reports skipped targets), create_task (`title`, optional `priority`: medium default, high=top next, low=idea/polish, urgent=blocker/breakthrough; optional `blockedBy`, optional `softTimeoutMinutes`), update_task (optional `note` is saved as a task comment), release_task, comment_task, acquire_lock / release_lock (`resource`, optional `reason`). If queued for a lock, end your turn. You keep your place and wake on grant.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...BOARD_READ_ACTIONS,
      "create_channel",
      "post",
      "create_task",
      "update_task",
      "claim_task",
      "release_task",
      "assign_task",
      "comment_task",
      "subscribe",
      "unsubscribe",
      "acquire_lock",
      "release_lock",
    ]),
    swarmId: Schema.optional(TrimmedNonEmptyString),
    channel: Schema.optional(TrimmedNonEmptyString),
    name: Schema.optional(TrimmedNonEmptyString),
    description: Schema.optional(Schema.String),
    body: Schema.optional(Schema.String),
    note: Schema.optional(Schema.String),
    parentMessageId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    taskId: Schema.optional(TrimmedNonEmptyString),
    title: Schema.optional(TrimmedNonEmptyString),
    status: Schema.optional(BoardTaskStatus),
    priority: Schema.optional(BoardTaskPriority),
    labels: Schema.optional(Schema.Array(Schema.String)),
    blockedBy: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    assigneeThreadId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    softTimeoutMinutes: Schema.optional(Schema.NullOr(Schema.Finite)),
    expectedClaimEpoch: Schema.optional(Schema.Int),
    limit: Schema.optional(Schema.Int),
    since: Schema.optional(TrimmedNonEmptyString),
    includeDescriptions: Schema.optional(Schema.Boolean),
    full: Schema.optional(Schema.Boolean),
    kind: Schema.optional(BoardSubscriptionKind),
    target: Schema.optional(TrimmedNonEmptyString),
    mode: Schema.optional(BoardSubscriptionMode),
    oneShot: Schema.optional(Schema.Boolean),
    resource: Schema.optional(TrimmedNonEmptyString),
    reason: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({
    channels: Schema.optional(Schema.Array(BoardChannel)),
    parentMessage: Schema.optional(BoardMessage),
    messages: Schema.optional(Schema.Array(BoardMessage)),
    tasks: Schema.optional(Schema.Array(BoardTask)),
    comments: Schema.optional(Schema.Array(BoardTaskComment)),
    locks: Schema.optional(Schema.Array(BoardResourceLock)),
    subscriptions: Schema.optional(Schema.Array(BoardSubscription)),
    channel: Schema.optional(BoardChannel),
    message: Schema.optional(BoardMessage),
    deliveryNote: Schema.optional(Schema.String),
    task: Schema.optional(BoardTask),
    comment: Schema.optional(BoardTaskComment),
    subscription: Schema.optional(BoardSubscription),
    lock: Schema.optional(BoardResourceLock),
    acquired: Schema.optional(Schema.Boolean),
    queued: Schema.optional(Schema.Boolean),
    released: Schema.optional(Schema.Boolean),
    grantedTo: Schema.optional(Schema.NullOr(BoardLockWaiter)),
    removedCount: Schema.optional(Schema.Number),
    totalTaskCount: Schema.optional(Schema.Number),
    hasMore: Schema.optional(Schema.Boolean),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    SwarmRuntimeService.SwarmRuntimeService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Swarm board")
  .annotate(Tool.Destructive, true);

export const SwarmToolkit = Toolkit.make(SwarmTool, BoardTool);
