import {
  CommandId,
  DEFAULT_SWARM_BURN_STOP_PERCENT,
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
  type SwarmProviderQuotaAccount,
  type SwarmProviderQuotaPolicy,
  type SwarmProviderQuotaState,
  type SwarmQuotaBurnTarget,
  type SwarmRecord,
  SwarmRequestError,
  ThreadTag,
  type UsageLimitSourceSnapshot,
  hasSwarmAdvisorTag,
  hasSwarmDashboardTag,
  swarmTagForId,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import {
  accountKeyResolver,
  hubLimitWindows,
  hubRoutes,
  instanceHubs,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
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
import { BoardStore } from "./BoardStore.ts";

const POLL_INTERVAL = Duration.seconds(30);
const MIN_SAMPLE_INTERVAL_MS = 30_000;
const BURN_HISTORY_WINDOW_MS = 2 * 60 * 60 * 1000;
const MIN_WEEKLY_RESET_ADVANCE_MS = 60 * 60 * 1000;
const MIN_WEEKLY_RESET_DROP_PERCENT = 15;
const MAX_POST_RESET_USED_PERCENT = 10;
const BURN_SESSION_SPILLOVER_PERCENT = 95;
export const SWARM_CONCLUDE_GRACE_MS = 5 * 60 * 1000;

function hasWeeklyResetTimestampAdvanced(
  previousResetsAt: string | null,
  currentResetsAt: string | null,
): boolean {
  if (
    previousResetsAt === null ||
    currentResetsAt === null ||
    currentResetsAt === previousResetsAt
  ) {
    return false;
  }
  const prevMs = Date.parse(previousResetsAt);
  const currMs = Date.parse(currentResetsAt);
  if (!Number.isFinite(prevMs) || !Number.isFinite(currMs)) {
    return false;
  }
  return currMs - prevMs >= MIN_WEEKLY_RESET_ADVANCE_MS;
}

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

export function formatResetCountdown(resetsAt: string | null, nowMs: number): string | null {
  if (!resetsAt) return null;
  const targetMs = Date.parse(resetsAt);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = Math.max(0, targetMs - nowMs);
  const totalMinutes = Math.round(diffMs / 60_000);
  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }
  const totalHours = Math.round(diffMs / 3_600_000);
  if (totalHours < 48) {
    return `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

const DEFAULT_PROVIDER_POLICY: SwarmProviderQuotaPolicy = {
  enabled: false,
  softLimitPercent: 65,
  hardLimitPercent: 70,
  autoResumeOnReset: true,
};

export class SwarmQuotaMonitor extends Context.Service<
  SwarmQuotaMonitor,
  {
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

function selectUsageWindow(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  kind: "weekly" | "session",
): ServerProviderUsageWindow | null {
  const candidates = windows.filter((window) => window.kind === kind);
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;
  if (kind === "weekly") {
    // Keep the account-wide aggregate weekly window ahead of model-scoped sub-buckets.
    const aggregate = candidates.find(
      (window) => window.id === "seven_day" || window.id === "weekly" || window.id === "secondary",
    );
    if (aggregate !== undefined) return aggregate;
  }
  let best = candidates[0]!;
  for (const candidate of candidates.slice(1)) {
    if (candidate.usedPercent > best.usedPercent) {
      best = candidate;
      continue;
    }
    if (
      candidate.usedPercent === best.usedPercent &&
      Boolean(candidate.resetsAt) &&
      !best.resetsAt
    ) {
      best = candidate;
    }
  }
  return best;
}

interface UsageWindowReading {
  readonly checkedAt: string;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
}

function checkedAtMs(checkedAt: string | undefined): number {
  if (!checkedAt) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(checkedAt);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function pickFreshestWindow(
  readings: ReadonlyArray<UsageWindowReading>,
  kind: "weekly" | "session",
): ServerProviderUsageWindow | null {
  let bestWindow: ServerProviderUsageWindow | null = null;
  let bestCheckedAt = Number.NEGATIVE_INFINITY;
  for (const reading of readings) {
    const window = selectUsageWindow(reading.windows, kind);
    if (window === null) continue;
    const timestamp = checkedAtMs(reading.checkedAt);
    if (bestWindow === null || timestamp > bestCheckedAt) {
      bestWindow = window;
      bestCheckedAt = timestamp;
    }
  }
  return bestWindow;
}

function pooledUsageWindow(window: LimitPoolWindow): ServerProviderUsageWindow {
  const resetsAt = window.resets.at(-1)?.member.window.resetsAt;
  return {
    id: window.id,
    kind: window.kind,
    label: window.label,
    usedPercent: window.usedPercent,
    ...(resetsAt ? { resetsAt } : {}),
  };
}

function pooledReadings(pooled: ReadonlyArray<LimitPoolWindow>): Array<UsageWindowReading> {
  const windows = pooled.map(pooledUsageWindow);
  return (["weekly", "session"] as const).flatMap((kind) => {
    const selected = selectUsageWindow(windows, kind);
    const pool = selected ? pooled[windows.indexOf(selected)] : undefined;
    const checkedAt = pool?.members
      .map((member) => member.account.limits.checkedAt)
      .toSorted()
      .at(-1);
    return selected && checkedAt ? [{ checkedAt, windows: [selected] }] : [];
  });
}

function pooledAccounts(
  pooled: ReadonlyArray<LimitPoolWindow>,
  hubAccountCount: number,
  nowMs: number,
): ReadonlyArray<SwarmProviderQuotaAccount> | undefined {
  const windows = pooled.map(pooledUsageWindow);
  const selected = selectUsageWindow(windows, "weekly");
  const pool = selected ? pooled[windows.indexOf(selected)] : undefined;
  if (!pool || (pool.members.length <= 1 && hubAccountCount <= 1)) return undefined;
  const accounts = pool.members.map((member): SwarmProviderQuotaAccount => {
    const sessionWindow = selectUsageWindow(member.account.limits.windows, "session");
    const resetEntry = pool.resets.find((entry) => entry.member === member);
    return {
      key: member.account.key,
      label: member.account.displayName ?? member.account.email ?? member.account.key,
      email: member.account.email ?? null,
      weeklyUsedPercent: member.window.usedPercent ?? 0,
      weeklyResetsAt: member.window.resetsAt ?? null,
      sessionUsedPercent: sessionWindow?.usedPercent ?? null,
      sessionResetsAt: sessionWindow?.resetsAt ?? null,
      ...(resetEntry !== undefined ? { restoresPercent: resetEntry.restoresPercent } : {}),
      capacityWeight: member.capacityWeight ?? 1,
    };
  });
  return accounts.toSorted((a, b) => {
    const aMs = a.weeklyResetsAt ? Date.parse(a.weeklyResetsAt) : Number.NaN;
    const bMs = b.weeklyResetsAt ? Date.parse(b.weeklyResetsAt) : Number.NaN;
    const aFuture = Number.isFinite(aMs) && aMs > nowMs;
    const bFuture = Number.isFinite(bMs) && bMs > nowMs;
    if (aFuture !== bFuture) return aFuture ? -1 : 1;
    const aValid = Number.isFinite(aMs);
    const bValid = Number.isFinite(bMs);
    if (aValid !== bValid) return aValid ? -1 : 1;
    if (aValid && bValid && aMs !== bMs) return aMs - bMs;
    return a.key.localeCompare(b.key);
  });
}

function findUsageWindows(
  provider: ServerProvider,
  providers: ReadonlyArray<ServerProvider>,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  resolveAccountKey: ReturnType<typeof accountKeyResolver>,
  nowMs: number,
): {
  readonly weekly: ServerProviderUsageWindow | null;
  readonly session: ServerProviderUsageWindow | null;
  readonly accounts: ReadonlyArray<SwarmProviderQuotaAccount> | undefined;
  readonly hubAccountCount: number;
} {
  const hubs = instanceHubs(provider, sources);
  const hubAccountCount = hubs.reduce(
    (sum, hub) => sum + hub.accounts.filter((account) => account.driver === provider.driver).length,
    0,
  );
  const pooled =
    hubs.length > 0 ? hubLimitWindows(provider.driver, null, providers, hubs, nowMs) : null;
  const hubReadings = pooled ? pooledReadings(pooled) : [];
  const directLimits = provider.usageLimits?.unavailable ? null : (provider.usageLimits ?? null);

  const providerKey = resolveAccountKey({
    driver: provider.driver,
    email: provider.auth.email,
    workspaceId: provider.auth.workspaceId,
    usageLimits: provider.usageLimits,
  });
  const allCliproxyForDriver = sources
    .flatMap((source) => source.accounts)
    .filter((account) => account.driver === provider.driver);
  const matchedCliproxy =
    providerKey === null
      ? []
      : allCliproxyForDriver.filter(
          (account) =>
            account.usageLimits.unavailable === undefined &&
            resolveAccountKey(account) === providerKey,
        );

  const matchedHttp: Array<UsageWindowReading> = sources.flatMap((source) =>
    (source.quotaAccounts ?? [])
      .filter((account) => account.providerInstanceId === provider.instanceId)
      .map((account) => ({
        checkedAt: source.checkedAt,
        windows: account.windows,
      })),
  );

  // Put direct first so equal timestamps keep direct while any strictly newer reading wins per window.
  const readings: Array<UsageWindowReading> = [
    ...(directLimits ? [{ checkedAt: directLimits.checkedAt, windows: directLimits.windows }] : []),
    ...matchedCliproxy.map((account) => ({
      checkedAt: account.usageLimits.checkedAt,
      windows: account.usageLimits.windows,
    })),
    ...hubReadings,
    ...matchedHttp,
  ];

  // Only fall back to a sole cliproxy account when no weekly reading exists and the provider
  // itself has no account identity (never attribute a rejected or ambiguous hub account).
  const providerHasIdentity = Boolean(
    provider.auth.email?.trim() ||
    provider.auth.workspaceId ||
    provider.usageLimits?.credentialFingerprint,
  );
  const soleCliproxy =
    !providerHasIdentity && hubs.length === 0 && allCliproxyForDriver.length === 1
      ? allCliproxyForDriver[0]
      : undefined;
  if (
    pickFreshestWindow(readings, "weekly") === null &&
    soleCliproxy !== undefined &&
    soleCliproxy.usageLimits.unavailable === undefined
  ) {
    readings.push({
      checkedAt: soleCliproxy.usageLimits.checkedAt,
      windows: soleCliproxy.usageLimits.windows,
    });
  }

  const routedReadings = [...hubReadings, ...matchedHttp];
  const routes = hubRoutes(hubs, provider.driver, null);
  const localLoginIsRouted =
    hubAccountCount === 0 ||
    (providerKey !== null &&
      hubs.some((hub) =>
        hub.accounts.some(
          (account) => routes(account) && resolveAccountKey(account) === providerKey,
        ),
      ));
  const pickWindow = (kind: "weekly" | "session") =>
    hubs.length === 0
      ? pickFreshestWindow(readings, kind)
      : (pickFreshestWindow(routedReadings, kind) ??
        (localLoginIsRouted ? pickFreshestWindow(readings, kind) : null));
  return {
    weekly: pickWindow("weekly"),
    session: pickWindow("session"),
    accounts: pooled ? pooledAccounts(pooled, hubAccountCount, nowMs) : undefined,
    hubAccountCount,
  };
}

type BurnEvaluation =
  | { readonly status: "none" }
  | { readonly status: "active"; readonly spilloverPaused: boolean }
  | { readonly status: "expired" };

function weightedAverageUsedPercent(
  accounts: ReadonlyArray<SwarmProviderQuotaAccount>,
): number | null {
  if (accounts.length === 0) return null;
  let totalWeight = 0;
  let weightedSum = 0;
  for (const account of accounts) {
    const weight =
      account.capacityWeight && account.capacityWeight > 0 ? account.capacityWeight : 1;
    totalWeight += weight;
    weightedSum += account.weeklyUsedPercent * weight;
  }
  return totalWeight > 0 ? weightedSum / totalWeight : null;
}

function evaluateBurnTarget(input: {
  readonly policy: SwarmProviderQuotaPolicy;
  readonly weeklyUsedPercent: number | null;
  readonly weeklyResetsAt: string | null;
  readonly accounts: ReadonlyArray<SwarmProviderQuotaAccount> | undefined;
  readonly hubAccountCount: number;
  readonly burnStopPercent: number;
  readonly nowMs: number;
}): BurnEvaluation {
  const burnTarget = input.policy.burnTarget;
  if (!burnTarget || !input.policy.enabled) {
    return { status: "none" };
  }
  const targetResetMs = Date.parse(burnTarget.resetsAt);
  if (!Number.isFinite(targetResetMs) || targetResetMs <= input.nowMs) {
    return { status: "expired" };
  }
  if (burnTarget.scope === "provider") {
    if (
      burnTarget.accountKey !== null ||
      !input.accounts ||
      input.accounts.length <= 1 ||
      input.accounts.length < input.hubAccountCount
    ) {
      return { status: "expired" };
    }
    const pooledUsed = weightedAverageUsedPercent(input.accounts);
    if (pooledUsed === null) {
      return { status: "expired" };
    }
    const soonestReset =
      input.accounts.find((account) => {
        if (!account.weeklyResetsAt) return false;
        const ms = Date.parse(account.weeklyResetsAt);
        return Number.isFinite(ms) && ms > input.nowMs;
      })?.weeklyResetsAt ?? input.weeklyResetsAt;
    if (hasWeeklyResetTimestampAdvanced(burnTarget.resetsAt, soonestReset)) {
      return { status: "expired" };
    }
    if (pooledUsed >= input.burnStopPercent) {
      return { status: "expired" };
    }
    return { status: "active", spilloverPaused: false };
  }
  if (burnTarget.accountKey !== null) {
    const target = input.accounts?.find((account) => account.key === burnTarget.accountKey);
    if (!target) {
      return { status: "expired" };
    }
    if (hasWeeklyResetTimestampAdvanced(burnTarget.resetsAt, target.weeklyResetsAt)) {
      return { status: "expired" };
    }
    if (target.weeklyUsedPercent >= input.burnStopPercent) {
      return { status: "expired" };
    }
    const others = (input.accounts ?? []).filter((account) => account.key !== target.key);
    const otherUsed = weightedAverageUsedPercent(others);
    const targetSessionFull =
      target.sessionUsedPercent !== null &&
      target.sessionUsedPercent !== undefined &&
      target.sessionUsedPercent >= BURN_SESSION_SPILLOVER_PERCENT;
    const spilloverPaused =
      targetSessionFull && (otherUsed === null || otherUsed >= input.policy.hardLimitPercent);
    return { status: "active", spilloverPaused };
  }
  if (input.accounts !== undefined && input.accounts.length > 0) {
    return { status: "expired" };
  }
  if (hasWeeklyResetTimestampAdvanced(burnTarget.resetsAt, input.weeklyResetsAt)) {
    return { status: "expired" };
  }
  if (input.weeklyUsedPercent !== null && input.weeklyUsedPercent >= input.burnStopPercent) {
    return { status: "expired" };
  }
  return { status: "active", spilloverPaused: false };
}

function classifyProviderQuotaState(input: {
  readonly policy: SwarmProviderQuotaPolicy;
  readonly provider: ServerProvider;
  readonly weeklyUsedPercent: number | null;
  readonly burn: BurnEvaluation;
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
  if (input.burn.status === "active") {
    return input.burn.spilloverPaused ? "soft_limited" : "ok";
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
    const quotas: Array<SwarmProviderLiveQuota> = [];
    const expiredBurnTargets: Array<{
      readonly providerInstanceId: string;
      readonly burnTarget: SwarmQuotaBurnTarget;
    }> = [];
    const seen = new Set<string>();
    const disabledRegistryIds = new Set<string>();
    // Resolve account keys across every enabled provider login and every CLIProxy account
    // (including unreadable probes) so missing workspace IDs never cross-contaminate workspaces.
    const resolveAccountKey = accountKeyResolver([
      ...providers
        .filter((provider) => provider.enabled)
        .map((provider) => ({
          driver: provider.driver,
          email: provider.auth.email,
          workspaceId: provider.auth.workspaceId,
          usageLimits: provider.usageLimits,
        })),
      ...sources.flatMap((source) => source.accounts),
    ]);

    for (const provider of providers) {
      if (!provider.enabled || provider.status === "disabled") {
        disabledRegistryIds.add(provider.instanceId);
        continue;
      }
      seen.add(provider.instanceId);
      const policy = swarm.limits.providerQuotas[provider.instanceId] ?? DEFAULT_PROVIDER_POLICY;
      const { weekly, session, accounts, hubAccountCount } = findUsageWindows(
        provider,
        providers,
        sources,
        resolveAccountKey,
        nowMs,
      );
      const weeklyUsedPercent = weekly?.usedPercent ?? null;
      const weeklyResetsAt = weekly?.resetsAt ?? null;
      const sessionUsedPercent = session?.usedPercent ?? null;
      const sessionResetsAt = session?.resetsAt ?? null;
      const burn = evaluateBurnTarget({
        policy,
        weeklyUsedPercent,
        weeklyResetsAt,
        accounts,
        hubAccountCount,
        burnStopPercent,
        nowMs,
      });
      if (burn.status === "expired" && policy.burnTarget) {
        expiredBurnTargets.push({
          providerInstanceId: provider.instanceId,
          burnTarget: policy.burnTarget,
        });
      }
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
        state: classifyProviderQuotaState({ policy, provider, weeklyUsedPercent, burn }),
        ...(accounts !== undefined ? { accounts: [...accounts] } : {}),
        ...(burn.status === "active" && policy.burnTarget
          ? { burnTarget: policy.burnTarget, burnActive: true }
          : {}),
        burnStopPercent,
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
        burnStopPercent,
      });
    }

    return { quotas, expiredBurnTargets };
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
    const allowGrace = quota.weeklyUsedPercent !== null && quota.weeklyUsedPercent < 99;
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
    options?: { readonly forceSample?: boolean },
  ) {
    if (
      swarm.status === "paused_user" ||
      swarm.status === "completed" ||
      swarm.status === "stopped"
    ) {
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

    if (swarm.status === "running" && newlySoftLimited.length > 0) {
      const details = newlySoftLimited
        .map((q) =>
          q.burnActive
            ? `${q.label} (burn target 5h session limit reached; waiting for 5h reset)`
            : `${q.label} (${q.weeklyUsedPercent?.toFixed(0) ?? "?"}%/${q.softLimitPercent}%)`,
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
        if (!existingPause || existingPause.reason === "rate_limit") {
          nextPaused[quota.providerInstanceId] = {
            reason: "hard_limit",
            resetsAt: quota.weeklyResetsAt,
            pausedAt: nowIso,
          };
          newlyHardLimited.push(quota);
        }
      } else if (quota.enabled && quota.burnActive && quota.state === "soft_limited") {
        if (!existingPause) {
          const targetAccount =
            quota.burnTarget?.accountKey != null
              ? quota.accounts?.find((a) => a.key === quota.burnTarget?.accountKey)
              : undefined;
          nextPaused[quota.providerInstanceId] = {
            reason: "rate_limit",
            resetsAt: targetAccount?.sessionResetsAt ?? null,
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

    // Re-check stored limits right before pausing or halting running chats in case a concurrent
    // updateSwarmLimits write landed outside the semaphore after reconcileSwarm read the swarm row.
    if (newlyHardLimited.length > 0) {
      const freshOpt = yield* boardStore.getSwarm(swarm.id);
      if (freshOpt._tag !== "Some") return;
      const clearedProviderIds = new Set(
        expiredBurnTargets.map((entry) => entry.providerInstanceId),
      );
      const limitsChangedConcurrently = newlyHardLimited.some((quota) => {
        const prevPolicy = swarm.limits.providerQuotas[quota.providerInstanceId];
        const freshPolicy = freshOpt.value.limits.providerQuotas[quota.providerInstanceId];
        const expectedBurn = clearedProviderIds.has(quota.providerInstanceId)
          ? undefined
          : prevPolicy?.burnTarget;
        return (
          freshPolicy?.enabled !== prevPolicy?.enabled ||
          freshPolicy?.hardLimitPercent !== prevPolicy?.hardLimitPercent ||
          (freshPolicy?.burnTarget?.accountKey ?? null) !== (expectedBurn?.accountKey ?? null) ||
          (freshPolicy?.burnTarget?.resetsAt ?? null) !== (expectedBurn?.resetsAt ?? null) ||
          (freshPolicy?.burnTarget?.scope ?? "account") !== (expectedBurn?.scope ?? "account")
        );
      });
      if (limitsChangedConcurrently) {
        return;
      }
    }

    for (const quota of newlyHardLimited) {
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
      yield* wakeOrchestrator(
        swarm,
        `[Swarm Quota Reset] Weekly quota reset for ${details}. Consider deploying freshly reset capacity for ideation, critique, or parallel work.`,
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

  // Refresh external provider/hub readings outside the semaphore so user limit edits reconcile
  // immediately against cached readings without waiting behind multi-second network polls.
  const evaluateAllActive = Effect.gen(function* () {
    const initialSwarms = yield* boardStore.listSwarms({ includeEnded: false });
    if (initialSwarms.length === 0) return;
    yield* refreshActiveProviders();
    yield* evaluateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const [activeSwarms, inputs, nowMs] = yield* Effect.all([
          boardStore.listSwarms({ includeEnded: false }),
          readCachedInputs(),
          Clock.currentTimeMillis,
        ]);
        if (activeSwarms.length === 0) return;
        const { providers, sources, host, sliceStatus } = inputs;
        const cpuCapacityCores =
          sliceStatus.cpuCapacityCores != null && sliceStatus.cpuCapacityCores > 0
            ? sliceStatus.cpuCapacityCores
            : host.cpuCount;
        const swarmCpuPercent = yield* sampleSwarmCpuPercent(
          sliceStatus.cpuUsageMicros,
          cpuCapacityCores,
        );
        for (const swarm of activeSwarms) {
          const compute = computeSnapshotFromHost(
            swarm,
            host,
            sliceStatus,
            swarmCpuPercent,
            resolveEffectiveMaxCpuPercent(swarm, activeSwarms, sliceStatus),
          );
          yield* reconcileSwarm(swarm, providers, sources, compute, nowMs);
        }
      }),
    );
  });

  const evaluateOne = Effect.fn("SwarmQuotaMonitor.evaluateOne")(function* (
    swarmId: SwarmId,
    options?: {
      readonly refresh?: boolean | undefined;
      readonly forceSample?: boolean | undefined;
    },
  ) {
    if (options?.refresh !== false) {
      yield* refreshActiveProviders();
    }
    yield* evaluateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const swarmOpt = yield* boardStore.getSwarm(swarmId);
        if (swarmOpt._tag !== "Some") return;
        const [activeSwarms, inputs, nowMs] = yield* Effect.all([
          boardStore.listSwarms({ includeEnded: false }),
          readCachedInputs(),
          Clock.currentTimeMillis,
        ]);
        const { providers, sources, host, sliceStatus } = inputs;
        const cpuCapacityCores =
          sliceStatus.cpuCapacityCores != null && sliceStatus.cpuCapacityCores > 0
            ? sliceStatus.cpuCapacityCores
            : host.cpuCount;
        const swarmCpuPercent = yield* sampleSwarmCpuPercent(
          sliceStatus.cpuUsageMicros,
          cpuCapacityCores,
        );
        const compute = computeSnapshotFromHost(
          swarmOpt.value,
          host,
          sliceStatus,
          swarmCpuPercent,
          resolveEffectiveMaxCpuPercent(swarmOpt.value, activeSwarms, sliceStatus),
        );
        yield* reconcileSwarm(swarmOpt.value, providers, sources, compute, nowMs, {
          forceSample: options?.forceSample === true,
        });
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
    const { quotas } = yield* buildQuotasForSwarm(swarm, providers, sources, false, nowMs);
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
      const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
      if (provider) {
        const hubs = instanceHubs(provider, sources);
        const modelPool =
          hubs.length > 0 ? hubLimitWindows(provider.driver, model, providers, hubs, nowMs) : null;
        const modelWeekly = modelPool
          ? (() => {
              const windows = modelPool.map(pooledUsageWindow);
              const selected = selectUsageWindow(windows, "weekly");
              return selected ? modelPool[windows.indexOf(selected)] : undefined;
            })()
          : undefined;
        const targetServesModel =
          modelWeekly !== undefined &&
          modelWeekly.members.some((member) => member.account.key === quota.burnTarget?.accountKey);
        if (!targetServesModel) {
          const policy =
            swarm.limits.providerQuotas[provider.instanceId] ?? DEFAULT_PROVIDER_POLICY;
          const fallbackUsed = modelWeekly?.usedPercent ?? quota.weeklyUsedPercent;
          const normalState = classifyProviderQuotaState({
            policy,
            provider,
            weeklyUsedPercent: fallbackUsed,
            burn: { status: "none" },
          });
          if (normalState === "hard_limited" || normalState === "soft_limited") {
            const cap =
              normalState === "hard_limited" ? quota.hardLimitPercent : quota.softLimitPercent;
            return yield* new SwarmRequestError({
              code: "budget_exceeded",
              message: `Provider "${quota.label}" burn target cannot serve model "${model}", and remaining pool is at ${fallbackUsed?.toFixed(1) ?? "?"}% weekly usage (limit ${cap}%).`,
            });
          }
        }
      }
    }
    if (quota.state === "hard_limited" || quota.state === "soft_limited") {
      if (quota.burnActive && quota.state === "soft_limited") {
        return yield* new SwarmRequestError({
          code: "budget_exceeded",
          message: `Provider "${quota.label}" burn target reached its 5h session limit; waiting for cooldown to protect remaining pool quota.`,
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
