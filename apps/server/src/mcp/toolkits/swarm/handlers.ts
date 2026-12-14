import {
  extractSwarmDepthFromTags,
  extractSwarmIdFromTags,
  hasSwarmAdvisorTag,
  hasSwarmCoordinatorTag,
  hasSwarmDashboardTag,
  OrchestratorMcpFailure,
  SWARM_MAX_SPAWN_DEPTH,
  SWARM_ROOT_TAG,
  SwarmId,
  type SwarmRecord,
  SwarmRequestError,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SwarmRuntimeService from "../../../swarm/SwarmRuntimeService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { compactStatus, newestFirst, summarizeCapacity } from "./status.ts";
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

interface VerifiedCallerIdentity {
  readonly threadId: ThreadId | null;
  readonly label: string;
  readonly isSubagent: boolean;
  readonly bound: boolean;
  readonly isAdvisor: boolean;
  readonly isCoordinator: boolean;
  readonly depth: number;
  readonly callerSwarmId: SwarmId | null;
}

const resolveCallerIdentity = Effect.fn("swarmMcp.resolveCallerIdentity")(
  function* (): Effect.fn.Return<
    VerifiedCallerIdentity,
    OrchestratorMcpFailure,
    McpInvocationContext.McpInvocationContext | ThreadManagementService.ThreadManagementService
  > {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (scope.thread !== undefined) {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      // Fail closed if the calling thread cannot be verified so restricted roles never bypass checks.
      const shell = yield* threads.getThreadShell(scope.thread.threadId).pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- Thread lookup details must not reach the calling agent.
            new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Calling thread could not be verified.",
            }),
        ),
      );
      if (shell === null) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Calling thread could not be verified.",
        });
      }
      const isRoot = shell.tags?.includes(SWARM_ROOT_TAG) === true;
      const isAdvisor = hasSwarmAdvisorTag(shell.tags);
      const isCoordinator = !isRoot && !isAdvisor && hasSwarmCoordinatorTag(shell.tags);
      const depth = isRoot ? 0 : extractSwarmDepthFromTags(shell.tags);
      const callerSwarmId = extractSwarmIdFromTags(shell.tags ?? []);
      return {
        threadId: scope.thread.threadId,
        label: isRoot ? "Orchestrator" : isAdvisor ? "Advisor" : shell.title || "Swarm chat",
        isSubagent: scope.thread.subagent === true || scope.thread.swarmRole === "worker",
        bound: !!scope.thread.swarmRole || isAdvisor || hasSwarmDashboardTag(shell.tags),
        isAdvisor,
        isCoordinator,
        depth,
        callerSwarmId,
      };
    }
    return {
      threadId: null,
      label: scope.client?.label || "Overseer",
      isSubagent: false,
      bound: false,
      isAdvisor: false,
      isCoordinator: false,
      depth: 0,
      callerSwarmId: null,
    };
  },
);

const resolveTargetSwarmId = Effect.fn("swarmMcp.resolveTargetSwarmId")(function* (
  explicitSwarmId: string | undefined,
  identity?: VerifiedCallerIdentity,
) {
  const caller = identity ?? (yield* resolveCallerIdentity());
  if (caller.bound) {
    if (caller.callerSwarmId === null) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Restricted swarm role has no bound swarm ID.",
      });
    }
    if (explicitSwarmId !== undefined && explicitSwarmId !== caller.callerSwarmId) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Swarm agents may only access their own swarm.",
      });
    }
    return caller.callerSwarmId;
  }
  if (explicitSwarmId !== undefined) {
    return SwarmId.make(explicitSwarmId);
  }
  if (caller.callerSwarmId !== null) {
    return caller.callerSwarmId;
  }
  if (caller.threadId !== null) {
    const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
    const byRoot = yield* runtime.getSnapshotByRootThread(caller.threadId);
    if (byRoot._tag === "Some") {
      return byRoot.value.swarm.id;
    }
  }
  return yield* invalid(
    "Provide `swarmId`, or invoke from a swarm thread. Use `swarm(action='list')` to inspect active swarms.",
  );
});

const DEFAULT_MAX_SETTLED_CHATS = 10;

function sanitizeSwarmForAgent(swarm: SwarmRecord) {
  const {
    context: _context,
    advisorIntervalSec: _advisorIntervalSec,
    nextAdvisorAt: _nextAdvisorAt,
    ...rest
  } = swarm;
  const providerQuotas = Object.fromEntries(
    Object.entries(rest.limits.providerQuotas).map(([providerId, policy]) => [
      providerId,
      policy.burnTarget
        ? {
            ...policy,
            burnTarget: {
              ...policy.burnTarget,
              accountKey: policy.burnTarget.accountKey !== null ? "expiring-account" : null,
            },
          }
        : policy,
    ]),
  );
  return {
    ...rest,
    limits: { ...rest.limits, providerQuotas },
  };
}

function sanitizeQuotasForAgent(
  quotas: ReadonlyArray<import("@t3tools/contracts").SwarmProviderLiveQuota>,
) {
  return quotas.map((q) => {
    const keyMap = new Map<string, string>();
    const accounts = q.accounts?.map((account, index) => {
      const sanitizedKey = `account-${index + 1}`;
      keyMap.set(account.key, sanitizedKey);
      const { email: _email, ...rest } = account;
      return { ...rest, key: sanitizedKey, label: `Account ${index + 1}` };
    });
    const burnTarget = q.burnTarget
      ? {
          ...q.burnTarget,
          accountKey:
            q.burnTarget.accountKey !== null
              ? (keyMap.get(q.burnTarget.accountKey) ?? "expiring-account")
              : null,
        }
      : undefined;
    return {
      ...q,
      ...(accounts !== undefined ? { accounts } : {}),
      ...(burnTarget !== undefined ? { burnTarget } : {}),
    };
  });
}

export const layer = McpToolAccess.toLayer(SwarmToolkit, {
  t3_swarm: McpToolAccess.either(
    (input) => isSwarmRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const identity = yield* resolveCallerIdentity();
        const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
        if (input.action === "list") {
          if (identity.bound) {
            const boundSwarmId = yield* resolveTargetSwarmId(input.swarmId, identity);
            const snapshot = yield* runtime
              .getSnapshot(boundSwarmId)
              .pipe(Effect.mapError(mapSwarmError));
            return { swarms: [sanitizeSwarmForAgent(snapshot.swarm)] };
          }
          const swarms = yield* runtime.listSwarms({
            includeEnded: input.includeEnded ?? false,
          });
          return { swarms: swarms.map(sanitizeSwarmForAgent) };
        }
        const swarmId = yield* resolveTargetSwarmId(input.swarmId, identity);
        const asOf = DateTime.formatIso(yield* DateTime.now);
        const snapshot = yield* runtime.getCapacity(swarmId).pipe(Effect.mapError(mapSwarmError));
        const summary = summarizeCapacity(snapshot);
        if (!input.full && !input.includeSettledChats) {
          return { asOf, ...compactStatus(snapshot, summary, input.since) };
        }
        const allChats = snapshot.chats;
        const pinned = (chat: (typeof allChats)[number]) =>
          chat.isOrchestrator || chat.role === "coordinator" || summary.active.has(chat.threadId);
        const chats = input.includeSettledChats
          ? allChats
          : [
              ...allChats.filter(pinned),
              ...allChats
                .filter((c) => !pinned(c))
                .sort(newestFirst)
                .slice(0, DEFAULT_MAX_SETTLED_CHATS),
            ];
        const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
        const swarmDefaults = Option.isSome(serverSettingsOpt)
          ? yield* serverSettingsOpt.value.getSettings.pipe(
              Effect.map((s) => s.swarmDefaults),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
        const modelPolicy =
          swarmDefaults !== undefined
            ? {
                buckets: swarmDefaults.modelBuckets.filter(
                  (entry) =>
                    snapshot.swarm.limits.providerQuotas[entry.instanceId]?.enabled === true,
                ),
                note: swarmDefaults.modelPolicyNote,
              }
            : undefined;
        return {
          swarm: sanitizeSwarmForAgent(snapshot.swarm),
          quotas: sanitizeQuotasForAgent(snapshot.quotas),
          compute: snapshot.compute,
          chats,
          totalChatCount: allChats.length,
          ...(modelPolicy !== undefined ? { modelPolicy } : {}),
        };
      }),
    ),
    McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const identity = yield* resolveCallerIdentity();
        const canSubCoordinatorSpawn =
          identity.isSubagent &&
          !identity.bound &&
          identity.isCoordinator &&
          identity.depth < SWARM_MAX_SPAWN_DEPTH &&
          input.action === "spawn_chat" &&
          (input.role ?? "worker") === "worker";
        if (identity.isSubagent && !canSubCoordinatorSpawn) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Only the swarm Orchestrator, an overseer thread, or a bounded coordinator (for worker spawn_chat) may invoke swarm writes.",
          });
        }
        const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
        const swarmId = yield* resolveTargetSwarmId(input.swarmId, identity);

        switch (input.action) {
          case "spawn_chat": {
            const title = yield* required(input.title, "title");
            if (!input.taskId && (!input.prompt || input.prompt.trim().length === 0)) {
              return yield* invalid("This action requires `prompt` when `taskId` is omitted.");
            }
            const spawned = yield* runtime
              .spawnSwarmChat({
                swarmId,
                title,
                ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
                ...(identity.isSubagent
                  ? { role: "worker" as const }
                  : input.role !== undefined
                    ? { role: input.role }
                    : {}),
                callerDepth: identity.depth,
                ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
                ...(input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
                ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
                ...(input.taskId ? { taskId: input.taskId } : {}),
                ...(input.useWorktree !== undefined ? { useWorktree: input.useWorktree } : {}),
                ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
                ...(input.checkoutExisting !== undefined
                  ? { checkoutExisting: input.checkoutExisting }
                  : {}),
                ...(input.branch ? { branch: input.branch } : {}),
                ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
              })
              .pipe(Effect.mapError(mapSwarmError));
            // A failed capacity read must not turn a successful launch into a retry.
            const capacity = yield* runtime.getCapacity(swarmId).pipe(
              Effect.map((snapshot) => summarizeCapacity(snapshot).capacity),
              Effect.option,
            );
            return { spawned, ...(Option.isSome(capacity) ? { capacity: capacity.value } : {}) };
          }
          case "set_heartbeat": {
            const intervalSec = yield* required(input.intervalSec, "intervalSec");
            const swarm = yield* runtime
              .setHeartbeat({ swarmId, intervalSec })
              .pipe(Effect.mapError(mapSwarmError));
            return { swarm: sanitizeSwarmForAgent(swarm) };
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
            return { swarm: sanitizeSwarmForAgent(snapshot.swarm) };
          }
          case "update_limits": {
            const limits = yield* required(input.limits, "limits");
            const providerQuotas = { ...limits.providerQuotas };
            if (Object.values(providerQuotas).some((policy) => policy.burnTarget?.accountKey)) {
              const current = yield* runtime
                .getSnapshot(swarmId)
                .pipe(Effect.mapError(mapSwarmError));
              for (const [id, policy] of Object.entries(providerQuotas)) {
                const target = policy.burnTarget;
                if (!target?.accountKey) continue;
                const saved = current.swarm.limits.providerQuotas[id]?.burnTarget;
                const accounts = current.quotas.find((q) => q.providerInstanceId === id)?.accounts;
                const accountKey =
                  target.accountKey === "expiring-account" && saved?.resetsAt === target.resetsAt
                    ? saved.accountKey
                    : accounts?.find(
                        (a, i) =>
                          target.accountKey === `account-${i + 1}` &&
                          a.weeklyResetsAt === target.resetsAt,
                      )?.key;
                if (!accountKey)
                  return yield* invalid(
                    "Subscription changed. Read swarm status with full=true again.",
                  );
                providerQuotas[id] = { ...policy, burnTarget: { ...target, accountKey } };
              }
            }
            const snapshot = yield* runtime
              .updateLimits({ swarmId, limits: { ...limits, providerQuotas } })
              .pipe(Effect.mapError(mapSwarmError));
            return {
              swarm: sanitizeSwarmForAgent(snapshot.swarm),
              quotas: sanitizeQuotasForAgent(snapshot.quotas),
              compute: snapshot.compute,
            };
          }
          case "update_brief": {
            const brief = yield* required(input.brief, "brief");
            const snapshot = yield* runtime
              .updateBrief({ swarmId, brief })
              .pipe(Effect.mapError(mapSwarmError));
            return { swarm: sanitizeSwarmForAgent(snapshot.swarm) };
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
        const result = yield* runtime
          .readBoard({
            swarmId,
            ...(input.channel !== undefined ? { channel: input.channel } : {}),
            ...(input.parentMessageId !== undefined && input.parentMessageId !== null
              ? { parentMessageId: input.parentMessageId }
              : {}),
            ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.since !== undefined ? { since: input.since } : {}),
            ...(input.includeDescriptions !== undefined
              ? { includeDescriptions: input.includeDescriptions }
              : {}),
            ...(input.full !== undefined ? { full: input.full } : {}),
          })
          .pipe(Effect.mapError(mapSwarmError));

        return {
          ...(result.channels !== undefined ? { channels: [...result.channels] } : {}),
          ...(result.parentMessage !== undefined ? { parentMessage: result.parentMessage } : {}),
          ...(result.messages !== undefined ? { messages: [...result.messages] } : {}),
          ...(result.tasks !== undefined ? { tasks: [...result.tasks] } : {}),
          ...(result.task !== undefined ? { task: result.task } : {}),
          ...(result.comments !== undefined ? { comments: [...result.comments] } : {}),
          ...(result.locks !== undefined ? { locks: [...result.locks] } : {}),
          ...(result.subscriptions !== undefined
            ? { subscriptions: [...result.subscriptions] }
            : {}),
          ...(result.totalTaskCount !== undefined ? { totalTaskCount: result.totalTaskCount } : {}),
          ...(result.hasMore !== undefined ? { hasMore: result.hasMore } : {}),
        };
      }),
    ),
    McpToolAccess.writesWithCapability(
      (input) =>
        Effect.gen(function* () {
          const identity = yield* resolveCallerIdentity();
          const runtime = yield* SwarmRuntimeService.SwarmRuntimeService;
          const swarmId = yield* resolveTargetSwarmId(input.swarmId, identity);
          let resolvedAdvisorChannelId: string | null = null;
          if (identity.isAdvisor) {
            const denyAdvisor = () =>
              new OrchestratorMcpFailure({
                code: "capability_denied",
                message:
                  'The Swarm Advisor is strictly read-only and may only post top-level advisory messages to its own swarm `#advisor` channel via board(action="post", channel="advisor", body="...").',
              });
            if (
              input.action !== "post" ||
              !input.channel ||
              (input.parentMessageId !== undefined && input.parentMessageId !== null)
            ) {
              return yield* denyAdvisor();
            }
            const snapshot = yield* runtime
              .getSnapshot(swarmId)
              .pipe(Effect.mapError(mapSwarmError));
            const advisorChannel = snapshot.channels.find((c) => c.name === "advisor");
            const normalizedChannel = input.channel.trim().replace(/^#/, "").toLowerCase();
            if (
              !advisorChannel ||
              (normalizedChannel !== "advisor" && input.channel.trim() !== advisorChannel.id)
            ) {
              return yield* denyAdvisor();
            }
            resolvedAdvisorChannelId = advisorChannel.id;
          }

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
              const body = yield* required(input.body, "body");
              const channelId =
                resolvedAdvisorChannelId ??
                (input.channel !== undefined
                  ? input.channel
                  : input.parentMessageId
                    ? yield* runtime
                        .resolveMessageChannelId(swarmId, input.parentMessageId)
                        .pipe(Effect.mapError(mapSwarmError))
                    : yield* required(input.channel, "channel"));
              const { message, deliveryNote } = yield* runtime
                .postMessageWithDelivery({
                  swarmId,
                  channelId,
                  ...(resolvedAdvisorChannelId !== null ? { exactChannelId: true } : {}),
                  body,
                  ...(input.parentMessageId !== undefined
                    ? { parentMessageId: input.parentMessageId }
                    : {}),
                  authorThreadId: identity.threadId,
                  authorLabel: identity.label,
                })
                .pipe(Effect.mapError(mapSwarmError));
              return deliveryNote ? { message, deliveryNote } : { message };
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
                  ...(input.blockedBy !== undefined ? { blockedBy: input.blockedBy } : {}),
                  ...(input.softTimeoutMinutes !== undefined
                    ? { softTimeoutMinutes: input.softTimeoutMinutes }
                    : {}),
                })
                .pipe(Effect.mapError(mapSwarmError));
              return { task };
            }
            case "update_task": {
              const taskId = yield* required(input.taskId, "taskId");
              const resolvedAssignee: ThreadId | null | undefined =
                input.assigneeThreadId === undefined
                  ? undefined
                  : input.assigneeThreadId === null
                    ? null
                    : yield* runtime
                        .resolveSwarmChatThreadId(swarmId, input.assigneeThreadId)
                        .pipe(Effect.mapError(mapSwarmError));
              const note = input.note?.trim();
              const task = yield* runtime
                .updateTask({
                  swarmId,
                  taskId,
                  actorThreadId: identity.threadId,
                  comment: note
                    ? { authorThreadId: identity.threadId, authorLabel: identity.label, body: note }
                    : undefined,
                  ...(input.title !== undefined ? { title: input.title } : {}),
                  ...(input.description !== undefined ? { description: input.description } : {}),
                  ...(input.status !== undefined ? { status: input.status } : {}),
                  ...(input.priority !== undefined ? { priority: input.priority } : {}),
                  ...(input.labels !== undefined ? { labels: input.labels } : {}),
                  ...(input.blockedBy !== undefined ? { blockedBy: input.blockedBy } : {}),
                  ...(resolvedAssignee !== undefined ? { assigneeThreadId: resolvedAssignee } : {}),
                  ...(input.softTimeoutMinutes !== undefined
                    ? { softTimeoutMinutes: input.softTimeoutMinutes }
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
              const threadId =
                input.assigneeThreadId && (!identity.isSubagent || !identity.threadId)
                  ? yield* runtime
                      .resolveSwarmChatThreadId(swarmId, input.assigneeThreadId)
                      .pipe(Effect.mapError(mapSwarmError))
                  : identity.threadId
                    ? identity.threadId
                    : yield* invalid(
                        "`claim_task` requires a calling thread or `assigneeThreadId`.",
                      );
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
                  ? yield* runtime
                      .resolveSwarmChatThreadId(swarmId, input.assigneeThreadId)
                      .pipe(Effect.mapError(mapSwarmError))
                  : yield* invalid(
                      "`release_task` requires a calling thread or `assigneeThreadId`.",
                    );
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
            case "assign_task": {
              if (identity.isSubagent && !identity.isCoordinator) {
                return yield* new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message:
                    "Only the swarm Orchestrator, an overseer thread, or a coordinator may assign tasks.",
                });
              }
              const taskId = yield* required(input.taskId, "taskId");
              if (!input.assigneeThreadId) {
                return yield* invalid("This action requires `assigneeThreadId`.");
              }
              const resolvedThreadId = yield* runtime
                .resolveSwarmChatThreadId(swarmId, input.assigneeThreadId)
                .pipe(Effect.mapError(mapSwarmError));
              const note = input.note ?? input.body;
              const task = yield* runtime
                .assignTask({
                  swarmId,
                  taskId,
                  threadId: resolvedThreadId,
                  ...(note !== undefined ? { note } : {}),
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
            case "subscribe": {
              if (!identity.threadId) {
                return yield* invalid("`subscribe` must be invoked from a swarm thread.");
              }
              const kind = yield* required(input.kind, "kind");
              const target = yield* required(input.target, "target");
              const subscription = yield* runtime
                .subscribeBoard({
                  swarmId,
                  threadId: identity.threadId,
                  kind,
                  target,
                  ...(input.mode !== undefined ? { mode: input.mode } : {}),
                  ...(input.oneShot !== undefined ? { oneShot: input.oneShot } : {}),
                })
                .pipe(Effect.mapError(mapSwarmError));
              return { subscription };
            }
            case "unsubscribe": {
              if (!identity.threadId) {
                return yield* invalid("`unsubscribe` must be invoked from a swarm thread.");
              }
              const removedCount = yield* runtime
                .unsubscribeBoard({
                  swarmId,
                  threadId: identity.threadId,
                  ...(input.kind !== undefined ? { kind: input.kind } : {}),
                  ...(input.target !== undefined ? { target: input.target } : {}),
                })
                .pipe(Effect.mapError(mapSwarmError));
              return { removedCount };
            }
            case "acquire_lock": {
              if (!identity.threadId) {
                return yield* invalid("`acquire_lock` must be invoked from a swarm thread.");
              }
              const resource = yield* required(input.resource, "resource");
              const reason = input.reason ?? input.body;
              const result = yield* runtime
                .acquireLock({
                  swarmId,
                  resource,
                  threadId: identity.threadId,
                  label: identity.label,
                  ...(reason !== undefined ? { reason } : {}),
                })
                .pipe(Effect.mapError(mapSwarmError));
              return {
                acquired: result.acquired,
                queued: result.queued,
                lock: result.lock,
              };
            }
            case "release_lock": {
              if (!identity.threadId) {
                return yield* invalid("`release_lock` must be invoked from a swarm thread.");
              }
              const resource = yield* required(input.resource, "resource");
              const result = yield* runtime
                .releaseLock({
                  swarmId,
                  resource,
                  threadId: identity.threadId,
                })
                .pipe(Effect.mapError(mapSwarmError));
              return {
                released: result.released,
                grantedTo: result.grantedTo,
              };
            }
            default:
              return yield* invalid(`Unsupported board write action: ${input.action}`);
          }
        }),
      { allowSwarmAdvisor: true },
    ),
  ),
});
