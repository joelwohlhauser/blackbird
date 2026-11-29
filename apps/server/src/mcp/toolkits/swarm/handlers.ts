import {
  extractSwarmIdFromTags,
  OrchestratorMcpFailure,
  SWARM_ROOT_TAG,
  SwarmId,
  SwarmRequestError,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SwarmRuntimeService from "../../../swarm/SwarmRuntimeService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BOARD_READ_ACTIONS, SWARM_READ_ACTIONS, SwarmToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mapSwarmError = (error: SwarmRequestError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "not_found"
        ? "invalid_request"
        : error.code === "budget_exceeded" || error.code === "provider_blocked"
          ? "capability_denied"
          : "invalid_request",
    message: error.message,
  });

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action requires \`${name}\`.`))
    : Effect.succeed(value);

const isSwarmRead = (action: string): action is (typeof SWARM_READ_ACTIONS)[number] =>
  (SWARM_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const isBoardRead = (action: string): action is (typeof BOARD_READ_ACTIONS)[number] =>
  (BOARD_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const resolveTargetSwarmId = Effect.fn("swarmMcp.resolveTargetSwarmId")(function* (
  explicitSwarmId: string | undefined,
) {
  if (explicitSwarmId !== undefined) {
    return SwarmId.make(explicitSwarmId);
  }
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const shell = yield* threads
      .getThreadShell(scope.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const tagSwarmId = extractSwarmIdFromTags(shell?.tags ?? []);
    if (tagSwarmId) {
      return tagSwarmId;
    }
    const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
    const byRoot = yield* runtime.getSnapshotByRootThread(scope.thread.threadId);
    if (byRoot._tag === "Some") {
      return byRoot.value.swarm.id;
    }
  }
  return yield* invalid(
    "Provide `swarmId`, or invoke from a swarm thread. Use `swarm(action='list')` to inspect active swarms.",
  );
});

const resolveCallerIdentity = Effect.fn("swarmMcp.resolveCallerIdentity")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const shell = yield* threads
      .getThreadShell(scope.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const isRoot = shell?.tags?.includes(SWARM_ROOT_TAG) === true;
    return {
      threadId: scope.thread.threadId,
      label: isRoot ? "Orchestrator" : shell?.title || "Swarm chat",
      isSubagent: scope.thread.subagent === true,
    };
  }
  return {
    threadId: null,
    label: scope.client?.label || "Overseer",
    isSubagent: false,
  };
});

export const layer = McpToolAccess.toLayer(SwarmToolkit, {
  t3_swarm: McpToolAccess.either(
    (input) => isSwarmRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
        if (input.action === "list") {
          const swarms = yield* runtime.listSwarms({
            includeEnded: input.includeEnded ?? false,
          });
          return { swarms: [...swarms] };
        }
        const swarmId = yield* resolveTargetSwarmId(input.swarmId);
        const snapshot = yield* runtime.getSnapshot(swarmId).pipe(Effect.mapError(mapSwarmError));
        return {
          swarm: snapshot.swarm,
          quotas: [...snapshot.quotas],
          compute: snapshot.compute,
          chats: [...snapshot.chats],
        };
      }),
    ),
    McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const identity = yield* resolveCallerIdentity();
        if (identity.isSubagent) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Only the swarm Orchestrator or an overseer thread may spawn chats, control swarm lifecycle, or change swarm limits.",
          });
        }
        const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
        const swarmId = yield* resolveTargetSwarmId(input.swarmId);

        switch (input.action) {
          case "spawn_chat": {
            const title = yield* required(input.title, "title");
            const prompt = yield* required(input.prompt, "prompt");
            const spawned = yield* runtime
              .spawnSwarmChat({
                swarmId,
                title,
                prompt,
                ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
                ...(input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
                ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
                ...(input.taskId ? { taskId: input.taskId } : {}),
                ...(input.useWorktree !== undefined ? { useWorktree: input.useWorktree } : {}),
                ...(input.branch ? { branch: input.branch } : {}),
                ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { spawned };
          }
          case "set_heartbeat": {
            const intervalSec = yield* required(input.intervalSec, "intervalSec");
            const swarm = yield* runtime
              .setHeartbeat({ swarmId, intervalSec })
              .pipe(Effect.mapError(mapSwarmError));
            return { swarm };
          }
          case "control": {
            const controlAction = yield* required(input.controlAction, "controlAction");
            const snapshot = yield* runtime
              .control({
                swarmId,
                action: controlAction,
                ...(input.summary !== undefined ? { summary: input.summary } : {}),
                ...(controlAction === "resume" &&
                identity.threadId !== null &&
                identity.label === "Orchestrator"
                  ? { skipSelfWake: true }
                  : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { swarm: snapshot.swarm };
          }
          case "update_limits": {
            const limits = yield* required(input.limits, "limits");
            const snapshot = yield* runtime
              .updateLimits({ swarmId, limits })
              .pipe(Effect.mapError(mapSwarmError));
            return {
              swarm: snapshot.swarm,
              quotas: [...snapshot.quotas],
              compute: snapshot.compute,
            };
          }
          case "update_brief": {
            const brief = yield* required(input.brief, "brief");
            const snapshot = yield* runtime
              .updateBrief({ swarmId, brief })
              .pipe(Effect.mapError(mapSwarmError));
            return { swarm: snapshot.swarm };
          }
          default:
            return yield* invalid(`Unsupported swarm write action: ${input.action}`);
        }
      }),
    ),
  ),

  t3_board: McpToolAccess.either(
    (input) => isBoardRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
        const swarmId = yield* resolveTargetSwarmId(input.swarmId);
        const snapshot = yield* runtime.getSnapshot(swarmId).pipe(Effect.mapError(mapSwarmError));

        const channelTarget = input.channel
          ? snapshot.channels.find(
              (c) =>
                c.id === input.channel ||
                c.name === input.channel!.trim().replace(/^#+/, "").toLowerCase(),
            )
          : undefined;
        const messages = channelTarget
          ? snapshot.messages.filter((m) => m.channelId === channelTarget.id)
          : snapshot.messages;
        const tasks = input.status
          ? snapshot.tasks.filter((t) => t.status === input.status)
          : snapshot.tasks;
        const taskTarget = input.taskId
          ? snapshot.tasks.find(
              (t) => t.id === input.taskId || t.key.toUpperCase() === input.taskId!.toUpperCase(),
            )
          : undefined;
        const comments = taskTarget
          ? snapshot.comments.filter((c) => c.taskId === taskTarget.id)
          : snapshot.comments;

        return {
          channels: [...snapshot.channels],
          messages: [...messages],
          tasks: [...tasks],
          comments: [...comments],
        };
      }),
    ),
    McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const identity = yield* resolveCallerIdentity();
        const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
        const swarmId = yield* resolveTargetSwarmId(input.swarmId);

        switch (input.action) {
          case "create_channel": {
            const name = yield* required(input.name, "name");
            const channel = yield* runtime
              .createChannel({
                swarmId,
                name,
                ...(input.description !== undefined ? { description: input.description } : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { channel };
          }
          case "post": {
            const channelId = yield* required(input.channel, "channel");
            const body = yield* required(input.body, "body");
            const message = yield* runtime
              .postMessage({
                swarmId,
                channelId,
                body,
                ...(input.parentMessageId !== undefined
                  ? { parentMessageId: input.parentMessageId }
                  : {}),
                authorThreadId: identity.threadId,
                authorLabel: identity.label,
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { message };
          }
          case "create_task": {
            const title = yield* required(input.title, "title");
            const task = yield* runtime
              .createTask({
                swarmId,
                title,
                ...(input.description !== undefined ? { description: input.description } : {}),
                ...(input.status !== undefined ? { status: input.status } : {}),
                ...(input.priority !== undefined ? { priority: input.priority } : {}),
                ...(input.labels !== undefined ? { labels: input.labels } : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { task };
          }
          case "update_task": {
            const taskId = yield* required(input.taskId, "taskId");
            const task = yield* runtime
              .updateTask({
                swarmId,
                taskId,
                actorThreadId: identity.threadId,
                ...(input.title !== undefined ? { title: input.title } : {}),
                ...(input.description !== undefined ? { description: input.description } : {}),
                ...(input.status !== undefined ? { status: input.status } : {}),
                ...(input.priority !== undefined ? { priority: input.priority } : {}),
                ...(input.labels !== undefined ? { labels: input.labels } : {}),
                ...(input.assigneeThreadId !== undefined
                  ? {
                      assigneeThreadId:
                        input.assigneeThreadId === null
                          ? null
                          : ThreadId.make(input.assigneeThreadId),
                    }
                  : {}),
                ...(input.expectedClaimEpoch !== undefined
                  ? { expectedClaimEpoch: input.expectedClaimEpoch }
                  : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { task };
          }
          case "claim_task": {
            const taskId = yield* required(input.taskId, "taskId");
            const threadId = identity.threadId
              ? identity.threadId
              : input.assigneeThreadId
                ? ThreadId.make(input.assigneeThreadId)
                : yield* invalid("`claim_task` requires a calling thread or `assigneeThreadId`.");
            const task = yield* runtime
              .claimTask({
                swarmId,
                taskId,
                threadId,
                ...(input.expectedClaimEpoch !== undefined
                  ? { expectedClaimEpoch: input.expectedClaimEpoch }
                  : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { task };
          }
          case "release_task": {
            const taskId = yield* required(input.taskId, "taskId");
            const threadId = identity.threadId
              ? identity.threadId
              : input.assigneeThreadId
                ? ThreadId.make(input.assigneeThreadId)
                : yield* invalid("`release_task` requires a calling thread or `assigneeThreadId`.");
            const nextStatus =
              input.status === "blocked" || input.status === "open" ? input.status : undefined;
            const task = yield* runtime
              .releaseTask({
                swarmId,
                taskId,
                threadId,
                ...(nextStatus !== undefined ? { nextStatus } : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { task };
          }
          case "comment_task": {
            const taskId = yield* required(input.taskId, "taskId");
            const body = yield* required(input.body, "body");
            const comment = yield* runtime
              .addTaskComment({
                swarmId,
                taskId,
                body,
                authorThreadId: identity.threadId,
                authorLabel: identity.label,
              })
              .pipe(Effect.mapError(mapSwarmError));
            return { comment };
          }
          default:
            return yield* invalid(`Unsupported board write action: ${input.action}`);
        }
      }),
    ),
  ),
});
