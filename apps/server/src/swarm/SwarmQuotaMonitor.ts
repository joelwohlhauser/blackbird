import {
  CommandId,
  IsoDateTime,
  MessageId,
  type OrchestrationV2ThreadShell,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  SWARM_RUNNING_TAG,
  type SwarmComputeLiveState,
  type SwarmId,
  type SwarmProviderLiveQuota,
  type SwarmProviderPauseState,
  type SwarmProviderQuotaPolicy,
  type SwarmProviderQuotaState,
  type SwarmRecord,
  SwarmRequestError,
  ThreadTag,
  type UsageLimitSourceSnapshot,
  swarmTagForId,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { forkParked } from "../serverActivation.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import { BoardStore } from "./BoardStore.ts";

const POLL_INTERVAL = Duration.seconds(30);
const MIN_SAMPLE_INTERVAL_MS = 15_000;
const BURN_HISTORY_WINDOW_MS = 2 * 60 * 60 * 1000;

const DEFAULT_PROVIDER_POLICY: SwarmProviderQuotaPolicy = {
  enabled: false,
  softLimitPercent: 65,
  hardLimitPercent: 70,
};

export class SwarmQuotaMonitor extends Context.Service<
  SwarmQuotaMonitor,
  {
    readonly evaluateNow: () => Effect.Effect<void>;
    readonly evaluateSwarmNow: (swarmId: SwarmId) => Effect.Effect<void>;
    readonly getProviderQuotas: (
      swarm: SwarmRecord,
    ) => Effect.Effect<ReadonlyArray<SwarmProviderLiveQuota>>;
    readonly getComputeState: (swarm: SwarmRecord) => Effect.Effect<SwarmComputeLiveState>;
    readonly checkSpawnAdmission: (
      swarm: SwarmRecord,
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<void, SwarmRequestError>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/swarm/SwarmQuotaMonitor") {}

function findUsageWindows(
  provider: ServerProvider,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): {
  readonly weekly: ServerProviderUsageWindow | null;
  readonly session: ServerProviderUsageWindow | null;
} {
  const directWindows = provider.usageLimits?.unavailable
    ? []
    : (provider.usageLimits?.windows ?? []);
  const directWeekly = directWindows.find((w) => w.kind === "weekly") ?? null;
  const directSession = directWindows.find((w) => w.kind === "session") ?? null;
  if (directWeekly !== null) {
    return { weekly: directWeekly, session: directSession };
  }

  const candidates = sources
    .flatMap((source) => source.accounts)
    .filter(
      (account) =>
        account.driver === provider.driver && account.usageLimits.unavailable === undefined,
    );
  const preferred =
    candidates.find(
      (account) =>
        (provider.auth.email && account.email === provider.auth.email) ||
        (provider.auth.workspaceId && account.workspaceId === provider.auth.workspaceId),
    ) ?? candidates[0];

  const sourceWindows = preferred?.usageLimits.windows ?? [];
  return {
    weekly: sourceWindows.find((w) => w.kind === "weekly") ?? null,
    session: directSession ?? sourceWindows.find((w) => w.kind === "session") ?? null,
  };
}

function classifyProviderQuotaState(input: {
  readonly policy: SwarmProviderQuotaPolicy;
  readonly provider: ServerProvider;
  readonly weeklyUsedPercent: number | null;
}): SwarmProviderQuotaState {
  if (!input.policy.enabled) {
    return "blocked";
  }
  if (
    !input.provider.enabled ||
    input.provider.availability === "unavailable" ||
    input.provider.status === "disabled"
  ) {
    return "unavailable";
  }
  if (input.weeklyUsedPercent !== null) {
    if (input.weeklyUsedPercent >= input.policy.hardLimitPercent) {
      return "hard_limited";
    }
    if (input.weeklyUsedPercent >= input.policy.softLimitPercent) {
      return "soft_limited";
    }
  }
  return "ok";
}

function computeSnapshotFromHost(
  swarm: SwarmRecord,
  host: Effect.Success<HostResources.HostResources["Service"]["read"]>,
  sliceStatus: { readonly sliceName: string | null; readonly linuxCgroupActive: boolean },
): SwarmComputeLiveState {
  const cpuPercent =
    host.cpuUtilization === null ? null : Math.round(host.cpuUtilization * 1000) / 10;
  const memoryPercent =
    host.totalMemoryBytes > 0
      ? Math.round(
          ((host.totalMemoryBytes - host.availableMemoryBytes) / host.totalMemoryBytes) * 1000,
        ) / 10
      : 0;
  return {
    cpuPercent,
    memoryPercent,
    cpuCount: host.cpuCount,
    totalMemoryBytes: host.totalMemoryBytes,
    availableMemoryBytes: host.availableMemoryBytes,
    maxCpuPercent: swarm.limits.compute.maxCpuPercent,
    maxMemoryPercent: swarm.limits.compute.maxMemoryPercent,
    sliceName: sliceStatus.sliceName,
    linuxCgroupActive: sliceStatus.linuxCgroupActive,
  };
}

const make = Effect.gen(function* () {
  const boardStore = yield* BoardStore;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;
  const hostResources = yield* HostResources.HostResources;
  const agentScope = yield* AgentScope;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;

  const evaluateSemaphore = yield* Semaphore.make(1);
  const burnHistoryRef = yield* Ref.make(
    new Map<string, ReadonlyArray<{ readonly atMs: number; readonly usedPercent: number }>>(),
  );
  const lastSampleMsRef = yield* Ref.make(new Map<string, number>());
  const softLimitedNotifiedRef = yield* Ref.make(new Map<SwarmId, Set<string>>());

  const updateBurnRate = Effect.fn("SwarmQuotaMonitor.updateBurnRate")(function* (
    providerInstanceId: ProviderInstanceId,
    usedPercent: number | null,
    nowMs: number,
  ) {
    if (usedPercent === null) return null;
    return yield* Ref.modify(burnHistoryRef, (current) => {
      const prev = current.get(providerInstanceId) ?? [];
      const last = prev.at(-1);
      let nextPoints: Array<{ readonly atMs: number; readonly usedPercent: number }>;
      if (last && usedPercent < last.usedPercent) {
        // Window reset: restart slope baseline cleanly.
        nextPoints = [{ atMs: nowMs, usedPercent }];
      } else {
        const cutoff = nowMs - BURN_HISTORY_WINDOW_MS;
        nextPoints = prev.filter((point) => point.atMs >= cutoff);
        if (!last || nowMs - last.atMs >= 10_000 || last.usedPercent !== usedPercent) {
          nextPoints.push({ atMs: nowMs, usedPercent });
        }
        if (nextPoints.length > 240) {
          nextPoints = nextPoints.slice(-240);
        }
      }
      const earliest = nextPoints[0];
      let burnRatePerHour: number | null = null;
      if (earliest && nowMs - earliest.atMs >= 60_000) {
        const elapsedHours = (nowMs - earliest.atMs) / 3_600_000;
        const delta = Math.max(0, usedPercent - earliest.usedPercent);
        burnRatePerHour = Math.round((delta / elapsedHours) * 10) / 10;
      }
      const nextMap = new Map(current);
      nextMap.set(providerInstanceId, nextPoints);
      return [burnRatePerHour, nextMap];
    });
  });

  const buildQuotasForSwarm = Effect.fn("SwarmQuotaMonitor.buildQuotasForSwarm")(function* (
    swarm: SwarmRecord,
    providers: ReadonlyArray<ServerProvider>,
    sources: ReadonlyArray<UsageLimitSourceSnapshot>,
    recordBurnHistory: boolean,
    nowMs: number,
  ) {
    const quotas: Array<SwarmProviderLiveQuota> = [];
    const seen = new Set<string>();
    const disabledRegistryIds = new Set<string>();

    for (const provider of providers) {
      if (!provider.enabled || provider.status === "disabled") {
        disabledRegistryIds.add(provider.instanceId);
        continue;
      }
      seen.add(provider.instanceId);
      const policy = swarm.limits.providerQuotas[provider.instanceId] ?? DEFAULT_PROVIDER_POLICY;
      const { weekly, session } = findUsageWindows(provider, sources);
      const weeklyUsedPercent = weekly?.usedPercent ?? null;
      const weeklyResetsAt = weekly?.resetsAt ?? null;
      const sessionUsedPercent = session?.usedPercent ?? null;
      const sessionResetsAt = session?.resetsAt ?? null;
      const weeklyBurnRatePerHour = recordBurnHistory
        ? yield* updateBurnRate(provider.instanceId, weeklyUsedPercent, nowMs)
        : yield* Ref.get(burnHistoryRef).pipe(
            Effect.map((history) => {
              const pts = history.get(provider.instanceId);
              if (!pts || pts.length < 2 || weeklyUsedPercent === null) return null;
              const earliest = pts[0]!;
              if (nowMs - earliest.atMs < 60_000) return null;
              const elapsedHours = (nowMs - earliest.atMs) / 3_600_000;
              return (
                Math.round(
                  (Math.max(0, weeklyUsedPercent - earliest.usedPercent) / elapsedHours) * 10,
                ) / 10
              );
            }),
          );

      quotas.push({
        providerInstanceId: provider.instanceId,
        driver: provider.driver,
        label: provider.displayName ?? provider.driver,
        enabled: policy.enabled,
        softLimitPercent: policy.softLimitPercent,
        hardLimitPercent: policy.hardLimitPercent,
        weeklyUsedPercent,
        weeklyResetsAt,
        weeklyBurnRatePerHour,
        sessionUsedPercent,
        sessionResetsAt,
        state: classifyProviderQuotaState({ policy, provider, weeklyUsedPercent }),
      });
    }

    // Preserve explicit custom enabled provider policies even if currently absent from registry.
    for (const [instanceId, policy] of Object.entries(swarm.limits.providerQuotas)) {
      if (seen.has(instanceId) || disabledRegistryIds.has(instanceId) || !policy.enabled) continue;
      quotas.push({
        providerInstanceId: instanceId,
        driver: ProviderDriverKind.make(instanceId),
        label: instanceId,
        enabled: policy.enabled,
        softLimitPercent: policy.softLimitPercent,
        hardLimitPercent: policy.hardLimitPercent,
        weeklyUsedPercent: null,
        weeklyResetsAt: null,
        weeklyBurnRatePerHour: null,
        sessionUsedPercent: null,
        sessionResetsAt: null,
        state: policy.enabled ? "unavailable" : "blocked",
      });
    }

    return quotas;
  });

  const listSwarmThreads = Effect.fn("SwarmQuotaMonitor.listSwarmThreads")(function* (
    swarm: SwarmRecord,
  ): Effect.fn.Return<ReadonlyArray<OrchestrationV2ThreadShell>> {
    const tag = swarmTagForId(swarm.id);
    const snapshot = yield* threads.readShellSnapshot({ familyOf: swarm.rootThreadId }).pipe(
      Effect.flatten,
      Effect.orElseSucceed(() => ({ threads: [] as OrchestrationV2ThreadShell[] })),
    );
    return snapshot.threads.filter((thread) => thread.tags?.includes(tag));
  });

  const haltProviderThreads = Effect.fn("SwarmQuotaMonitor.haltProviderThreads")(function* (
    swarm: SwarmRecord,
    providerInstanceId: ProviderInstanceId,
    reason: string,
  ) {
    const swarmThreads = yield* listSwarmThreads(swarm);
    for (const thread of swarmThreads) {
      if (thread.id === swarm.rootThreadId) continue;
      if (thread.providerInstanceId !== providerInstanceId) continue;
      const targetProjectId = thread.projectId ?? swarm.projectId;
      const runsResult = yield* threads
        .getProjectThreadRecords({ projectId: targetProjectId, threadId: thread.id }, ["runs"])
        .pipe(Effect.option);
      if (runsResult._tag === "Some") {
        for (const run of runsResult.value.runs) {
          if (run.status === "queued") {
            const cancelCommandId = CommandId.make(
              `swarm:hard-cap-cancel:${yield* random.uuidV4()}`,
            );
            yield* threads
              .dispatch({
                type: "queued-run.cancel",
                commandId: cancelCommandId,
                threadId: thread.id,
                runId: run.id,
              })
              .pipe(Effect.ignore);
          }
        }
      }
      const interruptCommandId = CommandId.make(
        `swarm:hard-cap-interrupt:${yield* random.uuidV4()}`,
      );
      yield* threads
        .interruptThread({
          projectId: targetProjectId,
          threadId: thread.id,
          commandId: interruptCommandId,
          reason,
        })
        .pipe(Effect.ignore);
      yield* boardStore.releaseLeasesForThread({
        swarmId: swarm.id,
        threadId: thread.id,
        resetStatusToOpen: true,
      });
    }
  });

  const postGeneralSystemNotice = Effect.fn("SwarmQuotaMonitor.postGeneralSystemNotice")(function* (
    swarmId: SwarmId,
    body: string,
  ) {
    const channel = yield* boardStore.findChannel(swarmId, "general").pipe(Effect.option);
    if (channel._tag !== "Some") return;
    yield* boardStore
      .postMessage({
        swarmId,
        channelId: channel.value.id,
        authorThreadId: null,
        authorLabel: "System",
        body,
        notify: true,
      })
      .pipe(Effect.ignore);
  });

  const wakeOrchestrator = Effect.fn("SwarmQuotaMonitor.wakeOrchestrator")(function* (
    swarm: SwarmRecord,
    text: string,
  ) {
    const wakeCommandId = CommandId.make(`swarm:quota-wake:${yield* random.uuidV4()}`);
    const wakeMessageId = MessageId.make(`swarm:quota-msg:${yield* random.uuidV4()}`);
    yield* threads
      .sendToThread({
        projectId: swarm.projectId,
        commandId: wakeCommandId,
        threadId: swarm.rootThreadId,
        messageId: wakeMessageId,
        text,
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.ignore);
  });

  const reconcileSwarm = Effect.fn("SwarmQuotaMonitor.reconcileSwarm")(function* (
    swarm: SwarmRecord,
    providers: ReadonlyArray<ServerProvider>,
    sources: ReadonlyArray<UsageLimitSourceSnapshot>,
    compute: SwarmComputeLiveState,
    nowMs: number,
  ) {
    if (
      swarm.status === "paused_user" ||
      swarm.status === "completed" ||
      swarm.status === "stopped"
    ) {
      return;
    }

    const quotas = yield* buildQuotasForSwarm(swarm, providers, sources, true, nowMs);
    const nowIso = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs)));

    const lastSampleMs = (yield* Ref.get(lastSampleMsRef)).get(swarm.id) ?? 0;
    if (nowMs - lastSampleMs >= MIN_SAMPLE_INTERVAL_MS || lastSampleMs === 0) {
      const providerWeeklyPercent: Record<string, number> = {};
      for (const quota of quotas) {
        if (quota.weeklyUsedPercent !== null) {
          providerWeeklyPercent[quota.providerInstanceId] = quota.weeklyUsedPercent;
        }
      }
      yield* boardStore.appendMetricSample(swarm.id, {
        sampledAt: nowIso,
        cpuPercent: compute.cpuPercent,
        memoryPercent: compute.memoryPercent,
        providerWeeklyPercent,
      });
      yield* Ref.update(lastSampleMsRef, (current) => {
        const next = new Map(current);
        next.set(swarm.id, nowMs);
        return next;
      });
    }

    const newlySoftLimited = yield* Ref.modify(softLimitedNotifiedRef, (current) => {
      const prevSet = current.get(swarm.id) ?? new Set<string>();
      const nextSet = new Set(prevSet);
      const entered: Array<SwarmProviderLiveQuota> = [];
      for (const quota of quotas) {
        if (quota.enabled && quota.state === "soft_limited") {
          if (!nextSet.has(quota.providerInstanceId)) {
            nextSet.add(quota.providerInstanceId);
            entered.push(quota);
          }
        } else if (!quota.enabled || quota.state === "ok") {
          nextSet.delete(quota.providerInstanceId);
        }
      }
      const nextMap = new Map(current);
      if (nextSet.size === 0) {
        nextMap.delete(swarm.id);
      } else {
        nextMap.set(swarm.id, nextSet);
      }
      return [entered, nextMap];
    });

    if (swarm.status === "running" && newlySoftLimited.length > 0) {
      const details = newlySoftLimited
        .map(
          (q) => `${q.label} (${q.weeklyUsedPercent?.toFixed(0) ?? "?"}%/${q.softLimitPercent}%)`,
        )
        .join(", ");
      yield* wakeOrchestrator(
        swarm,
        `[Swarm Quota] Soft quota threshold reached for ${details}. Avoid spawning extra work on soft-limited providers or switch to another enabled provider.`,
      );
    }

    const nextPaused: Record<string, SwarmProviderPauseState> = { ...swarm.pausedProviders };
    const newlyHardLimited: Array<SwarmProviderLiveQuota> = [];
    const resumedProviders: Array<SwarmProviderLiveQuota> = [];

    for (const quota of quotas) {
      const existingPause = nextPaused[quota.providerInstanceId];
      if (quota.enabled && quota.state === "hard_limited") {
        if (!existingPause) {
          nextPaused[quota.providerInstanceId] = {
            reason: "hard_limit",
            resetsAt: quota.weeklyResetsAt,
            pausedAt: nowIso,
          };
          newlyHardLimited.push(quota);
        }
      } else if (existingPause) {
        const clearedByLimitRaise =
          quota.weeklyResetsAt === existingPause.resetsAt &&
          (quota.weeklyUsedPercent === null || quota.weeklyUsedPercent < quota.hardLimitPercent);
        const clearedByReset =
          quota.weeklyResetsAt !== existingPause.resetsAt &&
          (quota.weeklyUsedPercent === null || quota.weeklyUsedPercent < quota.hardLimitPercent);
        if (
          !quota.enabled ||
          clearedByLimitRaise ||
          (clearedByReset && swarm.limits.autoResumeOnReset)
        ) {
          delete nextPaused[quota.providerInstanceId];
          if (quota.enabled) {
            resumedProviders.push(quota);
          }
        }
      }
    }

    for (const quota of newlyHardLimited) {
      yield* haltProviderThreads(
        swarm,
        ProviderInstanceId.make(quota.providerInstanceId),
        `Weekly hard quota limit (${quota.hardLimitPercent}%) reached for ${quota.label}.`,
      );
      yield* postGeneralSystemNotice(
        swarm.id,
        `Provider **${quota.label}** hit its weekly hard cap (${quota.weeklyUsedPercent?.toFixed(1) ?? "?"}% / ${quota.hardLimitPercent}%). Running chats on this provider were paused${quota.weeklyResetsAt ? ` until reset at ${quota.weeklyResetsAt}` : ""}.`,
      );
    }

    const enabledQuotas = quotas.filter((q) => q.enabled);
    const allEnabledPaused =
      enabledQuotas.length > 0 &&
      enabledQuotas.every((q) => nextPaused[q.providerInstanceId] !== undefined);

    let nextStatus = swarm.status;
    let wokeFromBudget = false;
    if (allEnabledPaused && (swarm.status === "running" || swarm.status === "draining")) {
      nextStatus = "paused_budget";
    } else if (
      !allEnabledPaused &&
      swarm.status === "paused_budget" &&
      resumedProviders.length > 0
    ) {
      nextStatus = "running";
      wokeFromBudget = true;
    }

    const pauseChanged = !Equal.equals(nextPaused, swarm.pausedProviders);
    if (pauseChanged || nextStatus !== swarm.status) {
      const nextHeartbeatAt = wokeFromBudget
        ? IsoDateTime.make(
            DateTime.formatIso(DateTime.makeUnsafe(nowMs + swarm.heartbeatIntervalSec * 1000)),
          )
        : swarm.nextHeartbeatAt;
      yield* boardStore
        .updateSwarmState({
          swarmId: swarm.id,
          status: nextStatus,
          pausedProviders: nextPaused,
          nextHeartbeatAt,
        })
        .pipe(Effect.ignore);
      if ((nextStatus === "running") !== (swarm.status === "running")) {
        const tagCommandId = CommandId.make(`swarm:tag-running:${yield* random.uuidV4()}`);
        yield* threads
          .dispatch({
            type: "thread.tag.set",
            commandId: tagCommandId,
            threadId: swarm.rootThreadId,
            tag: ThreadTag.make(SWARM_RUNNING_TAG),
            tagged: nextStatus === "running",
          })
          .pipe(Effect.ignore);
      }
    }

    if (resumedProviders.length > 0) {
      const labels = resumedProviders.map((q) => q.label).join(", ");
      yield* postGeneralSystemNotice(
        swarm.id,
        `Provider quota recovered for **${labels}**.${wokeFromBudget ? " Swarm automatically resumed." : ""}`,
      );
      if (wokeFromBudget || nextStatus === "running") {
        yield* wakeOrchestrator(
          swarm,
          `Quota availability recovered for ${labels}. Check open board tasks and continue orchestrating the swarm.`,
        );
      }
    }
  });

  const refreshActiveProviders = Effect.fn("SwarmQuotaMonitor.refreshActiveProviders")(
    function* () {
      const initialProviders = yield* providerRegistry.getProviders;
      const enabledProviders = initialProviders.filter((p) => p.enabled);
      if (enabledProviders.length > 0) {
        yield* Effect.forEach(
          enabledProviders,
          (provider) => providerRegistry.refreshInstance(provider.instanceId).pipe(Effect.ignore),
          { concurrency: 4, discard: true },
        );
      }
      yield* usageLimitSources.refresh.pipe(Effect.ignore);
      return yield* Effect.all({
        providers: providerRegistry.getProviders,
        sources: usageLimitSources.current,
        host: hostResources.read,
        sliceStatus:
          agentScope.swarmSliceStatus?.() ??
          Effect.succeed({ sliceName: null, linuxCgroupActive: false }),
      });
    },
  );

  const evaluateAllActive = evaluateSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const activeSwarms = yield* boardStore.listSwarms({ includeEnded: false });
      if (activeSwarms.length === 0) return;
      const { providers, sources, host, sliceStatus } = yield* refreshActiveProviders();
      const nowMs = yield* Clock.currentTimeMillis;
      for (const swarm of activeSwarms) {
        const compute = computeSnapshotFromHost(swarm, host, sliceStatus);
        yield* reconcileSwarm(swarm, providers, sources, compute, nowMs);
      }
    }),
  );

  const evaluateOne = (swarmId: SwarmId) =>
    evaluateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const swarmOpt = yield* boardStore.getSwarm(swarmId);
        if (swarmOpt._tag !== "Some") return;
        const { providers, sources, host, sliceStatus } = yield* refreshActiveProviders();
        const nowMs = yield* Clock.currentTimeMillis;
        const compute = computeSnapshotFromHost(swarmOpt.value, host, sliceStatus);
        yield* reconcileSwarm(swarmOpt.value, providers, sources, compute, nowMs);
      }),
    );

  const getProviderQuotas = Effect.fn("SwarmQuotaMonitor.getProviderQuotas")(function* (
    swarm: SwarmRecord,
  ) {
    const [providers, sources, nowMs] = yield* Effect.all([
      providerRegistry.getProviders,
      usageLimitSources.current,
      Clock.currentTimeMillis,
    ]);
    return yield* buildQuotasForSwarm(swarm, providers, sources, false, nowMs);
  });

  const getComputeState = Effect.fn("SwarmQuotaMonitor.getComputeState")(function* (
    swarm: SwarmRecord,
  ) {
    const [host, sliceStatus] = yield* Effect.all([
      hostResources.read,
      agentScope.swarmSliceStatus?.() ??
        Effect.succeed({ sliceName: null, linuxCgroupActive: false }),
    ]);
    return computeSnapshotFromHost(swarm, host, sliceStatus);
  });

  const checkSpawnAdmission = Effect.fn("SwarmQuotaMonitor.checkSpawnAdmission")(function* (
    swarm: SwarmRecord,
    providerInstanceId: ProviderInstanceId,
  ) {
    const [quotas, compute] = yield* Effect.all([getProviderQuotas(swarm), getComputeState(swarm)]);
    const quota = quotas.find((q) => q.providerInstanceId === providerInstanceId);
    if (!quota) {
      return yield* new SwarmRequestError({
        code: "provider_blocked",
        message: `Provider "${providerInstanceId}" is not configured.`,
      });
    }
    if (quota.state === "blocked") {
      return yield* new SwarmRequestError({
        code: "provider_blocked",
        message: `Provider "${quota.label}" is blocked for this swarm.`,
      });
    }
    if (quota.state === "unavailable") {
      return yield* new SwarmRequestError({
        code: "provider_blocked",
        message: `Provider "${quota.label}" is unavailable on this environment.`,
      });
    }
    if (quota.state === "hard_limited" || quota.state === "soft_limited") {
      const cap = quota.state === "hard_limited" ? quota.hardLimitPercent : quota.softLimitPercent;
      return yield* new SwarmRequestError({
        code: "budget_exceeded",
        message: `Provider "${quota.label}" is at ${quota.weeklyUsedPercent?.toFixed(1) ?? "?"}% weekly usage (limit ${cap}%).`,
      });
    }
    if (compute.cpuPercent !== null && compute.cpuPercent > swarm.limits.compute.maxCpuPercent) {
      return yield* new SwarmRequestError({
        code: "budget_exceeded",
        message: `Host CPU usage (${compute.cpuPercent.toFixed(1)}%) exceeds swarm limit (${swarm.limits.compute.maxCpuPercent}%).`,
      });
    }
    if (compute.memoryPercent > swarm.limits.compute.maxMemoryPercent) {
      return yield* new SwarmRequestError({
        code: "budget_exceeded",
        message: `Host memory usage (${compute.memoryPercent.toFixed(1)}%) exceeds swarm limit (${swarm.limits.compute.maxMemoryPercent}%).`,
      });
    }
  });

  return SwarmQuotaMonitor.of({
    evaluateNow: Effect.fn("SwarmQuotaMonitor.evaluateNow")(() => evaluateAllActive),
    evaluateSwarmNow: evaluateOne,
    getProviderQuotas,
    getComputeState,
    checkSpawnAdmission,
    start: Effect.fn("SwarmQuotaMonitor.start")(() =>
      forkParked(
        Effect.gen(function* () {
          yield* evaluateAllActive.pipe(Effect.ignore);
          yield* Effect.schedule(
            evaluateAllActive.pipe(Effect.ignore),
            Schedule.spaced(POLL_INTERVAL),
          );
        }),
      ),
    ),
  });
});

export const layer = Layer.effect(SwarmQuotaMonitor, make);
