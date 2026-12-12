import {
  DEFAULT_SWARM_BURN_STOP_PERCENT,
  DEFAULT_SWARM_HARD_QUOTA_PERCENT,
  DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
  DEFAULT_SWARM_AUTO_RESUME_ON_RESET,
  type ModelSelection,
  ProviderDriverKind,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type SwarmProviderLiveQuota,
  type SwarmProviderQuotaAccount,
  type SwarmProviderQuotaPolicy,
  type SwarmProviderQuotaState,
  type SwarmQuotaBurnTarget,
  type SwarmRecord,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import {
  accountKeyResolver,
  hubLimitWindows,
  hubRoutes,
  instanceHubs,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeCatalogApiModelId,
} from "../provider/ClaudeModelCatalog.ts";
import { windowLimitsModel } from "../provider/claudeUsageLimits.ts";
import { burnRoutes } from "../usage/cliproxyApi.ts";

export const MIN_WEEKLY_RESET_ADVANCE_MS = 60 * 60 * 1000;
export function hasWeeklyResetTimestampAdvanced(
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
  softLimitPercent: DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
  hardLimitPercent: DEFAULT_SWARM_HARD_QUOTA_PERCENT,
  autoResumeOnReset: DEFAULT_SWARM_AUTO_RESUME_ON_RESET,
};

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
  nowMs: number,
): ReadonlyArray<SwarmProviderQuotaAccount> | undefined {
  const windows = pooled.map(pooledUsageWindow);
  const selected = selectUsageWindow(windows, "weekly");
  const pool = selected ? pooled[windows.indexOf(selected)] : undefined;
  if (!pool) return undefined;
  const accounts = pool.members.map((member): SwarmProviderQuotaAccount => {
    const sessionWindow = selectUsageWindow(member.account.limits.windows, "session");
    const resetEntry = pool.resets.find((entry) => entry.member === member);
    return {
      key: member.account.hubAccount?.key ?? member.account.key,
      ...(member.account.limits.resetCredits?.nextExpiresAt
        ? { resetCreditExpiresAt: member.account.limits.resetCredits.nextExpiresAt }
        : {}),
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
  readonly pooled: ReadonlyArray<LimitPoolWindow> | null;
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
    accounts: pooled ? pooledAccounts(pooled, nowMs) : undefined,
    hubAccountCount,
    pooled,
  };
}

interface Route {
  readonly sourceId: string;
  readonly accountId: string;
  readonly models: ReadonlyMap<string, string>;
}

function accountRoute(
  provider: ServerProvider,
  sources: readonly UsageLimitSourceSnapshot[],
  pooled: readonly LimitPoolWindow[] | null,
  key: string,
): Route | undefined {
  if (provider.driver !== "claudeAgent" && provider.driver !== "codex") return;
  const hubs = instanceHubs(provider, sources);
  const source = hubs.length === 1 ? hubs[0] : undefined;
  if (!source || source.error) return;
  const target = pooled
    ?.flatMap((pool) => pool.members)
    .find((m) => m.account.hubAccount?.key === key)?.account.hubAccount;
  if (!target || target.sourceId !== source.id) return;
  const account = source.accounts.find((a) => a.id === target.accountId);
  if (
    !account ||
    account.usageLimits.unavailable ||
    Date.parse(account.usageLimits.checkedAt) < Date.parse(source.checkedAt)
  )
    return;
  const routes = burnRoutes(source, account.id);
  const exhausted = account.usageLimits.windows.filter(
    (window) => window.usedPercent >= 100 && !windowLimitsModel(window, null),
  );
  const models = exhausted.length
    ? new Map(
        [...routes].filter(
          ([model]) => !exhausted.some((window) => windowLimitsModel(window, model)),
        ),
      )
    : routes;
  return { sourceId: source.id, accountId: account.id, models };
}

export function routedModel(route: Route, driver: string, selection: ModelSelection) {
  const model =
    driver === "claudeAgent"
      ? resolveClaudeCatalogApiModelId(BUNDLED_CLAUDE_MODEL_CATALOG, selection)
      : selection.model;
  const base = model.replace(/\[1m\]$|\([^()]+\)$/i, "");
  const exact = route.models.get(model);
  if (exact) return exact;
  const routed = route.models.get(base);
  return routed ? routed + model.slice(base.length) : undefined;
}

type BurnEvaluation =
  | { readonly status: "none" }
  | { readonly status: "active"; readonly paused?: "session" | "routing" }
  | { readonly status: "expired"; readonly reason: "reset" | "threshold" };

function evaluateBurnTarget(input: {
  readonly policy: SwarmProviderQuotaPolicy;
  readonly weeklyUsedPercent: number | null;
  readonly weeklyResetsAt: string | null;
  readonly sessionUsedPercent: number | null;
  readonly accounts: ReadonlyArray<SwarmProviderQuotaAccount> | undefined;
  readonly hubAccountCount: number;
  readonly burnStopPercent: number;
  readonly nowMs: number;
  readonly route: Route | undefined;
}): BurnEvaluation {
  const target = input.policy.burnTarget;
  if (!target || !input.policy.enabled) return { status: "none" };
  const account = input.accounts?.find((a) => a.key === target.accountKey);
  const whole = target.scope === "provider";
  const resetsAt = whole
    ? input.accounts?.[0]?.weeklyResetsAt
    : target.accountKey !== null
      ? account?.weeklyResetsAt
      : input.weeklyResetsAt;
  if (Date.parse(target.resetsAt) <= input.nowMs) return { status: "expired", reason: "reset" };
  if (whole && (!input.accounts || input.accounts.length < input.hubAccountCount))
    return { status: "active", paused: "routing" };
  if (hasWeeklyResetTimestampAdvanced(target.resetsAt, resetsAt ?? null))
    return { status: "expired", reason: "reset" };
  const used = target.accountKey !== null ? account?.weeklyUsedPercent : input.weeklyUsedPercent;
  if (used == null || !resetsAt || (!whole && target.accountKey === null && input.accounts))
    return { status: "active", paused: "routing" };
  if (used >= input.burnStopPercent) return { status: "expired", reason: "threshold" };
  if (target.accountKey !== null && !input.route?.models.size)
    return { status: "active", paused: "routing" };
  const session = account ? account.sessionUsedPercent : input.sessionUsedPercent;
  if (!whole && session != null && session >= 100) return { status: "active", paused: "session" };
  return { status: "active" };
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
    return input.burn.paused ? "soft_limited" : "ok";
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

export function evaluateQuotas(
  swarm: SwarmRecord,
  providers: ReadonlyArray<ServerProvider>,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  burnStopPercent: number,
  nowMs: number,
) {
  const routes = new Map<string, Route>();
  const quotas: Array<SwarmProviderLiveQuota> = [];
  const expiredBurnTargets: Array<{
    readonly providerInstanceId: string;
    readonly burnTarget: SwarmQuotaBurnTarget;
    readonly reason: "reset" | "threshold";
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
    const { weekly, session, accounts, hubAccountCount, pooled } = findUsageWindows(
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
    const route = policy.burnTarget?.accountKey
      ? accountRoute(provider, sources, pooled, policy.burnTarget.accountKey)
      : undefined;
    if (route) routes.set(provider.instanceId, route);
    const burn = evaluateBurnTarget({
      route,
      sessionUsedPercent,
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
        reason: burn.reason,
      });
    }
    const disabled = burn.status === "expired" && policy.burnTarget?.afterBurn === "disable";
    quotas.push({
      providerInstanceId: provider.instanceId,
      driver: provider.driver,
      label: provider.displayName ?? provider.driver,
      enabled: policy.enabled && !disabled,
      softLimitPercent: policy.softLimitPercent,
      hardLimitPercent: policy.hardLimitPercent,
      weeklyUsedPercent,
      weeklyResetsAt,
      weeklyBurnRatePerHour: null,
      sessionUsedPercent,
      sessionResetsAt,
      state: disabled
        ? "blocked"
        : classifyProviderQuotaState({ policy, provider, weeklyUsedPercent, burn }),
      ...(accounts !== undefined ? { accounts: [...accounts] } : {}),
      ...(burn.status === "active" && policy.burnTarget
        ? {
            burnTarget: policy.burnTarget,
            burnActive: true,
            ...(burn.paused ? { burnPaused: burn.paused } : {}),
            ...(route ? { burnModels: [...route.models.keys()] } : {}),
          }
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

  return { quotas, expiredBurnTargets, routes };
}

export function quotaSummary(
  quotas: readonly SwarmProviderLiveQuota[],
  paused: SwarmRecord["pausedProviders"],
  nowMs: number,
) {
  const percent = (used: number | null | undefined) =>
    used == null ? "unknown" : `${Number(used.toFixed(1))}%`;
  const reset = (at: string | null | undefined) =>
    at ? `, resets in ${formatResetCountdown(at, nowMs)}` : "";
  return quotas
    .filter((q) => q.enabled)
    .map((q) => {
      const target = q.burnTarget;
      const state = paused[q.providerInstanceId] ? "paused" : q.state;
      if (!target)
        return `${q.label}: ${state}, weekly ${percent(q.weeklyUsedPercent)} used (soft ${q.softLimitPercent}%, hard ${q.hardLimitPercent}%${reset(q.accounts?.[0]?.weeklyResetsAt ?? q.weeklyResetsAt)})`;
      const accountIndex = q.accounts?.findIndex((a) => a.key === target.accountKey) ?? -1;
      const account = q.accounts?.[accountIndex];
      const scope =
        target.accountKey !== null
          ? `account ${account ? accountIndex + 1 : "unavailable"} only, no fallback`
          : target.scope === "provider"
            ? "whole pool"
            : "subscription";
      const used = target.accountKey !== null ? account?.weeklyUsedPercent : q.weeklyUsedPercent;
      const session = account ?? q;
      const action =
        q.burnPaused === "routing"
          ? "wait for verified routing and usage"
          : q.burnPaused === "session"
            ? "wait for the 5h reset"
            : state === "ok"
              ? "prefer for compatible work"
              : "unavailable";
      const after =
        target.afterBurn === "disable"
          ? "disable provider"
          : `restore soft ${q.softLimitPercent}% and hard ${q.hardLimitPercent}%`;
      const models = q.burnModels?.length ? `; eligible models: ${q.burnModels.join(", ")}` : "";
      const credit = account?.resetCreditExpiresAt
        ? `; manual reset credit expires ${account.resetCreditExpiresAt}`
        : "";
      return `${q.label}: burn ${scope}, ${action}; weekly ${percent(used)} used, stop at ${q.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT}% or reset${reset(target.resetsAt)}; pool limits suspended, then ${after}; 5h ${percent(session.sessionUsedPercent)} used${reset(session.sessionResetsAt)}${credit}${models}`;
    })
    .join("; ");
}
