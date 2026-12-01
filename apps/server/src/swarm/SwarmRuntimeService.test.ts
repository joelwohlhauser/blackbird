import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SWARM_DEFAULTS,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  SWARM_ROOT_TAG,
  SWARM_RUNNING_TAG,
  type ServerProvider,
  SwarmRequestError,
  ThreadId,
  defaultSwarmLimitsFromDefaults,
  swarmTagForId,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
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
import { layer as quotaMonitorLayer } from "./SwarmQuotaMonitor.ts";
import { SwarmRuntimeService, layer as swarmRuntimeLayer } from "./SwarmRuntimeService.ts";

const isSwarmRequestError = Schema.is(SwarmRequestError);

function makeRuntimeHarness() {
  const rootThreadId = ThreadId.make("thread-orchestrator-1");
  const projectId = ProjectId.make("project-swarm-1");
  const childThreadId = ThreadId.make("thread-child-1");
  const sendsRef = Ref.makeUnsafe<
    Array<{ readonly threadId: ThreadId; readonly mode: string; readonly text: string }>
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
  const launchedInitialMessagesRef = Ref.makeUnsafe<Array<string>>([]);
  const shellsRef = Ref.makeUnsafe<Array<OrchestrationV2ThreadShell>>([]);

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
          usedPercent: 15,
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
          cpuUtilization: 0.2,
          cpuCount: 8,
          totalMemoryBytes: 16_000_000_000,
          availableMemoryBytes: 12_000_000_000,
        }),
      }),
    ),
    Layer.provide(
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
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
            const shell = {
              id: childThreadId,
              projectId: input.projectId,
              title: input.title,
              providerInstanceId: input.modelSelection.instanceId,
              modelSelection: input.modelSelection,
              runtimeMode: input.runtimeMode,
              interactionMode: input.interactionMode,
              branch: input.workspaceStrategy.type === "worktree" ? "swarm/task-1" : "main",
              worktreePath:
                input.workspaceStrategy.type === "worktree"
                  ? "/repos/.worktrees/dirty-1"
                  : "/repos/example-app",
              status: "running",
              tags: input.tags ?? [],
              updatedAt: DateTime.makeUnsafe("2026-01-03T12:00:00.000Z"),
            } as unknown as OrchestrationV2ThreadShell;
            yield* Ref.update(shellsRef, (list) => [...list, shell]);
            return {
              threadId: childThreadId,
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
        dispatch: (cmd) =>
          Effect.gen(function* () {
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
        interruptThread: () => Effect.succeed({ type: "no_active_run" } as const),
        sendToThread: (input) =>
          Ref.update(sendsRef, (arr) => [
            ...arr,
            { threadId: input.threadId, mode: input.mode, text: input.text },
          ]).pipe(Effect.as({} as never)),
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
        swarmSliceStatus: () => Effect.succeed({ sliceName: null, linuxCgroupActive: false }),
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

  return {
    layer,
    rootThreadId,
    projectId,
    childThreadId,
    sendsRef,
    tagsDispatchedRef,
    tagEventsRef,
    waitForTagEvents,
    shellsRef,
    registeredSwarmThreadsRef,
    removedWorktreesRef,
    launchedInitialMessagesRef,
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
