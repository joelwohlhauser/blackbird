import {
  CommandId,
  DEFAULT_SWARM_BURN_STOP_PERCENT,
  IsoDateTime,
  MessageId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ProviderFailure,
  type ThreadId,
  ProviderInstanceId,
  type ServerProvider,
  SWARM_RUNNING_TAG,
  type SwarmComputeLiveState,
  type SwarmId,
  type SwarmUpdateLimitsInput,
  type SwarmProviderLiveQuota,
  type SwarmProviderPauseState,
  type SwarmRecord,
  SwarmRequestError,
  ThreadTag,
  type UsageLimitSourceSnapshot,
  hasSwarmAdvisorTag,
  hasSwarmDashboardTag,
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
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import {
  evaluateQuotas,
  formatResetCountdown,
  hasWeeklyResetTimestampAdvanced,
  MIN_WEEKLY_RESET_ADVANCE_MS,
  routedModel,
  quotaSummary,
} from "./swarmQuotas.ts";
import { BoardStore } from "./BoardStore.ts";

const POLL_INTERVAL = Duration.seconds(30);
const MIN_SAMPLE_INTERVAL_MS = 30_000;
const BURN_HISTORY_WINDOW_MS = 2 * 60 * 60 * 1000;
const MIN_WEEKLY_RESET_DROP_PERCENT = 15;
const MAX_POST_RESET_USED_PERCENT = 10;
export const SWARM_CONCLUDE_GRACE_MS = 5 * 60 * 1000;

function isMeaningfulQuotaResetDrop(
  previousUsedPercent: number | null,
  currentUsedPercent: number | null,
): boolean {
  if (currentUsedPercent === null) return true;
  if (currentUsedPercent <= MAX_POST_RESET_USED_PERCENT) {
    return previousUsedPercent === null || currentUsedPercent < previousUsedPercent;
  }
  return (
    previousUsedPercent !== null &&
    previousUsedPercent - currentUsedPercent >= MIN_WEEKLY_RESET_DROP_PERCENT
  );
}

export class SwarmQuotaMonitor extends Context.Service<
  SwarmQuotaMonitor,
  {
    readonly saveLimits: (
      input: SwarmUpdateLimitsInput,
      managesProviders: boolean,
    ) => Effect.Effect<void, SwarmRequestError>;
    readonly reportExhaustion: (
      swarmId: SwarmId,
      providerId: ProviderInstanceId,
      threadId: ThreadId,
      failure: OrchestrationV2ProviderFailure,
    ) => Effect.Effect<boolean, SwarmRequestError>;
    readonly evaluateNow: () => Effect.Effect<void>;
    readonly evaluateSwarmNow: (
      swarmId: SwarmId,
      options?: {
        readonly refresh?: boolean | undefined;
        readonly forceSample?: boolean | undefined;
      },
    ) => Effect.Effect<void>;
    readonly getProviderQuotas: (
      swarm: SwarmRecord,
    ) => Effect.Effect<ReadonlyArray<SwarmProviderLiveQuota>>;
    readonly getComputeState: (swarm: SwarmRecord) => Effect.Effect<SwarmComputeLiveState>;
    readonly canSpawnAny: (swarm: SwarmRecord) => Effect.Effect<boolean>;
    readonly checkSpawnAdmission: (
      swarm: SwarmRecord,
      providerInstanceId: ProviderInstanceId,
      model?: string | null | undefined,
    ) => Effect.Effect<void, SwarmRequestError>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/swarm/SwarmQuotaMonitor") {}

function computeSnapshotFromHost(
  swarm: SwarmRecord,
  host: Effect.Success<HostResources.HostResources["Service"]["read"]>,
  sliceStatus: {
    readonly sliceName: string | null;
    readonly linuxCgroupActive: boolean;
  },
  swarmCpuPercent: number | null,
  effectiveMaxCpuPercent: number,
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
    swarmCpuPercent,
    memoryPercent,
    cpuCount: host.cpuCount,
    totalMemoryBytes: host.totalMemoryBytes,
    availableMemoryBytes: host.availableMemoryBytes,
    maxCpuPercent: swarm.limits.compute.maxCpuPercent,
    effectiveMaxCpuPercent,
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
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const random = yield* SecureRandom.SecureRandom;

  const readBurnStopPercent = (): Effect.Effect<number> =>
    Option.isSome(serverSettingsOpt)
      ? serverSettingsOpt.value.getSettings.pipe(
          Effect.map((s) => s.swarmDefaults?.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT),
          Effect.orElseSucceed(() => DEFAULT_SWARM_BURN_STOP_PERCENT),
        )
      : Effect.succeed(DEFAULT_SWARM_BURN_STOP_PERCENT);

  const evaluateSemaphore = yield* Semaphore.make(1);
  const burnHistoryRef = yield* Ref.make(
    new Map<string, ReadonlyArray<{ readonly atMs: number; readonly usedPercent: number }>>(),
  );
  const lastSampleMsRef = yield* Ref.make(new Map<string, number>());
  const softLimitedNotifiedRef = yield* Ref.make(new Map<SwarmId, Set<string>>());
  const lastWeeklyWindowRef = yield* Ref.make(
    new Map<string, { readonly resetsAt: string | null; readonly usedPercent: number | null }>(),
  );
  const lastSwarmCpuRef = yield* Ref.make<{
    readonly atNanos: bigint;
    readonly usageMicros: number;
    readonly lastPercent: number | null;
  } | null>(null);

  const readSwarmSliceStatus = () =>
    agentScope.swarmSliceStatus?.() ??
    Effect.succeed({
      sliceName: null,
      linuxCgroupActive: false,
      cpuUsageMicros: null,
      cpuCapacityCores: null,
      appliedMaxCpuPercent: null,
    });

  const sampleSwarmCpuPercent = Effect.fn("SwarmQuotaMonitor.sampleSwarmCpuPercent")(function* (
    cpuUsageMicros: number | null | undefined,
    cpuCapacityCores: number,
  ) {
    if (
      cpuUsageMicros == null ||
      !Number.isFinite(cpuUsageMicros) ||
      !Number.isFinite(cpuCapacityCores) ||
      cpuCapacityCores <= 0
    ) {
      yield* Ref.set(lastSwarmCpuRef, null);
      return null;
    }
    const nowNanos = yield* Clock.monotonicTimeNanos;
    return yield* Ref.modify(lastSwarmCpuRef, (prev) => {
      if (prev === null) {
        return [null, { atNanos: nowNanos, usageMicros: cpuUsageMicros, lastPercent: null }];
      }
      const deltaMicros = cpuUsageMicros - prev.usageMicros;
      if (deltaMicros < 0) {
        // Slice was recreated and usage_usec restarted; never reuse the previous slice's reading.
        return [null, { atNanos: nowNanos, usageMicros: cpuUsageMicros, lastPercent: null }];
      }
      const elapsedNanos = nowNanos - prev.atNanos;
      if (elapsedNanos < 0n) {
        return [null, { atNanos: nowNanos, usageMicros: cpuUsageMicros, lastPercent: null }];
      }
      if (elapsedNanos < 1_000_000_000n) {
        return [prev.lastPercent, prev];
      }
      const elapsedMicros = Number(elapsedNanos) / 1_000;
      const rawPercent = (deltaMicros / (elapsedMicros * cpuCapacityCores)) * 100;
      const clamped = Math.max(0, Math.min(100, Math.round(rawPercent * 10) / 10));
      return [clamped, { atNanos: nowNanos, usageMicros: cpuUsageMicros, lastPercent: clamped }];
    });
  });

  const resolveEffectiveMaxCpuPercent = (
    swarm: SwarmRecord,
    activeSwarms: ReadonlyArray<SwarmRecord>,
    sliceStatus: {
      readonly linuxCgroupActive: boolean;
      readonly appliedMaxCpuPercent?: number | null | undefined;
    },
  ): number => {
    if (!sliceStatus.linuxCgroupActive) {
      return swarm.limits.compute.maxCpuPercent;
    }
    if (
      sliceStatus.appliedMaxCpuPercent != null &&
      Number.isFinite(sliceStatus.appliedMaxCpuPercent)
    ) {
      return sliceStatus.appliedMaxCpuPercent;
    }
    if (activeSwarms.length === 0) {
      return swarm.limits.compute.maxCpuPercent;
    }
    let tightest = activeSwarms[0]!.limits.compute.maxCpuPercent;
    for (const active of activeSwarms.slice(1)) {
      tightest = Math.min(tightest, active.limits.compute.maxCpuPercent);
    }
    return tightest;
  };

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
    const burnStopPercent = yield* readBurnStopPercent();
    const result = evaluateQuotas(swarm, providers, sources, burnStopPercent, nowMs);
    const quotas: SwarmProviderLiveQuota[] = [];
    for (const quota of result.quotas) {
      const { weeklyUsedPercent } = quota;
      const instanceId = ProviderInstanceId.make(quota.providerInstanceId);
      const weeklyBurnRatePerHour = recordBurnHistory
        ? yield* updateBurnRate(instanceId, weeklyUsedPercent, nowMs)
        : yield* Ref.get(burnHistoryRef).pipe(
            Effect.map((history) => {
              const pts = history.get(instanceId);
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

      quotas.push({ ...quota, weeklyBurnRatePerHour });
    }
    return { ...result, quotas };
  });

  const listSwarmThreads = Effect.fn("SwarmQuotaMonitor.listSwarmThreads")(function* (
    swarm: SwarmRecord,
  ): Effect.fn.Return<ReadonlyArray<OrchestrationV2ThreadShell>> {
    const tag = swarmTagForId(swarm.id);
    const snapshot = yield* threads.readShellSnapshot({ familyOf: swarm.rootThreadId }).pipe(
      Effect.flatten,
      Effect.orElseSucceed(() => ({ threads: [] as OrchestrationV2ThreadShell[] })),
    );
    return snapshot.threads.filter(
      (thread) => thread.tags?.includes(tag) && !hasSwarmDashboardTag(thread.tags),
    );
  });

  const haltSingleThread = Effect.fn("SwarmQuotaMonitor.haltSingleThread")(function* (
    swarm: SwarmRecord,
    thread: OrchestrationV2ThreadShell,
    reason: string,
    cancelQueuedRuns = true,
  ) {
    const targetProjectId = thread.projectId ?? swarm.projectId;
    if (cancelQueuedRuns) {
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
    }
    const interruptCommandId = CommandId.make(`swarm:hard-cap-interrupt:${yield* random.uuidV4()}`);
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
  });

  const haltProviderThreads = Effect.fn("SwarmQuotaMonitor.haltProviderThreads")(function* (
    swarm: SwarmRecord,
    quota: SwarmProviderLiveQuota,
    reason: string,
  ) {
    const providerInstanceId = ProviderInstanceId.make(quota.providerInstanceId);
    const swarmThreads = yield* listSwarmThreads(swarm);
    const allowGrace =
      quota.enabled && quota.weeklyUsedPercent !== null && quota.weeklyUsedPercent < 99;
    const graceThreads: Array<OrchestrationV2ThreadShell> = [];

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

      const isActive = thread.activeRunId != null || thread.status === "running";
      if (allowGrace && isActive && !hasSwarmAdvisorTag(thread.tags)) {
        const wrapCmdId = CommandId.make(`swarm:wrapup-cmd:${yield* random.uuidV4()}`);
        const wrapMsgId = MessageId.make(`swarm:wrapup-msg:${yield* random.uuidV4()}`);
        yield* threads
          .sendToThread({
            projectId: targetProjectId,
            commandId: wrapCmdId,
            threadId: thread.id,
            messageId: wrapMsgId,
            text: `[Swarm Wrap-Up] ${reason} Stop further exploration now. Persist your artifacts, record verified findings and ruled-out dead ends in workspace notes/ and the board, update your task status (done or blocked), and finish cleanly.`,
            attachments: [],
            mode: "auto",
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.ignore);
        graceThreads.push(thread);
      } else {
        yield* haltSingleThread(swarm, thread, reason, false);
      }
    }

    if (graceThreads.length > 0) {
      yield* Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(SWARM_CONCLUDE_GRACE_MS));
        const latestSwarmOpt = yield* boardStore.getSwarm(swarm.id);
        if (
          latestSwarmOpt._tag !== "Some" ||
          latestSwarmOpt.value.pausedProviders[quota.providerInstanceId] === undefined
        ) {
          return;
        }
        const latestThreads = yield* listSwarmThreads(latestSwarmOpt.value);
        const latestById = new Map(latestThreads.map((t) => [t.id, t]));
        for (const thread of graceThreads) {
          const current = latestById.get(thread.id);
          if (!current) continue;
          const stillActive = current.activeRunId != null || current.status === "running";
          if (stillActive) {
            yield* haltSingleThread(latestSwarmOpt.value, current, reason, true);
          } else {
            yield* boardStore.releaseLeasesForThread({
              swarmId: latestSwarmOpt.value.id,
              threadId: current.id,
              resetStatusToOpen: true,
            });
          }
        }
      }).pipe(Effect.ignore, Effect.forkDetach);
    }
  });

  const postGeneralSystemNotice = Effect.fn("SwarmQuotaMonitor.postGeneralSystemNotice")(function* (
    swarmId: SwarmId,
    body: string,
  ) {
    const channel = yield* boardStore.findChannel(swarmId, "general").pipe(Effect.option);
    if (channel._tag !== "Some") return;
    yield* boardStore
      .postBoardMessage({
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

  const reportExhaustion = Effect.fn("SwarmQuotaMonitor.reportExhaustion")(function* (
    swarmId: SwarmId,
    providerId: ProviderInstanceId,
    threadId: ThreadId,
    failure: OrchestrationV2ProviderFailure,
  ) {
    if (failure.class !== "usage_limit") return false;
    const exhausted =
      /subscription quota exhausted|usage limit (?:reached|exceeded)|(?:hit|reached) your (?:(?:usage|session|weekly) )?limit|5-hour limit reached/i.test(
        failure.message,
      );
    if (
      !exhausted &&
      failure.code !== "usage_limit_reached" &&
      failure.code !== "usageLimitExceeded"
    )
      return false;
    // Some proxies only put the subscription reset in the error message.
    const reset =
      failure.resetAt ??
      /resets? at (\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d))/i.exec(failure.message)?.[1];
    return yield* evaluateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const swarm = yield* boardStore.requireSwarm(swarmId);
        if (
          (swarm.status !== "running" && swarm.status !== "paused_budget") ||
          !swarm.limits.providerQuotas[providerId]?.enabled
        )
          return false;
        const now = yield* Clock.currentTimeMillis;
        const until = reset ? Date.parse(reset) : now + 5 * 60_000;
        if (!Number.isFinite(until) || until <= now) return false;
        const pause = swarm.pausedProviders[providerId];
        if (pause && !pause.affectedTaskKeys) return false;
        const keys = (yield* boardStore.listTasks(swarmId, "in_progress"))
          .filter((task) => task.assigneeThreadId === threadId)
          .map((task) => task.key);
        const affectedTaskKeys = [...new Set([...(pause?.affectedTaskKeys ?? []), ...keys])];
        const resetsAt = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(until)));
        yield* boardStore.updateSwarmState({
          swarmId,
          pausedProviders: {
            ...swarm.pausedProviders,
            [providerId]: {
              reason: "rate_limit",
              pausedAt:
                pause?.pausedAt ?? IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(now))),
              resetsAt: reset ? resetsAt : (pause?.resetsAt ?? resetsAt),
              affectedTaskKeys,
            },
          },
        });
        if (!pause) {
          const notice = `${providerId} exhausted its subscription quota. New work is paused until ${resetsAt}. Check swarm status for affected tasks${keys.length ? " including " + keys.join(", ") : ""}.`;
          yield* postGeneralSystemNotice(swarmId, notice);
          yield* wakeOrchestrator(swarm, `[Swarm Quota] ${notice}`);
        }
        return true;
      }),
    );
  });

  const reconcileSwarm = Effect.fn("SwarmQuotaMonitor.reconcileSwarm")(function* (
    swarm: SwarmRecord,
    providers: ReadonlyArray<ServerProvider>,
    sources: ReadonlyArray<UsageLimitSourceSnapshot>,
    compute: SwarmComputeLiveState,
    nowMs: number,
    options?: { readonly forceSample?: boolean; readonly changed?: readonly string[] },
  ) {
    if (swarm.status === "completed" || swarm.status === "stopped") {
      return;
    }

    const { quotas, expiredBurnTargets } = yield* buildQuotasForSwarm(
      swarm,
      providers,
      sources,
      true,
      nowMs,
    );
    if (expiredBurnTargets.length > 0) {
      const cleared = yield* boardStore
        .clearExpiredBurnTargets({
          swarmId: swarm.id,
          expectedTargets: expiredBurnTargets,
        })
        .pipe(Effect.orElseSucceed(() => false));
      // If a concurrent limits edit replaced the burn target, abort this stale pass so we do not
      // apply an outdated hard-limit pause or cancel queued runs before the newer pass runs.
      if (!cleared) {
        return;
      }
    }
    if (swarm.status === "paused_user") return;
    const notifications: string[] = [];
    if (options?.changed?.length)
      notifications.push("Updated quotas for " + options.changed.join(", ") + ".");
    for (const { providerInstanceId, burnTarget, reason } of expiredBurnTargets) {
      const outcome =
        burnTarget.afterBurn === "disable" ? "provider disabled" : "saved limits restored";
      const message = `${providerInstanceId} burn ended at ${reason === "reset" ? "weekly reset" : "the burn threshold"}; ${outcome}.`;
      notifications.push(message);
      yield* postGeneralSystemNotice(swarm.id, message);
      if (burnTarget.afterBurn === "disable") {
        const quota = quotas.find((q) => q.providerInstanceId === providerInstanceId);
        if (quota) yield* haltProviderThreads(swarm, quota, message);
      }
    }
    const nowIso = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs)));

    const lastSampleMs = (yield* Ref.get(lastSampleMsRef)).get(swarm.id) ?? 0;
    if (
      options?.forceSample === true ||
      nowMs - lastSampleMs >= MIN_SAMPLE_INTERVAL_MS ||
      lastSampleMs === 0
    ) {
      const providerWeeklyPercent: Record<string, number> = {};
      for (const quota of quotas) {
        if (quota.weeklyUsedPercent !== null) {
          providerWeeklyPercent[quota.providerInstanceId] = quota.weeklyUsedPercent;
        }
      }
      yield* boardStore.appendMetricSample(swarm.id, {
        sampledAt: nowIso,
        cpuPercent: compute.cpuPercent,
        swarmCpuPercent: compute.swarmCpuPercent ?? null,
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
        if (quota.enabled && quota.state === "soft_limited" && !quota.burnActive) {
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

    if (newlySoftLimited.length)
      notifications.push(
        "Soft quota threshold reached for " +
          newlySoftLimited.map((q) => q.label).join(", ") +
          ". Avoid new work on those providers.",
      );

    const nextPaused: Record<string, SwarmProviderPauseState> = { ...swarm.pausedProviders };
    const newlyHardLimited: Array<SwarmProviderLiveQuota> = [];
    const resumedProviders: Array<SwarmProviderLiveQuota> = [];

    for (const quota of quotas) {
      const existingPause = nextPaused[quota.providerInstanceId];
      if (quota.enabled && quota.state === "hard_limited") {
        if (!existingPause || existingPause.reason === "rate_limit") {
          nextPaused[quota.providerInstanceId] = {
            reason: "hard_limit",
            resetsAt: quota.weeklyResetsAt,
            pausedAt: nowIso,
          };
          newlyHardLimited.push(quota);
        }
      } else if (
        quota.enabled &&
        existingPause?.affectedTaskKeys &&
        existingPause.resetsAt &&
        Date.parse(existingPause.resetsAt) > nowMs
      ) {
        continue;
      } else if (quota.enabled && quota.burnPaused) {
        if (existingPause?.reason !== "rate_limit" || existingPause.affectedTaskKeys) {
          notifications.push(
            `${quota.label} burn paused until ${quota.burnPaused === "session" ? "the 5h reset" : "routing and usage are verified"}.`,
          );
          const targetAccount =
            quota.burnTarget?.accountKey != null
              ? quota.accounts?.find((a) => a.key === quota.burnTarget?.accountKey)
              : undefined;
          nextPaused[quota.providerInstanceId] = {
            reason: "rate_limit",
            resetsAt:
              quota.burnPaused === "session"
                ? (targetAccount?.sessionResetsAt ?? quota.sessionResetsAt)
                : null,
            pausedAt: nowIso,
          };
        }
      } else if (existingPause) {
        const resetAdvanced = hasWeeklyResetTimestampAdvanced(
          existingPause.resetsAt,
          quota.weeklyResetsAt,
        );
        const sameResetWindow =
          existingPause.resetsAt === quota.weeklyResetsAt ||
          (existingPause.resetsAt !== null &&
            quota.weeklyResetsAt !== null &&
            Number.isFinite(Date.parse(existingPause.resetsAt)) &&
            Number.isFinite(Date.parse(quota.weeklyResetsAt)) &&
            Math.abs(Date.parse(quota.weeklyResetsAt) - Date.parse(existingPause.resetsAt)) <
              MIN_WEEKLY_RESET_ADVANCE_MS);
        const clearedByLimitRaise =
          sameResetWindow &&
          quota.weeklyUsedPercent !== null &&
          quota.weeklyUsedPercent < quota.hardLimitPercent;
        const clearedByBurn = quota.burnActive === true && quota.state === "ok";
        const clearedRateLimit = existingPause.reason === "rate_limit";
        const clearedByReset =
          (resetAdvanced ||
            (existingPause.resetsAt === null &&
              quota.weeklyUsedPercent !== null &&
              quota.weeklyUsedPercent <= 5)) &&
          (quota.weeklyUsedPercent === null || quota.weeklyUsedPercent < quota.hardLimitPercent);
        if (
          !quota.enabled ||
          clearedByLimitRaise ||
          clearedByBurn ||
          clearedRateLimit ||
          (clearedByReset &&
            swarm.limits.providerQuotas[quota.providerInstanceId]?.autoResumeOnReset === true)
        ) {
          delete nextPaused[quota.providerInstanceId];
          if (quota.enabled) {
            resumedProviders.push(quota);
          }
        }
      }
    }

    for (const quota of newlyHardLimited) {
      notifications.push(quota.label + " reached its hard limit.");
      yield* haltProviderThreads(
        swarm,
        quota,
        `Weekly hard quota limit (${quota.hardLimitPercent}%) reached for ${quota.label}.`,
      );
      yield* postGeneralSystemNotice(
        swarm.id,
        `Provider **${quota.label}** hit its weekly hard cap (${quota.weeklyUsedPercent?.toFixed(1) ?? "?"}% / ${quota.hardLimitPercent}%). Running chats on this provider were asked to wrap up before pausing${quota.weeklyResetsAt ? ` until reset at ${quota.weeklyResetsAt}` : ""}.`,
      );
    }

    const nonPausedResetProviders = yield* Ref.modify(lastWeeklyWindowRef, (current) => {
      const next = new Map(current);
      const resets: Array<SwarmProviderLiveQuota> = [];
      for (const quota of quotas) {
        const key = `${swarm.id}:${quota.providerInstanceId}`;
        const prev = current.get(key);
        const alreadyHandledByUnpause =
          resumedProviders.some((r) => r.providerInstanceId === quota.providerInstanceId) ||
          nextPaused[quota.providerInstanceId] !== undefined;
        if (quota.enabled && !alreadyHandledByUnpause && prev) {
          const resetTimestampAdvanced =
            hasWeeklyResetTimestampAdvanced(prev.resetsAt, quota.weeklyResetsAt) &&
            isMeaningfulQuotaResetDrop(prev.usedPercent, quota.weeklyUsedPercent);
          const usageDroppedToZero =
            prev.usedPercent !== null &&
            prev.usedPercent >= 15 &&
            quota.weeklyUsedPercent !== null &&
            quota.weeklyUsedPercent <= 5;
          if (resetTimestampAdvanced || usageDroppedToZero) {
            resets.push(quota);
          }
        }
        next.set(key, {
          resetsAt: quota.weeklyResetsAt,
          usedPercent: quota.weeklyUsedPercent,
        });
      }
      return [resets, next];
    });

    if (swarm.status === "running" && nonPausedResetProviders.length > 0) {
      const details = nonPausedResetProviders
        .map((q) => {
          const used = q.weeklyUsedPercent === null ? "n/a" : `${q.weeklyUsedPercent.toFixed(0)}%`;
          const countdown = formatResetCountdown(q.weeklyResetsAt, nowMs);
          return `${q.label} (${used}/${q.hardLimitPercent}%${countdown ? `, resets in ${countdown}` : ""})`;
        })
        .join(", ");
      yield* postGeneralSystemNotice(
        swarm.id,
        `Weekly quota reset for **${details}**. Fresh capacity is available.`,
      );
      notifications.push(`Weekly quota reset for ${details}.`);
    }

    const enabledQuotas = quotas.filter((q) => q.enabled);
    const allEnabledPaused =
      (enabledQuotas.length > 0 ||
        expiredBurnTargets.some(({ burnTarget }) => burnTarget.afterBurn === "disable")) &&
      enabledQuotas.every((q) => nextPaused[q.providerInstanceId] !== undefined);

    let nextStatus = swarm.status;
    let wokeFromBudget = false;
    if (allEnabledPaused && (swarm.status === "running" || swarm.status === "draining")) {
      nextStatus = "paused_budget";
    } else if (
      !allEnabledPaused &&
      swarm.status === "paused_budget" &&
      (resumedProviders.length > 0 ||
        (options?.changed?.length && enabledQuotas.some((q) => q.state === "ok")))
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
      const labels = resumedProviders
        .map((q) => {
          const keys = swarm.pausedProviders[q.providerInstanceId]?.affectedTaskKeys;
          return keys?.length ? `${q.label} (${keys.join(", ")})` : q.label;
        })
        .join(", ");
      yield* postGeneralSystemNotice(
        swarm.id,
        `Provider quota recovered for **${labels}**.${wokeFromBudget ? " Swarm automatically resumed." : ""}`,
      );
      notifications.push(
        `Quota availability recovered for ${labels}. Check open board tasks and continue orchestrating the swarm.`,
      );
    }
    if (nextStatus === "running" && notifications.length) {
      const header = nonPausedResetProviders.length ? "[Swarm Quota Reset]" : "[Swarm Quota]";
      yield* wakeOrchestrator(
        swarm,
        `${header} ${notifications.join(" ")}\n${quotaSummary(quotas, nextPaused, nowMs) || "No providers enabled."}`,
      );
    }
  });

  const readCachedInputs = Effect.fn("SwarmQuotaMonitor.readCachedInputs")(function* () {
    return yield* Effect.all({
      providers: providerRegistry.getProviders,
      sources: usageLimitSources.current,
      host: hostResources.read,
      sliceStatus: readSwarmSliceStatus(),
    });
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
    },
  );

  const evaluateCached = Effect.fn("SwarmQuotaMonitor.evaluateCached")(function* (
    selected?: SwarmRecord,
    forceSample = false,
    changed: readonly string[] = [],
  ) {
    const activeSwarms = yield* boardStore.listSwarms({ includeEnded: false });
    if (!selected && !activeSwarms.length) return;
    const { providers, sources, host, sliceStatus } = yield* readCachedInputs();
    const nowMs = yield* Clock.currentTimeMillis;
    const swarmCpuPercent = yield* sampleSwarmCpuPercent(
      sliceStatus.cpuUsageMicros,
      sliceStatus.cpuCapacityCores != null && sliceStatus.cpuCapacityCores > 0
        ? sliceStatus.cpuCapacityCores
        : host.cpuCount,
    );
    for (const swarm of selected ? [selected] : activeSwarms) {
      const compute = computeSnapshotFromHost(
        swarm,
        host,
        sliceStatus,
        swarmCpuPercent,
        resolveEffectiveMaxCpuPercent(swarm, activeSwarms, sliceStatus),
      );
      yield* reconcileSwarm(swarm, providers, sources, compute, nowMs, { forceSample, changed });
    }
  });

  // Keep network reads outside the semaphore. Limits writes and reconciliation share it.
  const evaluateAllActive = Effect.gen(function* () {
    if (!(yield* boardStore.listSwarms({ includeEnded: false })).length) return;
    yield* refreshActiveProviders();
    yield* evaluateSemaphore.withPermits(1)(evaluateCached());
  });

  const evaluateOne = Effect.fn("SwarmQuotaMonitor.evaluateOne")(function* (
    swarmId: SwarmId,
    options?: {
      readonly refresh?: boolean | undefined;
      readonly forceSample?: boolean | undefined;
    },
  ) {
    if (options?.refresh !== false) yield* refreshActiveProviders();
    yield* evaluateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const swarm = yield* boardStore.getSwarm(swarmId);
        if (Option.isSome(swarm)) yield* evaluateCached(swarm.value, options?.forceSample);
      }),
    );
  });

  const saveLimits = Effect.fn("SwarmQuotaMonitor.saveLimits")(function* (
    input: SwarmUpdateLimitsInput,
    managesProviders: boolean,
  ) {
    const before = yield* boardStore.requireSwarm(input.swarmId);
    const previous = before.limits.providerQuotas;
    const next = input.limits.providerQuotas;
    const changed = [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter(
      (id) => !Equal.equals(previous[id], next[id]),
    );
    const starts = changed.filter((id) => {
      const target = next[id]?.burnTarget;
      const current = previous[id]?.burnTarget;
      return (
        target &&
        (!previous[id]?.enabled ||
          current?.accountKey !== target.accountKey ||
          current.resetsAt !== target.resetsAt ||
          current.scope !== target.scope)
      );
    });
    const checkTargets = Effect.gen(function* () {
      const [providers, sources, threshold, now] = yield* Effect.all([
        providerRegistry.getProviders,
        usageLimitSources.current,
        readBurnStopPercent(),
        Clock.currentTimeMillis,
      ]);
      const { quotas, routes } = evaluateQuotas(
        { ...before, limits: input.limits },
        providers,
        sources,
        threshold,
        now,
      );
      for (const id of starts) {
        const quota = quotas.find((q) => q.providerInstanceId === id);
        const target = quota?.burnTarget;
        if (
          !target ||
          (target.accountKey !== null && (!routes.has(id) || target.scope === "provider")) ||
          (target.accountKey === null && quota?.burnPaused === "routing")
        ) {
          return yield* new SwarmRequestError({
            code: "invalid_input",
            message: `Cannot burn ${id}. Refresh quotas and choose an available subscription.`,
          });
        }
      }
      return routes;
    });
    if (starts.length) {
      const routes = yield* checkTargets;
      for (const id of starts) {
        const route = routes.get(id);
        if (!route) continue;
        if (!managesProviders) {
          if (route.models.size) continue;
          return yield* new SwarmRequestError({
            code: "provider_blocked",
            message:
              "Provider management permission is required to configure subscription routing.",
          });
        }
        yield* usageLimitSources
          .ensureBurnRoute(route.sourceId, route.accountId)
          .pipe(
            Effect.mapError(
              (error) => new SwarmRequestError({ code: "provider_blocked", message: error.detail }),
            ),
          );
      }
    }
    yield* evaluateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* boardStore.requireSwarm(input.swarmId);
        if (!Equal.equals(current.limits, before.limits))
          return yield* new SwarmRequestError({
            code: "conflict",
            message: "Quota settings changed. Refresh and try again.",
          });
        if (starts.length) {
          const routes = yield* checkTargets;
          if (starts.some((id) => next[id]?.burnTarget?.accountKey && !routes.get(id)?.models.size))
            return yield* new SwarmRequestError({
              code: "provider_blocked",
              message: "The selected subscription has no verified route.",
            });
        }
        const updated = yield* boardStore.updateSwarmLimits(input);
        yield* evaluateCached(updated, false, changed);
      }),
    );
  });

  const getProviderQuotas = Effect.fn("SwarmQuotaMonitor.getProviderQuotas")(function* (
    swarm: SwarmRecord,
  ) {
    const [providers, sources, nowMs] = yield* Effect.all([
      providerRegistry.getProviders,
      usageLimitSources.current,
      Clock.currentTimeMillis,
    ]);
    const { quotas } = yield* buildQuotasForSwarm(swarm, providers, sources, false, nowMs);
    return quotas;
  });

  const getComputeState = Effect.fn("SwarmQuotaMonitor.getComputeState")(function* (
    swarm: SwarmRecord,
  ) {
    const [host, sliceStatus, activeSwarms] = yield* Effect.all([
      hostResources.read,
      readSwarmSliceStatus(),
      boardStore.listSwarms({ includeEnded: false }),
    ]);
    const cpuCapacityCores =
      sliceStatus.cpuCapacityCores != null && sliceStatus.cpuCapacityCores > 0
        ? sliceStatus.cpuCapacityCores
        : host.cpuCount;
    const swarmCpuPercent = yield* sampleSwarmCpuPercent(
      sliceStatus.cpuUsageMicros,
      cpuCapacityCores,
    );
    return computeSnapshotFromHost(
      swarm,
      host,
      sliceStatus,
      swarmCpuPercent,
      resolveEffectiveMaxCpuPercent(swarm, activeSwarms, sliceStatus),
    );
  });

  const canSpawnAny = Effect.fn("SwarmQuotaMonitor.canSpawnAny")(function* (swarm: SwarmRecord) {
    const [quotas, compute] = yield* Effect.all([getProviderQuotas(swarm), getComputeState(swarm)]);
    if (compute.memoryPercent > swarm.limits.compute.maxMemoryPercent) {
      return false;
    }
    if (
      !compute.linuxCgroupActive &&
      compute.cpuPercent !== null &&
      compute.cpuPercent > swarm.limits.compute.maxCpuPercent
    ) {
      return false;
    }
    return quotas.some(
      (q) =>
        q.enabled && q.state === "ok" && swarm.pausedProviders[q.providerInstanceId] === undefined,
    );
  });

  const checkSpawnAdmission = Effect.fn("SwarmQuotaMonitor.checkSpawnAdmission")(function* (
    swarm: SwarmRecord,
    providerInstanceId: ProviderInstanceId,
    model?: string | null | undefined,
  ) {
    const [providers, sources, nowMs, compute] = yield* Effect.all([
      providerRegistry.getProviders,
      usageLimitSources.current,
      Clock.currentTimeMillis,
      getComputeState(swarm),
    ]);
    const { quotas, routes } = evaluateQuotas(
      swarm,
      providers,
      sources,
      yield* readBurnStopPercent(),
      nowMs,
    );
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
    if (swarm.pausedProviders[providerInstanceId] !== undefined) {
      return yield* new SwarmRequestError({
        code: "budget_exceeded",
        message: `Provider "${quota.label}" is currently paused for this swarm.`,
      });
    }
    if (model && quota.burnActive && quota.burnTarget?.accountKey != null) {
      const route = routes.get(providerInstanceId);
      if (!route || !routedModel(route, quota.driver, { instanceId: providerInstanceId, model })) {
        return yield* new SwarmRequestError({
          code: "provider_blocked",
          message: `The selected subscription cannot serve "${model}". No other subscription will be used.`,
        });
      }
    }
    if (quota.state === "hard_limited" || quota.state === "soft_limited") {
      if (quota.burnActive && quota.state === "soft_limited") {
        return yield* new SwarmRequestError({
          code: "budget_exceeded",
          message:
            quota.burnPaused === "routing"
              ? "Burn is waiting for verified routing and usage."
              : "Burn is waiting for the subscription's 5h reset.",
        });
      }
      const cap = quota.state === "hard_limited" ? quota.hardLimitPercent : quota.softLimitPercent;
      return yield* new SwarmRequestError({
        code: "budget_exceeded",
        message: `Provider "${quota.label}" is at ${quota.weeklyUsedPercent?.toFixed(1) ?? "?"}% weekly usage (limit ${cap}%).`,
      });
    }
    if (
      !compute.linuxCgroupActive &&
      compute.cpuPercent !== null &&
      compute.cpuPercent > swarm.limits.compute.maxCpuPercent
    ) {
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
    reportExhaustion,
    saveLimits,
    evaluateNow: Effect.fn("SwarmQuotaMonitor.evaluateNow")(() => evaluateAllActive),
    evaluateSwarmNow: evaluateOne,
    getProviderQuotas,
    getComputeState,
    canSpawnAny,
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
