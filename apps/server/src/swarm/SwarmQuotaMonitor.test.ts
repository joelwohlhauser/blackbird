import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_DEFAULTS,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  SWARM_DASHBOARD_TAG,
  SWARM_RUNNING_TAG,
  type SwarmLimits,
  SwarmRequestError,
  ThreadId,
  defaultSwarmLimitsFromDefaults,
  swarmTagForId,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as BoardSqlite from "./BoardSqlite.ts";
import { BoardStore, layer as boardStoreLayer } from "./BoardStore.ts";
import { SwarmQuotaMonitor, layer as quotaMonitorLayer } from "./SwarmQuotaMonitor.ts";

const isSwarmRequestError = Schema.is(SwarmRequestError);

function makeProvider(input: {
  readonly id: string;
  readonly driver: string;
  readonly label: string;
  readonly weeklyPercent: number | null;
  readonly sessionPercent?: number | null;
  readonly resetsAt?: string | null;
  readonly enabled?: boolean;
  readonly status?: ServerProvider["status"];
}): ServerProvider {
  const windows = [
    ...(input.weeklyPercent === null
      ? []
      : [
          {
            id: "weekly",
            kind: "weekly" as const,
            label: "Weekly",
            usedPercent: input.weeklyPercent,
            resetsAt: input.resetsAt ?? "2026-01-10T00:00:00.000Z",
          },
        ]),
    ...(input.sessionPercent == null
      ? []
      : [
          {
            id: "session",
            kind: "session" as const,
            label: "5h",
            usedPercent: input.sessionPercent,
            resetsAt: "2026-01-03T18:00:00.000Z",
          },
        ]),
  ];
  return {
    instanceId: ProviderInstanceId.make(input.id),
    driver: ProviderDriverKind.make(input.driver),
    displayName: input.label,
    status: input.status ?? "ready",
    enabled: input.enabled ?? true,
    installed: true,
    availability: "available",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-03T12:00:00.000Z",
    version: "1.0.0",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits:
      windows.length === 0
        ? undefined
        : {
            checkedAt: "2026-01-03T12:00:00.000Z",
            windows,
          },
  };
}

function makeHarness(initial: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly hostCpu?: number | null;
  readonly hostMemUsedRatio?: number;
  readonly linuxCgroupActive?: boolean;
  readonly childThreads?: ReadonlyArray<{
    readonly threadId: ThreadId;
    readonly providerInstanceId: ProviderInstanceId;
    readonly queuedRunIds: ReadonlyArray<RunId>;
    readonly activeRunId?: RunId | null;
    readonly status?: string;
    readonly isDashboard?: boolean;
  }>;
}) {
  const providersRef = Ref.makeUnsafe(initial.providers);
  const hostRef = Ref.makeUnsafe({
    cpuUtilization: initial.hostCpu ?? 0.25,
    availableMemoryBytes: Math.round((1 - (initial.hostMemUsedRatio ?? 0.3)) * 16_000_000_000),
  });
  const cgroupRef = Ref.makeUnsafe(initial.linuxCgroupActive ?? false);
  const childThreadsRef = Ref.makeUnsafe(initial.childThreads ?? []);
  const dispatchesRef = Ref.makeUnsafe<Array<Record<string, unknown>>>([]);
  const interruptsRef = Ref.makeUnsafe<Array<ThreadId>>([]);
  const sendsRef = Ref.makeUnsafe<
    Array<{ readonly threadId: ThreadId; readonly mode: string; readonly text: string }>
  >([]);
  const swarmTagByIdRef = Ref.makeUnsafe<string>("");

  const layer = quotaMonitorLayer.pipe(
    Layer.provideMerge(boardStoreLayer),
    Layer.provideMerge(BoardSqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Ref.get(providersRef),
        refresh: () => Ref.get(providersRef),
        refreshInstance: () => Ref.get(providersRef),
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
        read: Ref.get(hostRef).pipe(
          Effect.map((h) => ({
            sampledAt: Date.parse("2026-01-03T12:00:00.000Z"),
            cpuUtilization: h.cpuUtilization,
            cpuCount: 8,
            totalMemoryBytes: 16_000_000_000,
            availableMemoryBytes: h.availableMemoryBytes,
          })),
        ),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        readShellSnapshot: () =>
          Effect.succeed(
            Effect.all([Ref.get(swarmTagByIdRef), Ref.get(childThreadsRef)]).pipe(
              Effect.map(([tag, children]) => ({
                schemaVersion: 1,
                snapshotSequence: 1,
                threads: children.map(
                  (c) =>
                    ({
                      id: c.threadId,
                      providerInstanceId: c.providerInstanceId,
                      activeRunId: c.activeRunId ?? null,
                      status: c.status ?? "idle",
                      tags: c.isDashboard ? [tag, SWARM_DASHBOARD_TAG] : [tag],
                    }) as unknown as OrchestrationV2ThreadShell,
                ),
                archivedThreads: [],
              })),
            ),
          ),
        getProjectThreadRecords: (input) =>
          Ref.get(childThreadsRef).pipe(
            Effect.map((children) => {
              const child = children.find((c) => c.threadId === input.threadId);
              return {
                runs: (child?.queuedRunIds ?? []).map(
                  (runId) => ({ id: runId, status: "queued" }) as unknown as OrchestrationV2Run,
                ),
              } as never;
            }),
          ),
        dispatch: (cmd) =>
          Ref.update(dispatchesRef, (arr) => [
            ...arr,
            cmd as unknown as Record<string, unknown>,
          ]).pipe(Effect.as({ sequence: 1 } as never)),
        interruptThread: (input) =>
          Ref.update(interruptsRef, (arr) => [...arr, input.threadId]).pipe(
            Effect.as({ type: "no_active_run" } as const),
          ),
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
        registerSwarmThread: () => Effect.void,
        unregisterSwarmThread: () => Effect.void,
        updateSwarmLimits: () => Effect.void,
        swarmSliceStatus: () =>
          Ref.get(cgroupRef).pipe(
            Effect.map((active) => ({
              sliceName: active ? "app-t3code-swarm-test.slice" : null,
              linuxCgroupActive: active,
            })),
          ),
      }),
    ),
  );

  return {
    layer,
    providersRef,
    hostRef,
    cgroupRef,
    childThreadsRef,
    dispatchesRef,
    interruptsRef,
    sendsRef,
    swarmTagByIdRef,
  };
}

it.effect(
  "enforces weekly soft/hard caps and blocked providers while keeping 5h session read-only",
  () => {
    const h = makeHarness({
      providers: [
        makeProvider({
          id: "codex",
          driver: "codex",
          label: "Codex",
          weeklyPercent: 66,
          sessionPercent: 90,
        }),
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 30,
          sessionPercent: 95,
        }),
        makeProvider({ id: "gemini", driver: "gemini", label: "Gemini", weeklyPercent: 10 }),
      ],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const limits: SwarmLimits = {
        ...defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
        providerQuotas: {
          codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
          claudeAgent: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
          gemini: { enabled: false, softLimitPercent: 65, hardLimitPercent: 70 },
        },
      };
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-1"),
        projectId: ProjectId.make("proj-1"),
        title: "Quota test",
        limits,
        heartbeatIntervalSec: 180,
      });

      const quotas = yield* monitor.getProviderQuotas(swarm);
      const codex = quotas.find((q) => q.providerInstanceId === "codex");
      const claude = quotas.find((q) => q.providerInstanceId === "claudeAgent");
      const gemini = quotas.find((q) => q.providerInstanceId === "gemini");

      assert.equal(codex?.state, "soft_limited");
      assert.equal(codex?.sessionUsedPercent, 90);
      // 5h session at 95% must NOT trigger soft/hard block when weekly is below soft cap.
      assert.equal(claude?.state, "ok");
      assert.equal(claude?.sessionUsedPercent, 95);
      assert.equal(gemini?.state, "blocked");

      const softExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("codex")),
      );
      assert.isTrue(Exit.isFailure(softExit));

      const blockedExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("gemini")),
      );
      assert.isTrue(Exit.isFailure(blockedExit));

      yield* monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("claudeAgent"));

      // Host CPU above swarm limit blocks spawn even when provider quota is ok.
      yield* Ref.set(h.hostRef, { cpuUtilization: 0.85, availableMemoryBytes: 12_000_000_000 });
      const cpuExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("claudeAgent")),
      );
      assert.isTrue(Exit.isFailure(cpuExit));
      if (Exit.isFailure(cpuExit)) {
        const err = cpuExit.cause.reasons
          .map((r) => (r._tag === "Fail" ? r.error : null))
          .find((e): e is SwarmRequestError => isSwarmRequestError(e));
        assert.equal(err?.code, "budget_exceeded");
      }
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "interrupts threads, cancels queued runs, releases leases on hard cap, and auto-resumes on weekly reset",
  () => {
    const childId = ThreadId.make("child-codex-1");
    const h = makeHarness({
      providers: [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 72 }),
      ],
      childThreads: [
        {
          threadId: childId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          queuedRunIds: [RunId.make("queued-1")],
        },
      ],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const rootThreadId = ThreadId.make("root-hard-cap");
      const limits: SwarmLimits = {
        compute: { maxCpuPercent: 50, maxMemoryPercent: 50 },
        providerQuotas: {
          codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
        },
        autoResumeOnReset: true,
      };

      const { swarm, initialTask } = yield* store.createSwarm({
        rootThreadId,
        projectId: ProjectId.make("proj-2"),
        title: "Hard cap enforcement",
        limits,
        heartbeatIntervalSec: 180,
        initialTaskTitle: "Task under lease",
      });
      yield* Ref.set(h.swarmTagByIdRef, swarmTagForId(swarm.id));
      yield* store.claimTask({
        swarmId: swarm.id,
        taskId: initialTask!.id,
        threadId: childId,
      });

      yield* monitor.evaluateNow();

      const pausedSwarm = yield* store.requireSwarm(swarm.id);
      assert.equal(pausedSwarm.status, "paused_budget");
      assert.equal(pausedSwarm.pausedProviders["codex"]?.reason, "hard_limit");
      assert.deepEqual(yield* Ref.get(h.interruptsRef), [childId]);
      const dispatches = yield* Ref.get(h.dispatchesRef);
      assert.isTrue(
        dispatches.some((d) => d.type === "queued-run.cancel" && d.runId === "queued-1"),
      );
      assert.isTrue(
        dispatches.some(
          (d) =>
            d.type === "thread.tag.set" &&
            d.threadId === rootThreadId &&
            d.tag === SWARM_RUNNING_TAG &&
            d.tagged === false,
        ),
      );

      const releasedTask = yield* store.getTask(swarm.id, initialTask!.id);
      assert.equal(releasedTask.status, "open");
      assert.equal(releasedTask.assigneeThreadId, null);

      // Weekly quota resets -> auto-resume wakes orchestrator with mode "auto" and restores running tag.
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "codex",
          driver: "codex",
          label: "Codex",
          weeklyPercent: 4,
          resetsAt: "2026-01-17T00:00:00.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();

      const resumedSwarm = yield* store.requireSwarm(swarm.id);
      assert.equal(resumedSwarm.status, "running");
      assert.deepEqual(resumedSwarm.pausedProviders, {});
      const afterResumeDispatches = yield* Ref.get(h.dispatchesRef);
      assert.isTrue(
        afterResumeDispatches.some(
          (d) =>
            d.type === "thread.tag.set" &&
            d.threadId === rootThreadId &&
            d.tag === SWARM_RUNNING_TAG &&
            d.tagged === true,
        ),
      );
      const sends = yield* Ref.get(h.sendsRef);
      assert.isTrue(sends.some((s) => s.threadId === rootThreadId && s.mode === "auto"));
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "excludes disabled registry providers from quotas and blocks unspecified enabled providers by default",
  () => {
    const h = makeHarness({
      providers: [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 12 }),
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 20,
        }),
        makeProvider({
          id: "pi",
          driver: "pi",
          label: "Pi",
          weeklyPercent: null,
          enabled: false,
          status: "disabled",
        }),
        makeProvider({
          id: "kiro",
          driver: "kiro",
          label: "Kiro",
          weeklyPercent: null,
          enabled: true,
          status: "disabled",
        }),
      ],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const limits = defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS, "codex");
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-filter-test"),
        projectId: ProjectId.make("proj-filter"),
        title: "Filter test",
        limits,
        heartbeatIntervalSec: 180,
      });

      const quotas = yield* monitor.getProviderQuotas(swarm);
      assert.deepEqual(
        quotas.map((q) => q.providerInstanceId),
        ["codex", "claudeAgent"],
      );
      assert.equal(quotas.find((q) => q.providerInstanceId === "codex")?.enabled, true);
      assert.equal(quotas.find((q) => q.providerInstanceId === "claudeAgent")?.enabled, false);
      assert.equal(quotas.find((q) => q.providerInstanceId === "claudeAgent")?.state, "blocked");

      yield* monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("codex"));
      const claudeExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("claudeAgent")),
      );
      assert.isTrue(Exit.isFailure(claudeExit));
      if (Exit.isFailure(claudeExit)) {
        const err = claudeExit.cause.reasons
          .map((r) => (r._tag === "Fail" ? r.error : null))
          .find((e): e is SwarmRequestError => isSwarmRequestError(e));
        assert.equal(err?.code, "provider_blocked");
      }
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "wakes orchestrator once on ok -> soft_limited transition and skips metric sampling when paused_user",
  () => {
    const h = makeHarness({
      providers: [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 66 }),
      ],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const rootThreadId = ThreadId.make("root-soft-wake");
      const limits: SwarmLimits = {
        compute: { maxCpuPercent: 80, maxMemoryPercent: 80 },
        providerQuotas: {
          codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 80 },
        },
        autoResumeOnReset: true,
      };
      const { swarm } = yield* store.createSwarm({
        rootThreadId,
        projectId: ProjectId.make("proj-soft"),
        title: "Soft limit wake",
        limits,
        heartbeatIntervalSec: 180,
      });

      // First evaluation crossing soft cap wakes orchestrator once.
      yield* monitor.evaluateNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 1);
      assert.include((yield* Ref.get(h.sendsRef))[0]?.text ?? "", "[Swarm Quota]");
      assert.equal((yield* store.listSwarmData(swarm.id)).samples.length, 1);

      // Repeated evaluation while still soft_limited does NOT duplicate the wake.
      yield* monitor.evaluateNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 1);

      // Recovery back to ok clears the latch, so crossing soft_limited later wakes again.
      yield* Ref.set(h.providersRef, [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 20 }),
      ]);
      yield* monitor.evaluateNow();
      yield* Ref.set(h.providersRef, [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 67 }),
      ]);
      yield* monitor.evaluateNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 2);

      // Paused_user skips metric sample writes.
      yield* store.updateSwarmState({ swarmId: swarm.id, status: "paused_user" });
      const samplesBeforePause = (yield* store.listSwarmData(swarm.id)).samples.length;
      yield* monitor.evaluateNow();
      const samplesAfterPause = (yield* store.listSwarmData(swarm.id)).samples.length;
      assert.equal(samplesAfterPause, samplesBeforePause);
      assert.equal((yield* Ref.get(h.sendsRef)).length, 2);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "bypasses host CPU spawn gate when Linux cgroup containment is active while keeping RAM checks strict",
  () => {
    const h = makeHarness({
      providers: [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 10 }),
      ],
      hostCpu: 0.88,
      hostMemUsedRatio: 0.3,
      linuxCgroupActive: true,
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const limits: SwarmLimits = {
        compute: { maxCpuPercent: 80, maxMemoryPercent: 80 },
        providerQuotas: {
          codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
        },
        autoResumeOnReset: true,
      };
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-cgroup"),
        projectId: ProjectId.make("proj-cgroup"),
        title: "Cgroup test",
        limits,
        heartbeatIntervalSec: 180,
      });

      // Cgroup slice enforces CPU cap directly -> spawn is allowed at 88% host CPU
      assert.isTrue(yield* monitor.canSpawnAny(swarm));
      yield* monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("codex"));

      // Memory cap remains strict even under Linux cgroup
      yield* Ref.set(h.hostRef, { cpuUtilization: 0.88, availableMemoryBytes: 1_500_000_000 });
      assert.isFalse(yield* monitor.canSpawnAny(swarm));
      const memExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("codex")),
      );
      assert.isTrue(Exit.isFailure(memExit));

      // Non-cgroup host still enforces CPU cap
      yield* Ref.set(h.hostRef, { cpuUtilization: 0.88, availableMemoryBytes: 12_000_000_000 });
      yield* Ref.set(h.cgroupRef, false);
      assert.isFalse(yield* monitor.canSpawnAny(swarm));
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("wakes orchestrator when a non-paused enabled provider resets weekly quota", () => {
  const h = makeHarness({
    providers: [
      makeProvider({
        id: "codex",
        driver: "codex",
        label: "Codex",
        weeklyPercent: 12,
        resetsAt: "2026-01-10T00:00:00.000Z",
      }),
      makeProvider({
        id: "claudeAgent",
        driver: "claudeAgent",
        label: "Claude",
        weeklyPercent: 48,
        resetsAt: "2026-01-05T00:00:00.000Z",
      }),
    ],
  });

  return Effect.gen(function* () {
    const store = yield* BoardStore;
    const monitor = yield* SwarmQuotaMonitor;
    const rootThreadId = ThreadId.make("root-reset-wake");
    const limits: SwarmLimits = {
      compute: { maxCpuPercent: 80, maxMemoryPercent: 80 },
      providerQuotas: {
        codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
        claudeAgent: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
      },
      autoResumeOnReset: true,
    };
    yield* store.createSwarm({
      rootThreadId,
      projectId: ProjectId.make("proj-reset"),
      title: "Non-paused reset test",
      limits,
      heartbeatIntervalSec: 180,
    });

    yield* monitor.evaluateNow();
    assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

    // Claude resets from 48% -> 0% with new resetsAt
    yield* Ref.set(h.providersRef, [
      makeProvider({
        id: "codex",
        driver: "codex",
        label: "Codex",
        weeklyPercent: 14,
        resetsAt: "2026-01-10T00:00:00.000Z",
      }),
      makeProvider({
        id: "claudeAgent",
        driver: "claudeAgent",
        label: "Claude",
        weeklyPercent: 0,
        resetsAt: "2026-01-12T00:00:00.000Z",
      }),
    ]);
    yield* monitor.evaluateNow();

    const sends = yield* Ref.get(h.sendsRef);
    assert.equal(sends.length, 1);
    assert.equal(sends[0]?.threadId, rootThreadId);
    assert.include(sends[0]?.text ?? "", "[Swarm Quota Reset]");
    assert.include(sends[0]?.text ?? "", "Claude");

    // Re-evaluating with same post-reset numbers does not re-wake
    yield* monitor.evaluateNow();
    assert.equal((yield* Ref.get(h.sendsRef)).length, 1);
  }).pipe(Effect.provide(h.layer));
});

it.effect(
  "sends 5-minute graceful wrap-up before halting running workers on hard cap (<99%), excludes dashboard thread, and halts >=99% immediately",
  () => {
    const runningChild = ThreadId.make("child-running-wrap");
    const dashboardChild = ThreadId.make("child-dashboard-hidden");
    const h = makeHarness({
      providers: [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 72 }),
      ],
      childThreads: [
        {
          threadId: runningChild,
          providerInstanceId: ProviderInstanceId.make("codex"),
          queuedRunIds: [RunId.make("queued-w")],
          activeRunId: RunId.make("active-w"),
          status: "running",
        },
        {
          threadId: dashboardChild,
          providerInstanceId: ProviderInstanceId.make("codex"),
          queuedRunIds: [],
          activeRunId: RunId.make("active-dash"),
          status: "running",
          isDashboard: true,
        },
      ],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const rootThreadId = ThreadId.make("root-wrap-cap");
      const limits: SwarmLimits = {
        compute: { maxCpuPercent: 80, maxMemoryPercent: 80 },
        providerQuotas: {
          codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
        },
        autoResumeOnReset: true,
      };
      const { swarm, initialTask } = yield* store.createSwarm({
        rootThreadId,
        projectId: ProjectId.make("proj-wrap"),
        title: "Grace wrap cap",
        limits,
        heartbeatIntervalSec: 180,
        initialTaskTitle: "Long run",
      });
      yield* Ref.set(h.swarmTagByIdRef, swarmTagForId(swarm.id));
      yield* store.claimTask({
        swarmId: swarm.id,
        taskId: initialTask!.id,
        threadId: runningChild,
      });

      yield* monitor.evaluateNow();

      // Queued run cancelled immediately; running child received wrap-up instead of immediate kill; dashboard untouched
      const dispatches = yield* Ref.get(h.dispatchesRef);
      assert.isTrue(
        dispatches.some((d) => d.type === "queued-run.cancel" && d.runId === "queued-w"),
      );
      assert.deepEqual(yield* Ref.get(h.interruptsRef), []);
      const sends = yield* Ref.get(h.sendsRef);
      assert.isTrue(
        sends.some((s) => s.threadId === runningChild && s.text.includes("[Swarm Wrap-Up]")),
      );
      assert.isFalse(sends.some((s) => s.threadId === dashboardChild));

      // After 5m grace window, running child is halted and lease released (dashboard remains untouched)
      yield* TestClock.adjust("5 minutes");
      assert.deepEqual(yield* Ref.get(h.interruptsRef), [runningChild]);
      const releasedTask = yield* store.getTask(swarm.id, initialTask!.id);
      assert.equal(releasedTask.status, "open");
      assert.equal(releasedTask.assigneeThreadId, null);

      // Reset, then hit >= 99%: running child halts immediately with zero grace period
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "codex",
          driver: "codex",
          label: "Codex",
          weeklyPercent: 0,
          resetsAt: "2026-01-17T00:00:00.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();
      yield* Ref.set(h.interruptsRef, []);
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "codex",
          driver: "codex",
          label: "Codex",
          weeklyPercent: 99,
          resetsAt: "2026-01-17T00:00:00.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();
      assert.deepEqual(yield* Ref.get(h.interruptsRef), [runningChild]);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "selects the highest-used sibling group bucket while keeping aggregate seven_day windows authoritative",
  () => {
    const siblingProvider: ServerProvider = {
      ...makeProvider({
        id: "antigravity",
        driver: "antigravity",
        label: "Antigravity",
        weeklyPercent: null,
      }),
      usageLimits: {
        checkedAt: "2026-01-03T12:00:00.000Z",
        windows: [
          {
            id: "group-a-session",
            kind: "session",
            label: "Group A · 5-hour",
            usedPercent: 0,
          },
          {
            id: "group-b-session",
            kind: "session",
            label: "Group B · 5-hour",
            usedPercent: 12,
            resetsAt: "2026-01-03T16:00:00.000Z",
          },
          {
            id: "group-a-weekly",
            kind: "weekly",
            label: "Group A · Weekly",
            usedPercent: 0,
          },
          {
            id: "group-b-weekly",
            kind: "weekly",
            label: "Group B · Weekly",
            usedPercent: 69,
            resetsAt: "2026-01-07T03:00:00.000Z",
          },
        ],
      },
    };
    const scopedProvider: ServerProvider = {
      ...makeProvider({
        id: "claudeAgent",
        driver: "claudeAgent",
        label: "Claude",
        weeklyPercent: null,
      }),
      usageLimits: {
        checkedAt: "2026-01-03T12:00:00.000Z",
        windows: [
          {
            id: "seven_day_sonnet",
            kind: "weekly",
            label: "Weekly · Sonnet",
            usedPercent: 95,
            resetsAt: "2026-01-07T03:00:00.000Z",
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 40,
            resetsAt: "2026-01-08T00:00:00.000Z",
          },
        ],
      },
    };
    const h = makeHarness({ providers: [siblingProvider, scopedProvider] });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const limits: SwarmLimits = {
        ...defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
        providerQuotas: {
          antigravity: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
          claudeAgent: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 },
        },
      };
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-multi-bucket"),
        projectId: ProjectId.make("proj-multi-bucket"),
        title: "Multi-bucket quota",
        limits,
        heartbeatIntervalSec: 180,
      });

      const quotas = yield* monitor.getProviderQuotas(swarm);
      const sibling = quotas.find((q) => q.providerInstanceId === "antigravity");
      const scoped = quotas.find((q) => q.providerInstanceId === "claudeAgent");

      assert.equal(sibling?.weeklyUsedPercent, 69);
      assert.equal(sibling?.weeklyResetsAt, "2026-01-07T03:00:00.000Z");
      assert.equal(sibling?.sessionUsedPercent, 12);
      assert.equal(sibling?.state, "soft_limited");

      const blockedExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("antigravity")),
      );
      assert.isTrue(Exit.isFailure(blockedExit));

      assert.equal(scoped?.weeklyUsedPercent, 40);
      assert.equal(scoped?.state, "ok");
      yield* monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("claudeAgent"));
    }).pipe(Effect.provide(h.layer));
  },
);
