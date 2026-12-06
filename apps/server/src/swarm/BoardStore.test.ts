import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_DEFAULTS,
  IsoDateTime,
  ProjectId,
  SWARM_BRIEF_MAX_CHARS,
  SwarmId,
  SwarmRequestError,
  ThreadId,
  defaultSwarmLimitsFromDefaults,
} from "@t3tools/contracts";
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
const defaultLimits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);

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

    const msg1 = yield* store.postMessage({
      swarmId: swarm.id,
      channelId: generalChannel.id,
      authorLabel: "User",
      body: "Focus on API correctness",
      notify: true,
    });
    const reply = yield* store.postMessage({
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
    assert.equal(data.channels.length, 2);
    assert.equal(data.messages.length, 2);
    assert.equal(data.comments.length, 1);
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
      return created.swarm.id;
    }).pipe(Effect.provide(fileLayer));

    const reloaded = yield* Effect.gen(function* () {
      const store = yield* BoardStore;
      return yield* store.listSwarmData(swarmId);
    }).pipe(Effect.provide(fileLayer));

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
      assert.equal(loaded.before.value.brief, "");
      assert.equal(loaded.before.value.dashboardHtml, null);
      assert.equal(loaded.before.value.dashboardUpdatedAt, null);
      assert.equal(loaded.before.value.dashboardUpdateCount, 0);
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
        yield* store.postMessage({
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

      // Expiring B's lease promotes C automatically
      const reclaimed = yield* store.reclaimExpiredLocks(
        swarm.id,
        IsoDateTime.make("2026-01-01T12:06:00.000Z"),
      );
      assert.equal(reclaimed.length, 1);
      assert.equal(reclaimed[0]?.grantedTo?.threadId, threadC);

      // Releasing for thread C deletes the lock
      const releasedC = yield* store.releaseLocksForThread({
        swarmId: swarm.id,
        threadId: threadC,
        nowIso: IsoDateTime.make("2026-01-01T12:06:30.000Z"),
      });
      assert.equal(releasedC.length, 1);
      assert.equal(releasedC[0]?.grantedTo, null);
      assert.equal((yield* store.listLocks(swarm.id)).length, 0);

      // Cascade purge clears subscriptions & edit counts
      yield* store.purgeByRootThreadIds([rootThreadId]);
      assert.equal(yield* store.getOrchestratorDirectEditCount(swarm.id), 0);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "allocates W-N worker keys, persists dashboard HTML/counts, and manages task softTimeoutMinutes & wrap-up timestamps",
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

      assert.equal(swarm.dashboardHtml, null);
      assert.equal(swarm.dashboardUpdatedAt, null);
      assert.equal(swarm.dashboardUpdateCount, 0);

      assert.equal(yield* store.allocateWorkerKey(swarm.id), "W-1");
      assert.equal(yield* store.allocateWorkerKey(swarm.id), "W-2");

      const d1 = yield* store.updateSwarmDashboard({
        swarmId: swarm.id,
        html: "<h1>Run 1</h1>",
        updatedAt: IsoDateTime.make("2026-01-01T10:00:00.000Z"),
        durationMs: 14_250,
      });
      assert.equal(d1.dashboardHtml, "<h1>Run 1</h1>");
      assert.equal(d1.dashboardUpdatedAt, IsoDateTime.make("2026-01-01T10:00:00.000Z"));
      assert.equal(d1.dashboardUpdateCount, 1);
      assert.equal(d1.dashboardLastDurationMs, 14_250);

      const d2 = yield* store.updateSwarmDashboard({
        swarmId: swarm.id,
        html: "<h1>Run 2</h1>",
        updatedAt: IsoDateTime.make("2026-01-01T10:06:00.000Z"),
        durationMs: 9_100,
      });
      assert.equal(d2.dashboardUpdateCount, 2);
      assert.equal(d2.dashboardLastDurationMs, 9_100);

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
      for (let i = 0; i < historicalCount; i++) {
        const ts = startMs + Math.round((i * historicalSpanMs) / (historicalCount - 1));
        yield* store.appendMetricSample(swarm.id, {
          sampledAt: IsoDateTime.make(new Date(ts).toISOString()),
          cpuPercent: (i % 80) + 10,
          memoryPercent: 40,
          providerWeeklyPercent: { codex: Math.min(100, Math.round((i / historicalCount) * 60)) },
        });
      }
      for (let i = 0; i <= 240; i++) {
        const ts = recentStartMs + i * 30_000;
        yield* store.appendMetricSample(swarm.id, {
          sampledAt: IsoDateTime.make(new Date(ts).toISOString()),
          cpuPercent: 50 + (i % 20),
          memoryPercent: 45,
          providerWeeklyPercent: { codex: 60 + Math.round((i / 240) * 30) },
        });
      }

      const data = yield* store.listSwarmData(swarm.id);
      assert.equal(data.samples.length, 480);
      assert.equal(data.samples[0]?.sampledAt, IsoDateTime.make(new Date(startMs).toISOString()));
      assert.equal(data.samples.at(-1)?.sampledAt, IsoDateTime.make(new Date(endMs).toISOString()));
      const recentReturned = data.samples.filter((s) => Date.parse(s.sampledAt) >= recentStartMs);
      assert.equal(recentReturned.length, 241);
      const spanHours =
        (Date.parse(data.samples.at(-1)!.sampledAt) - Date.parse(data.samples[0]!.sampledAt)) /
        (60 * 60 * 1000);
      assert.equal(spanHours, 24 * 7);
    }).pipe(Effect.provide(makeTestLayer())),
);
