import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Duration from "effect/Duration";
import * as TestClock from "effect/testing/TestClock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_CONTEXT,
  resolveSwarmContext,
  IsoDateTime,
  ProjectId,
  SWARM_BRIEF_MAX_CHARS,
  SwarmId,
  SwarmRequestError,
  ThreadId,
  defaultSwarmLimits,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BoardSqlite from "./BoardSqlite.ts";
import { BoardStore, layer as boardStoreLayer } from "./BoardStore.ts";

const makeTestLayer = () =>
  boardStoreLayer.pipe(
    Layer.provideMerge(BoardSqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
  );

const isSwarmRequestError = Schema.is(SwarmRequestError);
const defaultLimits = defaultSwarmLimits();

it.effect("createSwarm seeds #general and sequential TASK-N task keys", () =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const rootThreadId = ThreadId.make("thread-root-1");
    const projectId = ProjectId.make("project-1");

    const created = yield* store.createSwarm({
      rootThreadId,
      projectId,
      title: "Refactor auth",
      brief: "x".repeat(SWARM_BRIEF_MAX_CHARS + 100),
      limits: defaultLimits,
      heartbeatIntervalSec: 180,
      initialTaskTitle: "Audit existing sessions",
    });

    assert.deepEqual(created.swarm.context, DEFAULT_SWARM_CONTEXT);
    assert.equal(created.swarm.status, "running");
    assert.equal(created.swarm.brief.length, SWARM_BRIEF_MAX_CHARS);
    assert.isTrue(created.swarm.brief.endsWith("…"));
    assert.equal(created.generalChannel.name, "general");
    assert.equal(created.initialTask?.key, "TASK-1");
    assert.equal(created.initialTask?.status, "open");

    const updatedBrief = yield* store.updateSwarmBrief({
      swarmId: created.swarm.id,
      brief: "Updated high-level goal",
    });
    assert.equal(updatedBrief.brief, "Updated high-level goal");

    const task2 = yield* store.createTask({
      swarmId: created.swarm.id,
      title: "Implement token refresh",
      priority: "high",
      labels: ["auth", "backend"],
    });
    assert.equal(task2.key, "TASK-2");
    assert.equal(task2.priority, "high");
    assert.deepEqual(task2.labels, ["auth", "backend"]);

    const duplicateExit = yield* Effect.exit(
      store.createSwarm({
        rootThreadId,
        projectId,
        title: "Duplicate",
        limits: defaultLimits,
        heartbeatIntervalSec: 180,
      }),
    );
    assert.isTrue(Exit.isFailure(duplicateExit));
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "enforces atomic task claim epochs, leases, renewal, release, and expiration reclaim",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("thread-root-2"),
        projectId: ProjectId.make("project-2"),
        title: "Claim safety",
        limits: defaultLimits,
        heartbeatIntervalSec: 180,
      });

      const task = yield* store.createTask({
        swarmId: swarm.id,
        title: "Race-safe item",
      });
      assert.equal(task.claimEpoch, 0);

      const threadA = ThreadId.make("thread-worker-a");
      const threadB = ThreadId.make("thread-worker-b");
      const t0 = IsoDateTime.make("2026-01-01T12:00:00.000Z");

      const claimedA = yield* store.claimTask({
        swarmId: swarm.id,
        taskId: task.key,
        threadId: threadA,
        expectedClaimEpoch: 0,
        leaseTtlMs: 60_000,
        nowIso: t0,
      });
      assert.equal(claimedA.status, "in_progress");
      assert.equal(claimedA.claimEpoch, 1);
      assert.equal(claimedA.assigneeThreadId, threadA);

      const stealExit = yield* Effect.exit(
        store.claimTask({
          swarmId: swarm.id,
          taskId: task.id,
          threadId: threadB,
          leaseTtlMs: 60_000,
          nowIso: IsoDateTime.make("2026-01-01T12:00:30.000Z"),
        }),
      );
      assert.isTrue(Exit.isFailure(stealExit));
      if (Exit.isFailure(stealExit)) {
        const err = stealExit.cause.reasons
          .map((r) => (r._tag === "Fail" ? r.error : null))
          .find((e): e is SwarmRequestError => isSwarmRequestError(e));
        assert.equal(err?.code, "claim_lost");
      }

      const renewed = yield* store.renewLeasesForThread({
        swarmId: swarm.id,
        threadId: threadA,
        leaseTtlMs: 60_000,
        nowIso: IsoDateTime.make("2026-01-01T12:00:50.000Z"),
      });
      assert.equal(renewed, 1);

      const notYetExpired = yield* store.reclaimExpiredLeases(
        swarm.id,
        IsoDateTime.make("2026-01-01T12:01:20.000Z"),
      );
      assert.equal(notYetExpired.length, 0);

      const reclaimed = yield* store.reclaimExpiredLeases(
        swarm.id,
        IsoDateTime.make("2026-01-01T12:02:00.000Z"),
      );
      assert.equal(reclaimed.length, 1);
      assert.equal(reclaimed[0]?.status, "open");
      assert.equal(reclaimed[0]?.assigneeThreadId, null);
      assert.equal(reclaimed[0]?.claimEpoch, 2);

      const claimedB = yield* store.claimTask({
        swarmId: swarm.id,
        taskId: task.id,
        threadId: threadB,
        expectedClaimEpoch: 2,
        nowIso: IsoDateTime.make("2026-01-01T12:02:05.000Z"),
      });
      assert.equal(claimedB.assigneeThreadId, threadB);
      assert.equal(claimedB.claimEpoch, 3);

      const released = yield* store.releaseLeasesForThread({
        swarmId: swarm.id,
        threadId: threadB,
      });
      assert.equal(released.length, 1);
      assert.equal(released[0]?.status, "open");
      assert.equal(released[0]?.claimEpoch, 4);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("manages channels, messages, comments, metric pruning, and root-thread purge", () =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const rootThreadId = ThreadId.make("thread-root-3");
    const { swarm, generalChannel } = yield* store.createSwarm({
      rootThreadId,
      projectId: ProjectId.make("project-3"),
      title: "Board comms & metrics",
      limits: defaultLimits,
      heartbeatIntervalSec: 180,
    });

    const findings = yield* store.createChannel({
      swarmId: swarm.id,
      name: "#Findings",
      description: "Audit findings",
    });
    assert.equal(findings.name, "findings");

    const foundByHash = yield* store.findChannel(swarm.id, "#findings");
    assert.equal(foundByHash.id, findings.id);

    const msg1 = yield* store.postBoardMessage({
      swarmId: swarm.id,
      channelId: generalChannel.id,
      authorLabel: "User",
      body: "Focus on API correctness",
      notify: true,
    });
    const reply = yield* store.postBoardMessage({
      swarmId: swarm.id,
      channelId: generalChannel.id,
      authorThreadId: rootThreadId,
      authorLabel: "Orchestrator",
      body: "On it!",
      parentMessageId: msg1.id,
      notify: false,
    });
    assert.equal(reply.parentMessageId, msg1.id);

    const task = yield* store.createTask({ swarmId: swarm.id, title: "Write tests" });
    yield* store.addTaskComment({
      swarmId: swarm.id,
      taskId: task.key,
      authorLabel: "User",
      body: "Cover edge cases",
    });

    const completion = {
      swarmId: swarm.id,
      taskId: task.key,
      status: "done",
      comment: {
        authorThreadId: rootThreadId,
        authorLabel: "Orchestrator",
        body: "Edge cases verified",
      },
    } as const;
    const stale = yield* store
      .updateTask({ ...completion, expectedClaimEpoch: task.claimEpoch + 1 })
      .pipe(Effect.flip);
    assert.equal(stale.code, "claim_lost");
    yield* store.updateTask(completion);

    yield* store.appendMetricSample(swarm.id, {
      sampledAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
      cpuPercent: 12,
      memoryPercent: 30,
      providerWeeklyPercent: { "provider-1": 10 },
    });
    yield* store.appendMetricSample(swarm.id, {
      sampledAt: IsoDateTime.make("2026-01-08T00:00:00.000Z"),
      cpuPercent: 31,
      memoryPercent: 35,
      providerWeeklyPercent: { "provider-1": 18 },
    });
    yield* store.appendMetricSample(swarm.id, {
      sampledAt: IsoDateTime.make("2026-01-09T12:00:00.000Z"),
      cpuPercent: 44,
      memoryPercent: 38,
      providerWeeklyPercent: { "provider-1": 22 },
    });

    const data = yield* store.listSwarmData(swarm.id);
    assert.equal(data.channels.length, 3);
    assert.equal(data.messages.length, 2);
    assert.equal(data.comments.length, 2);
    assert.deepInclude(data.comments[1], { ...completion.comment, taskId: task.id });
    // Older than 7d sample was pruned while 36h sample was retained.
    assert.equal(data.samples.length, 2);
    assert.equal(data.samples[0]?.cpuPercent, 31);
    assert.equal(data.samples[1]?.cpuPercent, 44);

    const purged = yield* store.purgeByRootThreadIds([rootThreadId]);
    assert.deepEqual(purged, [swarm.id]);

    const afterPurge = yield* store.getSwarm(swarm.id);
    assert.isTrue(Option.isNone(afterPurge));
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("persists swarms and board items to boards.sqlite across restarts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "board-sqlite-persist-" });
    const dbPath = path.join(tempDir, "boards.sqlite");
    const fileLayer = boardStoreLayer.pipe(
      Layer.provideMerge(BoardSqlite.makeLayer(dbPath)),
      Layer.provide(NodeCrypto.layer),
    );

    const rootThreadId = ThreadId.make("thread-root-persist");
    const swarmId = yield* Effect.gen(function* () {
      const store = yield* BoardStore;
      const created = yield* store.createSwarm({
        rootThreadId,
        projectId: ProjectId.make("project-persist"),
        title: "Persistent swarm",
        limits: defaultLimits,
        heartbeatIntervalSec: 120,
        initialTaskTitle: "Survive restart",
      });
      yield* store.updateSwarmState({
        swarmId: created.swarm.id,
        context: {
          shared: {
            ...DEFAULT_SWARM_CONTEXT.shared,
            instructions: "Shared",
            skills: ["research", "autopilot-build"],
            mcpServers: ["notes"],
          },
          worker: { instructions: "Worker only", mcpServers: [], projectInstructions: false },
        },
      });
      yield* store.updateSwarmState({ swarmId: created.swarm.id, status: "paused_user" });
      return created.swarm.id;
    }).pipe(Effect.provide(fileLayer));

    const reloaded = yield* Effect.gen(function* () {
      const store = yield* BoardStore;
      return yield* store.listSwarmData(swarmId);
    }).pipe(Effect.provide(fileLayer));

    const context = reloaded.swarm.context;
    assert.deepEqual(resolveSwarmContext(context, "worker"), {
      ...DEFAULT_SWARM_CONTEXT.shared,
      role: "worker",
      instructions: "Shared\n\nWorker only",
      skills: ["research"],
      projectInstructions: false,
    });
    assert.deepEqual(resolveSwarmContext(context, "orchestrator")?.mcpServers, ["notes"]);

    assert.deepEqual(resolveSwarmContext(context, "advisor"), {
      ...DEFAULT_SWARM_CONTEXT.shared,
      role: "advisor",
      instructions: "Shared",
    });
    assert.equal(reloaded.swarm.title, "Persistent swarm");
    assert.equal(reloaded.swarm.heartbeatIntervalSec, 120);
    assert.equal(reloaded.tasks[0]?.title, "Survive restart");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("migrates legacy swarms table lacking a brief column", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "board-sqlite-migrate-" });
    const dbPath = path.join(tempDir, "boards.sqlite");

    yield* Effect.scoped(
      Effect.gen(function* () {
        const legacySql = yield* SqlClient.SqlClient;
        yield* legacySql.unsafe(`
          CREATE TABLE swarms (
            swarm_id TEXT PRIMARY KEY,
            root_thread_id TEXT NOT NULL UNIQUE,
            project_id TEXT NOT NULL,
            title TEXT NOT NULL,
            status TEXT NOT NULL,
            limits_json TEXT NOT NULL,
            heartbeat_interval_sec INTEGER NOT NULL,
            next_heartbeat_at TEXT,
            paused_providers_json TEXT NOT NULL DEFAULT '{}',
            completion_summary TEXT,
            next_task_seq INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `);
        yield* legacySql.unsafe(`
          CREATE TABLE board_tasks (
            task_id TEXT PRIMARY KEY,
            swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
            task_key TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            priority TEXT NOT NULL DEFAULT 'medium',
            labels_json TEXT NOT NULL DEFAULT '[]',
            assignee_thread_id TEXT,
            lease_expires_at TEXT,
            claim_epoch INTEGER NOT NULL DEFAULT 0,
            branch_name TEXT,
            worktree_path TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE (swarm_id, task_key)
          )
        `);
        yield* legacySql`
          INSERT INTO swarms (
            swarm_id,
            root_thread_id,
            project_id,
            title,
            status,
            limits_json,
            heartbeat_interval_sec,
            created_at,
            updated_at
          )
          VALUES (
            'legacy-swarm-1',
            'thread-legacy-root',
            'project-legacy',
            'Legacy swarm',
            'running',
            '{}',
            180,
            '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z'
          )
        `;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath }))),
    );

    const storeLayer = boardStoreLayer.pipe(
      Layer.provideMerge(BoardSqlite.makeLayer(dbPath)),
      Layer.provide(NodeCrypto.layer),
    );

    const loaded = yield* Effect.gen(function* () {
      const store = yield* BoardStore;
      const before = yield* store.getSwarm(SwarmId.make("legacy-swarm-1"));
      const after = yield* store.updateSwarmBrief({
        swarmId: SwarmId.make("legacy-swarm-1"),
        brief: "Migrated swarm brief",
      });
      return { before, after };
    }).pipe(Effect.provide(storeLayer));

    assert.isTrue(Option.isSome(loaded.before));
    if (Option.isSome(loaded.before)) {
      assert.isUndefined(loaded.before.value.context);
      assert.isUndefined(loaded.after.context);
      assert.equal(loaded.before.value.brief, "");
    }
    assert.equal(loaded.after.brief, "Migrated swarm brief");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "supports blockedBy dependencies, same-thread idempotent claims, pagination, prompt context, subscriptions, and FIFO resource locks",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const rootThreadId = ThreadId.make("thread-root-v2");
      const threadA = ThreadId.make("thread-worker-a");
      const threadB = ThreadId.make("thread-worker-b");
      const threadC = ThreadId.make("thread-worker-c");

      const { swarm, generalChannel } = yield* store.createSwarm({
        rootThreadId,
        projectId: ProjectId.make("project-v2"),
        title: "Swarm v2 Store",
        limits: defaultLimits,
        heartbeatIntervalSec: 180,
      });

      // blockedBy tasks + self-reference strip + dependent unblocking
      const t1 = yield* store.createTask({
        swarmId: swarm.id,
        title: "Foundation API",
        description: "Very long description omitted by prompt context.",
      });
      const t2 = yield* store.createTask({
        swarmId: swarm.id,
        title: "Frontend wiring",
        blockedBy: ["task-1", "TASK-2"],
      });
      assert.deepEqual(t2.blockedBy, ["TASK-1"]);

      const unblockedBefore = yield* store.listNewlyUnblockedDependents(swarm.id, "TASK-1");
      assert.equal(unblockedBefore.length, 0);

      // Idempotent same-thread claim does not bump claimEpoch
      const claimed1 = yield* store.claimTask({
        swarmId: swarm.id,
        taskId: t1.key,
        threadId: threadA,
      });
      assert.equal(claimed1.claimEpoch, 1);
      const claimedAgain = yield* store.claimTask({
        swarmId: swarm.id,
        taskId: t1.key,
        threadId: threadA,
      });
      assert.equal(claimedAgain.claimEpoch, 1);

      // syncThreadWorktree updates active task worktree metadata
      const synced = yield* store.syncThreadWorktree({
        swarmId: swarm.id,
        threadId: threadA,
        branchName: "swarm/swm-1",
        worktreePath: "/tmp/wt-swm-1",
      });
      assert.equal(synced.length, 1);
      assert.equal(synced[0]?.branchName, "swarm/swm-1");

      yield* store.updateTask({ swarmId: swarm.id, taskId: t1.key, status: "done" });
      const unblockedAfter = yield* store.listNewlyUnblockedDependents(swarm.id, "TASK-1");
      assert.deepEqual(
        unblockedAfter.map((t) => t.key),
        ["TASK-2"],
      );

      // Pagination & prompt context
      for (let i = 1; i <= 5; i += 1) {
        yield* store.postBoardMessage({
          swarmId: swarm.id,
          channelId: generalChannel.id,
          authorThreadId: threadA,
          authorLabel: "Worker A",
          body: `Message ${i}`,
          notify: false,
        });
      }
      const msgPage = yield* store.listMessagesPage({
        swarmId: swarm.id,
        channelId: generalChannel.id,
        limit: 2,
      });
      assert.isTrue(msgPage.hasMore);
      assert.deepEqual(
        msgPage.messages.map((m) => m.body),
        ["Message 4", "Message 5"],
      );

      const tasksPage = yield* store.listTasksFiltered({
        swarmId: swarm.id,
        limit: 1,
        includeDescriptions: false,
      });
      assert.equal(tasksPage.totalCount, 2);
      assert.isTrue(tasksPage.hasMore);
      assert.equal(tasksPage.tasks[0]?.description, "");

      yield* store.recordOrchestratorDirectEdit(swarm.id);
      const promptCtx = yield* store.getSwarmPromptContext(swarm.id);
      assert.equal(promptCtx.tasks.length, 2);
      assert.equal(promptCtx.tasks.find((t) => t.key === "TASK-1")?.description, "");
      assert.equal(promptCtx.orchestratorDirectEditCount, 1);

      // Subscriptions
      const subCh = yield* store.subscribe({
        swarmId: swarm.id,
        threadId: threadB,
        kind: "channel",
        target: "#General",
        mode: "mentions",
        oneShot: false,
      });
      assert.equal(subCh.target, "general");
      assert.equal(subCh.mode, "mentions");
      const subTask = yield* store.subscribe({
        swarmId: swarm.id,
        threadId: threadC,
        kind: "task",
        target: "swm-2",
      });
      assert.equal(subTask.target, "SWM-2");
      assert.equal(subTask.oneShot, true);

      // Resource locks + FIFO waiters + lease expiry reclaim
      const t0 = IsoDateTime.make("2026-01-01T12:00:00.000Z");
      const lockA = yield* store.acquireLock({
        swarmId: swarm.id,
        resource: "Docker:Postgres",
        threadId: threadA,
        label: "Worker A",
        reason: "E2E migration test",
        leaseTtlMs: 60_000,
        nowIso: t0,
      });
      assert.isTrue(lockA.acquired);
      assert.equal(lockA.lock.resource, "docker:postgres");

      const lockB = yield* store.acquireLock({
        swarmId: swarm.id,
        resource: "docker:postgres",
        threadId: threadB,
        label: "Worker B",
        reason: "Playwright DB run",
        nowIso: IsoDateTime.make("2026-01-01T12:00:10.000Z"),
      });
      assert.isFalse(lockB.acquired);
      assert.isTrue(lockB.queued);
      assert.equal(lockB.lock.waiters.length, 1);

      const lockC = yield* store.acquireLock({
        swarmId: swarm.id,
        resource: "docker:postgres",
        threadId: threadC,
        label: "Worker C",
        nowIso: IsoDateTime.make("2026-01-01T12:00:15.000Z"),
      });
      assert.isFalse(lockC.acquired);
      assert.equal(lockC.lock.waiters.length, 2);

      const past = yield* store.createTask({ swarmId: swarm.id, title: "Earlier work" });
      yield* store.updateTask({
        swarmId: swarm.id,
        taskId: past.id,
        status: "done",
        assigneeThreadId: threadB,
      });
      yield* store.updateTask({
        swarmId: swarm.id,
        taskId: past.id,
        title: "Earlier work reviewed",
      });

      // Releasing A promotes B immediately
      const releasedA = yield* store.releaseLock({
        swarmId: swarm.id,
        resource: "docker:postgres",
        threadId: threadA,
        nowIso: IsoDateTime.make("2026-01-01T12:00:20.000Z"),
      });
      assert.isTrue(releasedA.released);
      assert.equal(releasedA.grantedTo?.threadId, threadB);
      assert.equal(releasedA.lock?.holderThreadId, threadB);
      assert.equal(releasedA.lock?.waiters.length, 1);

      const queuedTask = yield* store.createTask({
        swarmId: swarm.id,
        title: "Waiting for database",
      });
      yield* store.claimTask({
        swarmId: swarm.id,
        taskId: queuedTask.id,
        threadId: threadC,
        nowIso: t0,
      });
      const afterRestart = IsoDateTime.make("2026-01-01T12:06:00.000Z");
      yield* store.reclaimExpiredLeases(swarm.id, afterRestart);
      const competingClaim = store
        .claimTask({
          swarmId: swarm.id,
          taskId: queuedTask.id,
          threadId: threadA,
          nowIso: afterRestart,
        })
        .pipe(Effect.flip);
      assert.equal((yield* competingClaim).code, "claim_lost");
      assert.equal((yield* store.getTask(swarm.id, queuedTask.id)).assigneeThreadId, threadC);

      assert.equal(
        yield* store.renewLocksForThread({
          swarmId: swarm.id,
          threadId: threadB,
          nowIso: afterRestart,
        }),
        0,
      );
      const retry = yield* store.acquireLock({
        swarmId: swarm.id,
        resource: "docker:postgres",
        threadId: threadB,
        label: "B",
        nowIso: afterRestart,
      });
      assert.isTrue(retry.queued);
      assert.deepEqual(
        retry.lock.waiters.map((w) => w.threadId),
        [threadC, threadB],
      );
      // Expiring B's lease promotes C automatically
      const reclaimed = yield* store.reclaimExpiredLocks(
        swarm.id,
        IsoDateTime.make("2026-01-01T12:06:00.000Z"),
      );
      assert.equal(reclaimed.length, 1);
      assert.equal(reclaimed[0]?.grantedTo?.threadId, threadC);
      yield* store.reclaimExpiredLeases(swarm.id, afterRestart);
      assert.equal((yield* competingClaim).code, "claim_lost");
      yield* store.releaseLock({
        swarmId: swarm.id,
        resource: "docker:postgres",
        threadId: threadB,
        nowIso: afterRestart,
      });
      assert.equal((yield* store.getTask(swarm.id, queuedTask.id)).assigneeThreadId, threadC);

      // Releasing for thread C deletes the lock
      const releasedC = yield* store.releaseLocksForThread({
        swarmId: swarm.id,
        threadId: threadC,
        nowIso: IsoDateTime.make("2026-01-01T12:06:30.000Z"),
      });
      assert.equal(releasedC.length, 1);
      assert.equal(releasedC[0]?.grantedTo, null);
      assert.equal((yield* store.listLocks(swarm.id)).length, 0);

      const request = {
        swarmId: swarm.id,
        resource: "db",
        threadId: threadA,
        label: "A",
        nowIso: t0,
      };
      yield* store.acquireLock(request);
      yield* store.acquireLock({ ...request, threadId: threadB, label: "B" });
      yield* store.acquireLock({ ...request, nowIso: afterRestart });
      const cancelled = yield* store.releaseLock({ ...request, nowIso: afterRestart });
      assert.equal(cancelled.grantedTo?.threadId, threadB);
      assert.deepEqual(cancelled.lock?.waiters, []);

      // Cascade purge clears subscriptions & edit counts
      yield* store.purgeByRootThreadIds([rootThreadId]);
      assert.equal(yield* store.getOrchestratorDirectEditCount(swarm.id), 0);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "allocates W-N worker keys, and manages task softTimeoutMinutes & wrap-up timestamps",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const rootThreadId = ThreadId.make("thread-root-v21");
      const workerThreadA = ThreadId.make("thread-worker-v21-a");
      const workerThreadB = ThreadId.make("thread-worker-v21-b");

      const { swarm } = yield* store.createSwarm({
        rootThreadId,
        projectId: ProjectId.make("project-v21"),
        title: "Swarm v2.1 Store",
        limits: defaultLimits,
        heartbeatIntervalSec: 180,
      });

      assert.equal(yield* store.allocateWorkerKey(swarm.id), "W-1");
      assert.equal(yield* store.allocateWorkerKey(swarm.id), "W-2");

      const badTimeoutExit = yield* Effect.exit(
        store.createTask({
          swarmId: swarm.id,
          title: "Bad timeout",
          softTimeoutMinutes: 0,
        }),
      );
      assert.isTrue(Exit.isFailure(badTimeoutExit));

      const timedTask = yield* store.createTask({
        swarmId: swarm.id,
        title: "Research solver",
        softTimeoutMinutes: 20,
      });
      assert.equal(timedTask.softTimeoutMinutes, 20);
      assert.equal(timedTask.claimedAt, undefined);
      assert.equal(timedTask.concludeSentAt, undefined);

      const claimed = yield* store.claimTask({
        swarmId: swarm.id,
        taskId: timedTask.key,
        threadId: workerThreadA,
        nowIso: IsoDateTime.make("2026-01-01T10:10:00.000Z"),
      });
      assert.equal(claimed.claimedAt, IsoDateTime.make("2026-01-01T10:10:00.000Z"));
      assert.equal(claimed.concludeSentAt, undefined);

      yield* store.markTaskConcludeSent({
        swarmId: swarm.id,
        taskId: timedTask.id,
        sentAt: IsoDateTime.make("2026-01-01T10:30:00.000Z"),
      });
      const afterNudge = yield* store.getTask(swarm.id, timedTask.key);
      assert.equal(afterNudge.concludeSentAt, IsoDateTime.make("2026-01-01T10:30:00.000Z"));

      // Releasing resets claimedAt & concludeSentAt so a subsequent worker gets a fresh clock
      yield* store.releaseLeasesForThread({ swarmId: swarm.id, threadId: workerThreadA });
      const released = yield* store.getTask(swarm.id, timedTask.key);
      assert.equal(released.status, "open");
      assert.equal(released.claimedAt, undefined);
      assert.equal(released.concludeSentAt, undefined);

      const reclaimedClaim = yield* store.claimTask({
        swarmId: swarm.id,
        taskId: timedTask.key,
        threadId: workerThreadB,
        nowIso: IsoDateTime.make("2026-01-01T10:35:00.000Z"),
      });
      assert.equal(reclaimedClaim.claimedAt, IsoDateTime.make("2026-01-01T10:35:00.000Z"));
      assert.equal(reclaimedClaim.concludeSentAt, undefined);

      const clearedTimeout = yield* store.updateTask({
        swarmId: swarm.id,
        taskId: timedTask.key,
        softTimeoutMinutes: null,
      });
      assert.equal(clearedTimeout.softTimeoutMinutes, undefined);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "downsamples multi-day metric history while preserving all 241 recent 30s samples and the full 7-day span",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("thread-root-metrics-7d"),
        projectId: ProjectId.make("project-metrics-7d"),
        title: "Multi-day Metrics Swarm",
        limits: defaultLimits,
        heartbeatIntervalSec: 180,
      });

      const endMs = Date.parse("2026-01-08T00:00:00.000Z");
      const startMs = endMs - 7 * 24 * 60 * 60 * 1000;
      const recentStartMs = endMs - 2 * 60 * 60 * 1000;

      // Insert 300 historical points spanning days 0..6.9 plus all 241 inclusive 30s points in the last 2h.
      const historicalCount = 300;
      const historicalSpanMs = recentStartMs - 30_000 - startMs;
      const isoAt = (ms: number) => IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));
      for (let i = 0; i < historicalCount; i++) {
        const ts = startMs + Math.round((i * historicalSpanMs) / (historicalCount - 1));
        yield* store.appendMetricSample(swarm.id, {
          sampledAt: isoAt(ts),
          cpuPercent: (i % 80) + 10,
          memoryPercent: 40,
          providerWeeklyPercent: { codex: Math.min(100, Math.round((i / historicalCount) * 60)) },
        });
      }
      for (let i = 0; i <= 240; i++) {
        const ts = recentStartMs + i * 30_000;
        yield* store.appendMetricSample(swarm.id, {
          sampledAt: isoAt(ts),
          cpuPercent: 50 + (i % 20),
          memoryPercent: 45,
          providerWeeklyPercent: { codex: 60 + Math.round((i / 240) * 30) },
        });
      }

      const data = yield* store.listSwarmData(swarm.id);
      assert.equal(data.samples.length, 480);
      assert.equal(data.samples[0]?.sampledAt, isoAt(startMs));
      assert.equal(data.samples.at(-1)?.sampledAt, isoAt(endMs));
      const recentReturned = data.samples.filter((s) => Date.parse(s.sampledAt) >= recentStartMs);
      assert.equal(recentReturned.length, 241);
      const spanHours =
        (Date.parse(data.samples.at(-1)!.sampledAt) - Date.parse(data.samples[0]!.sampledAt)) /
        (60 * 60 * 1000);
      assert.equal(spanHours, 24 * 7);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "seeds #advisor after #general, enforces 1-level channel threads with reply summaries, and persists advisor runs",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const created = yield* store.createSwarm({
        rootThreadId: ThreadId.make("thread-root-advisor-threads"),
        projectId: ProjectId.make("project-advisor-threads"),
        title: "Advisor & Threading Swarm",
        limits: defaultLimits,
        heartbeatIntervalSec: 180,
      });
      const swarmId = created.swarm.id;
      assert.equal(created.generalChannel.name, "general");
      assert.equal(created.advisorChannel.name, "advisor");
      assert.equal(created.swarm.advisorIntervalSec, 7200);
      assert.isNotNull(created.swarm.nextAdvisorAt);

      yield* store.createChannel({ swarmId, name: "backend", description: "API notes" });
      const channels = yield* store.listChannels(swarmId);
      assert.deepEqual(
        channels.map((c) => c.name),
        ["general", "advisor", "backend"],
      );

      // Idempotent backfill returns existing #advisor without duplicating it.
      const ensured = yield* store.ensureAdvisorChannel(swarmId);
      assert.equal(ensured.id, created.advisorChannel.id);

      // 1-level threading: replying to a reply flattens to the top-level root message.
      const rootMsg = yield* store.postBoardMessage({
        swarmId,
        channelId: created.advisorChannel.id,
        authorThreadId: ThreadId.make("thread-advisor-1"),
        authorLabel: "Advisor",
        body: "Consider splitting the verification harness.",
      });
      const reply1 = yield* store.postBoardMessage({
        swarmId,
        channelId: created.advisorChannel.id,
        authorThreadId: created.swarm.rootThreadId,
        authorLabel: "Orchestrator",
        body: "Good call, scheduling TASK-4 next.",
        parentMessageId: rootMsg.id,
      });
      assert.equal(reply1.parentMessageId, rootMsg.id);

      const nestedReply = yield* store.postBoardMessage({
        swarmId,
        channelId: created.advisorChannel.id,
        authorThreadId: null,
        authorLabel: "User",
        body: "Agreed, let's keep it focused.",
        parentMessageId: reply1.id,
      });
      assert.equal(nestedReply.parentMessageId, rootMsg.id);

      // Top-level page includes replyCount, lastReplyAt, and unique participant labels.
      const page = yield* store.listMessagesPage({
        swarmId,
        channelId: created.advisorChannel.id,
        topLevelOnly: true,
      });
      assert.equal(page.messages.length, 1);
      assert.equal(page.messages[0]?.id, rootMsg.id);
      assert.equal(page.messages[0]?.replyCount, 2);
      assert.equal(page.messages[0]?.lastReplyAt, nestedReply.createdAt);
      assert.deepEqual(page.messages[0]?.replyParticipantLabels, ["Orchestrator", "User"]);

      // Thread read returns parent + chronological replies.
      const thread = yield* store.listThreadReplies({
        swarmId,
        parentMessageId: rootMsg.id,
      });
      assert.equal(thread.parent.id, rootMsg.id);
      assert.deepEqual(
        thread.replies.map((r) => r.id),
        [reply1.id, nestedReply.id],
      );

      // Advisor run lifecycle persistence.
      const run1 = yield* store.createAdvisorRun({
        swarmId,
        threadId: ThreadId.make("thread-advisor-1"),
        trigger: "scheduled",
      });
      assert.equal(run1.status, "running");
      const marked = yield* store.markAdvisorRunPosted({
        swarmId,
        threadId: ThreadId.make("thread-advisor-1"),
        messageId: rootMsg.id,
        summary: "Consider splitting the verification harness.",
      });
      assert.equal(marked?.outcome, "posted");
      assert.equal(marked?.postedMessageId, rootMsg.id);

      const completed = yield* store.completeAdvisorRun({
        swarmId,
        threadId: ThreadId.make("thread-advisor-1"),
        status: "completed",
        outcome: "posted",
        durationMs: 12_500,
      });
      assert.equal(completed?.status, "completed");
      assert.equal(completed?.outcome, "posted");
      assert.equal(completed?.durationMs, 12_500);

      const runs = yield* store.listAdvisorRuns(swarmId);
      assert.equal(runs.length, 1);
      assert.equal(runs[0]?.postedMessageId, rootMsg.id);

      // Even after 510 newer #general messages, listSwarmData retains #advisor advice + Orchestrator replies.
      for (let i = 0; i < 510; i++) {
        yield* store.postBoardMessage({
          swarmId,
          channelId: created.generalChannel.id,
          authorThreadId: null,
          authorLabel: "System",
          body: `Noise message ${i}`,
          notify: false,
        });
      }
      const dataAfter510 = yield* store.listSwarmData(swarmId);
      assert.isTrue(dataAfter510.messages.some((m) => m.id === rootMsg.id));
      assert.isTrue(dataAfter510.messages.some((m) => m.id === reply1.id));

      // listThreadParticipantThreadIds returns participants joining past the first 200 replies.
      const deepRoot = yield* store.postBoardMessage({
        swarmId,
        channelId: created.generalChannel.id,
        authorThreadId: ThreadId.make("thread-author-0"),
        authorLabel: "Worker-0",
        body: "Deep discussion root",
      });
      for (let i = 0; i < 205; i++) {
        yield* store.postBoardMessage({
          swarmId,
          channelId: created.generalChannel.id,
          parentMessageId: deepRoot.id,
          authorThreadId: ThreadId.make(i === 204 ? "thread-late-205" : "thread-author-0"),
          authorLabel: i === 204 ? "Late-Worker" : "Worker-0",
          body: `Reply ${i}`,
        });
      }
      const participants = yield* store.listThreadParticipantThreadIds(swarmId, deepRoot.id);
      assert.include(participants, ThreadId.make("thread-author-0"));
      assert.include(participants, ThreadId.make("thread-late-205"));
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "flattens legacy 3-level nested replies on migration and attaches new replies to the true root",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "board-nested-migrate-" });
        const dbPath = path.join(tmpDir, "boards.sqlite");

        // Seed a legacy database with a 3-level chain: root -> child -> grandchild.
        const rawClientLayer = NodeSqliteClient.layer({ filename: dbPath });
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const now = "1969-12-31T23:55:00.000Z";
          yield* sql.unsafe(`
            CREATE TABLE swarms (
              swarm_id TEXT PRIMARY KEY,
              root_thread_id TEXT NOT NULL UNIQUE,
              project_id TEXT NOT NULL,
              title TEXT NOT NULL,
              status TEXT NOT NULL,
              limits_json TEXT NOT NULL,
              heartbeat_interval_sec INTEGER NOT NULL DEFAULT 180,
              next_heartbeat_at TEXT,
              paused_providers_json TEXT NOT NULL DEFAULT '{}',
              completion_summary TEXT,
              next_task_seq INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            )
          `);
          yield* sql.unsafe(`
            CREATE TABLE board_channels (
              channel_id TEXT PRIMARY KEY,
              swarm_id TEXT NOT NULL,
              name TEXT NOT NULL,
              description TEXT,
              created_at TEXT NOT NULL
            )
          `);
          yield* sql.unsafe(`
            CREATE TABLE board_messages (
              message_id TEXT PRIMARY KEY,
              swarm_id TEXT NOT NULL,
              channel_id TEXT NOT NULL,
              parent_message_id TEXT,
              author_thread_id TEXT,
              author_label TEXT NOT NULL,
              body TEXT NOT NULL,
              notify INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL
            )
          `);
          yield* sql.unsafe(`
            CREATE TABLE board_tasks (
              task_id TEXT PRIMARY KEY,
              swarm_id TEXT NOT NULL,
              task_key TEXT NOT NULL,
              title TEXT NOT NULL,
              description TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL,
              priority TEXT NOT NULL DEFAULT 'medium',
              labels_json TEXT NOT NULL DEFAULT '[]',
              assignee_thread_id TEXT,
              lease_expires_at TEXT,
              claim_epoch INTEGER NOT NULL DEFAULT 0,
              branch_name TEXT,
              worktree_path TEXT,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            )
          `);
          yield* sql.unsafe(`
            CREATE TABLE swarm_metric_samples (
              sample_id TEXT PRIMARY KEY,
              swarm_id TEXT NOT NULL,
              sampled_at TEXT NOT NULL,
              cpu_percent REAL,
              memory_percent REAL NOT NULL,
              provider_weekly_percent_json TEXT NOT NULL DEFAULT '{}'
            )
          `);
          yield* sql`
            INSERT INTO swarms (swarm_id, root_thread_id, project_id, title, status, limits_json, created_at, updated_at)
            VALUES ('swarm-legacy-3lvl', 'thread-legacy-root', 'proj-legacy', 'Legacy', 'running', ${JSON.stringify(defaultLimits)}, ${now}, ${now})
          `;
          yield* sql`
            INSERT INTO board_channels (channel_id, swarm_id, name, description, created_at)
            VALUES ('ch-legacy', 'swarm-legacy-3lvl', 'general', NULL, ${now})
          `;
          yield* sql`
            INSERT INTO board_messages (message_id, swarm_id, channel_id, parent_message_id, author_thread_id, author_label, body, notify, created_at)
            VALUES
              ('m-root', 'swarm-legacy-3lvl', 'ch-legacy', NULL, NULL, 'User', 'Root', 0, '1969-12-31T23:00:00.000Z')
          `;
          // Seed 39 nested replies (40 levels total) to verify migration handles depth > 32.
          for (let i = 1; i <= 39; i++) {
            const id = `m-${i}`;
            const parent = i === 1 ? "m-root" : `m-${i - 1}`;
            const ts = IsoDateTime.make(
              DateTime.formatIso(
                DateTime.makeUnsafe(Date.parse("1969-12-31T23:00:00.000Z") + i * 1000),
              ),
            );
            yield* sql`
              INSERT INTO board_messages (message_id, swarm_id, channel_id, parent_message_id, author_thread_id, author_label, body, notify, created_at)
              VALUES (${id}, 'swarm-legacy-3lvl', 'ch-legacy', ${parent}, NULL, 'User', ${`Reply ${i}`}, 0, ${ts})
            `;
          }
        }).pipe(Effect.provide(rawClientLayer));

        // Opening via BoardSqlite.makeLayer runs the unlimited-depth recursive flattening migration.
        const migratedLayer = boardStoreLayer.pipe(
          Layer.provideMerge(BoardSqlite.makeLayer(dbPath)),
          Layer.provide(NodeCrypto.layer),
        );
        yield* Effect.gen(function* () {
          const store = yield* BoardStore;
          const swarmId = SwarmId.make("swarm-legacy-3lvl");
          const deepest = yield* store.getMessage(swarmId, "m-39");
          assert.equal(deepest.parentMessageId, "m-root");

          // Posting a new reply targeting m-39 also attaches to m-root.
          const newReply = yield* store.postBoardMessage({
            swarmId,
            channelId: "ch-legacy",
            parentMessageId: "m-39",
            authorLabel: "User",
            body: "Level 41 flattened to root",
          });
          assert.equal(newReply.parentMessageId, "m-root");

          const thread = yield* store.listThreadReplies({ swarmId, parentMessageId: "m-root" });
          assert.equal(thread.replies.length, 40);
          assert.equal(thread.replies[0]?.id, "m-1");
          assert.equal(thread.replies.at(-1)?.id, newReply.id);

          // latest=true returns the newest N replies in chronological order.
          const latestTwo = yield* store.listThreadReplies({
            swarmId,
            parentMessageId: "m-root",
            limit: 2,
            latest: true,
          });
          assert.deepEqual(
            latestTwo.replies.map((r) => r.id),
            ["m-39", newReply.id],
          );
          assert.equal(latestTwo.hasMore, true);
        }).pipe(Effect.provide(migratedLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
);

it.effect(
  "paginates timestamp-tied replies via composite cursor without skipping and keeps advisor snapshots bounded",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const { swarm } = yield* store.createSwarm({
        projectId: ProjectId.make("project-cursor"),
        rootThreadId: ThreadId.make("thread-root-cursor"),
        title: "Cursor & Bounded Snapshot Swarm",
        heartbeatIntervalSec: 300,
        limits: defaultSwarmLimits(),
      });
      const channels = yield* store.listChannels(swarm.id);
      const advisorChannel = channels.find((c) => c.name === "advisor")!;

      const advisorRun = yield* store.createAdvisorRun({
        swarmId: swarm.id,
        threadId: ThreadId.make("thread-advisor-cursor"),
        trigger: "scheduled",
      });
      const rootMsg = yield* store.postBoardMessage({
        swarmId: swarm.id,
        channelId: advisorChannel.id,
        authorThreadId: ThreadId.make("thread-advisor-cursor"),
        authorLabel: "Advisor",
        body: "Root advice post",
      });
      yield* store.completeAdvisorRun({
        swarmId: swarm.id,
        threadId: ThreadId.make("thread-advisor-cursor"),
        status: "completed",
        outcome: "posted",
        postedMessageId: rootMsg.id,
      });

      // Post 6 replies with the exact same timestamp (TestClock stays frozen at epoch).
      const postedIds: Array<string> = [];
      for (let i = 0; i < 6; i++) {
        const reply = yield* store.postBoardMessage({
          swarmId: swarm.id,
          channelId: advisorChannel.id,
          parentMessageId: rootMsg.id,
          authorThreadId: i === 5 ? swarm.rootThreadId : ThreadId.make(`thread-worker-${i}`),
          authorLabel: i === 5 ? "Orchestrator" : `Worker-${i}`,
          body: `Tied reply ${i}`,
        });
        postedIds.push(reply.id);
      }

      // Walk through all 6 tied replies using page size 2 via nextCursor (including afterSeq).
      const collected: Array<string> = [];
      let cursor: {
        readonly afterIso: string;
        readonly afterMessageId: string;
        readonly afterSeq?: number | undefined;
      } | null = null;
      const sql = yield* BoardSqlite.BoardSqlClient;
      for (let page = 0; page < 5; page++) {
        const res: Awaited<Effect.Success<ReturnType<typeof store.listThreadReplies>>> =
          yield* store.listThreadReplies({
            swarmId: swarm.id,
            parentMessageId: rootMsg.id,
            limit: 2,
            ...(cursor
              ? {
                  afterIso: cursor.afterIso,
                  afterMessageId: cursor.afterMessageId,
                  ...(cursor.afterSeq !== undefined ? { afterSeq: cursor.afterSeq } : {}),
                }
              : {}),
          });
        collected.push(...res.replies.map((r) => r.id));
        cursor = res.nextCursor;
        // Delete the page-1 cursor row before fetching page 2: afterSeq must still advance cleanly without repeating or skipping.
        if (page === 0 && cursor) {
          assert.isDefined(cursor.afterSeq);
          yield* sql`DELETE FROM board_messages WHERE swarm_id = ${swarm.id} AND message_id = ${cursor.afterMessageId}`;
        }
        if (!res.hasMore) break;
      }
      assert.deepEqual(collected, postedIds);
      assert.isNull(cursor);

      // Push rootMsg + its replies past the 500-message snapshot window by posting 510 newer #advisor messages.
      yield* TestClock.adjust(Duration.seconds(1));
      for (let i = 0; i < 510; i++) {
        yield* store.postBoardMessage({
          swarmId: swarm.id,
          channelId: advisorChannel.id,
          authorLabel: "User",
          body: `Newer advisor chatter ${i}`,
          notify: false,
        });
      }

      const data = yield* store.listSwarmData(swarm.id);
      const hydratedRun = data.advisorRuns?.find((r) => r.id === advisorRun.id);
      // 5 remaining replies after deleting the page-1 cursor row above.
      assert.equal(hydratedRun?.replyCount, 5);
      assert.equal(hydratedRun?.orchestratorReplied, true);
      // Snapshot messages stay bounded instead of pulling all historical Advisor reply bodies.
      assert.isFalse(data.messages.some((m) => m.parentMessageId === rootMsg.id));
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "sorts open tasks by priority (urgent -> high -> medium -> low) and normalizes legacy backlog rows",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const sql = yield* BoardSqlite.BoardSqlClient;
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("thread-root-prio"),
        projectId: ProjectId.make("proj-prio"),
        title: "Priority ordering swarm",
        limits: defaultLimits,
        heartbeatIntervalSec: 180,
      });

      const tLow = yield* store.createTask({
        swarmId: swarm.id,
        title: "Speculative idea",
        priority: "low",
      });
      const tMed = yield* store.createTask({
        swarmId: swarm.id,
        title: "Normal milestone",
        priority: "medium",
      });
      const tUrgent = yield* store.createTask({
        swarmId: swarm.id,
        title: "Active blocker",
        priority: "urgent",
      });
      const tHigh = yield* store.createTask({
        swarmId: swarm.id,
        title: "Top recon lead",
        priority: "high",
      });

      const openFiltered = yield* store.listTasksFiltered({
        swarmId: swarm.id,
        status: "open",
      });
      assert.deepEqual(
        openFiltered.tasks.map((t) => t.key),
        [tUrgent.key, tHigh.key, tMed.key, tLow.key],
      );

      const unfiltered = yield* store.listTasksFiltered({ swarmId: swarm.id });
      assert.deepEqual(
        unfiltered.tasks.map((t) => t.key),
        [tUrgent.key, tHigh.key, tMed.key, tLow.key],
      );

      yield* sql`UPDATE board_tasks SET status = 'backlog' WHERE task_id = ${tLow.id}`;
      const decoded = yield* store.getTask(swarm.id, tLow.key);
      assert.equal(decoded.status, "open");

      const tDep = yield* store.createTask({
        swarmId: swarm.id,
        title: "Wait for cancelled or missing",
        blockedBy: [tHigh.key, "TASK-999"],
      });
      assert.deepEqual(yield* store.listNewlyUnblockedDependents(swarm.id, tHigh.key), []);
      yield* store.updateTask({ swarmId: swarm.id, taskId: tHigh.id, status: "cancelled" });
      const unblockedByCancel = yield* store.listNewlyUnblockedDependents(swarm.id, tHigh.key);
      assert.deepEqual(
        unblockedByCancel.map((t) => t.key),
        [tDep.key],
      );

      // Reopening a claimed task to "open" clears assigneeThreadId and lease; marking "done" keeps assignee.
      const workerId = ThreadId.make("worker-reopen-test");
      const claimedUrgent = yield* store.claimTask({
        swarmId: swarm.id,
        taskId: tUrgent.id,
        threadId: workerId,
      });
      assert.equal(claimedUrgent.assigneeThreadId, workerId);
      const reopenedUrgent = yield* store.updateTask({
        swarmId: swarm.id,
        taskId: tUrgent.id,
        status: "open",
      });
      assert.isNull(reopenedUrgent.assigneeThreadId);
      assert.isNull(reopenedUrgent.leaseExpiresAt);

      yield* store.claimTask({
        swarmId: swarm.id,
        taskId: tMed.id,
        threadId: workerId,
      });
      const completedMed = yield* store.updateTask({
        swarmId: swarm.id,
        taskId: tMed.id,
        status: "done",
      });
      assert.equal(completedMed.assigneeThreadId, workerId);
      assert.isNull(completedMed.leaseExpiresAt);
    }).pipe(Effect.provide(makeTestLayer())),
);
