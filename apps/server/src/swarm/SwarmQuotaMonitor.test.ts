import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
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
  UsageLimitSourceId,
  type UsageLimitSourceSnapshot,
  defaultSwarmLimits,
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
import * as ServerSettings from "../serverSettings.ts";
import * as SwarmTurnQuota from "./SwarmTurnQuota.ts";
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
  readonly usageLimitSources?: ReadonlyArray<UsageLimitSourceSnapshot>;
  readonly hostCpu?: number | null;
  readonly hostMemUsedRatio?: number;
  readonly linuxCgroupActive?: boolean;
  readonly swarmCpuUsageMicros?: number | null;
  readonly swarmCpuCapacityCores?: number | null;
  readonly appliedMaxCpuPercent?: number | null;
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
  const usageLimitSourcesRef = Ref.makeUnsafe(initial.usageLimitSources ?? []);
  const hostRef = Ref.makeUnsafe({
    cpuUtilization: initial.hostCpu ?? 0.25,
    availableMemoryBytes: Math.round((1 - (initial.hostMemUsedRatio ?? 0.3)) * 16_000_000_000),
  });
  const cgroupRef = Ref.makeUnsafe(initial.linuxCgroupActive ?? false);
  const swarmCpuUsageMicrosRef = Ref.makeUnsafe<number | null>(initial.swarmCpuUsageMicros ?? null);
  const swarmCpuCapacityCoresRef = Ref.makeUnsafe<number | null>(
    initial.swarmCpuCapacityCores ?? null,
  );
  const appliedMaxCpuPercentRef = Ref.makeUnsafe<number | null>(
    initial.appliedMaxCpuPercent ?? null,
  );
  const childThreadsRef = Ref.makeUnsafe(initial.childThreads ?? []);
  const dispatchesRef = Ref.makeUnsafe<Array<Record<string, unknown>>>([]);
  const interruptsRef = Ref.makeUnsafe<Array<ThreadId>>([]);
  const sendsRef = Ref.makeUnsafe<
    Array<{ readonly threadId: ThreadId; readonly mode: string; readonly text: string }>
  >([]);
  const swarmTagByIdRef = Ref.makeUnsafe<string>("");

  const layer = Layer.merge(quotaMonitorLayer, SwarmTurnQuota.layer).pipe(
    Layer.provide(
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      }),
    ),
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
        current: Ref.get(usageLimitSourcesRef),
        ensureBurnRoute: (_sourceId, accountId) =>
          Ref.update(usageLimitSourcesRef, (sources) =>
            sources.map((source) => ({
              ...source,
              accounts: source.accounts.map((a) =>
                a.id === accountId
                  ? { ...a, models: ["example-model", "chosen/example-model"] }
                  : a,
              ),
            })),
          ),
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
        hold: () => Effect.void,
        wrap: ({ command, args }) => Effect.succeed({ command, args }),
        oomKilled: () => Effect.succeed(false),
        stop: () => Effect.void,
        kill: () => Effect.succeed(false),
        clear: () => Effect.void,
        registerSwarmThread: () => Effect.void,
        unregisterSwarmThread: () => Effect.void,
        updateSwarmLimits: () => Effect.void,
        swarmSliceStatus: () =>
          Effect.all([
            Ref.get(cgroupRef),
            Ref.get(swarmCpuUsageMicrosRef),
            Ref.get(swarmCpuCapacityCoresRef),
            Ref.get(appliedMaxCpuPercentRef),
          ]).pipe(
            Effect.map(([active, cpuUsageMicros, cpuCapacityCores, appliedMaxCpuPercent]) => ({
              sliceName: active ? "app-t3code-swarm-test.slice" : null,
              linuxCgroupActive: active,
              cpuUsageMicros,
              cpuCapacityCores,
              appliedMaxCpuPercent,
            })),
          ),
      }),
    ),
  );

  return {
    layer,
    providersRef,
    usageLimitSourcesRef,
    hostRef,
    cgroupRef,
    swarmCpuUsageMicrosRef,
    swarmCpuCapacityCoresRef,
    appliedMaxCpuPercentRef,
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
        ...defaultSwarmLimits(),
        providerQuotas: {
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
          claudeAgent: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
          gemini: {
            enabled: false,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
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

      const pausedExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(
          {
            ...swarm,
            pausedProviders: {
              claudeAgent: {
                reason: "hard_limit",
                resetsAt: null,
                pausedAt: swarm.createdAt,
              },
            },
          },
          ProviderInstanceId.make("claudeAgent"),
        ),
      );
      assert.isTrue(Exit.isFailure(pausedExit));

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
  "interrupts threads, cancels queued runs, releases leases on hard cap, and auto-resumes on weekly reset only for providers that opt in",
  () => {
    const childId = ThreadId.make("child-codex-1");
    const h = makeHarness({
      providers: [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 72 }),
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 75,
        }),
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
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
          claudeAgent: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: false,
          },
        },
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
      assert.equal(pausedSwarm.pausedProviders["claudeAgent"]?.reason, "hard_limit");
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
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 3,
          resetsAt: "2026-01-17T00:00:00.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();

      const resumedSwarm = yield* store.requireSwarm(swarm.id);
      assert.equal(resumedSwarm.status, "running");
      assert.deepEqual(Object.keys(resumedSwarm.pausedProviders), ["claudeAgent"]);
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
      const limits = defaultSwarmLimits("codex");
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

      const edited = {
        swarmId: swarm.id,
        limits: {
          ...limits,
          providerQuotas: {
            codex: {
              enabled: true,
              softLimitPercent: 10,
              hardLimitPercent: 70,
              autoResumeOnReset: true,
            },
            claudeAgent: {
              enabled: true,
              softLimitPercent: 15,
              hardLimitPercent: 80,
              autoResumeOnReset: true,
            },
          },
        },
      };
      yield* monitor.saveLimits(edited, false);
      yield* monitor.saveLimits(edited, false);
      const updates = yield* Ref.get(h.sendsRef);
      assert.lengthOf(updates, 1);
      assert.include(updates[0]!.text, "Updated quotas for codex, claudeAgent");
      assert.include(updates[0]!.text, "Soft quota threshold reached for Codex, Claude");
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
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 80,
            autoResumeOnReset: true,
          },
        },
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
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
        },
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
        codex: {
          enabled: true,
          softLimitPercent: 65,
          hardLimitPercent: 70,
          autoResumeOnReset: true,
        },
        claudeAgent: {
          enabled: true,
          softLimitPercent: 65,
          hardLimitPercent: 70,
          autoResumeOnReset: true,
        },
      },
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

it.effect("groups exhausted subscriptions until reset and ignores transient 429s", () => {
  const provider = ProviderInstanceId.make("codex");
  const h = makeHarness({
    providers: [makeProvider({ id: provider, driver: "codex", label: "Codex", weeklyPercent: 20 })],
  });
  return Effect.gen(function* () {
    const store = yield* BoardStore;
    const monitor = yield* SwarmQuotaMonitor;
    const { swarm } = yield* store.createSwarm({
      rootThreadId: ThreadId.make("root"),
      projectId: ProjectId.make("project"),
      title: "Quota",
      limits: defaultSwarmLimits(provider),
      heartbeatIntervalSec: 180,
    });
    const failure = {
      class: "usage_limit",
      code: "429",
      retryable: true,
      message: "429 Too Many Requests",
    } as const;
    assert.isFalse(
      yield* monitor.reportExhaustion(swarm.id, provider, ThreadId.make("first"), failure),
    );
    for (const id of ["first", "second"]) {
      const threadId = ThreadId.make(id);
      const task = yield* store.createTask({ swarmId: swarm.id, title: id });
      yield* store.claimTask({ swarmId: swarm.id, taskId: task.id, threadId });
      assert.isTrue(
        yield* monitor.reportExhaustion(swarm.id, provider, threadId, {
          ...failure,
          ...(id === "first"
            ? { code: "usageLimitExceeded" }
            : { message: "API key subscription quota exhausted, resets at 1970-01-01T00:10:00Z." }),
        }),
      );
    }
    yield* monitor.evaluateNow();
    const current = yield* store.requireSwarm(swarm.id);
    assert.deepEqual(current.pausedProviders[provider]?.affectedTaskKeys, ["TASK-1", "TASK-2"]);
    assert.equal((yield* Ref.get(h.sendsRef)).length, 1);
    assert.equal(
      (yield* monitor.checkSpawnAdmission(current, provider).pipe(Effect.flip)).code,
      "budget_exceeded",
    );
    yield* TestClock.adjust("5 minutes");
    yield* monitor.evaluateNow();
    assert.equal(
      (yield* store.requireSwarm(swarm.id)).pausedProviders[provider]?.resetsAt,
      "1970-01-01T00:10:00.000Z",
    );
    yield* TestClock.adjust("5 minutes");
    yield* monitor.evaluateNow();
    const recovered = yield* store.requireSwarm(swarm.id);
    yield* monitor.checkSpawnAdmission(recovered, provider);
    assert.equal(recovered.status, "running");
    assert.equal((yield* Ref.get(h.sendsRef)).length, 2);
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
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
        },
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
        ...defaultSwarmLimits(),
        providerQuotas: {
          antigravity: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
          claudeAgent: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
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

it.effect(
  "reads active gemini-weekly and gemini-5h Antigravity buckets even when 3p-* buckets sort first at 0%",
  () => {
    const antigravityProvider: ServerProvider = {
      ...makeProvider({
        id: "antigravity",
        driver: "antigravity",
        label: "Antigravity",
        weeklyPercent: null,
      }),
      usageLimits: {
        checkedAt: "2026-12-06T17:24:00.000Z",
        windows: [
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT models · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude and GPT models · Weekly",
            usedPercent: 0,
            windowDurationMins: 10080,
          },
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 39.1,
            resetsAt: "2026-12-06T17:54:07.000Z",
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini Models · Weekly",
            usedPercent: 31.3,
            resetsAt: "2026-12-12T21:54:07.000Z",
            windowDurationMins: 10080,
          },
        ],
      },
    };
    const h = makeHarness({ providers: [antigravityProvider] });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const limits: SwarmLimits = {
        ...defaultSwarmLimits(),
        providerQuotas: {
          antigravity: {
            enabled: true,
            softLimitPercent: 45,
            hardLimitPercent: 50,
            autoResumeOnReset: true,
          },
        },
      };
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-agy-buckets"),
        projectId: ProjectId.make("proj-agy-buckets"),
        title: "Antigravity bucket check",
        limits,
        heartbeatIntervalSec: 180,
      });

      const quotas = yield* monitor.getProviderQuotas(swarm);
      const agy = quotas.find((q) => q.providerInstanceId === "antigravity");
      assert.equal(agy?.weeklyUsedPercent, 31.3);
      assert.equal(agy?.weeklyResetsAt, "2026-12-12T21:54:07.000Z");
      assert.equal(agy?.sessionUsedPercent, 39.1);
      assert.equal(agy?.state, "ok");
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "prefers a fresher HTTP quotaAccount matched by providerInstanceId over a stale native Antigravity reading",
  () => {
    const antigravityProvider: ServerProvider = {
      ...makeProvider({
        id: "antigravity",
        driver: "antigravity",
        label: "Antigravity",
        weeklyPercent: null,
      }),
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      usageLimits: {
        checkedAt: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini Models · Weekly",
            usedPercent: 0,
            windowDurationMins: 10080,
          },
        ],
      },
    };
    const httpSource: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("http-quota-1"),
      kind: "http",
      label: "Quota endpoint",
      checkedAt: IsoDateTime.make("2026-12-06T12:15:00.000Z"),
      accounts: [],
      quotaAccounts: [
        {
          id: "other-provider",
          label: "Other Antigravity",
          providerInstanceId: ProviderInstanceId.make("antigravity-other"),
          windows: [
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini Models · Weekly",
              usedPercent: 99,
              resetsAt: IsoDateTime.make("2026-12-12T21:54:07.000Z"),
            },
          ],
        },
        {
          id: "main-antigravity",
          label: "Antigravity",
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          windows: [
            {
              id: "3p-weekly",
              kind: "weekly",
              label: "Claude and GPT models · Weekly",
              usedPercent: 0,
            },
            {
              id: "gemini-5h",
              kind: "session",
              label: "Gemini Models · 5-hour",
              usedPercent: 41.5,
              resetsAt: IsoDateTime.make("2026-12-06T17:00:00.000Z"),
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini Models · Weekly",
              usedPercent: 54.2,
              resetsAt: IsoDateTime.make("2026-12-12T21:54:07.000Z"),
            },
          ],
        },
      ],
    };
    const h = makeHarness({
      providers: [antigravityProvider],
      usageLimitSources: [httpSource],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const limits: SwarmLimits = {
        ...defaultSwarmLimits(),
        providerQuotas: {
          antigravity: {
            enabled: true,
            softLimitPercent: 45,
            hardLimitPercent: 50,
            autoResumeOnReset: true,
          },
        },
      };
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-agy-http"),
        projectId: ProjectId.make("proj-agy-http"),
        title: "Antigravity HTTP quota freshness check",
        limits,
        heartbeatIntervalSec: 180,
      });

      const quotas = yield* monitor.getProviderQuotas(swarm);
      const agy = quotas.find((q) => q.providerInstanceId === "antigravity");
      assert.equal(agy?.weeklyUsedPercent, 54.2);
      assert.equal(agy?.weeklyResetsAt, "2026-12-12T21:54:07.000Z");
      assert.equal(agy?.sessionUsedPercent, 41.5);
      assert.equal(agy?.state, "hard_limited");

      const spawnExit = yield* Effect.exit(
        monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("antigravity")),
      );
      assert.isTrue(Exit.isFailure(spawnExit));

      // When the direct native reading becomes newer than the HTTP reading, prefer direct.
      yield* Ref.set(h.providersRef, [
        {
          ...antigravityProvider,
          usageLimits: {
            checkedAt: IsoDateTime.make("2026-12-06T12:30:00.000Z"),
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                label: "Gemini Models · 5-hour",
                usedPercent: 12,
                windowDurationMins: 300,
              },
              {
                id: "gemini-weekly",
                kind: "weekly",
                label: "Gemini Models · Weekly",
                usedPercent: 18.5,
                resetsAt: IsoDateTime.make("2026-12-13T00:00:00.000Z"),
                windowDurationMins: 10080,
              },
            ],
          },
        },
      ]);
      const refreshedQuotas = yield* monitor.getProviderQuotas(swarm);
      const refreshedAgy = refreshedQuotas.find((q) => q.providerInstanceId === "antigravity");
      assert.equal(refreshedAgy?.weeklyUsedPercent, 18.5);
      assert.equal(refreshedAgy?.sessionUsedPercent, 12);
      assert.equal(refreshedAgy?.state, "ok");

      // A newer HTTP session-only reading updates session pacing while preserving direct weekly.
      yield* Ref.set(h.usageLimitSourcesRef, [
        {
          ...httpSource,
          checkedAt: IsoDateTime.make("2026-12-06T12:40:00.000Z"),
          quotaAccounts: [
            {
              id: "main-antigravity",
              label: "Antigravity",
              providerInstanceId: ProviderInstanceId.make("antigravity"),
              windows: [
                {
                  id: "gemini-5h",
                  kind: "session",
                  label: "Gemini Models · 5-hour",
                  usedPercent: 87,
                  resetsAt: IsoDateTime.make("2026-12-06T17:00:00.000Z"),
                },
              ],
            },
          ],
        },
      ]);
      const sessionUpdatedQuotas = yield* monitor.getProviderQuotas(swarm);
      const sessionUpdatedAgy = sessionUpdatedQuotas.find(
        (q) => q.providerInstanceId === "antigravity",
      );
      assert.equal(sessionUpdatedAgy?.weeklyUsedPercent, 18.5);
      assert.equal(sessionUpdatedAgy?.sessionUsedPercent, 87);
      assert.equal(sessionUpdatedAgy?.state, "ok");
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "matches cliproxy hub accounts strictly without leaking rejected or ambiguous workspaces",
  () => {
    const workspaceA: ServerProvider = {
      ...makeProvider({
        id: "codex-a",
        driver: "codex",
        label: "Codex A",
        weeklyPercent: null,
      }),
      auth: { status: "authenticated", email: "dev@example.com", workspaceId: "ws-a" },
    };
    const ambiguousCodex: ServerProvider = {
      ...makeProvider({
        id: "codex-ambiguous",
        driver: "codex",
        label: "Codex Ambiguous",
        weeklyPercent: null,
      }),
      auth: { status: "authenticated", email: "shared@example.com" },
    };
    const cliproxySource: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("cliproxy-1"),
      kind: "cliproxy",
      label: "CLIProxy",
      checkedAt: IsoDateTime.make("2026-12-06T12:15:00.000Z"),
      accounts: [
        {
          id: "codex-ws-b.json",
          driver: ProviderDriverKind.make("codex"),
          email: "dev@example.com",
          workspaceId: "ws-b",
          usageLimits: {
            checkedAt: IsoDateTime.make("2026-12-06T12:15:00.000Z"),
            windows: [
              {
                id: "weekly",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 99,
                resetsAt: IsoDateTime.make("2026-12-12T00:00:00.000Z"),
              },
            ],
          },
        },
        {
          id: "codex-shared-1.json",
          driver: ProviderDriverKind.make("codex"),
          email: "shared@example.com",
          workspaceId: "ws-1",
          usageLimits: {
            checkedAt: IsoDateTime.make("2026-12-06T12:15:00.000Z"),
            windows: [
              {
                id: "weekly",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 95,
                resetsAt: IsoDateTime.make("2026-12-12T00:00:00.000Z"),
              },
            ],
          },
        },
        {
          id: "codex-shared-2.json",
          driver: ProviderDriverKind.make("codex"),
          email: "shared@example.com",
          workspaceId: "ws-2",
          usageLimits: {
            checkedAt: IsoDateTime.make("2026-12-06T12:15:00.000Z"),
            unavailable: {
              reason: "probeFailed",
              message: "Temporary error",
            },
            windows: [],
          },
        },
      ],
    };
    const h = makeHarness({
      providers: [workspaceA, ambiguousCodex],
      usageLimitSources: [cliproxySource],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const limits: SwarmLimits = {
        ...defaultSwarmLimits(),
        providerQuotas: {
          "codex-a": {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
          "codex-ambiguous": {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
        },
      };
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-ws-isolation"),
        projectId: ProjectId.make("proj-ws-isolation"),
        title: "Workspace isolation check",
        limits,
        heartbeatIntervalSec: 180,
      });

      const quotas = yield* monitor.getProviderQuotas(swarm);
      const codexA = quotas.find((q) => q.providerInstanceId === "codex-a");
      const codexAmb = quotas.find((q) => q.providerInstanceId === "codex-ambiguous");
      assert.equal(codexA?.weeklyUsedPercent, null);
      assert.equal(codexA?.state, "ok");
      assert.equal(codexAmb?.weeklyUsedPercent, null);
      assert.equal(codexAmb?.state, "ok");
      yield* monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("codex-a"));
      yield* monitor.checkSpawnAdmission(swarm, ProviderInstanceId.make("codex-ambiguous"));

      // Even when the provider has an older direct reading, an ambiguous workspace with one failed
      // probe must not overwrite it with the surviving workspace's 95% reading.
      yield* Ref.set(h.providersRef, [
        workspaceA,
        {
          ...ambiguousCodex,
          usageLimits: {
            checkedAt: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
            windows: [
              {
                id: "weekly",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 20,
                resetsAt: IsoDateTime.make("2026-12-12T00:00:00.000Z"),
              },
            ],
          },
        },
      ]);
      const directPreservedQuotas = yield* monitor.getProviderQuotas(swarm);
      const directPreserved = directPreservedQuotas.find(
        (q) => q.providerInstanceId === "codex-ambiguous",
      );
      assert.equal(directPreserved?.weeklyUsedPercent, 20);
      assert.equal(directPreserved?.state, "ok");

      // A newer CLIProxy reading with a shared email and no workspaceId must not overwrite either
      // enabled provider when those two providers belong to different workspaces.
      const dualWorkspace1: ServerProvider = {
        ...makeProvider({
          id: "codex-dual-1",
          driver: "codex",
          label: "Codex Dual 1",
          weeklyPercent: 20,
        }),
        auth: { status: "authenticated", email: "dual@example.com", workspaceId: "ws-dual-1" },
        usageLimits: {
          checkedAt: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
          windows: [
            {
              id: "weekly",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 20,
              resetsAt: IsoDateTime.make("2026-12-12T00:00:00.000Z"),
            },
          ],
        },
      };
      const dualWorkspace2: ServerProvider = {
        ...makeProvider({
          id: "codex-dual-2",
          driver: "codex",
          label: "Codex Dual 2",
          weeklyPercent: 45,
        }),
        auth: { status: "authenticated", email: "dual@example.com", workspaceId: "ws-dual-2" },
        usageLimits: {
          checkedAt: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
          windows: [
            {
              id: "weekly",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 45,
              resetsAt: IsoDateTime.make("2026-12-12T00:00:00.000Z"),
            },
          ],
        },
      };
      yield* Ref.set(h.providersRef, [dualWorkspace1, dualWorkspace2]);
      yield* Ref.set(h.usageLimitSourcesRef, [
        {
          id: UsageLimitSourceId.make("cliproxy-dual"),
          kind: "cliproxy",
          label: "CLIProxy",
          checkedAt: IsoDateTime.make("2026-12-06T12:20:00.000Z"),
          accounts: [
            {
              id: "codex-dual-no-ws.json",
              driver: ProviderDriverKind.make("codex"),
              email: "dual@example.com",
              usageLimits: {
                checkedAt: IsoDateTime.make("2026-12-06T12:20:00.000Z"),
                windows: [
                  {
                    id: "weekly",
                    kind: "weekly",
                    label: "Weekly",
                    usedPercent: 95,
                    resetsAt: IsoDateTime.make("2026-12-12T00:00:00.000Z"),
                  },
                ],
              },
            },
          ],
        },
      ]);
      const { swarm: dualSwarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-dual-ws"),
        projectId: ProjectId.make("proj-dual-ws"),
        title: "Dual workspace check",
        limits: {
          ...defaultSwarmLimits(),
          providerQuotas: {
            "codex-dual-1": {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              autoResumeOnReset: true,
            },
            "codex-dual-2": {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              autoResumeOnReset: true,
            },
          },
        },
        heartbeatIntervalSec: 180,
      });
      const dualQuotas = yield* monitor.getProviderQuotas(dualSwarm);
      const q1 = dualQuotas.find((q) => q.providerInstanceId === "codex-dual-1");
      const q2 = dualQuotas.find((q) => q.providerInstanceId === "codex-dual-2");
      assert.equal(q1?.weeklyUsedPercent, 20);
      assert.equal(q1?.state, "ok");
      assert.equal(q2?.weeklyUsedPercent, 45);
      assert.equal(q2?.state, "ok");
      yield* monitor.checkSpawnAdmission(dualSwarm, ProviderInstanceId.make("codex-dual-1"));
      yield* monitor.checkSpawnAdmission(dualSwarm, ProviderInstanceId.make("codex-dual-2"));
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "computes swarmCpuPercent from cgroup usage_usec deltas, persists samples, and handles resets",
  () => {
    const h = makeHarness({
      providers: [
        makeProvider({ id: "codex", driver: "codex", label: "Codex", weeklyPercent: 10 }),
      ],
      hostCpu: 0.92,
      linuxCgroupActive: true,
      swarmCpuUsageMicros: 100_000_000,
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-swarm-cpu"),
        projectId: ProjectId.make("proj-swarm-cpu"),
        title: "Swarm CPU delta check",
        limits: {
          ...defaultSwarmLimits(),
          compute: { maxCpuPercent: 80, maxMemoryPercent: 80 },
          providerQuotas: {
            codex: {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              autoResumeOnReset: true,
            },
          },
        },
        heartbeatIntervalSec: 180,
      });

      // First sample records the baseline usage_usec.
      yield* monitor.evaluateNow();
      const firstCompute = yield* monitor.getComputeState(swarm);
      assert.equal(firstCompute.cpuPercent, 92);
      assert.equal(firstCompute.swarmCpuPercent, null);

      // Advance 30s with +192s CPU time across 8 cores = 192 / (30 * 8) = 80.0%.
      yield* TestClock.adjust("30 seconds");
      yield* Ref.set(h.swarmCpuUsageMicrosRef, 292_000_000);
      yield* monitor.evaluateNow();

      const secondCompute = yield* monitor.getComputeState(swarm);
      assert.equal(secondCompute.swarmCpuPercent, 80);

      // Persisted metric samples include both whole-host CPU % and swarm cgroup CPU %.
      const persisted = yield* store.listSwarmData(swarm.id);
      assert.equal(persisted.samples.at(-1)?.cpuPercent, 92);
      assert.equal(persisted.samples.at(-1)?.swarmCpuPercent, 80);

      // A sub-1s read reuses the last stable reading instead of computing noisy micro-deltas.
      yield* TestClock.adjust("200 millis");
      yield* Ref.set(h.swarmCpuUsageMicrosRef, 293_600_000);
      const subSecond = yield* monitor.getComputeState(swarm);
      assert.equal(subSecond.swarmCpuPercent, 80);

      // Even within 1s, a counter decrease (slice recreation) resets immediately instead of reusing.
      yield* TestClock.adjust("200 millis");
      yield* Ref.set(h.swarmCpuUsageMicrosRef, 5_000_000);
      const afterFastRestart = yield* monitor.getComputeState(swarm);
      assert.equal(afterFastRestart.swarmCpuPercent, null);

      // Fractional ancestor capacity (1.5 cores): 80% cap = 1.2 cores = 12s over 10s -> 80.0%.
      yield* Ref.set(h.swarmCpuCapacityCoresRef, 1.5);
      yield* TestClock.adjust("10 seconds");
      yield* Ref.set(h.swarmCpuUsageMicrosRef, 17_000_000);
      const fractional = yield* monitor.getComputeState(swarm);
      assert.equal(fractional.swarmCpuPercent, 80);

      // A concurrent tighter swarm (50%) lowers effectiveMaxCpuPercent for both while keeping each swarm's own cap.
      const { swarm: tighterSwarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-swarm-cpu-tighter"),
        projectId: ProjectId.make("proj-swarm-cpu-tighter"),
        title: "Tighter swarm",
        limits: {
          ...defaultSwarmLimits(),
          compute: { maxCpuPercent: 50, maxMemoryPercent: 80 },
          providerQuotas: {
            codex: {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              autoResumeOnReset: true,
            },
          },
        },
        heartbeatIntervalSec: 180,
      });
      const sharedCompute = yield* monitor.getComputeState(swarm);
      assert.equal(sharedCompute.maxCpuPercent, 80);
      assert.equal(sharedCompute.effectiveMaxCpuPercent, 50);

      // Once the tighter swarm completes, neither the active swarm nor viewing the completed
      // swarm's panel folds the ended 50% cap back into the active slice's effective cap.
      yield* store.updateSwarmState({ swarmId: tighterSwarm.id, status: "completed" });
      const afterTighterCompleted = yield* monitor.getComputeState(swarm);
      assert.equal(afterTighterCompleted.effectiveMaxCpuPercent, 80);
      const completedPanelCompute = yield* monitor.getComputeState(
        yield* store.requireSwarm(tighterSwarm.id),
      );
      assert.equal(completedPanelCompute.maxCpuPercent, 50);
      assert.equal(completedPanelCompute.effectiveMaxCpuPercent, 80);

      // When AgentScope reports the applied slice cap directly, that single source wins.
      yield* Ref.set(h.appliedMaxCpuPercentRef, 65);
      const fromSlice = yield* monitor.getComputeState(swarm);
      assert.equal(fromSlice.effectiveMaxCpuPercent, 65);

      // Unloaded slice clears the cached baseline cleanly.
      yield* Ref.set(h.swarmCpuUsageMicrosRef, null);
      const unloaded = yield* monitor.getComputeState(swarm);
      assert.equal(unloaded.swarmCpuPercent, null);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "ignores minor resetsAt timestamp jitter and small usage dips while still detecting real weekly resets and limit raises",
  () => {
    const rootThreadId = ThreadId.make("root-jitter-1");
    const projectId = ProjectId.make("proj-jitter-1");
    const h = makeHarness({
      providers: [
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 80,
          resetsAt: "2026-01-10T00:00:00.000Z",
        }),
      ],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const { swarm } = yield* store.createSwarm({
        rootThreadId,
        projectId,
        title: "Reset Jitter Swarm",
        limits: {
          ...defaultSwarmLimits(),
          providerQuotas: {
            claudeAgent: {
              enabled: true,
              softLimitPercent: 85,
              hardLimitPercent: 90,
              autoResumeOnReset: false,
            },
          },
        },
        heartbeatIntervalSec: 180,
      });

      yield* monitor.evaluateNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

      // 1-second timestamp drift + 1% dip (80% -> 79%) must not fire [Swarm Quota Reset].
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 79,
          resetsAt: "2026-01-10T00:00:01.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

      // Even a larger timestamp drift without a meaningful usage drop must not fire a reset.
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 78,
          resetsAt: "2026-01-10T03:00:00.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();
      assert.equal((yield* Ref.get(h.sendsRef)).length, 0);

      // Real weekly reset (+7d and meaningful drop 78% -> 12%) fires [Swarm Quota Reset].
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 12,
          resetsAt: "2026-01-17T03:00:00.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();
      const afterReset = yield* Ref.get(h.sendsRef);
      assert.equal(afterReset.length, 1);
      assert.include(afterReset[0]?.text ?? "", "[Swarm Quota Reset]");

      // Hard-cap pause with autoResumeOnReset=false must NOT clear when usage data is temporarily missing (null/null).
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 91,
          resetsAt: "2026-01-17T03:00:00.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();
      assert.isDefined((yield* store.requireSwarm(swarm.id)).pausedProviders.claudeAgent);

      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: null,
          resetsAt: null,
        }),
      ]);
      yield* monitor.evaluateNow();
      assert.isDefined((yield* store.requireSwarm(swarm.id)).pausedProviders.claudeAgent);

      // Raising the limit still clears the pause even if resetsAt jitters by 2s.
      yield* store.updateSwarmLimits({
        swarmId: swarm.id,
        limits: {
          ...defaultSwarmLimits(),
          providerQuotas: {
            claudeAgent: {
              enabled: true,
              softLimitPercent: 92,
              hardLimitPercent: 95,
              autoResumeOnReset: false,
            },
          },
        },
      });
      yield* Ref.set(h.providersRef, [
        makeProvider({
          id: "claudeAgent",
          driver: "claudeAgent",
          label: "Claude",
          weeklyPercent: 91,
          resetsAt: "2026-01-17T03:00:02.000Z",
        }),
      ]);
      yield* monitor.evaluateNow();
      const afterRaise = yield* store.requireSwarm(swarm.id);
      assert.isUndefined(afterRaise.pausedProviders.claudeAgent);
      assert.equal(afterRaise.status, "running");
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("limits an instance sent to a hub by the pool of accounts the hub routes", () => {
  const hubAccount = (id: string, usedPercent: number, resetsAt: string) => ({
    id,
    driver: ProviderDriverKind.make("codex"),
    usageLimits: {
      checkedAt: IsoDateTime.make("2026-12-06T12:15:00.000Z"),
      windows: [
        {
          id: "weekly",
          kind: "weekly" as const,
          label: "Weekly",
          usedPercent,
          resetsAt: IsoDateTime.make(resetsAt),
        },
      ],
    },
  });
  const ownLogin = makeProvider({
    id: "codex-proxy",
    driver: "codex",
    label: "Codex",
    weeklyPercent: 95,
  });
  const h = makeHarness({
    providers: [
      {
        ...ownLogin,
        auth: {
          status: "authenticated",
          email: "own@example.com",
          endpoint: "http://hub.example.test:8317",
        },
        usageLimits: { ...ownLogin.usageLimits!, checkedAt: "2026-12-06T12:16:00.000Z" },
      },
    ],
    usageLimitSources: [
      {
        id: UsageLimitSourceId.make("cliproxy-hub"),
        kind: "cliproxy",
        label: "Hub",
        origin: "http://hub.example.test:8317",
        checkedAt: IsoDateTime.make("2026-12-06T12:15:00.000Z"),
        accounts: [
          hubAccount("codex-a.json", 80, "2026-12-12T00:30:00.000Z"),
          hubAccount("codex-b.json", 60, "2026-12-12T00:00:00.000Z"),
        ],
      },
    ],
  });

  return Effect.gen(function* () {
    const store = yield* BoardStore;
    const monitor = yield* SwarmQuotaMonitor;
    const { swarm } = yield* store.createSwarm({
      rootThreadId: ThreadId.make("root-hub-pool"),
      projectId: ProjectId.make("proj-hub-pool"),
      title: "Hub pool",
      limits: {
        ...defaultSwarmLimits(),
        providerQuotas: {
          "codex-proxy": {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
        },
      },
      heartbeatIntervalSec: 180,
    });

    const quota = (yield* monitor.getProviderQuotas(swarm)).find(
      (q) => q.providerInstanceId === "codex-proxy",
    );
    assert.equal(quota?.weeklyUsedPercent, 70);
    assert.equal(quota?.weeklyResetsAt, "2026-12-12T00:30:00.000Z");
    assert.equal(quota?.state, "hard_limited");

    yield* Ref.set(h.usageLimitSourcesRef, [
      {
        id: UsageLimitSourceId.make("cliproxy-hub"),
        kind: "cliproxy",
        label: "Hub",
        origin: "http://hub.example.test:8317",
        checkedAt: IsoDateTime.make("2026-12-06T12:20:00.000Z"),
        accounts: [
          {
            ...hubAccount("codex-a.json", 85, "2026-12-12T00:30:00.000Z"),
            usageLimits: {
              ...hubAccount("codex-a.json", 85, "2026-12-12T00:30:00.000Z").usageLimits,
              checkedAt: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
            },
          },
          {
            id: "codex-b.json",
            driver: ProviderDriverKind.make("codex"),
            usageLimits: {
              checkedAt: IsoDateTime.make("2026-12-06T12:20:00.000Z"),
              windows: [{ id: "session", kind: "session", label: "5h", usedPercent: 10 }],
            },
          },
        ],
      },
      {
        id: UsageLimitSourceId.make("http-quota"),
        kind: "http",
        label: "Quota",
        checkedAt: IsoDateTime.make("2026-12-06T12:10:00.000Z"),
        accounts: [],
        quotaAccounts: [
          {
            id: "codex",
            label: "Codex",
            providerInstanceId: ProviderInstanceId.make("codex-proxy"),
            windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 20 }],
          },
        ],
      },
    ]);
    const fresher = (yield* monitor.getProviderQuotas(swarm)).find(
      (q) => q.providerInstanceId === "codex-proxy",
    );
    assert.equal(fresher?.weeklyUsedPercent, 20);
    assert.equal(fresher?.sessionUsedPercent, 10);

    const hubWithFailedProbe = (email: string): UsageLimitSourceSnapshot => ({
      id: UsageLimitSourceId.make("cliproxy-hub"),
      kind: "cliproxy",
      label: "Hub",
      origin: "http://hub.example.test:8317",
      checkedAt: IsoDateTime.make("2026-12-06T12:25:00.000Z"),
      accounts: [
        {
          id: "codex-own.json",
          driver: ProviderDriverKind.make("codex"),
          email,
          usageLimits: {
            checkedAt: IsoDateTime.make("2026-12-06T12:25:00.000Z"),
            unavailable: { reason: "probeFailed", message: "Temporary error" },
            windows: [],
          },
        },
      ],
    });
    const weeklyWith = (source: UsageLimitSourceSnapshot) =>
      Ref.set(h.usageLimitSourcesRef, [source]).pipe(
        Effect.andThen(monitor.getProviderQuotas(swarm)),
        Effect.map(
          (quotas) => quotas.find((q) => q.providerInstanceId === "codex-proxy")?.weeklyUsedPercent,
        ),
      );
    assert.equal(yield* weeklyWith(hubWithFailedProbe("own@example.com")), 95);
    assert.equal(yield* weeklyWith(hubWithFailedProbe("other@example.com")), null);
    assert.equal(yield* weeklyWith({ ...hubWithFailedProbe("own@example.com"), accounts: [] }), 95);
    const ownWithoutModels = hubWithFailedProbe("own@example.com");
    assert.equal(
      yield* weeklyWith({
        ...ownWithoutModels,
        accounts: ownWithoutModels.accounts.map((account) => ({ ...account, models: [] })),
      }),
      null,
    );
  }).pipe(Effect.provide(h.layer));
});

it.effect(
  "pins new and resumed turns, waits on cooldown, then restores or disables the provider",
  () => {
    const checkedAt = IsoDateTime.make("2026-12-10T12:00:00.000Z");
    const soonReset = IsoDateTime.make("2099-12-11T12:00:00.000Z");
    const laterReset = IsoDateTime.make("2099-12-14T12:00:00.000Z");
    const makeHubAccount = (
      id: string,
      email: string,
      weeklyUsed: number,
      resetsAt: IsoDateTime,
      sessionUsed?: number,
    ) => ({
      id,
      driver: ProviderDriverKind.make("claudeAgent"),
      email,
      models: ["example-model"],
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "seven_day",
            kind: "weekly" as const,
            label: "Weekly",
            usedPercent: weeklyUsed,
            resetsAt,
          },
          ...(sessionUsed !== undefined
            ? [
                {
                  id: "five_hour",
                  kind: "session" as const,
                  label: "Session",
                  usedPercent: sessionUsed,
                },
              ]
            : []),
        ],
      },
    });

    const h = makeHarness({
      providers: [
        {
          ...makeProvider({
            id: "claude-proxy",
            driver: "claudeAgent",
            label: "Claude (Proxy)",
            weeklyPercent: null,
          }),
          auth: { status: "authenticated", endpoint: "http://hub.example.test:8317" },
        },
      ],
      usageLimitSources: [
        {
          id: UsageLimitSourceId.make("cliproxy-hub"),
          kind: "cliproxy",
          label: "Hub",
          origin: "http://hub.example.test:8317",
          checkedAt,
          accounts: [
            makeHubAccount("claude-later.json", "later@example.test", 75, laterReset, 10),
            makeHubAccount("claude-soon.json", "soon@example.test", 65, soonReset, 20),
          ],
        },
      ],
    });

    return Effect.gen(function* () {
      const store = yield* BoardStore;
      const monitor = yield* SwarmQuotaMonitor;
      const { swarm } = yield* store.createSwarm({
        rootThreadId: ThreadId.make("root-hub-burn"),
        projectId: ProjectId.make("proj-hub-burn"),
        title: "Hub burn",
        limits: {
          ...defaultSwarmLimits(),
          providerQuotas: {
            "claude-proxy": {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              autoResumeOnReset: true,
            },
          },
        },
        heartbeatIntervalSec: 180,
      });

      // Without burn, combined pool is 70% -> hard limited, and accounts sort soonest-reset-first.
      yield* monitor.evaluateSwarmNow(swarm.id);
      const initial = (yield* monitor.getProviderQuotas(swarm)).find(
        (q) => q.providerInstanceId === "claude-proxy",
      );
      assert.equal(initial?.state, "hard_limited");
      assert.equal(initial?.accounts?.length, 2);
      assert.equal(initial?.accounts?.[0]?.email, "soon@example.test");
      assert.equal(initial?.accounts?.[1]?.email, "later@example.test");
      const soonKey = initial!.accounts![0]!.key;

      // Enabling burn on the soonest-resetting account unpauses the provider while protecting later.
      const burnInput = {
        swarmId: swarm.id,
        limits: {
          ...swarm.limits,
          providerQuotas: {
            "claude-proxy": {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              burnTarget: { accountKey: soonKey, resetsAt: soonReset },
              autoResumeOnReset: true,
            },
          },
        },
      };
      const denied = yield* monitor.saveLimits(burnInput, false).pipe(Effect.flip);
      assert.equal(denied.code, "provider_blocked");
      yield* monitor.saveLimits(burnInput, true);
      const turns = yield* SwarmTurnQuota.SwarmTurnQuota;
      const selection = {
        instanceId: ProviderInstanceId.make("claude-proxy"),
        model: "example-model",
      };
      const routed = yield* turns.resolve(swarm.id, selection, false);
      assert.equal(routed.model, "chosen/example-model");
      assert.include(routed.summary, "no fallback");
      assert.notInclude(routed.summary, "example.test");
      const updates = yield* Ref.get(h.sendsRef);
      assert.lengthOf(updates, 1);
      assert.include(updates[0]!.text, "Updated quotas");
      assert.include(updates[0]!.text, "no fallback");
      const unsupported = yield* turns
        .resolve(swarm.id, { ...selection, model: "unsupported" }, false)
        .pipe(Effect.flip);
      assert.equal(unsupported.code, "provider_blocked");
      const routedSnapshot = yield* Ref.get(h.usageLimitSourcesRef);
      yield* Ref.set(
        h.usageLimitSourcesRef,
        routedSnapshot.map((source) => ({
          ...source,
          accounts: source.accounts
            .filter((a) => a.id === "claude-soon.json")
            .map((a) => ({
              ...a,
              models: [...a.models!, "claude-sonnet-4-6", "chosen/claude-sonnet-4-6"],
              usageLimits: {
                ...a.usageLimits,
                windows: [
                  ...a.usageLimits.windows,
                  { id: "seven_day_sonnet", label: "Sonnet", kind: "weekly", usedPercent: 100 },
                ],
              },
            })),
        })),
      );
      assert.equal((yield* turns.resolve(swarm.id, selection, true)).model, "chosen/example-model");
      const exhausted = yield* turns
        .resolve(swarm.id, { ...selection, model: "claude-sonnet-4-6" }, false)
        .pipe(Effect.flip);
      assert.equal(exhausted.code, "provider_blocked");
      yield* Ref.set(h.usageLimitSourcesRef, routedSnapshot);
      yield* Ref.update(h.usageLimitSourcesRef, (sources) =>
        sources.map((source) => ({
          ...source,
          accounts: source.accounts.map((a) => ({
            ...a,
            models: ["example-model", "chosen/example-model"],
          })),
        })),
      );
      assert.equal(
        (yield* turns.resolve(swarm.id, selection, false).pipe(Effect.flip)).code,
        "budget_exceeded",
      );
      yield* Ref.set(h.usageLimitSourcesRef, routedSnapshot);
      const afterBurnOn = yield* store.getSwarm(swarm.id);
      assert.equal(afterBurnOn._tag, "Some");
      if (afterBurnOn._tag === "Some") {
        assert.equal(afterBurnOn.value.pausedProviders["claude-proxy"], undefined);
        assert.equal(afterBurnOn.value.status, "running");
        const burningQuota = (yield* monitor.getProviderQuotas(afterBurnOn.value)).find(
          (q) => q.providerInstanceId === "claude-proxy",
        );
        assert.equal(burningQuota?.state, "ok");
        assert.equal(burningQuota?.burnActive, true);
        assert.equal(burningQuota?.burnStopPercent, 99);
      }

      // A cheap fallback account must not receive work when the target is cooling down.
      yield* Ref.set(h.usageLimitSourcesRef, [
        {
          id: UsageLimitSourceId.make("cliproxy-hub"),
          kind: "cliproxy",
          label: "Hub",
          origin: "http://hub.example.test:8317",
          checkedAt,
          accounts: [
            makeHubAccount("claude-later.json", "later@example.test", 5, laterReset, 10),
            {
              ...makeHubAccount("claude-soon.json", "soon@example.test", 80, soonReset, 100),
              models: ["example-model", "chosen/example-model"],
            },
          ],
        },
      ]);
      yield* monitor.evaluateSwarmNow(swarm.id);
      const duringSpillover = yield* store.getSwarm(swarm.id);
      assert.equal(duringSpillover._tag, "Some");
      if (duringSpillover._tag === "Some") {
        assert.isDefined(duringSpillover.value.limits.providerQuotas["claude-proxy"]?.burnTarget);
        assert.equal(duringSpillover.value.pausedProviders["claude-proxy"]?.reason, "rate_limit");
        const q = (yield* monitor.getProviderQuotas(duringSpillover.value)).find(
          (entry) => entry.providerInstanceId === "claude-proxy",
        );
        assert.equal(q?.state, "soft_limited");
        assert.equal(q?.burnActive, true);
        assert.equal(q?.burnPaused, "session");
      }

      // Once the burn target reaches 99%, burn clears automatically and normal pool caps resume.
      yield* Ref.set(h.usageLimitSourcesRef, [
        {
          id: UsageLimitSourceId.make("cliproxy-hub"),
          kind: "cliproxy",
          label: "Hub",
          origin: "http://hub.example.test:8317",
          checkedAt,
          accounts: [
            makeHubAccount("claude-later.json", "later@example.test", 75, laterReset, 10),
            makeHubAccount("claude-soon.json", "soon@example.test", 99, soonReset, 40),
          ],
        },
      ]);
      yield* monitor.evaluateSwarmNow(swarm.id);
      const afterBurnDone = yield* store.getSwarm(swarm.id);
      assert.equal(afterBurnDone._tag, "Some");
      if (afterBurnDone._tag === "Some") {
        assert.equal(
          afterBurnDone.value.limits.providerQuotas["claude-proxy"]?.burnTarget,
          undefined,
        );
        assert.equal(afterBurnDone.value.pausedProviders["claude-proxy"]?.reason, "hard_limit");
        const q = (yield* monitor.getProviderQuotas(afterBurnDone.value)).find(
          (entry) => entry.providerInstanceId === "claude-proxy",
        );
        assert.equal(q?.state, "hard_limited");
        assert.equal(q?.burnActive, undefined);
      }

      assert.equal((yield* turns.resolve(swarm.id, selection, true)).model, "example-model");
      yield* Ref.set(
        h.usageLimitSourcesRef,
        routedSnapshot.map((source) => ({
          ...source,
          accounts: source.accounts.map((a) => ({ ...a, models: ["example-model"] })),
        })),
      );
      yield* monitor.saveLimits(
        {
          ...burnInput,
          limits: {
            ...burnInput.limits,
            providerQuotas: {
              "claude-proxy": {
                ...burnInput.limits.providerQuotas["claude-proxy"],
                burnTarget: {
                  accountKey: initial!.accounts![1]!.key,
                  resetsAt: laterReset,
                  afterBurn: "disable",
                },
              },
            },
          },
        },
        true,
      );
      yield* Ref.update(h.usageLimitSourcesRef, (sources) =>
        sources.map((source) => ({
          ...source,
          accounts: source.accounts.map((a) =>
            a.id === "claude-later.json"
              ? makeHubAccount(
                  a.id,
                  "later@example.test",
                  0,
                  IsoDateTime.make("2099-12-21T12:00:00.000Z"),
                  0,
                )
              : a,
          ),
        })),
      );
      yield* monitor.evaluateSwarmNow(swarm.id);
      const disabled = (yield* store.requireSwarm(swarm.id)).limits.providerQuotas["claude-proxy"];
      assert.equal(disabled?.enabled, false);
      assert.isUndefined(disabled?.burnTarget);
      assert.equal(
        (yield* turns.resolve(swarm.id, selection, false).pipe(Effect.flip)).code,
        "provider_blocked",
      );

      assert.equal(
        (yield* turns.resolve(swarm.id, selection, true).pipe(Effect.flip)).code,
        "provider_blocked",
      );
      assert.equal((yield* store.requireSwarm(swarm.id)).status, "paused_budget");

      const codexSoon = IsoDateTime.make("2099-12-11T12:00:00.000Z");
      const codexLater = IsoDateTime.make("2099-12-15T12:00:00.000Z");
      const makeCodexHubAccount = (
        id: string,
        email: string,
        plan: string,
        weeklyUsed: number,
        resetsAt: IsoDateTime,
        sessionUsed: number,
      ) => ({
        id,
        driver: ProviderDriverKind.make("codex"),
        email,
        models: ["example-model", id + "/example-model"],
        plan,
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "secondary",
              kind: "weekly" as const,
              label: "Weekly",
              usedPercent: weeklyUsed,
              resetsAt,
            },
            { id: "primary", kind: "session" as const, label: "5h", usedPercent: sessionUsed },
          ],
        },
      });
      yield* Ref.set(h.providersRef, [
        {
          ...makeProvider({
            id: "codex-proxy",
            driver: "codex",
            label: "Codex (Proxy)",
            weeklyPercent: null,
          }),
          auth: { status: "authenticated", endpoint: "http://hub.example.test:8317" },
        },
      ]);
      yield* Ref.set(h.usageLimitSourcesRef, [
        {
          id: UsageLimitSourceId.make("cliproxy-hub"),
          kind: "cliproxy",
          label: "Hub",
          origin: "http://hub.example.test:8317",
          checkedAt,
          accounts: [
            makeCodexHubAccount(
              "codex-soon.json",
              "soon@example.test",
              "ChatGPT Plus Subscription",
              60,
              codexSoon,
              100,
            ),
            makeCodexHubAccount(
              "codex-pro.json",
              "pro@example.test",
              "ChatGPT Pro 200 Subscription",
              75,
              codexLater,
              10,
            ),
            makeCodexHubAccount(
              "codex-plus.json",
              "plus@example.test",
              "ChatGPT Plus Subscription",
              25,
              codexLater,
              10,
            ),
          ],
        },
      ]);
      const codexProbe = (yield* monitor.getProviderQuotas(swarm)).find(
        (entry) => entry.providerInstanceId === "codex-proxy",
      );
      const codexSoonKey = codexProbe?.accounts?.[0]?.key;
      assert.isDefined(codexSoonKey);
      const codexSwarm = yield* store.updateSwarmLimits({
        swarmId: swarm.id,
        limits: {
          ...swarm.limits,
          providerQuotas: {
            "codex-proxy": {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              burnTarget: { accountKey: codexSoonKey!, resetsAt: codexSoon },
              autoResumeOnReset: true,
            },
          },
        },
      });
      const weightedSpillover = (yield* monitor.getProviderQuotas(codexSwarm)).find(
        (entry) => entry.providerInstanceId === "codex-proxy",
      );
      assert.equal(weightedSpillover?.state, "soft_limited");
      assert.equal(weightedSpillover?.burnActive, true);

      // Whole-provider Burn ("scope: provider") overrides pooled hard caps without 5h spillover pause.
      const providerBurnSwarm = yield* store.updateSwarmLimits({
        swarmId: swarm.id,
        limits: {
          ...codexSwarm.limits,
          providerQuotas: {
            "codex-proxy": {
              enabled: true,
              softLimitPercent: 65,
              hardLimitPercent: 70,
              burnTarget: { accountKey: null, resetsAt: codexSoon, scope: "provider" },
              autoResumeOnReset: true,
            },
          },
        },
      });
      const providerBurnQuota = (yield* monitor.getProviderQuotas(providerBurnSwarm)).find(
        (entry) => entry.providerInstanceId === "codex-proxy",
      );
      assert.equal(providerBurnQuota?.state, "ok");
      assert.equal(providerBurnQuota?.burnActive, true);
      assert.equal(providerBurnQuota?.burnTarget?.scope, "provider");

      yield* Ref.update(h.usageLimitSourcesRef, (sources) =>
        sources.map((source) => ({
          ...source,
          accounts: source.accounts.map((a) =>
            a.id === "codex-soon.json"
              ? { ...a, usageLimits: { ...a.usageLimits, windows: [] } }
              : a,
          ),
        })),
      );
      const partial = (yield* monitor.getProviderQuotas(providerBurnSwarm)).find(
        (entry) => entry.providerInstanceId === "codex-proxy",
      );
      assert.equal(partial?.burnPaused, "routing");

      const editedSwarm = yield* store.updateSwarmLimits({
        swarmId: swarm.id,
        limits: {
          ...codexSwarm.limits,
          providerQuotas: {
            "codex-proxy": {
              enabled: true,
              softLimitPercent: 80,
              hardLimitPercent: 85,
              burnTarget: { accountKey: codexSoonKey!, resetsAt: codexSoon },
              autoResumeOnReset: true,
            },
          },
        },
      });
      const cleared = yield* store.clearExpiredBurnTargets({
        swarmId: swarm.id,
        expectedTargets: [
          {
            providerInstanceId: "codex-proxy",
            burnTarget: { accountKey: codexSoonKey!, resetsAt: codexSoon },
          },
        ],
      });
      assert.equal(cleared, true);
      const afterAtomicClear = yield* store.getSwarm(editedSwarm.id);
      assert.equal(afterAtomicClear._tag, "Some");
      if (afterAtomicClear._tag === "Some") {
        const policy = afterAtomicClear.value.limits.providerQuotas["codex-proxy"];
        assert.equal(policy?.burnTarget, undefined);
        assert.equal(policy?.softLimitPercent, 80);
        assert.equal(policy?.hardLimitPercent, 85);
      }
    }).pipe(Effect.provide(h.layer));
  },
);
