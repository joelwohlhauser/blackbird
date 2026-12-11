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
import { T, useGT, useMessages, Var } from "gt-react";
import { BanIcon, FlameIcon, TimerIcon } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import type { SwarmChartTimeRange } from "~/swarmTabStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { DraftInput } from "../ui/draft-input";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { barColor } from "../usage/UsageLimits";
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

// Expiring-quota-first routers skip accounts under 5% left, so burning one would not drain it.
const ROUTER_SKIP_ABOVE_USED_PERCENT = 95;

type GT = ReturnType<typeof useGT>;
type Messages = ReturnType<typeof useMessages>;

type BurnOption =
  | {
      readonly kind: "ready";
      readonly target: SwarmQuotaBurnTarget;
      readonly account: SwarmProviderQuotaAccount | null;
    }
  | {
      readonly kind: "disabled";
      readonly reason: "at_stop" | "partial_hub";
      readonly account: SwarmProviderQuotaAccount | null;
      readonly resetsAt: string | null;
    };

function stateBadge(state: SwarmProviderLiveQuota["state"], gt: GT) {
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

function remainingOf(usedPercent: number): number {
  return Math.max(0, Math.min(100, Math.round(100 - usedPercent)));
}

function futureReset<T extends string>(resetsAt: T | null | undefined, nowMs: number): T | null {
  if (!resetsAt) return null;
  const resetMs = Date.parse(resetsAt);
  return Number.isFinite(resetMs) && resetMs > nowMs ? resetsAt : null;
}

function formatShortCountdown(resetsAt: string, nowMs: number, m: Messages): string | null {
  return futureReset(resetsAt, nowMs) ? formatDuration(Date.parse(resetsAt) - nowMs, m) : null;
}

function formatResetAt(resetsAt: string): string {
  return new Date(resetsAt).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function accountShortLabel(account: SwarmProviderQuotaAccount): string {
  return account.email ? accountInitials(account.email) : account.label;
}

function hatchStyle(color: string): CSSProperties {
  return {
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${color} 1px 2px, transparent 2px 50%)`,
    backgroundSize: "7px 7px",
  };
}

function resolveBurnOption(
  quota: SwarmProviderLiveQuota,
  burnStopPercent: number,
  nowMs: number,
): BurnOption | null {
  const accounts = quota.accounts ?? [];
  if (accounts.length === 1) {
    return { kind: "disabled", reason: "partial_hub", account: null, resetsAt: null };
  }
  if (accounts.length > 1) {
    const upcoming = accounts.flatMap((account) => {
      const resetsAt = futureReset(account.weeklyResetsAt, nowMs);
      return resetsAt ? [{ account, resetsAt }] : [];
    });
    const routable = upcoming.find(
      ({ account }) => account.weeklyUsedPercent <= ROUTER_SKIP_ABOVE_USED_PERCENT,
    );
    const next = routable ?? upcoming[0];
    if (!next) {
      return accounts.every((account) => account.weeklyUsedPercent >= burnStopPercent)
        ? { kind: "disabled", reason: "at_stop", account: null, resetsAt: null }
        : null;
    }
    if (next.account.weeklyUsedPercent < burnStopPercent) {
      return {
        kind: "ready",
        target: { accountKey: next.account.key, resetsAt: next.resetsAt },
        account: next.account,
      };
    }
    return {
      kind: "disabled",
      reason: "at_stop",
      account: routable ? next.account : null,
      resetsAt: next.resetsAt,
    };
  }
  const resetsAt = futureReset(quota.weeklyResetsAt, nowMs);
  if (quota.weeklyUsedPercent !== null && quota.weeklyUsedPercent >= burnStopPercent) {
    return { kind: "disabled", reason: "at_stop", account: null, resetsAt };
  }
  return resetsAt ? { kind: "ready", target: { accountKey: null, resetsAt }, account: null } : null;
}

type ProviderBurnOption =
  | {
      readonly kind: "ready";
      readonly target: SwarmQuotaBurnTarget;
    }
  | {
      readonly kind: "disabled";
      readonly reason: "at_stop";
      readonly resetsAt: string | null;
    };

function sameBurnTarget(
  left: SwarmQuotaBurnTarget | null | undefined,
  right: SwarmQuotaBurnTarget | null | undefined,
): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return (
    left.accountKey === right.accountKey &&
    left.resetsAt === right.resetsAt &&
    (left.scope ?? "account") === (right.scope ?? "account")
  );
}

function weightedPoolUsedPercent(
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

function sameLimits(left: SwarmLimits, right: SwarmLimits): boolean {
  if (
    left.autoResumeOnReset !== right.autoResumeOnReset ||
    left.compute.maxCpuPercent !== right.compute.maxCpuPercent ||
    left.compute.maxMemoryPercent !== right.compute.maxMemoryPercent
  ) {
    return false;
  }
  const leftKeys = Object.keys(left.providerQuotas);
  const rightKeys = Object.keys(right.providerQuotas);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    const a = left.providerQuotas[key];
    const b = right.providerQuotas[key];
    if (
      !a ||
      !b ||
      a.enabled !== b.enabled ||
      a.softLimitPercent !== b.softLimitPercent ||
      a.hardLimitPercent !== b.hardLimitPercent ||
      !sameBurnTarget(a.burnTarget, b.burnTarget)
    ) {
      return false;
    }
  }
  return true;
}

function resolveProviderBurnOption(
  quota: SwarmProviderLiveQuota,
  burnStopPercent: number,
  nowMs: number,
): ProviderBurnOption | null {
  const accounts = quota.accounts ?? [];
  if (accounts.length <= 1) return null;
  const poolUsed = weightedPoolUsedPercent(accounts);
  if (poolUsed === null) return null;
  const soonestAccount = accounts.find((account) => futureReset(account.weeklyResetsAt, nowMs));
  const resetsAt =
    futureReset(soonestAccount?.weeklyResetsAt, nowMs) ?? futureReset(quota.weeklyResetsAt, nowMs);
  if (poolUsed >= burnStopPercent) {
    return { kind: "disabled", reason: "at_stop", resetsAt };
  }
  return resetsAt
    ? { kind: "ready", target: { accountKey: null, resetsAt, scope: "provider" } }
    : null;
}

function nextPoolReset(accounts: ReadonlyArray<SwarmProviderQuotaAccount>, nowMs: number) {
  const next = accounts.find((account) => futureReset(account.weeklyResetsAt, nowMs));
  if (!next?.weeklyResetsAt) return null;
  const resetMs = Date.parse(next.weeklyResetsAt);
  const restoresPercent = accounts.reduce((sum, account) => {
    const ms = account.weeklyResetsAt ? Date.parse(account.weeklyResetsAt) : Number.NaN;
    return Number.isFinite(ms) && Math.abs(ms - resetMs) <= 60_000
      ? sum + (account.restoresPercent ?? 0)
      : sum;
  }, 0);
  return { resetMs, restoresPercent };
}

function ResetLine({
  quota,
  accounts,
  nowMs,
}: {
  readonly quota: SwarmProviderLiveQuota;
  readonly accounts: ReadonlyArray<SwarmProviderQuotaAccount> | null;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const next = accounts ? nextPoolReset(accounts, nowMs) : null;
  if (accounts && next) {
    const duration = formatDuration(next.resetMs - nowMs, m);
    return (
      <Tooltip>
        <TooltipTrigger render={<span className="inline-flex items-center gap-1 tabular-nums" />}>
          {next.restoresPercent > 0 ? (
            <span>
              <T context="usage limit refill">
                <span className="font-medium text-foreground">
                  ↻ +<Var>{next.restoresPercent}</Var>%
                </span>{" "}
                in <Var>{duration}</Var>
              </T>
            </span>
          ) : (
            <>
              <TimerIcon className="size-3" />
              <span>{gt`Next reset in ${{ duration }}`}</span>
            </>
          )}
        </TooltipTrigger>
        <TooltipPopup>
          <div className="space-y-0.5 text-xs">
            {accounts.map((account) => (
              <div key={account.key}>
                {account.label}:{" "}
                {account.weeklyResetsAt ? formatResetAt(account.weeklyResetsAt) : gt`Unknown`}
              </div>
            ))}
          </div>
        </TooltipPopup>
      </Tooltip>
    );
  }
  const resetsAt = quota.weeklyResetsAt;
  const resetMs = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (!resetsAt || !Number.isFinite(resetMs)) {
    return <span>{gt`No reset timestamp`}</span>;
  }
  const diffMs = resetMs - nowMs;
  const label =
    diffMs <= 0
      ? gt`Resets now`
      : diffMs < 60_000
        ? gt`Resets momentarily`
        : gt`Resets in ${{ duration: formatDuration(diffMs, m) }}`;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex items-center gap-1 tabular-nums" />}>
        <TimerIcon className="size-3" />
        <span>{label}</span>
      </TooltipTrigger>
      <TooltipPopup>{formatResetAt(resetsAt)}</TooltipPopup>
    </Tooltip>
  );
}

function WeeklyDrainBar({
  quota,
  color,
}: {
  readonly quota: SwarmProviderLiveQuota;
  readonly color: string;
}) {
  const gt = useGT();
  const remaining = quota.weeklyUsedPercent === null ? null : remainingOf(quota.weeklyUsedPercent);
  const markers = [
    {
      key: "soft",
      used: quota.softLimitPercent,
      className: "bg-warning",
      label: gt`Soft cap: ${{ used: quota.softLimitPercent }}% used (${{ left: 100 - quota.softLimitPercent }}% left)`,
    },
    {
      key: "hard",
      used: quota.hardLimitPercent,
      className: "bg-error",
      label: gt`Hard cap: ${{ used: quota.hardLimitPercent }}% used (${{ left: 100 - quota.hardLimitPercent }}% left)`,
    },
  ];
  return (
    <div className="relative h-5">
      <div
        role="img"
        aria-label={
          remaining === null
            ? gt`Weekly reading unavailable`
            : gt`Weekly: ${{ remaining }}% left (${{ used: 100 - remaining }}% used)`
        }
        className="absolute inset-x-0 inset-y-1.5 overflow-hidden rounded-full bg-muted"
      >
        {remaining !== null && remaining < 100 ? (
          <div
            className="absolute inset-y-0 right-0 opacity-25"
            style={{ width: `${100 - remaining}%`, ...hatchStyle(color) }}
          />
        ) : null}
        {remaining !== null && remaining > 0 ? (
          <div
            className="absolute inset-y-0 left-0 rounded-full transition-[width]"
            style={{ width: `${remaining}%`, backgroundColor: color }}
          />
        ) : null}
      </div>
      {quota.softLimitPercent === quota.hardLimitPercent ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                aria-label={`${markers[0]!.label} · ${markers[1]!.label}`}
                className="absolute inset-y-0 flex w-3 -translate-x-1/2 cursor-default justify-center"
                style={{ left: `${100 - quota.hardLimitPercent}%` }}
              />
            }
          >
            <span className="h-full w-0.5 rounded-full bg-linear-to-b from-warning to-error" />
          </TooltipTrigger>
          <TooltipPopup>
            <div className="space-y-0.5 text-xs">
              <div>{markers[0]!.label}</div>
              <div>{markers[1]!.label}</div>
            </div>
          </TooltipPopup>
        </Tooltip>
      ) : (
        markers.map((marker) => (
          <Tooltip key={marker.key}>
            <TooltipTrigger
              render={
                <span
                  aria-label={marker.label}
                  className="absolute inset-y-0 flex w-3 -translate-x-1/2 cursor-default justify-center"
                  style={{ left: `${100 - marker.used}%` }}
                />
              }
            >
              <span className={cn("h-full w-0.5 rounded-full", marker.className)} />
            </TooltipTrigger>
            <TooltipPopup>{marker.label}</TooltipPopup>
          </Tooltip>
        ))
      )}
    </div>
  );
}

function AccountPill({
  account,
  color,
  isBurnTarget,
  nowMs,
}: {
  readonly account: SwarmProviderQuotaAccount;
  readonly color: string;
  readonly isBurnTarget: boolean;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingOf(account.weeklyUsedPercent);
  const countdown = account.weeklyResetsAt
    ? formatShortCountdown(account.weeklyResetsAt, nowMs, m)
    : null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            className={cn(
              "@container relative flex h-7 min-w-0 items-center gap-1.5 overflow-hidden rounded-md bg-muted px-2 text-2xs tabular-nums",
              isBurnTarget && "ring-1 ring-warning ring-inset",
            )}
            style={{
              flexGrow:
                account.capacityWeight && account.capacityWeight > 0 ? account.capacityWeight : 1,
              flexBasis: 0,
            }}
          />
        }
      >
        {remaining < 100 ? (
          <span
            aria-hidden
            className="absolute inset-y-0 right-0 opacity-20"
            style={{ width: `${100 - remaining}%`, ...hatchStyle(color) }}
          />
        ) : null}
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 rounded-md opacity-35"
          style={{ width: `${remaining}%`, backgroundColor: color }}
        />
        <span className="relative flex min-w-0 items-center gap-1.5">
          {isBurnTarget ? <FlameIcon className="size-3 shrink-0 text-warning" /> : null}
          {account.email ? (
            <AccountChip email={account.email} />
          ) : (
            <span className="truncate font-medium text-foreground">{account.label}</span>
          )}
          <span className="shrink-0 font-semibold text-foreground">{remaining}%</span>
        </span>
        {countdown ? (
          <span className="relative ms-auto shrink-0 rounded-sm bg-background/85 px-1 py-0.5 text-3xs whitespace-nowrap text-foreground @max-[7rem]:hidden">
            {countdown}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup>
        <div className="space-y-0.5 text-xs tabular-nums">
          <div className="font-medium">{account.label}</div>
          <div>
            {gt`${{ remaining }}% left (${{ used: Math.round(account.weeklyUsedPercent) }}% used)`}
          </div>
          {account.weeklyResetsAt ? (
            <div>{gt`Resets ${{ at: formatResetAt(account.weeklyResetsAt) }}`}</div>
          ) : null}
          {account.restoresPercent ? (
            <div>{gt`Restores +${{ pct: account.restoresPercent }}% of pool`}</div>
          ) : null}
          {account.sessionUsedPercent !== null && account.sessionUsedPercent !== undefined ? (
            <div>{gt`5h session: ${{ pct: Math.round(account.sessionUsedPercent) }}% used`}</div>
          ) : null}
          {isBurnTarget ? <div className="text-warning">{gt`Burning until reset`}</div> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function BurnRow({
  quota,
  burnOption,
  providerBurnOption,
  burnStop,
  nowMs,
  disabled,
  onChange,
}: {
  readonly quota: SwarmProviderLiveQuota;
  readonly burnOption: BurnOption | null;
  readonly providerBurnOption: ProviderBurnOption | null;
  readonly burnStop: number;
  readonly nowMs: number;
  readonly disabled: boolean;
  readonly onChange: (burnTarget: SwarmQuotaBurnTarget | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const isBurning = quota.burnActive === true;
  const activeTarget = isBurning ? (quota.burnTarget ?? null) : null;
  const isProviderBurn = isBurning && activeTarget?.scope === "provider";
  const isPooled = (quota.accounts?.length ?? 0) > 1;
  const accountReady = burnOption?.kind === "ready";
  const providerReady = providerBurnOption?.kind === "ready";
  const anyReady = accountReady || providerReady;
  const unavailable = !isBurning && !anyReady;
  const account = isBurning
    ? activeTarget?.accountKey != null
      ? (quota.accounts?.find((candidate) => candidate.key === activeTarget.accountKey) ?? null)
      : null
    : (burnOption?.account ?? null);
  const resetsAt = isBurning
    ? (activeTarget?.resetsAt ?? null)
    : accountReady
      ? burnOption.target.resetsAt
      : providerReady
        ? providerBurnOption.target.resetsAt
        : (burnOption?.resetsAt ??
          (providerBurnOption?.kind === "disabled" ? providerBurnOption.resetsAt : null));
  const countdown = resetsAt ? formatShortCountdown(resetsAt, nowMs, m) : null;

  const title = isProviderBurn
    ? gt`Burning all accounts to ${{ pct: burnStop }}%`
    : isBurning
      ? account
        ? gt`Burning ${{ account: accountShortLabel(account) }} to ${{ pct: burnStop }}%`
        : gt`Burning to ${{ pct: burnStop }}%`
      : isPooled
        ? gt`Burn until reset`
        : account
          ? gt`Burn ${{ account: accountShortLabel(account) }} until reset`
          : gt`Burn until reset`;

  const detail = (() => {
    if (isBurning) {
      if (!isProviderBurn && quota.state === "soft_limited") {
        return gt`Paused during 5h cooldown to protect remaining pool`;
      }
      return countdown
        ? gt`Stops at ${{ pct: burnStop }}% or reset (${{ duration: countdown }})`
        : gt`Stops at ${{ pct: burnStop }}% or next reset`;
    }
    if (!anyReady) {
      if (burnOption?.kind === "disabled" && burnOption.reason === "partial_hub") {
        return gt`Waiting for all subscription quotas`;
      }
      return countdown
        ? gt`Already at ${{ pct: burnStop }}%+ · resets in ${{ duration: countdown }}`
        : gt`Already at ${{ pct: burnStop }}%+ until next reset`;
    }
    return countdown
      ? gt`Up to ${{ pct: burnStop }}% · resets in ${{ duration: countdown }}`
      : gt`Up to ${{ pct: burnStop }}% until next reset`;
  })();

  if (isPooled) {
    const activeMode: "off" | "account" | "provider" = !isBurning
      ? "off"
      : isProviderBurn
        ? "provider"
        : "account";
    const buttonAccount =
      activeMode === "account" ? account : (burnOption?.account ?? quota.accounts?.[0] ?? null);
    const accountChipLabel = buttonAccount ? accountShortLabel(buttonAccount) : gt`Sub`;
    const accountBtnDisabled = disabled || (activeMode !== "account" && !accountReady);
    const providerBtnDisabled = disabled || (activeMode !== "provider" && !providerReady);
    return (
      <div
        className={cn(
          "flex select-none items-center justify-between gap-2 rounded-md border px-2.5 py-1.5",
          isBurning ? "border-warning/40 bg-warning/5" : "border-border/50 bg-background/40",
        )}
      >
        <div className={cn("min-w-0 flex-1", unavailable && "opacity-60")}>
          <div className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
            <FlameIcon
              className={cn(
                "size-3 shrink-0",
                isBurning ? "text-warning" : "text-muted-foreground",
              )}
            />
            <span className="truncate">{title}</span>
          </div>
          <p className="text-3xs text-muted-foreground tabular-nums">{detail}</p>
        </div>
        <div
          role="group"
          aria-label={gt`Burn mode for ${{ provider: quota.label }}`}
          className="inline-flex shrink-0 items-center rounded-md border border-border/60 bg-muted/50 p-0.5 text-3xs font-medium"
        >
          <button
            type="button"
            disabled={disabled}
            aria-pressed={activeMode === "off"}
            onClick={() => {
              if (activeMode !== "off") onChange(null);
            }}
            className={cn(
              "rounded-sm px-2 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              activeMode === "off"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {gt`Off`}
          </button>
          <button
            type="button"
            disabled={accountBtnDisabled}
            aria-pressed={activeMode === "account"}
            onClick={() => {
              if (activeMode !== "account" && burnOption?.kind === "ready") {
                onChange(burnOption.target);
              }
            }}
            className={cn(
              "rounded-sm px-2 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              activeMode === "account"
                ? "bg-warning/20 text-warning shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {accountChipLabel}
          </button>
          <button
            type="button"
            disabled={providerBtnDisabled}
            aria-pressed={activeMode === "provider"}
            onClick={() => {
              if (activeMode !== "provider" && providerBurnOption?.kind === "ready") {
                onChange(providerBurnOption.target);
              }
            }}
            className={cn(
              "rounded-sm px-2 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              activeMode === "provider"
                ? "bg-warning/20 text-warning shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {gt`All`}
          </button>
        </div>
      </div>
    );
  }

  return (
    <label
      data-slot="label"
      className={cn(
        "flex select-none items-center justify-between gap-2 rounded-md border px-2.5 py-1.5",
        isBurning ? "border-warning/40 bg-warning/5" : "border-border/50 bg-background/40",
        unavailable ? "cursor-not-allowed" : "cursor-pointer",
      )}
    >
      <div className={cn("min-w-0 flex-1", unavailable && "opacity-60")}>
        <div className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
          <FlameIcon
            className={cn("size-3 shrink-0", isBurning ? "text-warning" : "text-muted-foreground")}
          />
          <span className="truncate">{title}</span>
        </div>
        <p className="text-3xs text-muted-foreground tabular-nums">{detail}</p>
      </div>
      <Switch
        checked={isBurning}
        disabled={disabled || unavailable}
        onCheckedChange={(checked) =>
          onChange(checked && burnOption?.kind === "ready" ? burnOption.target : null)
        }
        aria-label={gt`Burn expiring quota until reset for ${{ provider: quota.label }}`}
      />
    </label>
  );
}

function CapInput({
  label,
  markerClassName,
  value,
  disabled,
  onCommit,
}: {
  readonly label: string;
  readonly markerClassName: string;
  readonly value: number;
  readonly disabled: boolean;
  readonly onCommit: (next: number) => void;
}) {
  return (
    <label className="space-y-1 text-2xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className={cn("h-2.5 w-0.5 rounded-full", markerClassName)} />
        {label}
      </span>
      <DraftInput
        type="number"
        size="sm"
        min={1}
        max={100}
        disabled={disabled}
        value={String(value)}
        onCommit={(raw) =>
          onCommit(clampPercent(raw.trim() === "" ? Number.NaN : Number(raw), value))
        }
      />
    </label>
  );
}

function QuotaCard({
  quota,
  bucketSummary,
  nowMs,
  disabled,
  onUpdatePolicy,
}: {
  readonly quota: SwarmProviderLiveQuota;
  readonly bucketSummary: string | null;
  readonly nowMs: number;
  readonly disabled: boolean;
  readonly onUpdatePolicy: (patch: Partial<SwarmProviderQuotaPolicy>) => void;
}) {
  const gt = useGT();
  const badge = stateBadge(quota.state, gt);
  const weekly = quota.weeklyUsedPercent;
  const remaining = weekly === null ? null : remainingOf(weekly);
  const burnStop = quota.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT;
  const isBurning = quota.enabled && quota.burnActive === true;
  const isProviderBurn = isBurning && quota.burnTarget?.scope === "provider";
  const burnOption = resolveBurnOption(quota, burnStop, nowMs);
  const providerBurnOption = resolveProviderBurnOption(quota, burnStop, nowMs);
  const burnAccountKey = isBurning ? (quota.burnTarget?.accountKey ?? null) : null;
  const accounts = quota.accounts && quota.accounts.length > 1 ? quota.accounts : null;
  const providerColor = barColor(quota.driver);
  const weeklyColor =
    quota.state === "hard_limited"
      ? "var(--color-error)"
      : quota.state === "soft_limited"
        ? "var(--color-warning)"
        : providerColor;

  return (
    <div className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-border/60 bg-card/50 p-4">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <ProviderInstanceIcon
                driverKind={quota.driver}
                displayName={quota.label}
                indicatorBackground="var(--card)"
                className="size-5"
                iconClassName="size-4 text-foreground/80"
              />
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
            {bucketSummary ? (
              <p className="mt-1 text-3xs text-muted-foreground">{bucketSummary}</p>
            ) : null}
          </div>
          <label data-slot="label" className="flex cursor-pointer select-none items-center gap-2">
            <span className="text-2xs text-muted-foreground">
              {quota.enabled ? gt`Enabled` : gt`Blocked`}
            </span>
            <Switch
              checked={quota.enabled}
              disabled={disabled}
              onCheckedChange={(checked) => onUpdatePolicy({ enabled: Boolean(checked) })}
              aria-label={gt`Allow ${{ provider: quota.label }} in swarm`}
            />
          </label>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            {remaining === null ? (
              <span className="text-sm text-muted-foreground">{gt`Weekly reading unavailable`}</span>
            ) : (
              <span className="flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold text-foreground tabular-nums">
                  {remaining}%
                </span>
                <span className="text-sm text-muted-foreground">
                  <T context="remaining usage percentage">left</T>
                </span>
              </span>
            )}
            {weekly !== null ? (
              <span className="text-2xs text-muted-foreground tabular-nums">
                {gt`${{ pct: weekly.toFixed(1) }}% used`}
                {quota.weeklyBurnRatePerHour !== null
                  ? ` · ${gt`${{ rate: quota.weeklyBurnRatePerHour.toFixed(1) }}%/hr`}`
                  : ""}
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
            <ResetLine quota={quota} accounts={accounts} nowMs={nowMs} />
            {quota.sessionUsedPercent !== null ? (
              <span className="rounded-sm border border-border/60 px-1.5 py-0.5 tabular-nums">
                {gt`5h session: ${{ pct: quota.sessionUsedPercent.toFixed(0) }}% (pacing only)`}
              </span>
            ) : null}
          </div>
        </div>

        <WeeklyDrainBar quota={quota} color={weeklyColor} />

        {accounts ? (
          <div className="flex min-w-0 gap-1">
            {accounts.map((account) => (
              <AccountPill
                key={account.key}
                account={account}
                color={providerColor}
                isBurnTarget={
                  isProviderBurn
                    ? account.weeklyUsedPercent < burnStop
                    : burnAccountKey === account.key
                }
                nowMs={nowMs}
              />
            ))}
          </div>
        ) : null}
      </div>

      {quota.enabled ? (
        <div className="space-y-2.5 border-t border-border/50 pt-3">
          {isBurning || burnOption !== null || providerBurnOption !== null ? (
            <BurnRow
              quota={quota}
              burnOption={burnOption}
              providerBurnOption={providerBurnOption}
              burnStop={burnStop}
              nowMs={nowMs}
              disabled={disabled}
              onChange={(burnTarget) => onUpdatePolicy({ burnTarget })}
            />
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <CapInput
              label={gt`Soft cap (%)`}
              markerClassName="bg-warning"
              value={quota.softLimitPercent}
              disabled={disabled}
              onCommit={(softLimitPercent) => onUpdatePolicy({ softLimitPercent })}
            />
            <CapInput
              label={gt`Hard cap (%)`}
              markerClassName="bg-error"
              value={quota.hardLimitPercent}
              disabled={disabled}
              onCommit={(hardLimitPercent) => onUpdatePolicy({ hardLimitPercent })}
            />
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 border-t border-border/50 pt-3 text-2xs text-muted-foreground">
          <BanIcon className="size-3.5" />
          <span>{gt`Blocked: orchestrator cannot spawn chats on this provider.`}</span>
        </div>
      )}
    </div>
  );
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
  readonly onUpdateLimits: (next: SwarmLimits) => void | Promise<boolean | void>;
  readonly timeRange?: SwarmChartTimeRange | undefined;
  readonly onTimeRangeChange?: ((next: SwarmChartTimeRange) => void) | undefined;
}) {
  const gt = useGT();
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

  const latestSeqRef = useRef(0);
  const [pending, setPending] = useState<{
    readonly seq: number;
    readonly next: SwarmLimits;
    readonly settled: boolean;
  } | null>(null);
  const hasActivePending =
    pending !== null && (!pending.settled || !sameLimits(limits, pending.next));
  const effectiveLimits = hasActivePending ? pending.next : limits;

  // Clear settled optimistic state after a brief settle window if the server normalized the value
  // or a mock caller never updates the limits prop.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bounded timeout clears settled optimistic overlay
  useEffect(() => {
    if (!pending?.settled) return;
    const id = window.setTimeout(() => {
      setPending((cur) => (cur && cur.seq === pending.seq ? null : cur));
    }, 400);
    return () => window.clearTimeout(id);
  }, [pending]);

  const commitLimits = (next: SwarmLimits) => {
    const seq = latestSeqRef.current + 1;
    latestSeqRef.current = seq;
    setPending({ seq, next, settled: false });
    try {
      void Promise.resolve(onUpdateLimits(next)).then(
        (ok) => {
          if (latestSeqRef.current !== seq) return;
          if (ok === false) {
            setPending(null);
            return;
          }
          setPending((cur) => (cur && cur.seq === seq ? { ...cur, settled: true } : cur));
        },
        () => {
          if (latestSeqRef.current === seq) {
            setPending(null);
          }
        },
      );
    } catch {
      if (latestSeqRef.current === seq) {
        setPending(null);
      }
    }
  };

  const updatePolicy = (providerId: string, patch: Partial<SwarmProviderQuotaPolicy>) => {
    const current = effectiveLimits.providerQuotas[providerId] ?? {
      enabled: false,
      softLimitPercent: DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
      hardLimitPercent: DEFAULT_SWARM_HARD_QUOTA_PERCENT,
    };
    const nextEnabled = patch.enabled ?? current.enabled;
    let soft = patch.softLimitPercent ?? current.softLimitPercent;
    let hard = patch.hardLimitPercent ?? current.hardLimitPercent;
    if ("hardLimitPercent" in patch && patch.hardLimitPercent !== undefined && hard < soft) {
      soft = hard;
    } else if (hard < soft) {
      hard = soft;
    }
    const nextBurnTarget = !nextEnabled
      ? undefined
      : "burnTarget" in patch
        ? (patch.burnTarget ?? undefined)
        : (current.burnTarget ?? undefined);
    commitLimits({
      ...effectiveLimits,
      providerQuotas: {
        ...effectiveLimits.providerQuotas,
        [providerId]: {
          enabled: nextEnabled,
          softLimitPercent: soft,
          hardLimitPercent: hard,
          ...(nextBurnTarget !== undefined ? { burnTarget: nextBurnTarget } : {}),
        },
      },
    });
  };

  const displayQuotas = hasActivePending
    ? quotas.map((quota): SwarmProviderLiveQuota => {
        const policy = effectiveLimits.providerQuotas[quota.providerInstanceId];
        if (!policy) return quota;
        const nextBurnTarget = policy.enabled ? (policy.burnTarget ?? null) : null;
        if (
          policy.enabled === quota.enabled &&
          policy.softLimitPercent === quota.softLimitPercent &&
          policy.hardLimitPercent === quota.hardLimitPercent &&
          sameBurnTarget(nextBurnTarget, quota.burnTarget)
        ) {
          return quota;
        }
        const nextBurnActive = policy.enabled && nextBurnTarget !== null;
        const keepBurnCooldown =
          nextBurnActive &&
          quota.burnActive === true &&
          quota.state === "soft_limited" &&
          sameBurnTarget(nextBurnTarget, quota.burnTarget);
        const nextState: SwarmProviderLiveQuota["state"] = !policy.enabled
          ? "blocked"
          : quota.state === "unavailable"
            ? "unavailable"
            : keepBurnCooldown
              ? "soft_limited"
              : nextBurnActive
                ? "ok"
                : quota.weeklyUsedPercent !== null &&
                    quota.weeklyUsedPercent >= policy.hardLimitPercent
                  ? "hard_limited"
                  : quota.weeklyUsedPercent !== null &&
                      quota.weeklyUsedPercent >= policy.softLimitPercent
                    ? "soft_limited"
                    : "ok";
        return {
          ...quota,
          enabled: policy.enabled,
          softLimitPercent: policy.softLimitPercent,
          hardLimitPercent: policy.hardLimitPercent,
          burnTarget: nextBurnTarget,
          burnActive: nextBurnActive,
          state: nextState,
        };
      })
    : quotas;

  const sortedQuotas = displayQuotas.toSorted(
    (a, b) =>
      a.label.localeCompare(b.label) || a.providerInstanceId.localeCompare(b.providerInstanceId),
  );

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
            checked={effectiveLimits.autoResumeOnReset}
            disabled={disabled}
            onCheckedChange={(checked) =>
              commitLimits({ ...effectiveLimits, autoResumeOnReset: Boolean(checked) })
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
          {sortedQuotas.map((quota) => (
            <QuotaCard
              key={quota.providerInstanceId}
              quota={quota}
              bucketSummary={
                summarizeProviderModelBuckets(modelBuckets, quota.providerInstanceId, tierLabels)
                  .summary
              }
              nowMs={nowMs}
              disabled={disabled}
              onUpdatePolicy={(patch) => updatePolicy(quota.providerInstanceId, patch)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
