import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_DEFAULTS,
  IsoDateTime,
  ProjectId,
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

import * as BoardSqlite from "./BoardSqlite.ts";
import { BoardStore, layer as boardStoreLayer } from "./BoardStore.ts";

const makeTestLayer = () =>
  boardStoreLayer.pipe(
    Layer.provideMerge(BoardSqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
  );

const isSwarmRequestError = Schema.is(SwarmRequestError);
const defaultLimits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS);

it.effect("createSwarm seeds #general and sequential SWM-N task keys", () =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const rootThreadId = ThreadId.make("thread-root-1");
    const projectId = ProjectId.make("project-1");

    const created = yield* store.createSwarm({
      rootThreadId,
      projectId,
      title: "Refactor auth",
      limits: defaultLimits,
      heartbeatIntervalSec: 180,
      initialTaskTitle: "Audit existing sessions",
    });

    assert.equal(created.swarm.status, "running");
    assert.equal(created.generalChannel.name, "general");
    assert.equal(created.initialTask?.key, "SWM-1");
    assert.equal(created.initialTask?.status, "open");

    const task2 = yield* store.createTask({
      swarmId: created.swarm.id,
      title: "Implement token refresh",
      priority: "high",
      labels: ["auth", "backend"],
    });
    assert.equal(task2.key, "SWM-2");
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
      sampledAt: IsoDateTime.make("2026-01-02T12:00:00.000Z"),
      cpuPercent: 44,
      memoryPercent: 38,
      providerWeeklyPercent: { "provider-1": 22 },
    });

    const data = yield* store.listSwarmData(swarm.id);
    assert.equal(data.channels.length, 2);
    assert.equal(data.messages.length, 2);
    assert.equal(data.comments.length, 1);
    // Older than 24h sample was pruned when adding the 2026-01-02 sample.
    assert.equal(data.samples.length, 1);
    assert.equal(data.samples[0]?.cpuPercent, 44);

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
