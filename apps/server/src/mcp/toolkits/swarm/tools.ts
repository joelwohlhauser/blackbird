import {
  BoardChannel,
  BoardMessage,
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
  SwarmProviderLiveQuota,
  SwarmRecord,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SwarmRuntimeService from "../../../swarm/SwarmRuntimeService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const SWARM_READ_ACTIONS = ["list", "status"] as const;
export const BOARD_READ_ACTIONS = ["read"] as const;

const SwarmTool = Tool.make("t3_swarm", {
  description:
    "Manage agent swarms. list: active/ended swarms. status: quotas, compute, board summary, and chats (defaults `swarmId` from calling swarm thread). Orchestrator/overseer only: spawn_chat (`title`, `prompt`, optional `taskId`, `modelSelection`, `useWorktree`, `branch`, `baseBranch`), set_heartbeat (`intervalSec` 30-3600), control (`controlAction`: drain|pause|resume|stop|finish, optional `summary`), update_limits (`limits`).",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...SWARM_READ_ACTIONS,
      "spawn_chat",
      "set_heartbeat",
      "control",
      "update_limits",
    ]),
    swarmId: Schema.optional(TrimmedNonEmptyString),
    includeEnded: Schema.optional(Schema.Boolean),
    title: Schema.optional(TrimmedNonEmptyString),
    prompt: Schema.optional(Schema.String),
    taskId: Schema.optional(TrimmedNonEmptyString),
    modelSelection: Schema.optional(ModelSelection),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
    useWorktree: Schema.optional(Schema.Boolean),
    branch: Schema.optional(TrimmedNonEmptyString),
    baseBranch: Schema.optional(TrimmedNonEmptyString),
    intervalSec: Schema.optional(Schema.Number),
    controlAction: Schema.optional(Schema.Literals(["drain", "pause", "resume", "stop", "finish"])),
    summary: Schema.optional(Schema.String),
    limits: Schema.optional(SwarmLimits),
  }),
  success: Schema.Struct({
    swarms: Schema.optional(Schema.Array(SwarmRecord)),
    swarm: Schema.optional(SwarmRecord),
    quotas: Schema.optional(Schema.Array(SwarmProviderLiveQuota)),
    compute: Schema.optional(SwarmComputeLiveState),
    chats: Schema.optional(Schema.Array(SwarmChatSummary)),
    spawned: Schema.optional(
      Schema.Struct({
        threadId: Schema.String,
        title: Schema.String,
        branch: Schema.NullOr(Schema.String),
        worktreePath: Schema.NullOr(Schema.String),
        taskKey: Schema.NullOr(Schema.String),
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
    "Swarm collaboration board (channels + Linear-style tasks; defaults `swarmId` from calling swarm thread). read: channels, messages (optional `channel`), tasks (optional `status`), comments (optional `taskId`). create_channel: `name` + short `description`. post: `channel` (#general or id) + `body`. create_task: `title`, `description`, `priority`, `status`, `labels`. update_task: `taskId` (id or SWM-N). claim_task / release_task: atomic lease ops for `taskId`. comment_task: `taskId` + `body`.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...BOARD_READ_ACTIONS,
      "create_channel",
      "post",
      "create_task",
      "update_task",
      "claim_task",
      "release_task",
      "comment_task",
    ]),
    swarmId: Schema.optional(TrimmedNonEmptyString),
    channel: Schema.optional(TrimmedNonEmptyString),
    name: Schema.optional(TrimmedNonEmptyString),
    description: Schema.optional(Schema.String),
    body: Schema.optional(Schema.String),
    parentMessageId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    notify: Schema.optional(Schema.Boolean),
    taskId: Schema.optional(TrimmedNonEmptyString),
    title: Schema.optional(TrimmedNonEmptyString),
    status: Schema.optional(BoardTaskStatus),
    priority: Schema.optional(BoardTaskPriority),
    labels: Schema.optional(Schema.Array(Schema.String)),
    assigneeThreadId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    expectedClaimEpoch: Schema.optional(Schema.Number),
  }),
  success: Schema.Struct({
    channels: Schema.optional(Schema.Array(BoardChannel)),
    messages: Schema.optional(Schema.Array(BoardMessage)),
    tasks: Schema.optional(Schema.Array(BoardTask)),
    comments: Schema.optional(Schema.Array(BoardTaskComment)),
    channel: Schema.optional(BoardChannel),
    message: Schema.optional(BoardMessage),
    task: Schema.optional(BoardTask),
    comment: Schema.optional(BoardTaskComment),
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
