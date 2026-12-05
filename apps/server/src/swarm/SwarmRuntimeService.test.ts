import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SWARM_DEFAULTS,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  SWARM_COORDINATOR_TAG,
  SWARM_DASHBOARD_TAG,
  SWARM_ROOT_TAG,
  SWARM_RUNNING_TAG,
  type ServerProvider,
  type SwarmDefaults,
  SwarmRequestError,
  ThreadId,
  TurnItemId,
  type VcsStatusRemoteResult,
  defaultSwarmLimitsFromDefaults,
  swarmDepthTag,
  swarmTagForId,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as BoardSqlite from "./BoardSqlite.ts";
import { BoardStore, layer as boardStoreLayer } from "./BoardStore.ts";
import { SWARM_CONCLUDE_GRACE_MS, layer as quotaMonitorLayer } from "./SwarmQuotaMonitor.ts";
import { SwarmRuntimeService, layer as swarmRuntimeLayer } from "./SwarmRuntimeService.ts";

const isSwarmRequestError = Schema.is(SwarmRequestError);

function makeRuntimeHarness(options?: {
  readonly domainEventsQueue?: Queue.Queue<OrchestrationV2DomainEvent>;
  readonly swarmDefaults?: Partial<SwarmDefaults>;
  readonly cpuUtilization?: number;
  readonly weeklyUsedPercent?: number;
  readonly linuxCgroupActive?: boolean;
}) {
  const rootThreadId = ThreadId.make("thread-orchestrator-1");
  const projectId = ProjectId.make("project-swarm-1");
  const childThreadId = ThreadId.make("thread-child-1");
  const sendsRef = Ref.makeUnsafe<
    Array<{
      readonly threadId: ThreadId;
      readonly mode: string;
      readonly text: string;
      readonly commandId?: string | undefined;
      readonly messageId?: string | undefined;
      readonly freshContext?: boolean | undefined;
    }>
  >([]);
  const sendWaitersRef = Ref.makeUnsafe<
    Array<{ readonly targetCount: number; readonly ready: Deferred.Deferred<void> }>
  >([]);
  const dispatchedCommandsRef = Ref.makeUnsafe<Array<Record<string, unknown>>>([]);
  const dispatchWaitersRef = Ref.makeUnsafe<
    Array<{
      readonly predicate: (commands: ReadonlyArray<Record<string, unknown>>) => boolean;
      readonly ready: Deferred.Deferred<void>;
    }>
  >([]);
  const tagsDispatchedRef = Ref.makeUnsafe<Array<string>>([]);
  const tagEventsRef = Ref.makeUnsafe<
    Array<{ readonly threadId: ThreadId; readonly tag: string; readonly tagged: boolean }>
  >([]);
  const tagWaitersRef = Ref.makeUnsafe<
    Array<{ readonly targetCount: number; readonly ready: Deferred.Deferred<void> }>
  >([]);
  const registeredSwarmThreadsRef = Ref.makeUnsafe<Array<string>>([]);
  const removedWorktreesRef = Ref.makeUnsafe<Array<string>>([]);
  const remoteStatusByPathRef = Ref.makeUnsafe<Record<string, VcsStatusRemoteResult | null>>({});
  const launchedInitialMessagesRef = Ref.makeUnsafe<Array<string>>([]);
  const launchedInputsRef = Ref.makeUnsafe<
    Array<{
      readonly threadId: ThreadId;
      readonly title: string;
      readonly modelSelection: ModelSelection;
      readonly tags: ReadonlyArray<string>;
      readonly initialMessageText: string;
    }>
  >([]);
  const interruptedThreadIdsRef = Ref.makeUnsafe<Array<ThreadId>>([]);
  const threadMessagesByThreadRef = Ref.makeUnsafe<
    Map<
      string,
      ReadonlyArray<{
        readonly id?: string | undefined;
        readonly runId?: string | null | undefined;
        readonly role: string;
        readonly text: string;
      }>
    >
  >(new Map());
  const threadTurnItemsByThreadRef = Ref.makeUnsafe<Map<string, ReadonlyArray<unknown>>>(new Map());
  const threadRunsByThreadRef = Ref.makeUnsafe<Map<string, ReadonlyArray<unknown>>>(new Map());
  const threadRuntimeRequestsByThreadRef = Ref.makeUnsafe<Map<string, ReadonlyArray<unknown>>>(
    new Map(),
  );
  const failThreadRecordReadsRef = Ref.makeUnsafe<Set<string>>(new Set());
  const failNextSendCountRef = Ref.makeUnsafe(0);
  const attemptedSendCommandIdsRef = Ref.makeUnsafe<Array<string>>([]);
  const shellsRef = Ref.makeUnsafe<Array<OrchestrationV2ThreadShell>>([]);
  const spawnCountRef = Ref.makeUnsafe(0);
  const domainEventsQueue = options?.domainEventsQueue;

  const baseModelSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5",
  };

  const rootProvider: ServerProvider = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    status: "ready",
    enabled: true,
    installed: true,
    availability: "available",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-03T12:00:00.000Z",
    version: "1.0.0",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-01-03T12:00:00.000Z",
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: options?.weeklyUsedPercent ?? 15,
          resetsAt: "2026-01-10T00:00:00.000Z",
        },
      ],
    },
  };

  const layer = swarmRuntimeLayer.pipe(
    Layer.provideMerge(quotaMonitorLayer),
    Layer.provideMerge(boardStoreLayer),
    Layer.provideMerge(BoardSqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([rootProvider]),
        refresh: () => Effect.succeed([rootProvider]),
        refreshInstance: () => Effect.succeed([rootProvider]),
        streamChanges: Stream.empty,
      }),
    ),
    Layer.provide(
      Layer.mock(UsageLimitSources.UsageLimitSources)({
        current: Effect.succeed([]),
        streamChanges: Stream.empty,
        refresh: Effect.void,
      }),
    ),
    Layer.provide(
      Layer.mock(HostResources.HostResources)({
        read: Effect.succeed({
          sampledAt: Date.parse("2026-01-03T12:00:00.000Z"),
          cpuUtilization: options?.cpuUtilization ?? 0.2,
          cpuCount: 8,
          totalMemoryBytes: 16_000_000_000,
          availableMemoryBytes: 12_000_000_000,
        }),
      }),
    ),
    Layer.provide(
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          ...(options?.swarmDefaults
            ? {
                swarmDefaults: {
                  ...DEFAULT_SWARM_DEFAULTS,
                  ...options.swarmDefaults,
                },
              }
            : {}),
        }),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: () =>
          Effect.succeedSome({
            id: projectId,
            title: "example-app",
            workspaceRoot: "/repos/example-app",
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(GitManager.GitManager)({
        localStatus: ({ cwd }) =>
          Effect.succeed({
            isRepo: true,
            hasPrimaryRemote: false,
            isDefaultRef: false,
            refName: "swarm/task-1",
            hasWorkingTreeChanges: cwd === "/repos/.worktrees/dirty-1",
            workingTree: {
              rootPath: cwd,
              files:
                cwd === "/repos/.worktrees/dirty-1"
                  ? [{ path: "src/index.ts", insertions: 2, deletions: 0 }]
                  : [],
              insertions: 2,
              deletions: 0,
            },
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(GitWorkflowService.GitWorkflowService)({
        remoteStatus: ({ cwd }) =>
          Ref.get(remoteStatusByPathRef).pipe(Effect.map((map) => map[cwd] ?? null)),
        removeWorktree: (input) => Ref.update(removedWorktreesRef, (arr) => [...arr, input.path]),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) =>
          Effect.gen(function* () {
            yield* Ref.update(launchedInitialMessagesRef, (arr) => [
              ...arr,
              input.initialMessage?.text ?? "",
            ]);
            const idx = yield* Ref.updateAndGet(spawnCountRef, (n) => n + 1);
            const spawnedId = idx === 1 ? childThreadId : ThreadId.make(`thread-child-${idx}`);
            const worktreePath =
              input.workspaceStrategy.type === "worktree"
                ? idx === 1
                  ? "/repos/.worktrees/dirty-1"
                  : `/repos/.worktrees/wt-${idx}`
                : "/repos/example-app";
            const shell = {
              id: spawnedId,
              projectId: input.projectId,
              title: input.title,
              providerInstanceId: input.modelSelection.instanceId,
              modelSelection: input.modelSelection,
              runtimeMode: input.runtimeMode,
              interactionMode: input.interactionMode,
              branch:
                input.workspaceStrategy.type === "worktree"
                  ? (input.workspaceStrategy.branch ?? `swarm/task-${idx}`)
                  : "main",
              worktreePath,
              status: "running",
              activeRunId: null,
              deletedAt: null,
              lineage: {
                parentThreadId: input.swarmParentThreadId ?? null,
                relationshipToParent: input.swarmParentThreadId ? "subagent" : null,
                rootThreadId: input.swarmParentThreadId ?? spawnedId,
              },
              forkedFrom: null,
              tags: input.tags ?? [],
              updatedAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
            } as unknown as OrchestrationV2ThreadShell;
            yield* Ref.update(shellsRef, (list) => [...list, shell]);
            yield* Ref.update(launchedInputsRef, (arr) => [
              ...arr,
              {
                threadId: spawnedId,
                title: input.title,
                modelSelection: input.modelSelection,
                tags: input.tags ?? [],
                initialMessageText: input.initialMessage?.text ?? "",
              },
            ]);
            return {
              threadId: spawnedId,
              resumed: false,
              projection: {
                thread: shell as unknown as OrchestrationV2ThreadProjection["thread"],
              } as OrchestrationV2ThreadProjection,
            };
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: (id) =>
          Ref.get(shellsRef).pipe(
            Effect.map(
              (list) =>
                list.find((t) => t.id === id) ??
                ({
                  id: rootThreadId,
                  projectId,
                  title: "Orchestrator root",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  modelSelection: baseModelSelection,
                  runtimeMode: "auto",
                  interactionMode: "default",
                  branch: "main",
                  worktreePath: "/repos/example-app",
                  status: "idle",
                  activeRunId: null,
                  tags: [SWARM_ROOT_TAG],
                  updatedAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
                } as unknown as OrchestrationV2ThreadShell),
            ),
          ),
        readShellSnapshot: () =>
          Effect.succeed(
            Ref.get(shellsRef).pipe(
              Effect.map((list) => ({
                schemaVersion: 1,
                snapshotSequence: 1,
                threads: list,
                archivedThreads: [],
              })),
            ),
          ),
        getProjectThreadRecords: () => Effect.succeed({ runs: [] } as never),
        getThreadRecords: (threadId) =>
          Ref.get(failThreadRecordReadsRef).pipe(
            Effect.flatMap((failing) =>
              failing.has(threadId)
                ? Effect.fail(new Error("transient projection read failure") as never)
                : Effect.all([
                    Ref.get(threadMessagesByThreadRef),
                    Ref.get(threadTurnItemsByThreadRef),
                    Ref.get(threadRunsByThreadRef),
                    Ref.get(threadRuntimeRequestsByThreadRef),
                  ]).pipe(
                    Effect.map(
                      ([messagesMap, turnItemsMap, runsMap, runtimeRequestsMap]) =>
                        ({
                          messages: messagesMap.get(threadId) ?? [],
                          turnItems: turnItemsMap.get(threadId) ?? [],
                          runs: runsMap.get(threadId) ?? [],
                          runtimeRequests: runtimeRequestsMap.get(threadId) ?? [],
                        }) as never,
                    ),
                  ),
            ),
          ),
        dispatch: (cmd) =>
          Effect.gen(function* () {
            const nextCommands = yield* Ref.updateAndGet(dispatchedCommandsRef, (arr) => [
              ...arr,
              cmd as unknown as Record<string, unknown>,
            ]);
            const dispatchWaiters = yield* Ref.get(dispatchWaitersRef);
            for (const waiter of dispatchWaiters) {
              if (waiter.predicate(nextCommands)) {
                yield* Deferred.succeed(waiter.ready, undefined);
              }
            }
            if (cmd.type === "thread.tag.set") {
              yield* Ref.update(tagsDispatchedRef, (arr) => [...arr, cmd.tag]);
              yield* Ref.update(tagEventsRef, (arr) => [
                ...arr,
                { threadId: cmd.threadId, tag: cmd.tag, tagged: cmd.tagged },
              ]);
              yield* Ref.update(shellsRef, (list) => {
                const applyTag = (existing: ReadonlyArray<string> | undefined) => {
                  const base = (existing ?? []).filter((t) => t !== cmd.tag);
                  return cmd.tagged ? [...base, cmd.tag] : base;
                };
                if (list.some((t) => t.id === cmd.threadId)) {
                  return list.map((t) =>
                    t.id === cmd.threadId
                      ? ({ ...t, tags: applyTag(t.tags) } as OrchestrationV2ThreadShell)
                      : t,
                  );
                }
                return [
                  {
                    id: cmd.threadId,
                    projectId,
                    title: "Orchestrator root",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    modelSelection: baseModelSelection,
                    runtimeMode: "auto",
                    interactionMode: "default",
                    branch: "main",
                    worktreePath: "/repos/example-app",
                    status: "idle",
                    activeRunId: null,
                    tags: applyTag([]),
                    updatedAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
                  } as unknown as OrchestrationV2ThreadShell,
                ];
              });
              const events = yield* Ref.get(tagEventsRef);
              const waiters = yield* Ref.get(tagWaitersRef);
              for (const waiter of waiters) {
                if (events.length >= waiter.targetCount) {
                  yield* Deferred.succeed(waiter.ready, undefined);
                }
              }
            }
            return { sequence: 1 } as never;
          }),
        interruptThread: (input) =>
          Ref.update(interruptedThreadIdsRef, (arr) => [...arr, input.threadId]).pipe(
            Effect.as({ type: "no_active_run" } as const),
          ),
        sendToThread: (input) =>
          Effect.gen(function* () {
            yield* Ref.update(attemptedSendCommandIdsRef, (arr) => [...arr, input.commandId]);
            const shouldFail = yield* Ref.modify(failNextSendCountRef, (n) =>
              n > 0 ? [true, n - 1] : [false, 0],
            );
            if (shouldFail) {
              return yield* Effect.fail(new Error("transient send failure") as never);
            }
            const next = yield* Ref.updateAndGet(sendsRef, (arr) => [
              ...arr,
              {
                threadId: input.threadId,
                mode: input.mode,
                text: input.text,
                commandId: input.commandId,
                messageId: input.messageId,
                ...(input.freshContext ? { freshContext: input.freshContext } : {}),
              },
            ]);
            const waiters = yield* Ref.get(sendWaitersRef);
            for (const waiter of waiters) {
              if (next.length >= waiter.targetCount) {
                yield* Deferred.succeed(waiter.ready, undefined);
              }
            }
            return {} as never;
          }),
        streamDomainEvents: domainEventsQueue ? Stream.fromQueue(domainEventsQueue) : Stream.empty,
      }),
    ),
    Layer.provide(
      Layer.succeed(AgentScope, {
        controlGroups: Effect.undefined,
        wrap: ({ command, args }) => Effect.succeed({ command, args }),
        oomKilled: () => Effect.succeed(false),
        stop: () => Effect.void,
        kill: () => Effect.succeed(false),
        clear: () => Effect.void,
        registerSwarmThread: (threadId) =>
          Ref.update(registeredSwarmThreadsRef, (arr) => [...arr, threadId]),
        unregisterSwarmThread: () => Effect.void,
        updateSwarmLimits: () => Effect.void,
        swarmSliceStatus: () =>
          Effect.succeed({
            sliceName: options?.linuxCgroupActive ? "blackbird-swarm.slice" : null,
            linuxCgroupActive: options?.linuxCgroupActive === true,
          }),
      }),
    ),
  );

  const waitForTagEvents = (targetCount: number) =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      yield* Ref.update(tagWaitersRef, (arr) => [...arr, { targetCount, ready }]);
      const current = yield* Ref.get(tagEventsRef);
      if (current.length >= targetCount) {
        yield* Deferred.succeed(ready, undefined);
      }
      yield* Deferred.await(ready);
    });

  const waitForSends = (targetCount: number) =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      yield* Ref.update(sendWaitersRef, (arr) => [...arr, { targetCount, ready }]);
      const current = yield* Ref.get(sendsRef);
      if (current.length >= targetCount) {
        yield* Deferred.succeed(ready, undefined);
      }
      yield* Deferred.await(ready);
    });

  const waitForDispatch = (
    predicate: (commands: ReadonlyArray<Record<string, unknown>>) => boolean,
  ) =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      yield* Ref.update(dispatchWaitersRef, (arr) => [...arr, { predicate, ready }]);
      const current = yield* Ref.get(dispatchedCommandsRef);
      if (predicate(current)) {
        yield* Deferred.succeed(ready, undefined);
      }
      yield* Deferred.await(ready);
    });

  return {
    layer,
    rootThreadId,
    projectId,
    childThreadId,
    sendsRef,
    waitForSends,
    dispatchedCommandsRef,
    waitForDispatch,
    tagsDispatchedRef,
    tagEventsRef,
    waitForTagEvents,
    shellsRef,
    registeredSwarmThreadsRef,
    removedWorktreesRef,
    remoteStatusByPathRef,
    launchedInitialMessagesRef,
    launchedInputsRef,
    interruptedThreadIdsRef,
    threadMessagesByThreadRef,
    threadTurnItemsByThreadRef,
    threadRunsByThreadRef,
    threadRuntimeRequestsByThreadRef,
    failThreadRecordReadsRef,
    failNextSendCountRef,
    attemptedSendCommandIdsRef,
  };
}

it.effect(
  "creates swarms, spawns subagent chats, skips quiet heartbeats, and wakes reactively with mode=auto",
  () => {
    const h = makeRuntimeHarness();
    return Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const limits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);

      const snapshot = yield* runtime.createSwarm({
        rootThreadId: h.rootThreadId,
        projectId: h.projectId,
        title: "Runtime test swarm",
        limits,
      });
      const swarmId = snapshot.swarm.id;
      assert.deepEqual(Object.keys(snapshot.swarm.limits.providerQuotas), ["codex"]);
      assert.equal(snapshot.swarm.limits.providerQuotas["codex"]?.enabled, true);

      const tags = yield* Ref.get(h.tagsDispatchedRef);
      assert.deepEqual(tags, [SWARM_ROOT_TAG, SWARM_RUNNING_TAG, swarmTagForId(swarmId)]);

      // Advance past 180s heartbeat interval with zero open tasks and zero messages -> smart no-op skip!
      yield* TestClock.adjust(Duration.seconds(185));
      yield* runtime.heartbeatTickNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

      // Manual check_now forces an immediate check even when board is quiet and resets nextHeartbeatAt.
      const beforeCheckNow = (yield* runtime.getSnapshot(swarmId)).swarm.nextHeartbeatAt;
      yield* TestClock.adjust(Duration.seconds(5));
      const afterCheckNow = yield* runtime.control({ swarmId, action: "check_now" });
      assert.notEqual(afterCheckNow.swarm.nextHeartbeatAt, beforeCheckNow);
      const checkNowSends = yield* Ref.get(h.sendsRef);
      assert.equal(checkNowSends.length, 1);
      assert.include(checkNowSends[0]?.text ?? "", "[Swarm Check Requested]");

      // Add a task, then advance past next 180s heartbeat -> wakes Orchestrator once with mode: "auto"!
      const task = yield* runtime.createTask({
        swarmId,
        title: "Investigate test failure",
        priority: "high",
      });
      yield* TestClock.adjust(Duration.seconds(185));
      yield* runtime.heartbeatTickNow();
      const afterHeartbeatSends = yield* Ref.get(h.sendsRef);
      assert.equal(afterHeartbeatSends.length, 2);
      assert.equal(afterHeartbeatSends[1]?.threadId, h.rootThreadId);
      assert.equal(afterHeartbeatSends[1]?.mode, "auto");

      // Human message in #general immediately wakes Orchestrator!
      const generalId = snapshot.channels.find((c) => c.name === "general")!.id;
      yield* runtime.postMessage({
        swarmId,
        channelId: generalId,
        body: "Please prioritize backend routes first.",
      });
      const afterGeneralPost = yield* Ref.get(h.sendsRef);
      assert.equal(afterGeneralPost.length, 3);

      // Spawn a swarm chat assigned to SWM-1 with a worktree.
      const spawned = yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Backend fixer",
        prompt: "Fix backend routes",
        taskId: task.key,
        useWorktree: true,
      });
      assert.equal(spawned.threadId, h.childThreadId);
      assert.equal(spawned.taskKey, "SWM-1");
      assert.include(yield* Ref.get(h.registeredSwarmThreadsRef), h.childThreadId);

      // Human comment on claimed task wakes the assigned child chat!
      yield* runtime.addTaskComment({
        swarmId,
        taskId: task.key,
        body: "Remember to add unit tests.",
      });
      const afterComment = yield* Ref.get(h.sendsRef);
      assert.equal(afterComment.at(-1)?.threadId, h.childThreadId);
      assert.equal(afterComment.at(-1)?.mode, "auto");

      // Dirty worktree listing and security check on removal.
      const dirty = yield* runtime.listDirtyWorktrees(h.rootThreadId);
      assert.equal(dirty.dirtyWorktrees.length, 1);
      assert.equal(dirty.dirtyWorktrees[0]?.worktreePath, "/repos/.worktrees/dirty-1");

      const rogueExit = yield* Effect.exit(
        runtime.removeWorktrees({
          rootThreadId: h.rootThreadId,
          worktreePaths: ["/etc/not-owned"],
        }),
      );
      assert.isTrue(Exit.isFailure(rogueExit));
      if (Exit.isFailure(rogueExit)) {
        const err = rogueExit.cause.reasons
          .map((r) => (r._tag === "Fail" ? r.error : null))
          .find((e): e is SwarmRequestError => isSwarmRequestError(e));
        assert.equal(err?.code, "invalid_input");
      }

      const removed = yield* runtime.removeWorktrees({
        rootThreadId: h.rootThreadId,
        worktreePaths: ["/repos/.worktrees/dirty-1"],
      });
      assert.equal(removed.removedCount, 1);
      assert.deepEqual(yield* Ref.get(h.removedWorktreesRef), ["/repos/.worktrees/dirty-1"]);

      // Pause -> Resume -> Finish transitions cleanly.
      const paused = yield* runtime.control({ swarmId, action: "pause" });
      assert.equal(paused.swarm.status, "paused_user");

      const resumed = yield* runtime.control({ swarmId, action: "resume" });
      assert.equal(resumed.swarm.status, "running");

      const finished = yield* runtime.control({
        swarmId,
        action: "finish",
        summary: "All backend routes fixed and verified.",
      });
      assert.equal(finished.swarm.status, "completed");
      assert.equal(finished.swarm.completionSummary, "All backend routes fixed and verified.");

      // Posting in #general as user while completed wakes the Orchestrator to decide whether to reopen.
      const beforeCompletedWakeCount = (yield* Ref.get(h.sendsRef)).length;
      yield* runtime.postMessage({
        swarmId,
        channelId: generalId,
        body: "One more edge case: please also check cookie flags.",
      });
      const afterCompletedWake = yield* Ref.get(h.sendsRef);
      assert.equal(afterCompletedWake.length, beforeCompletedWakeCount + 1);
      assert.equal(afterCompletedWake.at(-1)?.threadId, h.rootThreadId);
      assert.equal(afterCompletedWake.at(-1)?.mode, "auto");
      assert.include(afterCompletedWake.at(-1)?.text ?? "", 'controlAction="resume"');

      // Status stays "completed" until orchestrator explicitly resumes.
      assert.equal((yield* runtime.getSnapshot(swarmId)).swarm.status, "completed");

      const reopened = yield* runtime.control({
        swarmId,
        action: "resume",
        skipSelfWake: true,
      });
      assert.equal(reopened.swarm.status, "running");
      assert.equal(reopened.swarm.completionSummary, null);
      assert.equal((yield* Ref.get(h.sendsRef)).length, beforeCompletedWakeCount + 1);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "manages brief updates, quiet channel system notices, wake rules, blocked task wakes, and task handoffs",
  () => {
    const h = makeRuntimeHarness();
    return Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const limits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);

      const initial = yield* runtime.createSwarm({
        rootThreadId: h.rootThreadId,
        projectId: h.projectId,
        title: "Brief & wake rules swarm",
        brief: "Initial high-level goal",
        limits,
      });
      const swarmId = initial.swarm.id;
      assert.equal(initial.swarm.brief, "Initial high-level goal");

      const afterBriefUpdate = yield* runtime.updateBrief({
        swarmId,
        brief: "Updated architectural goal",
      });
      assert.equal(afterBriefUpdate.swarm.brief, "Updated architectural goal");

      // Creating a domain channel posts a quiet System notice to #general without triggering heartbeats.
      const backendChannel = yield* runtime.createChannel({
        swarmId,
        name: "backend",
        description: "Backend API routes",
      });
      const snapAfterChannel = yield* runtime.getSnapshot(swarmId);
      const generalChannel = snapAfterChannel.channels.find((c) => c.name === "general")!;
      const systemMessages = snapAfterChannel.messages.filter(
        (m) => m.channelId === generalChannel.id && m.authorLabel === "System",
      );
      assert.equal(systemMessages.length, 1);
      assert.equal(systemMessages[0]?.notify, false);
      assert.include(
        systemMessages[0]?.body ?? "",
        "Channel #backend was created: Backend API routes",
      );

      yield* TestClock.adjust(Duration.seconds(185));
      yield* runtime.heartbeatTickNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

      // Human post in domain channel wakes orchestrator; non-root agent post in domain channel stays quiet.
      yield* runtime.postMessage({
        swarmId,
        channelId: backendChannel.id,
        body: "Human note in #backend",
      });
      const afterHumanDomainPost = yield* Ref.get(h.sendsRef);
      assert.equal(afterHumanDomainPost.length, 1);
      assert.include(afterHumanDomainPost[0]?.text ?? "", "New message in #backend");

      yield* runtime.postMessage({
        swarmId,
        channelId: backendChannel.id,
        authorThreadId: h.childThreadId,
        authorLabel: "Worker",
        body: "Quiet domain note",
      });
      assert.equal((yield* Ref.get(h.sendsRef)).length, 1);

      // Non-root agent post in #general wakes the orchestrator immediately.
      yield* runtime.postMessage({
        swarmId,
        channelId: generalChannel.id,
        authorThreadId: h.childThreadId,
        authorLabel: "Worker",
        body: "Need a quick decision in general",
      });
      const afterAgentGeneralPost = yield* Ref.get(h.sendsRef);
      assert.equal(afterAgentGeneralPost.length, 2);
      assert.include(afterAgentGeneralPost[1]?.text ?? "", 'from agent "Worker" in #general');

      // spawnSwarmChat includes task description + claimed hint when assigned, and omits channel fallback when unassigned.
      const assignedTask = yield* runtime.createTask({
        swarmId,
        title: "Patch auth middleware",
        description: "Validate token audience and expiry.",
      });
      yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Auth worker",
        prompt: "Fix token validation",
        taskId: assignedTask.key,
      });
      yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Open worker",
        prompt: "Explore test coverage gaps",
      });
      const launchedTexts = yield* Ref.get(h.launchedInitialMessagesRef);
      assert.include(launchedTexts[0] ?? "", "Assigned board task (already claimed for you):");
      assert.include(launchedTexts[0] ?? "", "Validate token audience and expiry.");
      assert.equal(launchedTexts[1], "Explore test coverage gaps");

      // Worker marking a task blocked wakes orchestrator once; releasing already-blocked task does not double-wake.
      const beforeBlockedCount = (yield* Ref.get(h.sendsRef)).length;
      yield* runtime.updateTask({
        swarmId,
        taskId: assignedTask.key,
        status: "blocked",
        actorThreadId: h.childThreadId,
      });
      const afterBlockedUpdate = yield* Ref.get(h.sendsRef);
      assert.equal(afterBlockedUpdate.length, beforeBlockedCount + 1);
      assert.include(afterBlockedUpdate.at(-1)?.text ?? "", `${assignedTask.key}`);
      assert.include(afterBlockedUpdate.at(-1)?.text ?? "", "was marked blocked");

      yield* runtime.releaseTask({
        swarmId,
        taskId: assignedTask.key,
        threadId: h.childThreadId,
        nextStatus: "blocked",
      });
      assert.equal((yield* Ref.get(h.sendsRef)).length, beforeBlockedCount + 1);

      // Direct transition to blocked via releaseTask from an open/in_progress task also wakes orchestrator.
      const secondTask = yield* runtime.createTask({
        swarmId,
        title: "Check rate limiter",
      });
      yield* runtime.claimTask({
        swarmId,
        taskId: secondTask.key,
        threadId: h.childThreadId,
      });
      yield* runtime.releaseTask({
        swarmId,
        taskId: secondTask.key,
        threadId: h.childThreadId,
        nextStatus: "blocked",
      });
      const afterReleaseBlocked = yield* Ref.get(h.sendsRef);
      assert.equal(afterReleaseBlocked.length, beforeBlockedCount + 2);
      assert.include(afterReleaseBlocked.at(-1)?.text ?? "", `${secondTask.key}`);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("syncs SWARM_RUNNING_TAG across control transitions and startup rehydration", () => {
  const h = makeRuntimeHarness();
  return Effect.gen(function* () {
    const runtime = yield* SwarmRuntimeService;
    const store = yield* BoardStore;
    const limits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);

    const created = yield* runtime.createSwarm({
      rootThreadId: h.rootThreadId,
      projectId: h.projectId,
      title: "Tag sync swarm",
      limits,
    });
    const swarmId = created.swarm.id;

    const hasRunningOnRoot = Effect.map(Ref.get(h.shellsRef), (list) =>
      (list.find((t) => t.id === h.rootThreadId)?.tags ?? []).includes(SWARM_RUNNING_TAG),
    );
    assert.isTrue(yield* hasRunningOnRoot);

    for (const action of ["pause", "drain", "stop", "finish"] as const) {
      yield* runtime.control({ swarmId, action });
      assert.isFalse(yield* hasRunningOnRoot, `expected running tag cleared on ${action}`);

      yield* runtime.control({ swarmId, action: "resume", skipSelfWake: true });
      assert.isTrue(yield* hasRunningOnRoot, `expected running tag restored after ${action}`);
    }

    // Seed a stale SWARM_RUNNING_TAG on a stopped swarm and remove it from the running swarm to test startup reconciliation.
    const stoppedRootId = ThreadId.make("thread-orchestrator-stopped");
    const { swarm: stoppedSwarm } = yield* store.createSwarm({
      rootThreadId: stoppedRootId,
      projectId: h.projectId,
      title: "Ended swarm",
      limits,
      heartbeatIntervalSec: 180,
    });
    yield* store.updateSwarmState({ swarmId: stoppedSwarm.id, status: "stopped" });
    yield* Ref.update(h.shellsRef, (list) => [
      ...list.map((t) =>
        t.id === h.rootThreadId
          ? ({
              ...t,
              tags: (t.tags ?? []).filter((tag) => tag !== SWARM_RUNNING_TAG),
            } as OrchestrationV2ThreadShell)
          : t,
      ),
      {
        id: stoppedRootId,
        projectId: h.projectId,
        title: "Stopped root",
        tags: [SWARM_ROOT_TAG, SWARM_RUNNING_TAG, swarmTagForId(stoppedSwarm.id)],
      } as unknown as OrchestrationV2ThreadShell,
    ]);

    const tagCountBeforeStart = (yield* Ref.get(h.tagEventsRef)).length;
    const activation = yield* Deferred.make<void>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* runtime
          .start()
          .pipe(Effect.provideService(ServerActivation, Deferred.await(activation)));

        // Rehydration stays parked until ServerActivation resolves.
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(h.tagEventsRef)).length, tagCountBeforeStart);
        const shellsWhileParked = yield* Ref.get(h.shellsRef);
        assert.isFalse(
          (shellsWhileParked.find((t) => t.id === h.rootThreadId)?.tags ?? []).includes(
            SWARM_RUNNING_TAG,
          ),
        );
        assert.isTrue(
          (shellsWhileParked.find((t) => t.id === stoppedRootId)?.tags ?? []).includes(
            SWARM_RUNNING_TAG,
          ),
        );

        yield* Deferred.succeed(activation, undefined);
        yield* h.waitForTagEvents(tagCountBeforeStart + 2);
      }),
    );

    const shellsAfterStart = yield* Ref.get(h.shellsRef);
    const activeRootTags = shellsAfterStart.find((t) => t.id === h.rootThreadId)?.tags ?? [];
    const stoppedRootTags = shellsAfterStart.find((t) => t.id === stoppedRootId)?.tags ?? [];
    assert.isTrue(activeRootTags.includes(SWARM_RUNNING_TAG));
    assert.isFalse(stoppedRootTags.includes(SWARM_RUNNING_TAG));

    // Heartbeat ticks self-heal a missing SWARM_RUNNING_TAG even before nextHeartbeatAt is due.
    const sendsBeforeTick = (yield* Ref.get(h.sendsRef)).length;
    yield* Ref.update(h.shellsRef, (list) =>
      list.map((t) =>
        t.id === h.rootThreadId
          ? ({
              ...t,
              tags: (t.tags ?? []).filter((tag) => tag !== SWARM_RUNNING_TAG),
            } as OrchestrationV2ThreadShell)
          : t,
      ),
    );
    assert.isFalse(yield* hasRunningOnRoot);
    yield* runtime.heartbeatTickNow();
    assert.isTrue(yield* hasRunningOnRoot);
    assert.equal((yield* Ref.get(h.sendsRef)).length, sendsBeforeTick);
  }).pipe(Effect.provide(h.layer));
});

it.effect(
  "paginates and truncates readBoard while keeping full task and channel views accessible",
  () => {
    const h = makeRuntimeHarness();
    return Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const snapshot = yield* runtime.createSwarm({
        rootThreadId: h.rootThreadId,
        projectId: h.projectId,
        title: "ReadBoard swarm",
        limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
      });
      const swarmId = snapshot.swarm.id;
      const generalId = snapshot.channels.find((c) => c.name === "general")!.id;

      const t1 = yield* runtime.createTask({
        swarmId,
        title: "Task One",
        description: "B".repeat(500),
      });
      yield* runtime.createTask({
        swarmId,
        title: "Task One-B",
        description: "Another open task",
      });
      const t2 = yield* runtime.createTask({
        swarmId,
        title: "Task Two",
        description: "Second task description",
      });
      yield* runtime.updateTask({ swarmId, taskId: t2.key, status: "done" });

      const m1 = yield* runtime.postMessage({
        swarmId,
        channelId: generalId,
        authorThreadId: h.rootThreadId,
        authorLabel: "Orchestrator",
        body: "First message",
        notify: false,
      });
      yield* TestClock.adjust(Duration.seconds(1));
      yield* runtime.postMessage({
        swarmId,
        channelId: generalId,
        authorThreadId: h.rootThreadId,
        authorLabel: "Orchestrator",
        body: "X".repeat(2500),
        notify: false,
      });

      const filteredOverview = yield* runtime.readBoard({
        swarmId,
        status: "open",
        limit: 1,
      });
      assert.equal(filteredOverview.tasks?.length, 1);
      assert.equal(filteredOverview.tasks?.[0]?.description, "");
      assert.equal(filteredOverview.totalTaskCount, 2);
      assert.equal(filteredOverview.hasMore, true);
      assert.include(filteredOverview.messages?.at(-1)?.body ?? "", "full=true");

      const withDesc = yield* runtime.readBoard({
        swarmId,
        includeDescriptions: true,
        limit: 5,
      });
      assert.equal(withDesc.tasks?.find((t) => t.key === t1.key)?.description.length, 500);

      const channelSince = yield* runtime.readBoard({
        swarmId,
        channel: "general",
        since: m1.createdAt,
        full: true,
      });
      assert.equal(channelSince.messages?.length, 1);
      assert.equal(channelSince.messages?.[0]?.body.length, 2500);

      yield* runtime.addTaskComment({
        swarmId,
        taskId: t1.key,
        authorThreadId: h.childThreadId,
        authorLabel: "Worker",
        body: "Detailed finding on T1",
      });
      const byTask = yield* runtime.readBoard({ swarmId, taskId: t1.key });
      assert.equal(byTask.task?.key, t1.key);
      assert.equal(byTask.comments?.length, 1);
      assert.equal(byTask.comments?.[0]?.body, "Detailed finding on T1");
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "suppresses noisy heartbeats while workers run normally and wakes on settled or stranded tasks",
  () => {
    const h = makeRuntimeHarness();
    return Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const snapshot = yield* runtime.createSwarm({
        rootThreadId: h.rootThreadId,
        projectId: h.projectId,
        title: "Heartbeat signal swarm",
        limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
      });
      const swarmId = snapshot.swarm.id;

      const t1 = yield* runtime.createTask({ swarmId, title: "Active worker task" });
      yield* runtime.setHeartbeat({ swarmId, intervalSec: 60 });
      yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Healthy worker",
        prompt: "Work on task",
        taskId: t1.key,
      });
      yield* Ref.update(h.shellsRef, (list) =>
        list.map((s) =>
          s.id === h.childThreadId
            ? ({ ...s, activeRunId: RunId.make("run-healthy"), status: "running" } as never)
            : s,
        ),
      );
      // Worker is actively running and open task is not yet stale -> heartbeat stays quiet!
      yield* TestClock.adjust(Duration.seconds(65));
      yield* runtime.createTask({ swarmId, title: "Fresh ready task" });
      yield* runtime.heartbeatTickNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

      // Worker settles with error while holding SWM-1 in_progress (before lease expiry) -> heartbeat wakes once!
      yield* Ref.update(h.shellsRef, (list) =>
        list.map((s) =>
          s.id === h.childThreadId ? ({ ...s, activeRunId: null, status: "error" } as never) : s,
        ),
      );
      yield* TestClock.adjust(Duration.seconds(65));
      yield* runtime.heartbeatTickNow();
      const sendsAfterFail = yield* Ref.get(h.sendsRef);
      assert.equal(sendsAfterFail.length, 1);
      assert.include(sendsAfterFail[0]?.text ?? "", "Healthy worker [error]");
      assert.include(
        sendsAfterFail[0]?.text ?? "",
        `Stranded in_progress task(s) (worker settled): ${t1.key}`,
      );
      assert.include(sendsAfterFail[0]?.text ?? "", "Quotas: Codex: ok");
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "auto-unblocks blockedBy downstream tasks on done and coalesces busy channel mention wakes",
  () =>
    Effect.gen(function* () {
      const domainEventsQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const h = makeRuntimeHarness({ domainEventsQueue });
      return yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const store = yield* BoardStore;
        const snapshot = yield* runtime.createSwarm({
          rootThreadId: h.rootThreadId,
          projectId: h.projectId,
          title: "DAG & Mentions swarm",
          limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
        });
        const swarmId = snapshot.swarm.id;

        const t1 = yield* runtime.createTask({ swarmId, title: "Schema" });
        const t2 = yield* runtime.createTask({
          swarmId,
          title: "API",
          blockedBy: [t1.key],
        });
        const w1 = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "Auth Worker",
          prompt: "Build schema",
          taskId: t1.key,
        });
        const w2 = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "UI Worker",
          prompt: "Prepare UI workspace",
        });
        yield* Ref.update(h.shellsRef, (list) =>
          list.map((s) => ({ ...s, activeRunId: null, status: "idle" }) as never),
        );

        // Completing SWM-1 unblocks open SWM-2 and wakes orchestrator.
        yield* runtime.updateTask({
          swarmId,
          taskId: t1.key,
          status: "done",
          actorThreadId: w1.threadId,
        });
        const afterUnblock = yield* Ref.get(h.sendsRef);
        assert.equal(afterUnblock.length, 1);
        assert.equal(afterUnblock[0]?.threadId, h.rootThreadId);
        assert.include(afterUnblock[0]?.text ?? "", `completed and unblocked: ${t2.key}`);

        yield* runtime.claimTask({
          swarmId,
          taskId: t2.key,
          threadId: w2.threadId,
        });

        // Mentions subscription only wakes matching handle/task key.
        const arch = yield* runtime.createChannel({ swarmId, name: "arch" });
        yield* runtime.subscribeBoard({
          swarmId,
          threadId: w1.threadId,
          kind: "channel",
          target: "arch",
          mode: "mentions",
        });
        yield* runtime.subscribeBoard({
          swarmId,
          threadId: w2.threadId,
          kind: "channel",
          target: "arch",
          mode: "mentions",
        });

        yield* runtime.postMessage({
          swarmId,
          channelId: arch.id,
          authorThreadId: h.rootThreadId,
          authorLabel: "Orchestrator",
          body: `Hey @${t2.key} please check API types.`,
        });
        const afterMentionW2 = yield* Ref.get(h.sendsRef);
        assert.equal(afterMentionW2.length, 2);
        assert.equal(afterMentionW2[1]?.threadId, w2.threadId);
        assert.include(afterMentionW2[1]?.text ?? "", "check API types");
        yield* TestClock.adjust(Duration.seconds(1));

        // Busy worker accumulates queued channel wakes and receives one coalesced wake on run terminal.
        yield* Ref.update(h.shellsRef, (list) =>
          list.map((s) =>
            s.id === w1.threadId
              ? ({ ...s, activeRunId: RunId.make("run-w1"), status: "running" } as never)
              : s,
          ),
        );
        yield* runtime.postMessage({
          swarmId,
          channelId: arch.id,
          authorThreadId: w2.threadId,
          authorLabel: "UI Worker",
          body: "@auth-worker first question",
        });
        yield* TestClock.adjust(Duration.seconds(1));
        yield* runtime.postMessage({
          swarmId,
          channelId: arch.id,
          authorThreadId: w2.threadId,
          authorLabel: "UI Worker",
          body: "@auth-worker second question",
        });
        assert.equal((yield* Ref.get(h.sendsRef)).length, 2);

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-run-w1" as never,
              threadId: w1.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:01:00.000Z"),
              type: "run.updated",
              payload: {
                id: RunId.make("run-w1"),
                threadId: w1.threadId,
                status: "completed",
              } as never,
            });
            yield* h.waitForSends(3);
          }),
        );

        const afterCoalesced = yield* Ref.get(h.sendsRef);
        assert.equal(afterCoalesced[2]?.threadId, w1.threadId);
        assert.include(afterCoalesced[2]?.text ?? "", "2 new message(s) while busy");
        const sinceMatch = afterCoalesced[2]?.text.match(/since="([^"]+)"/);
        assert.isDefined(sinceMatch?.[1]);
        const readMissed = yield* store.listMessagesPage({
          swarmId,
          channelId: arch.id,
          afterIso: sinceMatch![1]!,
        });
        assert.equal(readMissed.messages.length, 2);
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect(
  "manages FIFO resource locks with waiter wakeup and automatic release on run terminal",
  () =>
    Effect.gen(function* () {
      const domainEventsQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const h = makeRuntimeHarness({ domainEventsQueue });
      return yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const snapshot = yield* runtime.createSwarm({
          rootThreadId: h.rootThreadId,
          projectId: h.projectId,
          title: "Lock queue swarm",
          limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
        });
        const swarmId = snapshot.swarm.id;

        const w1 = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "DB Worker 1",
          prompt: "Migrate",
        });
        const w2 = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "DB Worker 2",
          prompt: "Test",
        });

        const acq1 = yield* runtime.acquireLock({
          swarmId,
          resource: "docker-db",
          threadId: w1.threadId,
          label: "DB Worker 1",
          reason: "Migration",
        });
        assert.isTrue(acq1.acquired);
        assert.isFalse(acq1.queued);

        const acq2 = yield* runtime.acquireLock({
          swarmId,
          resource: "docker-db",
          threadId: w2.threadId,
          label: "DB Worker 2",
        });
        assert.isFalse(acq2.acquired);
        assert.isTrue(acq2.queued);

        // Releasing wakes promoted FIFO waiter immediately.
        const rel1 = yield* runtime.releaseLock({
          swarmId,
          resource: "docker-db",
          threadId: w1.threadId,
        });
        assert.isTrue(rel1.released);
        assert.equal(rel1.grantedTo?.threadId, w2.threadId);
        const afterPromote = yield* Ref.get(h.sendsRef);
        assert.equal(afterPromote.at(-1)?.threadId, w2.threadId);
        assert.include(afterPromote.at(-1)?.text ?? "", 'Resource "docker-db" is now granted');

        // Re-queue w1 behind w2, then fail w2's run -> auto-releases lock and wakes both w1 and orchestrator.
        yield* runtime.acquireLock({
          swarmId,
          resource: "docker-db",
          threadId: w1.threadId,
          label: "DB Worker 1",
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-fail-w2" as never,
              threadId: w2.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:02:00.000Z"),
              type: "run.updated",
              payload: {
                id: RunId.make("run-w2"),
                threadId: w2.threadId,
                status: "failed",
              } as never,
            });
            yield* h.waitForSends(3);
          }),
        );

        const finalSends = yield* Ref.get(h.sendsRef);
        assert.isTrue(
          finalSends.some(
            (s) =>
              s.threadId === w1.threadId && s.text.includes('Resource "docker-db" is now granted'),
          ),
        );
        assert.isTrue(
          finalSends.some(
            (s) => s.threadId === h.rootThreadId && s.text.includes("[Swarm Worker Alert]"),
          ),
        );
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect(
  "reuses workers with assignTask, resets orchestrator session with freshContext, and enforces depth limits",
  () => {
    const h = makeRuntimeHarness();
    return Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const store = yield* BoardStore;
      const snapshot = yield* runtime.createSwarm({
        rootThreadId: h.rootThreadId,
        projectId: h.projectId,
        title: "Delegation & Reset swarm",
        limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
      });
      const swarmId = snapshot.swarm.id;

      const t1 = yield* runtime.createTask({
        swarmId,
        title: "First task",
        description: "Implement endpoint",
      });
      const t2 = yield* runtime.createTask({
        swarmId,
        title: "Follow-up task",
        description: "Reuse idle worker",
      });

      // Spawning with taskId allows omitting prompt without duplicating description.
      const worker = yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Reusable Worker",
        taskId: t1.key,
      });
      assert.equal(worker.role, "worker");
      assert.equal(worker.depth, 1);

      // Spawning without prompt AND without taskId fails cleanly.
      const missingPrompt = yield* Effect.exit(runtime.spawnSwarmChat({ swarmId, title: "Empty" }));
      assert.isTrue(Exit.isFailure(missingPrompt));

      // Reuse worker for t2 via assignTask.
      const assigned = yield* runtime.assignTask({
        swarmId,
        taskId: t2.key,
        threadId: worker.threadId,
        note: "Please keep existing test harness",
      });
      assert.equal(assigned.status, "in_progress");
      assert.equal(assigned.assigneeThreadId, worker.threadId);
      const afterAssign = yield* Ref.get(h.sendsRef);
      assert.equal(afterAssign.at(-1)?.threadId, worker.threadId);
      assert.include(afterAssign.at(-1)?.text ?? "", "Reuse idle worker");

      // Coordinator spawn at depth 1 sets SWARM_COORDINATOR_TAG + depth tag; nested coordinators are rejected.
      const coord = yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Feature Coordinator",
        prompt: "Coordinate auth tasks",
        role: "coordinator",
        callerDepth: 0,
      });
      assert.equal(coord.role, "coordinator");
      assert.equal(coord.depth, 1);
      const coordShell = (yield* Ref.get(h.shellsRef)).find((s) => s.id === coord.threadId);
      assert.include(coordShell?.tags ?? [], SWARM_COORDINATOR_TAG);
      assert.include(coordShell?.tags ?? [], swarmDepthTag(1));

      const nestedCoord = yield* Effect.exit(
        runtime.spawnSwarmChat({
          swarmId,
          title: "Nested Coord",
          prompt: "Too deep",
          role: "coordinator",
          callerDepth: 1,
        }),
      );
      assert.isTrue(Exit.isFailure(nestedCoord));

      const overDepth = yield* Effect.exit(
        runtime.spawnSwarmChat({
          swarmId,
          title: "Too Deep Worker",
          prompt: "Too deep",
          callerDepth: 2,
        }),
      );
      assert.isTrue(Exit.isFailure(overDepth));

      // reset_session clears orchestrator direct edit counter and sends freshContext: true wake.
      yield* store.recordOrchestratorDirectEdit(swarmId);
      yield* store.recordOrchestratorDirectEdit(swarmId);
      assert.equal(yield* store.getOrchestratorDirectEditCount(swarmId), 2);
      yield* runtime.control({ swarmId, action: "reset_session" });
      assert.equal(yield* store.getOrchestratorDirectEditCount(swarmId), 0);
      const afterReset = yield* Ref.get(h.sendsRef);
      assert.equal(afterReset.at(-1)?.threadId, h.rootThreadId);
      assert.equal(afterReset.at(-1)?.freshContext, true);
      assert.include(afterReset.at(-1)?.text ?? "", "[Swarm Session Reset");
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "syncs worktrees on metadata updates, tracks orchestrator direct edits, and safely cleans merged worktrees on done",
  () =>
    Effect.gen(function* () {
      const domainEventsQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const h = makeRuntimeHarness({ domainEventsQueue });
      return yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const store = yield* BoardStore;
        const snapshot = yield* runtime.createSwarm({
          rootThreadId: h.rootThreadId,
          projectId: h.projectId,
          title: "Worktree lifecycle swarm",
          limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
        });
        const swarmId = snapshot.swarm.id;

        const tDirty = yield* runtime.createTask({ swarmId, title: "Dirty task" });
        const tAhead = yield* runtime.createTask({ swarmId, title: "Ahead task" });
        const tClean = yield* runtime.createTask({ swarmId, title: "Clean merged task" });

        const wDirty = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "Dirty worker",
          taskId: tDirty.key,
          useWorktree: true,
        });
        const wClean = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "Lazy handoff worker",
          taskId: tAhead.key,
          useWorktree: false,
        });
        yield* Ref.update(h.shellsRef, (list) =>
          list.map((s) => ({ ...s, activeRunId: null, status: "idle" }) as never),
        );

        // Dirty worktree is never auto-removed even when remoteStatus looks merged.
        yield* Ref.set(h.remoteStatusByPathRef, {
          "/repos/.worktrees/dirty-1": {
            hasUpstream: true,
            aheadCount: 0,
            behindCount: 0,
            aheadOfDefaultCount: 0,
            pr: null,
          },
          "/repos/.worktrees/clean-ahead": {
            hasUpstream: true,
            aheadCount: 1,
            behindCount: 0,
            aheadOfDefaultCount: 1,
            pr: null,
          },
          "/repos/.worktrees/clean-merged": {
            hasUpstream: true,
            aheadCount: 0,
            behindCount: 0,
            aheadOfDefaultCount: 0,
            pr: null,
          },
        });
        yield* runtime.updateTask({
          swarmId,
          taskId: tDirty.key,
          status: "done",
          actorThreadId: wDirty.threadId,
        });
        assert.deepEqual(yield* Ref.get(h.removedWorktreesRef), []);

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));

            // Direct file_change item on root deduplicates by TurnItemId.
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-fc-1" as never,
              threadId: h.rootThreadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:03:00.000Z"),
              type: "turn-item.updated",
              payload: {
                id: TurnItemId.make("item-fc-1"),
                threadId: h.rootThreadId,
                type: "file_change",
                status: "completed",
              } as never,
            });
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-fc-1b" as never,
              threadId: h.rootThreadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:03:01.000Z"),
              type: "turn-item.updated",
              payload: {
                id: TurnItemId.make("item-fc-1"),
                threadId: h.rootThreadId,
                type: "file_change",
                status: "completed",
              } as never,
            });
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-fc-2" as never,
              threadId: h.rootThreadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:03:02.000Z"),
              type: "turn-item.updated",
              payload: {
                id: TurnItemId.make("item-fc-2"),
                threadId: h.rootThreadId,
                type: "file_change",
                status: "completed",
              } as never,
            });

            // thread.metadata-updated syncs branchName & worktreePath onto wClean's claimed task (tAhead).
            const taskSyncedFiber = yield* Stream.filter(
              store.changes,
              (e) => e.swarmId === swarmId && e.kind === "task",
            ).pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-meta-ahead" as never,
              threadId: wClean.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:03:03.000Z"),
              type: "thread.metadata-updated",
              payload: {
                id: wClean.threadId,
                branch: "feat/ahead",
                worktreePath: "/repos/.worktrees/clean-ahead",
                tags: [swarmTagForId(swarmId)],
              } as never,
            });
            yield* Fiber.join(taskSyncedFiber);
          }),
        );

        assert.equal((yield* runtime.getSnapshot(swarmId)).orchestratorDirectEditCount, 2);
        const syncedAheadTask = yield* store.getTask(swarmId, tAhead.key);
        assert.equal(syncedAheadTask.worktreePath, "/repos/.worktrees/clean-ahead");
        assert.equal(syncedAheadTask.branchName, "feat/ahead");

        // Completing ahead task leaves unmerged worktree intact.
        yield* runtime.updateTask({
          swarmId,
          taskId: tAhead.key,
          status: "done",
          actorThreadId: wClean.threadId,
        });
        assert.deepEqual(yield* Ref.get(h.removedWorktreesRef), []);

        // Clean merged worktree IS automatically removed and task.worktreePath cleared to null on done.
        yield* runtime.updateTask({
          swarmId,
          taskId: tClean.key,
          status: "in_progress",
          assigneeThreadId: wClean.threadId,
          worktreePath: "/repos/.worktrees/clean-merged",
          branchName: "feat/merged",
        });
        yield* runtime.updateTask({
          swarmId,
          taskId: tClean.key,
          status: "done",
          actorThreadId: wClean.threadId,
        });
        assert.deepEqual(yield* Ref.get(h.removedWorktreesRef), ["/repos/.worktrees/clean-merged"]);
        assert.isNull((yield* store.getTask(swarmId, tClean.key)).worktreePath);
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect(
  "strips fast mode options, enforces modelBuckets allowlist, allocates W-N worker keys, and resolves W-1 in assignTask/subscribeBoard",
  () => {
    const h = makeRuntimeHarness({
      swarmDefaults: {
        modelBuckets: [
          {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4-mini",
            tier: "primary",
            note: "Default worker",
          },
        ],
      },
    });
    return Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const store = yield* BoardStore;
      const snapshot = yield* runtime.createSwarm({
        rootThreadId: h.rootThreadId,
        projectId: h.projectId,
        title: "Model policy & workerKey swarm",
        limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
      });
      const swarmId = snapshot.swarm.id;

      // Disallowed model rejected when provider has configured buckets.
      const disallowedExit = yield* Effect.exit(
        runtime.spawnSwarmChat({
          swarmId,
          title: "Disallowed",
          prompt: "Try unlisted model",
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
        }),
      );
      assert.isTrue(Exit.isFailure(disallowedExit));

      // Allowed model succeeds with fast mode options stripped + W-1 assigned.
      const w1 = yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Allowed One",
        prompt: "Work on step 1",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          options: [
            { id: "fastMode", value: true },
            { id: "serviceTier", value: "fast" },
            { id: "reasoningEffort", value: "medium" },
          ] as never,
        },
      });
      assert.equal(w1.workerKey, "W-1");

      const w2 = yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Allowed Two",
        prompt: "Work on step 2",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
        },
      });
      assert.equal(w2.workerKey, "W-2");

      const launched = yield* Ref.get(h.launchedInputsRef);
      assert.deepEqual(launched[0]?.modelSelection.options, [
        { id: "reasoningEffort", value: "medium" },
      ]);

      const snapAfter = yield* runtime.getSnapshot(swarmId);
      const chat1 = snapAfter.chats.find((c) => c.threadId === w1.threadId);
      assert.equal(chat1?.workerKey, "W-1");

      const t1 = yield* runtime.createTask({ swarmId, title: "Assign via W-1" });
      const assigned = yield* runtime.assignTask({
        swarmId,
        taskId: t1.key,
        threadId: "W-1",
      });
      assert.equal(assigned.assigneeThreadId, w1.threadId);

      const sub = yield* runtime.subscribeBoard({
        swarmId,
        threadId: h.rootThreadId,
        kind: "thread",
        target: "W-1",
      });
      assert.equal(sub.target, w1.threadId);
      const loadedSubs = yield* store.listSubscriptions(swarmId);
      assert.isTrue(loadedSubs.some((s) => s.target === w1.threadId));
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "suppresses stale-ready heartbeat wakes when compute blocks spawning, and wakes with countdown when Linux cgroup is active",
  () =>
    Effect.gen(function* () {
      const blockedHarness = makeRuntimeHarness({ cpuUtilization: 0.9, linuxCgroupActive: false });
      yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const limits = {
          ...defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
          compute: { maxCpuPercent: 50, maxMemoryPercent: 80 },
        };
        const snap = yield* runtime.createSwarm({
          rootThreadId: blockedHarness.rootThreadId,
          projectId: blockedHarness.projectId,
          title: "Blocked compute swarm",
          limits,
        });
        yield* runtime.createTask({ swarmId: snap.swarm.id, title: "Blocked open task" });
        yield* TestClock.adjust(Duration.seconds(185));
        yield* runtime.heartbeatTickNow();
        assert.equal((yield* Ref.get(blockedHarness.sendsRef)).length, 0);
      }).pipe(Effect.provide(blockedHarness.layer));

      const cgroupHarness = makeRuntimeHarness({ cpuUtilization: 0.9, linuxCgroupActive: true });
      yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const limits = {
          ...defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
          compute: { maxCpuPercent: 50, maxMemoryPercent: 80 },
        };
        const snap = yield* runtime.createSwarm({
          rootThreadId: cgroupHarness.rootThreadId,
          projectId: cgroupHarness.projectId,
          title: "Cgroup active swarm",
          limits,
        });
        yield* runtime.createTask({ swarmId: snap.swarm.id, title: "Ready under cgroup" });
        yield* TestClock.adjust(Duration.seconds(185));
        yield* runtime.heartbeatTickNow();
        const sends = yield* Ref.get(cgroupHarness.sendsRef);
        assert.equal(sends.length, 1);
        assert.include(sends[0]?.text ?? "", "resets in");
      }).pipe(Effect.provide(cgroupHarness.layer));
    }),
);

it.effect(
  "sends [Swarm Wrap-Up] on drain and interrupts after 5-minute grace, and sends once on softTimeoutMinutes",
  () => {
    const h = makeRuntimeHarness();
    return Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const store = yield* BoardStore;
      const snap = yield* runtime.createSwarm({
        rootThreadId: h.rootThreadId,
        projectId: h.projectId,
        title: "Wrap-up & soft timeout swarm",
        limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
      });
      const swarmId = snap.swarm.id;

      const w1 = yield* runtime.spawnSwarmChat({
        swarmId,
        title: "Timeboxed worker",
        prompt: "Explore safely",
      });
      const task = yield* runtime.createTask({
        swarmId,
        title: "Soft timeboxed work",
        softTimeoutMinutes: 2,
      });
      yield* runtime.claimTask({
        swarmId,
        taskId: task.key,
        threadId: w1.threadId,
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));
          // At 65s: lease renewal runs (<2 min elapsed), no soft-timeout nudge yet.
          yield* TestClock.adjust(Duration.seconds(65));
          assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

          // At 130s (>2 min elapsed): softTimeoutMinutes fires one wrap-up prompt.
          yield* TestClock.adjust(Duration.seconds(65));
          yield* h.waitForSends(1);
          const sendsAfterSoft = yield* Ref.get(h.sendsRef);
          assert.include(sendsAfterSoft[0]?.text ?? "", "[Swarm Wrap-Up]");
          assert.include(sendsAfterSoft[0]?.text ?? "", "2-minute soft timebox");
          assert.isNotNull((yield* store.getTask(swarmId, task.key)).concludeSentAt);

          // Next tick does not duplicate soft-timeout nudge.
          yield* TestClock.adjust(Duration.seconds(65));
          assert.equal((yield* Ref.get(h.sendsRef)).length, 1);

          // Drain sends immediate wrap-up without interrupting before 5-minute grace.
          yield* runtime.control({ swarmId, action: "drain" });
          yield* h.waitForSends(2);
          const sendsOnDrain = yield* Ref.get(h.sendsRef);
          assert.include(sendsOnDrain[1]?.text ?? "", "[Swarm Wrap-Up] Swarm is draining.");
          assert.deepEqual(yield* Ref.get(h.interruptedThreadIdsRef), []);

          // After 5-minute grace period, active worker is interrupted and lease released.
          yield* TestClock.adjust(Duration.millis(SWARM_CONCLUDE_GRACE_MS + 1000));
          yield* Effect.yieldNow;
        }),
      );

      assert.include(yield* Ref.get(h.interruptedThreadIdsRef), w1.threadId);
      const afterGraceTask = yield* store.getTask(swarmId, task.key);
      assert.isNull(afterGraceTask.assigneeThreadId);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "maintains hidden reusable dashboard reporter excluded from chats and updates HTML on completion and done auto-trigger",
  () =>
    Effect.gen(function* () {
      const domainEventsQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const h = makeRuntimeHarness({ domainEventsQueue });
      return yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const snap = yield* runtime.createSwarm({
          rootThreadId: h.rootThreadId,
          projectId: h.projectId,
          title: "Dashboard swarm",
          limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
        });
        const swarmId = snap.swarm.id;

        const firstSnap = yield* runtime.refreshDashboard(swarmId, { force: true });
        assert.isTrue(firstSnap.dashboardUpdating);
        const launched1 = yield* Ref.get(h.launchedInputsRef);
        const dashThread = launched1.find((l) => l.tags.includes(SWARM_DASHBOARD_TAG));
        assert.isDefined(dashThread);
        // Hidden dashboard thread is excluded from normal chats.
        assert.isFalse(
          firstSnap.chats.some(
            (c) => c.title === "Swarm Dashboard Reporter" || c.threadId === dashThread!.threadId,
          ),
        );

        yield* Ref.update(h.threadMessagesByThreadRef, (m) => {
          const next = new Map(m);
          next.set(dashThread!.threadId, [
            {
              role: "assistant",
              text: "```html\n<!doctype html><html><body><h1>Live Progress</h1></body></html>\n```",
            },
          ]);
          return next;
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));
            const updatedFiber = yield* runtime.subscribeByRootThread(h.rootThreadId).pipe(
              Stream.filter(
                (s): s is NonNullable<typeof s> =>
                  s !== null && s.swarm.dashboardUpdateCount === 1 && s.dashboardUpdating === false,
              ),
              Stream.runHead,
              Effect.forkChild({ startImmediately: true }),
            );

            yield* Queue.offer(domainEventsQueue, {
              id: "evt-dash-complete-1" as never,
              threadId: dashThread!.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:05:00.000Z"),
              type: "run.updated",
              payload: {
                id: RunId.make("run-dash-1"),
                threadId: dashThread!.threadId,
                status: "completed",
              } as never,
            });
            const updatedOpt = yield* Fiber.join(updatedFiber);
            assert.equal(updatedOpt._tag, "Some");
            if (updatedOpt._tag === "Some" && updatedOpt.value !== null) {
              assert.include(updatedOpt.value.swarm.dashboardHtml ?? "", "<h1>Live Progress</h1>");
              assert.equal(updatedOpt.value.swarm.dashboardUpdateCount, 1);
            }

            // Second forced refresh reuses the hidden thread via freshContext: true instead of spawning another.
            yield* runtime.refreshDashboard(swarmId, { force: true });
            const sends = yield* Ref.get(h.sendsRef);
            assert.isTrue(
              sends.some((s) => s.threadId === dashThread!.threadId && s.freshContext === true),
            );
            const launchedAfterReuse = yield* Ref.get(h.launchedInputsRef);
            assert.equal(
              launchedAfterReuse.filter((l) => l.tags.includes(SWARM_DASHBOARD_TAG)).length,
              1,
            );
          }),
        );
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect(
  "routes managed swarm worker questions to the orchestrator, ignores delegated/fork children, retries failed wakes, and resolves dashboard questions",
  () =>
    Effect.gen(function* () {
      const domainEventsQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const h = makeRuntimeHarness({ domainEventsQueue });

      return yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const limits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);
        const created = yield* runtime.createSwarm({
          projectId: h.projectId,
          rootThreadId: h.rootThreadId,
          title: "Question Routing Swarm",
          limits,
        });
        const swarmId = created.swarm.id;

        const worker = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "Verify Frontier",
          prompt: "Run verification",
        });

        // Seed a hidden dashboard reporter shell, a local delegated child (inherits swarm tag + forkedFrom),
        // and a user side chat (inherits swarm tag + fork lineage).
        const dashThreadId = ThreadId.make("thread-dashboard-1");
        const delegatedChildId = ThreadId.make("thread-delegated-child-1");
        const sideChatId = ThreadId.make("thread-side-chat-1");
        yield* Ref.update(h.shellsRef, (list) => [
          ...list,
          {
            id: dashThreadId,
            projectId: h.projectId,
            title: "Swarm Dashboard Reporter",
            status: "running",
            activeRunId: RunId.make("run-dash-q"),
            deletedAt: null,
            lineage: {
              parentThreadId: h.rootThreadId,
              relationshipToParent: "subagent",
              rootThreadId: h.rootThreadId,
            },
            forkedFrom: null,
            tags: [swarmTagForId(swarmId), SWARM_DASHBOARD_TAG],
            updatedAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
          } as unknown as OrchestrationV2ThreadShell,
          {
            id: delegatedChildId,
            projectId: h.projectId,
            title: "Delegated Helper",
            status: "running",
            activeRunId: RunId.make("run-delegated-q"),
            deletedAt: null,
            lineage: {
              parentThreadId: worker.threadId,
              relationshipToParent: "subagent",
              rootThreadId: h.rootThreadId,
            },
            forkedFrom: { type: "node", nodeId: "node:delegate-1" },
            tags: [swarmTagForId(swarmId)],
            updatedAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
          } as unknown as OrchestrationV2ThreadShell,
          {
            id: sideChatId,
            projectId: h.projectId,
            title: "User Side Chat",
            status: "running",
            activeRunId: RunId.make("run-sidechat-q"),
            deletedAt: null,
            lineage: {
              parentThreadId: h.rootThreadId,
              relationshipToParent: "fork",
              rootThreadId: h.rootThreadId,
              sideChat: true,
            },
            forkedFrom: null,
            tags: [swarmTagForId(swarmId)],
            updatedAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
          } as unknown as OrchestrationV2ThreadShell,
        ]);

        const liveRequestId = RuntimeRequestId.make("req-worker-live-1");
        const asyncRequestId = RuntimeRequestId.make("req-worker-async-2");
        const dashLiveRequestId = RuntimeRequestId.make("req-dash-live-1");
        const dashAsyncRequestId = RuntimeRequestId.make("req-dash-async-2");
        const delegatedRequestId = RuntimeRequestId.make("req-delegated-1");
        const sideChatRequestId = RuntimeRequestId.make("req-sidechat-1");
        const rootRequestId = RuntimeRequestId.make("req-root-1");
        const retryRequestId = RuntimeRequestId.make("req-worker-retry-3");
        const sentinelRequestId = RuntimeRequestId.make("req-worker-sentinel");

        const seedWorkerRequest = (requestId: RuntimeRequestId, capability: "live" | "message") =>
          Ref.update(h.threadRuntimeRequestsByThreadRef, (map) => {
            const next = new Map(map);
            next.set(worker.threadId, [
              ...(next.get(worker.threadId) ?? []),
              {
                id: requestId,
                kind: "user_input",
                status: "pending",
                responseCapability:
                  capability === "live"
                    ? { type: "live", providerSessionId: "sess-1" }
                    : { type: "message" },
              },
            ]);
            return next;
          });

        yield* Ref.update(h.threadTurnItemsByThreadRef, (map) => {
          const next = new Map(map);
          next.set(worker.threadId, [
            {
              id: TurnItemId.make("item-q-1"),
              type: "user_input_request",
              requestId: liveRequestId,
              questions: [
                {
                  id: "strategy",
                  question: "Should I upload the verified bundle?",
                  options: [{ label: "Yes" }, { label: "No" }],
                },
              ],
            },
          ]);
          next.set(dashThreadId, [
            {
              id: TurnItemId.make("item-dash-q-1"),
              type: "user_input_request",
              requestId: dashLiveRequestId,
              questions: [
                {
                  id: "format",
                  question: "Which layout should the dashboard use?",
                },
              ],
            },
          ]);
          return next;
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));

            // 1. Live worker question wakes the orchestrator with respond-only instructions (no dismiss).
            yield* seedWorkerRequest(liveRequestId, "live");
            const liveEvent: OrchestrationV2DomainEvent = {
              id: "evt-q-live-1" as never,
              threadId: worker.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:01:00.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: liveRequestId,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "live", providerSessionId: "sess-1" },
              } as never,
            };
            yield* Queue.offer(domainEventsQueue, liveEvent);
            yield* h.waitForSends(1);
            // Duplicate pending event for the same requestId is deduplicated after a successful send.
            yield* Queue.offer(domainEventsQueue, liveEvent);

            // 2. Non-blocking (message) worker question wakes the orchestrator with both respond and dismiss options.
            yield* seedWorkerRequest(asyncRequestId, "message");
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-q-async-1" as never,
              threadId: worker.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:02:00.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: asyncRequestId,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "message" },
              } as never,
            });
            yield* h.waitForSends(2);

            const sends = yield* Ref.get(h.sendsRef);
            assert.equal(sends.length, 2);
            assert.equal(sends[0]!.threadId, h.rootThreadId);
            assert.include(sends[0]!.text, "[Swarm Worker Question]");
            assert.include(sends[0]!.text, worker.workerKey);
            assert.include(sends[0]!.text, worker.threadId);
            assert.include(sends[0]!.text, liveRequestId);
            assert.include(sends[0]!.text, "Should I upload the verified bundle?");
            assert.include(sends[0]!.text, 'pending_request(action="respond"');
            assert.notInclude(sends[0]!.text, 'action="dismiss"');
            assert.include(sends[1]!.text, "asked a non-blocking question while working");
            assert.include(sends[1]!.text, 'pending_request(action="dismiss"');
            assert.include(sends[1]!.text, asyncRequestId);

            // 3. Resolving the async question cancels any still-queued orchestrator wake run.
            const asyncWakeMessageId = sends[1]!.messageId!;
            const queuedRunId = RunId.make("run-queued-wake-2");
            yield* Ref.update(h.threadRunsByThreadRef, (map) => {
              const next = new Map(map);
              next.set(h.rootThreadId, [
                { id: queuedRunId, status: "queued", userMessageId: asyncWakeMessageId },
              ]);
              return next;
            });
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-q-async-resolved" as never,
              threadId: worker.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:03:00.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: asyncRequestId,
                kind: "user_input",
                status: "resolved",
                responseCapability: { type: "message" },
              } as never,
            });
            yield* h.waitForDispatch((cmds) =>
              cmds.some(
                (cmd) =>
                  cmd.type === "queued-run.cancel" &&
                  cmd.threadId === h.rootThreadId &&
                  cmd.runId === queuedRunId,
              ),
            );

            // 4. Hidden dashboard reporter live question waits for its question item when runtime-request.updated
            // arrives first (Muse/Pi ordering), never sending answers: {}, then responds once turn-item.updated arrives.
            const dashDelayedRequestId = RuntimeRequestId.make("req-dash-delayed-live");
            yield* Ref.update(h.threadRuntimeRequestsByThreadRef, (map) => {
              const next = new Map(map);
              next.set(dashThreadId, [
                {
                  id: dashDelayedRequestId,
                  kind: "user_input",
                  status: "pending",
                  responseCapability: { type: "live", providerSessionId: "sess-dash" },
                },
              ]);
              return next;
            });
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-q-dash-delayed-req" as never,
              threadId: dashThreadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:03:45.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: dashDelayedRequestId,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "live", providerSessionId: "sess-dash" },
              } as never,
            });
            // Also send the pre-populated live dashboard question; it resolves immediately while delayed waits.
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-q-dash-live" as never,
              threadId: dashThreadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:04:00.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: dashLiveRequestId,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "live", providerSessionId: "sess-dash" },
              } as never,
            });
            yield* h.waitForDispatch((cmds) =>
              cmds.some(
                (cmd) =>
                  cmd.type === "runtime-request.respond" &&
                  cmd.threadId === dashThreadId &&
                  cmd.requestId === dashLiveRequestId &&
                  cmd.decision === undefined &&
                  typeof (cmd.answers as Record<string, unknown> | undefined)?.format === "string",
              ),
            );
            const beforeDelayedItemDispatches = yield* Ref.get(h.dispatchedCommandsRef);
            assert.isFalse(
              beforeDelayedItemDispatches.some((cmd) => cmd.requestId === dashDelayedRequestId),
            );
            // Now the delayed turn-item arrives with concrete question IDs.
            yield* Ref.update(h.threadTurnItemsByThreadRef, (map) => {
              const next = new Map(map);
              next.set(dashThreadId, [
                ...(next.get(dashThreadId) ?? []),
                {
                  id: TurnItemId.make("item-dash-delayed"),
                  type: "user_input_request",
                  requestId: dashDelayedRequestId,
                  questions: [{ id: "theme", question: "Dark or light?" }],
                },
              ]);
              return next;
            });
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-q-dash-delayed-item" as never,
              threadId: dashThreadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:04:15.000Z"),
              type: "turn-item.updated",
              payload: {
                id: TurnItemId.make("item-dash-delayed"),
                threadId: dashThreadId,
                type: "user_input_request",
                requestId: dashDelayedRequestId,
                questions: [{ id: "theme", question: "Dark or light?" }],
              } as never,
            });
            yield* h.waitForDispatch((cmds) =>
              cmds.some(
                (cmd) =>
                  cmd.type === "runtime-request.respond" &&
                  cmd.threadId === dashThreadId &&
                  cmd.requestId === dashDelayedRequestId &&
                  typeof (cmd.answers as Record<string, unknown> | undefined)?.theme === "string",
              ),
            );

            yield* Queue.offer(domainEventsQueue, {
              id: "evt-q-dash-async" as never,
              threadId: dashThreadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:04:30.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: dashAsyncRequestId,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "message" },
              } as never,
            });
            yield* h.waitForDispatch((cmds) =>
              cmds.some(
                (cmd) =>
                  cmd.type === "thread.user-input.dismiss" &&
                  cmd.threadId === dashThreadId &&
                  cmd.requestId === dashAsyncRequestId,
              ),
            );

            // 5. Failed wake attempt is NOT memorized and retries with a fresh commandId so no rejection receipt replays.
            yield* seedWorkerRequest(retryRequestId, "message");
            yield* Ref.set(h.failNextSendCountRef, 1);
            const retryEvent: OrchestrationV2DomainEvent = {
              id: "evt-q-retry-1" as never,
              threadId: worker.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:05:00.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: retryRequestId,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "message" },
              } as never,
            };
            yield* Queue.offer(domainEventsQueue, retryEvent);
            yield* Queue.offer(domainEventsQueue, { ...retryEvent, id: "evt-q-retry-2" as never });
            yield* h.waitForSends(3);
            const retryCommandIds = (yield* Ref.get(h.attemptedSendCommandIdsRef)).filter((id) =>
              id.includes(retryRequestId),
            );
            assert.equal(retryCommandIds.length, 2);
            assert.notEqual(retryCommandIds[0], retryCommandIds[1]);

            // 6. Root, local delegated child (owned by DelegatedTaskQuestionReactor), and user side chat are untouched.
            for (const [id, threadId, requestId] of [
              ["evt-q-root", h.rootThreadId, rootRequestId],
              ["evt-q-delegated", delegatedChildId, delegatedRequestId],
              ["evt-q-sidechat", sideChatId, sideChatRequestId],
            ] as const) {
              yield* Queue.offer(domainEventsQueue, {
                id: id as never,
                threadId,
                occurredAt: DateTime.makeUnsafe("2026-01-03T12:06:00.000Z"),
                type: "runtime-request.updated",
                payload: {
                  id: requestId,
                  kind: "user_input",
                  status: "pending",
                  responseCapability: { type: "message" },
                } as never,
              });
            }
            yield* seedWorkerRequest(sentinelRequestId, "message");
            yield* Queue.offer(domainEventsQueue, {
              id: "evt-q-sentinel" as never,
              threadId: worker.threadId,
              occurredAt: DateTime.makeUnsafe("2026-01-03T12:07:00.000Z"),
              type: "runtime-request.updated",
              payload: {
                id: sentinelRequestId,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "message" },
              } as never,
            });
            yield* h.waitForSends(4);

            const finalSends = yield* Ref.get(h.sendsRef);
            assert.equal(finalSends.length, 4);
            assert.include(finalSends[2]!.text, retryRequestId);
            assert.isFalse(finalSends.some((s) => s.text.includes(rootRequestId)));
            assert.isFalse(finalSends.some((s) => s.text.includes(delegatedRequestId)));
            assert.isFalse(finalSends.some((s) => s.text.includes(sideChatRequestId)));
            assert.isFalse(finalSends.some((s) => s.text.includes(dashLiveRequestId)));
            assert.isFalse(finalSends.some((s) => s.text.includes(dashAsyncRequestId)));
          }),
        );
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect(
  "rehydrates all pending user_input runtime requests across managed swarm workers on startup",
  () =>
    Effect.gen(function* () {
      const h = makeRuntimeHarness();

      return yield* Effect.gen(function* () {
        const runtime = yield* SwarmRuntimeService;
        const limits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);
        const created = yield* runtime.createSwarm({
          projectId: h.projectId,
          rootThreadId: h.rootThreadId,
          title: "Rehydrate Questions Swarm",
          limits,
        });
        const swarmId = created.swarm.id;

        const worker = yield* runtime.spawnSwarmChat({
          swarmId,
          title: "Idle Worker With Two Questions",
          prompt: "Check frontier",
        });

        // Simulate an idle worker whose shell summary is masked by an approval while two user_input questions are pending.
        yield* Ref.update(h.shellsRef, (list) =>
          list.map((shell) =>
            shell.id === worker.threadId
              ? ({
                  ...shell,
                  status: "completed",
                  activityRunStatus: null,
                  pendingRuntimeRequest: {
                    id: RuntimeRequestId.make("req-approval-masking"),
                    kind: "command",
                    createdAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
                  },
                } as unknown as OrchestrationV2ThreadShell)
              : shell,
          ),
        );
        const q1 = RuntimeRequestId.make("req-rehydrate-1");
        const q2 = RuntimeRequestId.make("req-rehydrate-2");
        const qAlreadyWoken = RuntimeRequestId.make("req-rehydrate-already-woken");
        const qSteered = RuntimeRequestId.make("req-rehydrate-steered");
        yield* Ref.update(h.threadRunsByThreadRef, (map) => {
          const next = new Map(map);
          next.set(h.rootThreadId, [
            {
              id: RunId.make("run-existing-wake"),
              status: "completed",
              userMessageId: `swarm:msg:worker-question:${h.rootThreadId}:${qAlreadyWoken}`,
            },
            {
              id: RunId.make("run-steered-active"),
              status: "running",
              userMessageId: "message-original-turn-start",
            },
          ]);
          return next;
        });
        yield* Ref.update(h.threadMessagesByThreadRef, (map) => {
          const next = new Map(map);
          next.set(h.rootThreadId, [
            {
              id: `swarm:msg:worker-question:${h.rootThreadId}:${qSteered}`,
              runId: RunId.make("run-steered-active"),
              role: "user",
              text: "[Swarm Worker Question] steered into active run",
            },
          ]);
          return next;
        });
        yield* Ref.update(h.threadRuntimeRequestsByThreadRef, (map) => {
          const next = new Map(map);
          next.set(worker.threadId, [
            {
              id: RuntimeRequestId.make("req-approval-masking"),
              kind: "command",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: "sess-1" },
            },
            {
              id: qAlreadyWoken,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
            },
            {
              id: qSteered,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: "sess-1" },
            },
            {
              id: q1,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
            },
            {
              id: q2,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: "sess-1" },
            },
          ]);
          return next;
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));
            yield* h.waitForSends(2);
            const sends = yield* Ref.get(h.sendsRef);
            assert.equal(sends.length, 2);
            assert.isTrue(sends.some((s) => s.text.includes(q1)));
            assert.isTrue(sends.some((s) => s.text.includes(q2)));
            assert.isFalse(sends.some((s) => s.text.includes(qAlreadyWoken)));
            assert.isFalse(sends.some((s) => s.text.includes(qSteered)));
          }),
        );
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect("does not send a worker question wake when state reads fail", () =>
  Effect.gen(function* () {
    const domainEventsQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const h = makeRuntimeHarness({ domainEventsQueue });

    return yield* Effect.gen(function* () {
      const runtime = yield* SwarmRuntimeService;
      const limits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);
      const created = yield* runtime.createSwarm({
        projectId: h.projectId,
        rootThreadId: h.rootThreadId,
        title: "Read Failure Guard Swarm",
        limits,
      });
      const worker = yield* runtime.spawnSwarmChat({
        swarmId: created.swarm.id,
        title: "Worker",
        prompt: "Work",
      });

      const failedReadReq = RuntimeRequestId.make("req-read-fail");
      const okReq = RuntimeRequestId.make("req-read-ok");

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* runtime.start().pipe(Effect.provideService(ServerActivation, Effect.void));
          yield* Effect.yieldNow;
          yield* Ref.set(h.failThreadRecordReadsRef, new Set([h.rootThreadId]));
          yield* Ref.update(h.threadRuntimeRequestsByThreadRef, (map) => {
            const next = new Map(map);
            next.set(worker.threadId, [
              {
                id: failedReadReq,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "message" },
              },
            ]);
            return next;
          });
          yield* Queue.offer(domainEventsQueue, {
            id: "evt-read-fail" as never,
            threadId: worker.threadId,
            occurredAt: DateTime.makeUnsafe("2026-01-03T12:01:00.000Z"),
            type: "runtime-request.updated",
            payload: {
              id: failedReadReq,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
            } as never,
          });
          // Let the listener consume and reject the failed-read event before restoring reads.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* Ref.set(h.failThreadRecordReadsRef, new Set());
          yield* Ref.update(h.threadRuntimeRequestsByThreadRef, (map) => {
            const next = new Map(map);
            next.set(worker.threadId, [
              ...(next.get(worker.threadId) ?? []),
              {
                id: okReq,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "message" },
              },
            ]);
            return next;
          });
          yield* Queue.offer(domainEventsQueue, {
            id: "evt-read-ok" as never,
            threadId: worker.threadId,
            occurredAt: DateTime.makeUnsafe("2026-01-03T12:02:00.000Z"),
            type: "runtime-request.updated",
            payload: {
              id: okReq,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
            } as never,
          });
          yield* h.waitForSends(1);
          const sends = yield* Ref.get(h.sendsRef);
          assert.equal(sends.length, 1);
          assert.include(sends[0]!.text, okReq);
          assert.isFalse(sends.some((s) => s.text.includes(failedReadReq)));
        }),
      );
    }).pipe(Effect.provide(h.layer));
  }),
);
