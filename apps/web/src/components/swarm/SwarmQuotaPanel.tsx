import {
  DEFAULT_SWARM_BURN_STOP_PERCENT,
  DEFAULT_SWARM_HARD_QUOTA_PERCENT,
  DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
  type SwarmLimits,
  type SwarmMetricSample,
  type SwarmModelBucketEntry,
  type SwarmProviderLiveQuota,
  type SwarmProviderQuotaAccount,
  type SwarmProviderQuotaPolicy,
  type SwarmQuotaBurnTarget,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { BanIcon, FlameIcon, ShieldAlertIcon, TimerIcon } from "lucide-react";
import { useEffect, useState } from "react";

import type { SwarmChartTimeRange } from "~/swarmTabStore";
import { Badge } from "../ui/badge";
import { DraftInput } from "../ui/draft-input";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AccountChip, accountInitials } from "../usage/UsageLimitsPooled";
import { SwarmMetricChart } from "./SwarmMetricChart";
import { summarizeProviderModelBuckets } from "./swarmModelPolicyHints";

const SERIES_COLORS = [
  "var(--chart-1, #60a5fa)",
  "var(--chart-2, #34d399)",
  "var(--chart-3, #f59e0b)",
  "var(--chart-4, #c084fc)",
  "var(--chart-5, #fb7185)",
];

function stateBadge(state: SwarmProviderLiveQuota["state"], gt: ReturnType<typeof useGT>) {
  switch (state) {
    case "ok":
      return { label: gt`OK`, variant: "success" as const };
    case "soft_limited":
      return { label: gt`Soft limit`, variant: "warning" as const };
    case "hard_limited":
      return { label: gt`Hard limit`, variant: "error" as const };
    case "blocked":
      return { label: gt`Blocked`, variant: "outline" as const };
    case "unavailable":
      return { label: gt`Unavailable`, variant: "outline" as const };
  }
}

function clampPercent(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function formatShortCountdown(
  resetsAt: string,
  nowMs: number,
  m: ReturnType<typeof useMessages>,
): string | null {
  const targetMs = Date.parse(resetsAt);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return null;
  return formatDuration(diffMs, m);
}

function accountShortLabel(account: SwarmProviderQuotaAccount): string {
  return account.email ? accountInitials(account.email) : account.label;
}

function resolveBurnCandidate(
  quota: SwarmProviderLiveQuota,
  burnStopPercent: number,
  nowMs: number,
): {
  readonly target: SwarmQuotaBurnTarget;
  readonly account: SwarmProviderQuotaAccount | null;
} | null {
  const accounts = quota.accounts;
  if (accounts && accounts.length > 0) {
    if (accounts.length === 1) return null;
    const soonest = accounts.find((account) => {
      if (!account.weeklyResetsAt) return false;
      const resetMs = Date.parse(account.weeklyResetsAt);
      return Number.isFinite(resetMs) && resetMs > nowMs;
    });
    if (!soonest || !soonest.weeklyResetsAt || soonest.weeklyUsedPercent >= burnStopPercent) {
      return null;
    }
    return {
      target: { accountKey: soonest.key, resetsAt: soonest.weeklyResetsAt },
      account: soonest,
    };
  }
  if (!quota.weeklyResetsAt) return null;
  const resetMs = Date.parse(quota.weeklyResetsAt);
  if (!Number.isFinite(resetMs) || resetMs <= nowMs) return null;
  if (quota.weeklyUsedPercent !== null && quota.weeklyUsedPercent >= burnStopPercent) return null;
  return {
    target: { accountKey: null, resetsAt: quota.weeklyResetsAt },
    account: null,
  };
}

function formatQuotaResetLabel(
  resetsAt: string,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string | null {
  const targetMs = Date.parse(resetsAt);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return gt`Resets now`;
  if (diffMs < 60_000) return gt`Resets momentarily`;
  return gt`Resets in ${{ duration: formatDuration(diffMs, m) }}`;
}

export function SwarmQuotaPanel({
  quotas,
  limits,
  samples,
  modelBuckets,
  modelPolicyNote,
  disabled = false,
  onUpdateLimits,
  timeRange,
  onTimeRangeChange,
}: {
  readonly quotas: ReadonlyArray<SwarmProviderLiveQuota>;
  readonly limits: SwarmLimits;
  readonly samples: ReadonlyArray<SwarmMetricSample>;
  readonly modelBuckets?: ReadonlyArray<SwarmModelBucketEntry> | undefined;
  readonly modelPolicyNote?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onUpdateLimits: (next: SwarmLimits) => void;
  readonly timeRange?: SwarmChartTimeRange | undefined;
  readonly onTimeRangeChange?: ((next: SwarmChartTimeRange) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes relative quota reset countdowns once per minute while mounted
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const tierLabels = {
    primary: gt`Primary`,
    rare: gt`Rare`,
    specialized: gt`Specialized`,
  };

  const updatePolicy = (providerId: string, patch: Partial<SwarmProviderQuotaPolicy>) => {
    const current = limits.providerQuotas[providerId] ?? {
      enabled: false,
      softLimitPercent: DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
      hardLimitPercent: DEFAULT_SWARM_HARD_QUOTA_PERCENT,
    };
    const nextEnabled = patch.enabled ?? current.enabled;
    const soft = patch.softLimitPercent ?? current.softLimitPercent;
    const hard = Math.max(soft, patch.hardLimitPercent ?? current.hardLimitPercent);
    const nextBurnTarget = !nextEnabled
      ? undefined
      : "burnTarget" in patch
        ? (patch.burnTarget ?? undefined)
        : (current.burnTarget ?? undefined);
    onUpdateLimits({
      ...limits,
      providerQuotas: {
        ...limits.providerQuotas,
        [providerId]: {
          enabled: nextEnabled,
          softLimitPercent: soft,
          hardLimitPercent: hard,
          ...(nextBurnTarget !== undefined ? { burnTarget: nextBurnTarget } : {}),
        },
      },
    });
  };

  const sortedQuotas = quotas.toSorted((a, b) => Number(b.enabled) - Number(a.enabled));

  const chartSeries = sortedQuotas
    .filter((q) => q.enabled)
    .map((q, idx) => ({
      id: q.providerInstanceId,
      label: q.label,
      color: SERIES_COLORS[idx % SERIES_COLORS.length]!,
      values: samples.map((s) => s.providerWeeklyPercent[q.providerInstanceId] ?? null),
    }));

  const enabledQuotas = sortedQuotas.filter((q) => q.enabled);
  const firstSoft = enabledQuotas[0]?.softLimitPercent;
  const firstHard = enabledQuotas[0]?.hardLimitPercent;
  const thresholds = [
    ...(firstSoft !== undefined
      ? [
          {
            label: gt`Soft ${{ pct: firstSoft }}%`,
            value: firstSoft,
            color: "var(--warning, #f59e0b)",
          },
        ]
      : []),
    ...(firstHard !== undefined
      ? [
          {
            label: gt`Hard ${{ pct: firstHard }}%`,
            value: firstHard,
            color: "var(--destructive, #ef4444)",
          },
        ]
      : []),
  ];

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-foreground">{gt`Provider Weekly Quotas`}</h3>
          <p className="text-xs text-muted-foreground">
            {gt`Caps enforce per-provider weekly windows live. 5-hour session windows are surfaced read-only for orchestrator pacing.`}
          </p>
        </div>
        <label
          data-slot="label"
          className="flex shrink-0 cursor-pointer select-none items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <Switch
            checked={limits.autoResumeOnReset}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onUpdateLimits({ ...limits, autoResumeOnReset: Boolean(checked) })
            }
          />
          <span>{gt`Auto-resume on reset`}</span>
        </label>
      </div>

      <SwarmMetricChart
        title={gt`Weekly Quota History`}
        subtitle={gt`Utilization per enabled provider over time`}
        timestamps={samples.map((s) => s.sampledAt)}
        series={chartSeries}
        thresholds={thresholds}
        timeRange={timeRange}
        onTimeRangeChange={onTimeRangeChange}
        emptyLabel={gt`Waiting for first quota telemetry sample (polls every 30s)…`}
      />

      {modelPolicyNote?.trim() ? (
        <div className="rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{gt`Model Policy Note:`}</span>{" "}
          {modelPolicyNote.trim()}
        </div>
      ) : null}

      {sortedQuotas.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          {gt`No enabled providers configured on this environment.`}
        </div>
      ) : (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
          {sortedQuotas.map((quota) => {
            const badge = stateBadge(quota.state, gt);
            const weekly = quota.weeklyUsedPercent;
            const burnStop = quota.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT;
            const activeBurnTarget = quota.burnActive === true ? (quota.burnTarget ?? null) : null;
            const isBurning = quota.enabled && quota.burnActive === true;
            const burnCandidate = resolveBurnCandidate(quota, burnStop, nowMs);
            const activeBurnAccount =
              activeBurnTarget?.accountKey != null
                ? (quota.accounts?.find((a) => a.key === activeBurnTarget.accountKey) ?? null)
                : null;
            const accounts = quota.accounts && quota.accounts.length > 1 ? quota.accounts : null;
            const bucketHint = summarizeProviderModelBuckets(
              modelBuckets,
              quota.providerInstanceId,
              tierLabels,
            );
            return (
              <div
                key={quota.providerInstanceId}
                className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-border/70 bg-card/50 p-3.5"
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-sm font-medium wrap-anywhere text-foreground">
                          {quota.label}
                        </span>
                        <Badge variant={badge.variant} size="sm" className="shrink-0">
                          {badge.label}
                        </Badge>
                        {isBurning ? (
                          <Badge variant="warning" size="sm" className="shrink-0">
                            <FlameIcon className="size-3" />
                            {gt`Burning`}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-2xs text-muted-foreground">
                        {weekly === null
                          ? gt`Weekly reading unavailable`
                          : gt`Weekly: ${{ pct: weekly.toFixed(1) }}% used`}
                        {quota.weeklyBurnRatePerHour !== null
                          ? gt` · ${{ rate: quota.weeklyBurnRatePerHour.toFixed(1) }}%/hr`
                          : ""}
                      </p>
                      {bucketHint.summary ? (
                        <p className="mt-0.5 text-3xs text-muted-foreground">
                          {bucketHint.summary}
                        </p>
                      ) : null}
                    </div>
                    <label
                      data-slot="label"
                      className="flex cursor-pointer select-none items-center gap-2"
                    >
                      <span className="text-2xs text-muted-foreground">
                        {quota.enabled ? gt`Enabled` : gt`Blocked`}
                      </span>
                      <Switch
                        checked={quota.enabled}
                        disabled={disabled}
                        onCheckedChange={(checked) =>
                          updatePolicy(quota.providerInstanceId, { enabled: Boolean(checked) })
                        }
                        aria-label={gt`Allow ${{ provider: quota.label }} in swarm`}
                      />
                    </label>
                  </div>

                  {/* Weekly gauge with Soft / Hard limit markers */}
                  <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-muted/60">
                    {weekly !== null ? (
                      <div
                        className="h-full rounded-full transition-[width]"
                        style={{
                          width: `${Math.min(100, Math.max(0, weekly))}%`,
                          backgroundColor:
                            quota.state === "hard_limited"
                              ? "var(--destructive, #ef4444)"
                              : quota.state === "soft_limited"
                                ? "var(--warning, #f59e0b)"
                                : "var(--primary, #60a5fa)",
                        }}
                      />
                    ) : null}
                    <div
                      className="absolute inset-y-0 w-0.5 bg-warning/80"
                      style={{ left: `${quota.softLimitPercent}%` }}
                    />
                    <div
                      className="absolute inset-y-0 w-0.5 bg-error/90"
                      style={{ left: `${quota.hardLimitPercent}%` }}
                    />
                  </div>

                  {accounts ? (
                    <div className="flex min-w-0 gap-1.5">
                      {accounts.map((account) => {
                        const remaining = Math.max(
                          0,
                          Math.min(100, Math.round(100 - account.weeklyUsedPercent)),
                        );
                        const shortReset = account.weeklyResetsAt
                          ? formatShortCountdown(account.weeklyResetsAt, nowMs, m)
                          : null;
                        const isTarget = isBurning && activeBurnTarget?.accountKey === account.key;
                        const absoluteReset = account.weeklyResetsAt
                          ? new Date(account.weeklyResetsAt).toLocaleString([], {
                              month: "short",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : null;
                        return (
                          <Tooltip key={account.key}>
                            <TooltipTrigger
                              render={
                                <div
                                  className={`relative flex h-7 min-w-0 items-center justify-between gap-1.5 overflow-hidden rounded-md border px-2 text-2xs tabular-nums ${
                                    isTarget
                                      ? "border-warning/70 bg-warning/10"
                                      : "border-border/60 bg-muted/40"
                                  }`}
                                  style={{
                                    flexGrow:
                                      account.capacityWeight && account.capacityWeight > 0
                                        ? account.capacityWeight
                                        : 1,
                                    flexBasis: 0,
                                  }}
                                />
                              }
                            >
                              <div
                                className="pointer-events-none absolute inset-y-0 left-0 bg-foreground/10"
                                style={{ width: `${remaining}%` }}
                              />
                              <span className="relative flex min-w-0 items-center gap-1.5">
                                {account.email ? (
                                  <AccountChip email={account.email} />
                                ) : (
                                  <span className="truncate font-medium text-foreground">
                                    {account.label}
                                  </span>
                                )}
                                <span className="font-medium text-foreground">{remaining}%</span>
                              </span>
                              {shortReset ? (
                                <span className="relative shrink-0 text-3xs text-muted-foreground">
                                  {shortReset}
                                </span>
                              ) : null}
                            </TooltipTrigger>
                            <TooltipPopup>
                              <div className="space-y-0.5 text-xs">
                                <div className="font-medium">{account.label}</div>
                                <div>
                                  {gt`${{ remaining }}% left (${{ used: Math.round(account.weeklyUsedPercent) }}% used)`}
                                </div>
                                {absoluteReset ? (
                                  <div>{gt`Resets ${{ at: absoluteReset }}`}</div>
                                ) : null}
                                {account.sessionUsedPercent !== null &&
                                account.sessionUsedPercent !== undefined ? (
                                  <div>
                                    {gt`5h session: ${{ pct: Math.round(account.sessionUsedPercent) }}% used`}
                                  </div>
                                ) : null}
                              </div>
                            </TooltipPopup>
                          </Tooltip>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                    {(() => {
                      if (accounts) {
                        const nextAccount = accounts.find(
                          (account) =>
                            account.weeklyResetsAt !== null &&
                            Number.isFinite(Date.parse(account.weeklyResetsAt)) &&
                            Date.parse(account.weeklyResetsAt) > nowMs,
                        );
                        const shortReset = nextAccount?.weeklyResetsAt
                          ? formatShortCountdown(nextAccount.weeklyResetsAt, nowMs, m)
                          : null;
                        if (nextAccount && shortReset) {
                          const nextResetMs = Date.parse(nextAccount.weeklyResetsAt!);
                          const restores = accounts.reduce((sum, account) => {
                            if (!account.weeklyResetsAt) return sum;
                            const ms = Date.parse(account.weeklyResetsAt);
                            if (Number.isFinite(ms) && Math.abs(ms - nextResetMs) <= 60_000) {
                              return sum + (account.restoresPercent ?? 0);
                            }
                            return sum;
                          }, 0);
                          const label =
                            restores > 0
                              ? gt`Next reset: +${{ pct: restores }}% in ${{ duration: shortReset }}`
                              : gt`Next reset in ${{ duration: shortReset }}`;
                          return (
                            <Tooltip>
                              <TooltipTrigger
                                render={<span className="inline-flex items-center gap-1" />}
                              >
                                <TimerIcon className="size-3" />
                                {label}
                              </TooltipTrigger>
                              <TooltipPopup>
                                <div className="space-y-0.5 text-xs">
                                  {accounts.map((account) => {
                                    const at = account.weeklyResetsAt
                                      ? new Date(account.weeklyResetsAt).toLocaleString([], {
                                          month: "short",
                                          day: "numeric",
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        })
                                      : gt`Unknown`;
                                    return (
                                      <div key={account.key}>
                                        {account.label}: {at}
                                      </div>
                                    );
                                  })}
                                </div>
                              </TooltipPopup>
                            </Tooltip>
                          );
                        }
                      }
                      const resetLabel = quota.weeklyResetsAt
                        ? formatQuotaResetLabel(quota.weeklyResetsAt, nowMs, gt, m)
                        : null;
                      if (!resetLabel || !quota.weeklyResetsAt) {
                        return (
                          <span className="inline-flex items-center gap-1">
                            <span>{gt`No reset timestamp`}</span>
                          </span>
                        );
                      }
                      const absoluteReset = new Date(quota.weeklyResetsAt).toLocaleString([], {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      });
                      return (
                        <Tooltip>
                          <TooltipTrigger
                            render={<span className="inline-flex items-center gap-1" />}
                          >
                            <TimerIcon className="size-3" />
                            {resetLabel}
                          </TooltipTrigger>
                          <TooltipPopup>{absoluteReset}</TooltipPopup>
                        </Tooltip>
                      );
                    })()}
                    {quota.sessionUsedPercent !== null ? (
                      <Badge variant="outline" size="sm">
                        {gt`5h session: ${{ pct: quota.sessionUsedPercent.toFixed(0) }}% (pacing only)`}
                      </Badge>
                    ) : null}
                  </div>
                </div>

                {quota.enabled ? (
                  <div className="space-y-2.5 border-t border-border/50 pt-2.5">
                    {isBurning || burnCandidate ? (
                      <label
                        data-slot="label"
                        className="flex cursor-pointer select-none items-center justify-between gap-2 rounded-md border border-border/50 bg-background/40 px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
                            <FlameIcon
                              className={`size-3 shrink-0 ${isBurning ? "text-warning" : "text-muted-foreground"}`}
                            />
                            <span className="truncate">
                              {(() => {
                                const targetAccount = isBurning
                                  ? activeBurnAccount
                                  : (burnCandidate?.account ?? null);
                                if (isBurning) {
                                  return targetAccount
                                    ? gt`Burning ${{ account: accountShortLabel(targetAccount) }} to ${{ pct: burnStop }}%`
                                    : gt`Burning to ${{ pct: burnStop }}%`;
                                }
                                return targetAccount
                                  ? gt`Burn ${{ account: accountShortLabel(targetAccount) }} until reset`
                                  : gt`Burn until reset`;
                              })()}
                            </span>
                          </div>
                          <p className="text-3xs text-muted-foreground">
                            {(() => {
                              if (isBurning && quota.state === "soft_limited") {
                                return gt`Paused during 5h cooldown to protect remaining pool`;
                              }
                              const resetIso = isBurning
                                ? activeBurnTarget?.resetsAt
                                : burnCandidate?.target.resetsAt;
                              const countdown = resetIso
                                ? formatShortCountdown(resetIso, nowMs, m)
                                : null;
                              if (isBurning) {
                                return countdown
                                  ? gt`Stops at ${{ pct: burnStop }}% or reset (${{ duration: countdown }})`
                                  : gt`Stops at ${{ pct: burnStop }}% or next reset`;
                              }
                              return countdown
                                ? gt`Up to ${{ pct: burnStop }}% · resets in ${{ duration: countdown }}`
                                : gt`Up to ${{ pct: burnStop }}% until next reset`;
                            })()}
                          </p>
                        </div>
                        <Switch
                          checked={isBurning}
                          disabled={disabled || (!isBurning && !burnCandidate)}
                          onCheckedChange={(checked) => {
                            if (checked && burnCandidate) {
                              updatePolicy(quota.providerInstanceId, {
                                burnTarget: burnCandidate.target,
                              });
                            } else {
                              updatePolicy(quota.providerInstanceId, { burnTarget: null });
                            }
                          }}
                          aria-label={gt`Burn expiring quota until reset for ${{ provider: quota.label }}`}
                        />
                      </label>
                    ) : null}

                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1 text-2xs text-muted-foreground">
                        <span>{gt`Soft cap (%)`}</span>
                        <DraftInput
                          type="number"
                          size="sm"
                          min={1}
                          max={100}
                          disabled={disabled}
                          value={String(quota.softLimitPercent)}
                          onCommit={(raw) =>
                            updatePolicy(quota.providerInstanceId, {
                              softLimitPercent: clampPercent(
                                raw.trim() === "" ? Number.NaN : Number(raw),
                                quota.softLimitPercent,
                              ),
                            })
                          }
                        />
                      </label>
                      <label className="space-y-1 text-2xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <ShieldAlertIcon className="size-3 text-error" />
                          {gt`Hard cap (%)`}
                        </span>
                        <DraftInput
                          type="number"
                          size="sm"
                          min={1}
                          max={100}
                          disabled={disabled}
                          value={String(quota.hardLimitPercent)}
                          onCommit={(raw) =>
                            updatePolicy(quota.providerInstanceId, {
                              hardLimitPercent: clampPercent(
                                raw.trim() === "" ? Number.NaN : Number(raw),
                                quota.hardLimitPercent,
                              ),
                            })
                          }
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 border-t border-border/50 pt-2.5 text-2xs text-muted-foreground">
                    <BanIcon className="size-3.5" />
                    <span>{gt`Blocked: orchestrator cannot spawn chats on this provider.`}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
