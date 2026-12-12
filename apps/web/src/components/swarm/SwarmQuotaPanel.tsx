import { useAtomValue } from "@effect/atom-react";
import { useBlocker } from "@tanstack/react-router";
import {
  DEFAULT_SWARM_AUTO_RESUME_ON_RESET,
  DEFAULT_SWARM_BURN_STOP_PERCENT,
  DEFAULT_SWARM_HARD_QUOTA_PERCENT,
  DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
  type EnvironmentId,
  type SwarmLimits,
  type SwarmMetricSample,
  type SwarmModelBucketEntry,
  type SwarmProviderLiveQuota,
  type SwarmProviderPauseState,
  type SwarmProviderQuotaAccount,
  type SwarmProviderQuotaPolicy,
  type SwarmQuotaBurnTarget,
} from "@t3tools/contracts";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import { BanIcon, EyeIcon, EyeOffIcon, FlameIcon, RefreshCwIcon, TimerIcon } from "lucide-react";
import { type CSSProperties, type Ref, useEffect, useImperativeHandle, useState } from "react";

import { noEnvironmentSettingsAtom } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { orderProviderInstanceSettingsSlots } from "~/providerInstances";
import { registerSurfaceLeaveGuard } from "~/rightPanelStore";
import { serverEnvironment } from "~/state/server";
import type { SwarmBurnBucket, SwarmBurnChartKind, SwarmChartTimeRange } from "~/swarmTabStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { barColor } from "../usage/UsageLimits";
import { AccountChip, accountInitials } from "../usage/UsageLimitsPooled";
import { SwarmBurnChart } from "./SwarmBurnChart";
import { summarizeProviderModelBuckets } from "./swarmModelPolicyHints";

const SERIES_COLORS = [
  "#60a5fa",
  "#34d399",
  "#f59e0b",
  "#f472b6",
  "#a78bfa",
  "#22d3ee",
  "#a3e635",
  "#fb7185",
];

type GT = ReturnType<typeof useGT>;
type Messages = ReturnType<typeof useMessages>;

type PolicyPatch = Partial<SwarmProviderQuotaPolicy>;
type QuotaEdit = PolicyPatch & {
  readonly originalBurn?: SwarmQuotaBurnTarget | null;
  readonly lastCap?: "softLimitPercent" | "hardLimitPercent";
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

function wholeBurnTarget(
  quota: SwarmProviderLiveQuota,
  nowMs: number,
): SwarmQuotaBurnTarget | null {
  const accounts = quota.accounts ?? [];
  const stop = quota.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT;
  if (accounts.length === 1) return null;
  if (quota.weeklyUsedPercent === null || quota.weeklyUsedPercent >= stop) return null;
  const resetsAt = futureReset(accounts[0]?.weeklyResetsAt ?? quota.weeklyResetsAt, nowMs);
  return resetsAt
    ? { accountKey: null, resetsAt, ...(accounts.length ? { scope: "provider" as const } : {}) }
    : null;
}

function accountBurnTarget(
  account: SwarmProviderQuotaAccount,
  stop: number,
  nowMs: number,
): SwarmQuotaBurnTarget | null {
  const resetsAt = futureReset(account.weeklyResetsAt, nowMs);
  return resetsAt && account.weeklyUsedPercent < stop
    ? { accountKey: account.key, resetsAt }
    : null;
}

const defaultPolicy: SwarmProviderQuotaPolicy = {
  enabled: false,
  softLimitPercent: DEFAULT_SWARM_SOFT_QUOTA_PERCENT,
  hardLimitPercent: DEFAULT_SWARM_HARD_QUOTA_PERCENT,
  autoResumeOnReset: DEFAULT_SWARM_AUTO_RESUME_ON_RESET,
};

function applyQuotaEdit(
  policy: SwarmProviderQuotaPolicy,
  quota: SwarmProviderLiveQuota,
  edit: QuotaEdit,
  nowMs: number,
): SwarmProviderQuotaPolicy {
  const { originalBurn, lastCap, burnTarget, ...patch } = edit;
  const next = { ...policy, ...patch };
  if (next.hardLimitPercent < next.softLimitPercent) {
    if (lastCap === "hardLimitPercent") next.softLimitPercent = next.hardLimitPercent;
    else next.hardLimitPercent = next.softLimitPercent;
  }
  if (!next.enabled) delete next.burnTarget;
  else if (burnTarget !== undefined && sameBurnTarget(originalBurn, policy.burnTarget)) {
    if (!burnTarget) delete next.burnTarget;
    else if (sameBurnTarget(burnTarget, policy.burnTarget)) {
      if (quota.burnActive) next.burnTarget = burnTarget;
    } else {
      const account = quota.accounts?.find((a) => a.key === burnTarget.accountKey);
      const candidate = account
        ? accountBurnTarget(
            account,
            quota.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT,
            nowMs,
          )
        : wholeBurnTarget(quota, nowMs);
      if (sameBurnTarget(candidate, burnTarget)) next.burnTarget = burnTarget;
    }
  }
  return next;
}

function samePolicy(left: SwarmProviderQuotaPolicy, right: SwarmProviderQuotaPolicy) {
  return (
    left.enabled === right.enabled &&
    left.softLimitPercent === right.softLimitPercent &&
    left.hardLimitPercent === right.hardLimitPercent &&
    left.autoResumeOnReset === right.autoResumeOnReset &&
    sameBurnTarget(left.burnTarget, right.burnTarget) &&
    (left.burnTarget?.afterBurn ?? "limits") === (right.burnTarget?.afterBurn ?? "limits")
  );
}

function quotaDraft(
  quotas: readonly SwarmProviderLiveQuota[],
  savedPolicies: SwarmLimits["providerQuotas"],
  edits: Readonly<Record<string, QuotaEdit>>,
  nowMs: number,
) {
  const providerQuotas = { ...savedPolicies };
  let dirty = false;
  const displayQuotas = quotas.map((quota): SwarmProviderLiveQuota => {
    const id = quota.providerInstanceId;
    const edit = edits[id];
    const saved = savedPolicies[id] ?? defaultPolicy;
    if (!edit) return quota;
    const next = applyQuotaEdit(saved, quota, edit, nowMs);
    if (samePolicy(next, saved)) return quota;
    dirty = true;
    providerQuotas[id] = next;
    const sameBurn = sameBurnTarget(next.burnTarget, quota.burnTarget);
    const state = !next.enabled
      ? "blocked"
      : quota.state === "unavailable"
        ? "unavailable"
        : next.burnTarget
          ? "ok"
          : quota.weeklyUsedPercent !== null && quota.weeklyUsedPercent >= next.hardLimitPercent
            ? "hard_limited"
            : quota.weeklyUsedPercent !== null && quota.weeklyUsedPercent >= next.softLimitPercent
              ? "soft_limited"
              : "ok";
    return {
      ...quota,
      ...next,
      state,
      burnTarget: next.burnTarget ?? null,
      burnActive: sameBurn && quota.burnActive === true,
    };
  });

  return { dirty, displayQuotas, providerQuotas };
}

function ResetLine({
  quota,
  nowMs,
}: {
  readonly quota: SwarmProviderLiveQuota;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const m = useMessages();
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

function BurnMarker({ stop }: { readonly stop: number }) {
  const gt = useGT();
  const label = gt`Burn stops at ${{ pct: stop }}% used`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className="absolute inset-y-0 flex w-3 -translate-x-1/2 justify-center"
            style={{ left: `${100 - stop}%` }}
            aria-label={label}
          />
        }
      >
        <span className="w-0.5 rounded-full bg-warning ring-1 ring-background/70" />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function WeeklyDrainBar({
  quota,
  color,
  disabled,
  onUpdatePolicy,
}: {
  readonly quota: SwarmProviderLiveQuota;
  readonly color: string;
  readonly disabled: boolean;
  readonly onUpdatePolicy: (patch: PolicyPatch) => void;
}) {
  const gt = useGT();
  const remaining = quota.weeklyUsedPercent === null ? null : remainingOf(quota.weeklyUsedPercent);
  const markers = [
    {
      key: "softLimitPercent",
      name: gt`Soft limit`,
      used: quota.softLimitPercent,
      className: "bg-warning",
      label: gt`Soft cap: ${{ used: quota.softLimitPercent }}% used (${{ left: 100 - quota.softLimitPercent }}% left)`,
    },
    {
      key: "hardLimitPercent",
      name: gt`Hard limit`,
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
      {quota.burnTarget ? (
        quota.burnTarget.accountKey === null ? (
          <BurnMarker stop={quota.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT} />
        ) : null
      ) : quota.enabled ? (
        markers.map((marker) => {
          const overlap = quota.hardLimitPercent - quota.softLimitPercent < 3;
          const setCap = (value: number) =>
            onUpdatePolicy({ [marker.key]: Math.max(1, Math.min(100, Math.round(value))) });
          return (
            <Tooltip key={marker.key}>
              <TooltipTrigger
                render={
                  <span
                    role="slider"
                    tabIndex={disabled ? -1 : 0}
                    aria-disabled={disabled}
                    aria-label={marker.name}
                    aria-valuetext={marker.label}
                    aria-valuenow={marker.used}
                    aria-valuemin={1}
                    aria-valuemax={100}
                    className={cn(
                      "absolute flex w-4 -translate-x-1/2 touch-none justify-center rounded-sm outline-ring select-none focus-visible:outline-2",
                      !disabled && "cursor-ew-resize",
                      overlap
                        ? marker.key === "softLimitPercent"
                          ? "top-0 h-1/2"
                          : "bottom-0 h-1/2"
                        : "inset-y-0",
                    )}
                    style={{ left: `${100 - marker.used}%` }}
                    onPointerDown={(event) => {
                      if (!disabled && event.button === 0)
                        event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      if (disabled || !event.currentTarget.hasPointerCapture(event.pointerId))
                        return;
                      const bar = event.currentTarget.parentElement!.getBoundingClientRect();
                      setCap((100 * (bar.right - event.clientX)) / bar.width);
                    }}
                    onKeyDown={(event) => {
                      if (disabled) return;
                      const keys: Record<string, number> = {
                        ArrowLeft: marker.used + 1,
                        ArrowRight: marker.used - 1,
                        ArrowUp: marker.used + 1,
                        ArrowDown: marker.used - 1,
                        Home: 1,
                        End: 100,
                        PageUp: marker.used + 10,
                        PageDown: marker.used - 10,
                      };
                      const value = keys[event.key];
                      if (value === undefined) return;
                      event.preventDefault();
                      setCap(value);
                    }}
                  />
                }
              >
                <span
                  className={cn("w-0.5 rounded-full ring-1 ring-background/50", marker.className)}
                />
              </TooltipTrigger>
              <TooltipPopup>{marker.label}</TooltipPopup>
            </Tooltip>
          );
        })
      ) : null}
    </div>
  );
}

function SubscriptionEmail({ email }: { readonly email: string }) {
  const gt = useGT();
  return (
    <>
      <AccountChip email={email} />
      <RedactedSensitiveText
        key={email}
        value={email}
        ariaLabel={gt`Toggle account email visibility`}
        revealTooltip={gt`Click to reveal email`}
        hideTooltip={gt`Click to hide email`}
        className="truncate hover:whitespace-normal hover:wrap-anywhere focus:whitespace-normal focus:wrap-anywhere"
      />
    </>
  );
}

function NativeSubscription({
  environmentId,
  instanceId,
  nowMs,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const provider = useAtomValue(serverEnvironment.providersValueAtom(environmentId), (providers) =>
    providers?.find((entry) => entry.instanceId === instanceId),
  );
  if (!provider || provider.auth.endpoint) return null;
  const credit = futureReset(provider.usageLimits?.resetCredits?.nextExpiresAt, nowMs);
  return (
    <>
      {provider.auth.email ? <SubscriptionEmail email={provider.auth.email} /> : null}
      {credit ? (
        <span className="text-2xs text-muted-foreground">{gt`Reset credit expires ${{ at: formatResetAt(credit) }}`}</span>
      ) : null}
    </>
  );
}

function SubscriptionRow({
  account,
  color,
  burning,
  covered,
  burnStop,
  nowMs,
  disabled,
  onBurnChange,
}: {
  readonly account: SwarmProviderQuotaAccount;
  readonly color: string;
  readonly burning: boolean;
  readonly covered: boolean;
  readonly burnStop: number;
  readonly nowMs: number;
  readonly disabled: boolean;
  readonly onBurnChange: (burnTarget: SwarmQuotaBurnTarget | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingOf(account.weeklyUsedPercent);
  const resetsAt = futureReset(account.weeklyResetsAt, nowMs);
  const countdown = resetsAt ? formatShortCountdown(resetsAt, nowMs, m) : null;
  const name = accountShortLabel(account);
  const target = accountBurnTarget(account, burnStop, nowMs);
  const credit = futureReset(account.resetCreditExpiresAt, nowMs);
  const session = futureReset(account.sessionResetsAt, nowMs);
  const burnHint = burning
    ? gt`Stop burning and use saved limits`
    : !resetsAt
      ? gt`No reset timestamp`
      : !target
        ? gt`Already at ${{ pct: burnStop }}%+ until next reset`
        : gt`Use only this subscription until ${{ pct: burnStop }}% or reset. Wait if its 5h quota runs out.`;
  return (
    <div
      className={cn(
        "-mx-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2 py-1 text-2xs tabular-nums",
        burning && "bg-warning/8",
      )}
    >
      <div className="flex min-w-0 basis-40 items-center gap-1.5">
        {account.email ? (
          <SubscriptionEmail email={account.email} />
        ) : (
          <span className="shrink-0 font-medium text-foreground">{name}</span>
        )}
        {burning || covered ? <FlameIcon className="size-3 shrink-0 text-warning" /> : null}
      </div>
      <div className="flex min-w-36 flex-1 items-center gap-2">
        <div className="relative flex h-4 min-w-10 flex-1 items-center">
          <div
            role="img"
            aria-label={gt`${{ account: name }}: ${{ remaining }}% left`}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full transition-[width]"
              style={{ width: `${remaining}%`, backgroundColor: color }}
            />
          </div>
          {burning ? <BurnMarker stop={burnStop} /> : null}
        </div>
        <span className="w-8 shrink-0 text-right font-medium text-foreground">{remaining}%</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground" />
            }
          >
            <TimerIcon className="size-3" />
            {countdown ?? "–"}
          </TooltipTrigger>
          <TooltipPopup>
            <div>{gt`${{ remaining }}% left (${{ used: Math.round(account.weeklyUsedPercent) }}% used)`}</div>
            <div>
              {resetsAt ? gt`Resets ${{ at: formatResetAt(resetsAt) }}` : gt`No reset timestamp`}
            </div>
            {account.restoresPercent ? (
              <div>{gt`Restores +${{ pct: account.restoresPercent }}% of pool`}</div>
            ) : null}
          </TooltipPopup>
        </Tooltip>
      </div>
      {account.sessionUsedPercent != null ? (
        <Tooltip>
          <TooltipTrigger render={<span className="text-muted-foreground" />}>
            {gt`5h session: ${{ pct: Math.round(account.sessionUsedPercent) }}% used`}
          </TooltipTrigger>
          <TooltipPopup>
            {session ? gt`Resets ${{ at: formatResetAt(session) }}` : gt`No reset timestamp`}
          </TooltipPopup>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger render={<span className="ms-auto inline-flex" />}>
          <Button
            type="button"
            size="xs"
            variant={burning ? "outline" : "ghost-muted"}
            disabled={disabled || (!burning && !target)}
            aria-label={
              burning
                ? gt`Stop burning ${{ account: name }}`
                : gt`Burn ${{ account: name }} until reset`
            }
            onClick={() => onBurnChange(burning ? null : target)}
          >
            <FlameIcon className={cn("size-3", burning && "text-warning")} />
            {burning ? gt`Stop` : gt`Burn`}
          </Button>
        </TooltipTrigger>
        <TooltipPopup>{burnHint}</TooltipPopup>
      </Tooltip>
      {credit ? (
        <span className="basis-full text-muted-foreground">{gt`Reset credit expires ${{ at: formatResetAt(credit) }}`}</span>
      ) : null}
    </div>
  );
}

function CapInput({
  label,
  ariaLabel,
  markerClassName,
  value,
  disabled,
  onCommit,
}: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly markerClassName: string;
  readonly value: number;
  readonly disabled: boolean;
  readonly onCommit: (next: number) => void;
}) {
  const [empty, setEmpty] = useState(false);
  return (
    <label className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground">
      <span aria-hidden className={cn("h-2.5 w-0.5 rounded-full", markerClassName)} />
      {label}
      <Input
        type="number"
        size="sm"
        min={1}
        max={100}
        className="w-16"
        aria-label={ariaLabel}
        disabled={disabled}
        value={empty ? "" : value}
        onChange={(event) => {
          const raw = event.currentTarget.valueAsNumber;
          setEmpty(!Number.isFinite(raw));
          if (Number.isFinite(raw)) onCommit(Math.max(1, Math.min(100, Math.round(raw))));
        }}
        onBlur={() => setEmpty(false)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <span>%</span>
    </label>
  );
}

function QuotaCard({
  environmentId,
  quota,
  hidden,
  onHiddenChange,
  autoResumeOnReset,
  bucketSummary,
  nowMs,
  disabled,
  pause,
  onResume,
  onUpdatePolicy,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly quota: SwarmProviderLiveQuota;
  readonly hidden: boolean;
  readonly onHiddenChange: (hidden: boolean) => void;
  readonly autoResumeOnReset: boolean;
  readonly bucketSummary: string | null;
  readonly nowMs: number;
  readonly disabled: boolean;
  readonly pause: SwarmProviderPauseState | null;
  readonly onResume: (() => void) | undefined;
  readonly onUpdatePolicy: (patch: Partial<SwarmProviderQuotaPolicy>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const recovered =
    quota.weeklyUsedPercent !== null && (quota.state === "ok" || quota.state === "soft_limited");
  const badge =
    pause !== null && recovered
      ? { label: gt`Paused`, variant: "warning" as const }
      : stateBadge(quota.state, gt);
  const weekly = quota.weeklyUsedPercent;
  const remaining = weekly === null ? null : remainingOf(weekly);
  const burnStop = quota.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT;
  const activeTarget = quota.enabled ? quota.burnTarget : null;
  const isProviderBurn = activeTarget?.scope === "provider";
  const accounts = quota.accounts?.length ? quota.accounts : null;
  const wholeTarget = wholeBurnTarget(quota, nowMs);

  const burningAccount =
    activeTarget?.accountKey != null
      ? (accounts?.find((account) => account.key === activeTarget.accountKey) ?? null)
      : null;
  const providerColor = barColor(quota.driver);
  const weeklyColor =
    quota.state === "hard_limited"
      ? "var(--color-error)"
      : quota.state === "soft_limited"
        ? "var(--color-warning)"
        : providerColor;

  const burnCountdown = activeTarget ? formatShortCountdown(activeTarget.resetsAt, nowMs, m) : null;
  const burnDetail = burnCountdown
    ? gt`Stops at ${{ pct: burnStop }}% or reset (${{ duration: burnCountdown }})`
    : gt`Stops at ${{ pct: burnStop }}% or next reset`;
  const burnStatus = !quota.burnActive
    ? gt`Burn on save`
    : quota.burnPaused === "session"
      ? gt`Waiting for 5h reset`
      : quota.burnPaused === "routing"
        ? gt`Waiting for a verified route`
        : gt`Burning`;
  const wholeHint =
    quota.weeklyUsedPercent === null
      ? gt`Weekly reading unavailable`
      : !wholeTarget &&
          !futureReset(quota.weeklyResetsAt, nowMs) &&
          !accounts?.some((a) => futureReset(a.weeklyResetsAt, nowMs))
        ? gt`No reset timestamp`
        : wholeTarget
          ? gt`Up to ${{ pct: burnStop }}% until next reset`
          : gt`Already at ${{ pct: burnStop }}%+ until next reset`;

  return (
    <div className="min-w-0 rounded-lg border border-border/60 bg-card/50 p-4">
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
            <span className="text-sm font-medium wrap-anywhere text-foreground">{quota.label}</span>
            {!activeTarget || quota.state === "unavailable" ? (
              <Badge variant={badge.variant} size="sm" className="shrink-0">
                {badge.label}
              </Badge>
            ) : null}
            {pause?.reason === "hard_limit" && recovered && onResume ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={onResume}
              >
                {gt`Resume`}
              </Button>
            ) : null}
            {activeTarget ? (
              <Badge variant="warning" size="sm" className="shrink-0">
                <FlameIcon className="size-3" />
                {burnStatus}
              </Badge>
            ) : null}
            {environmentId && !accounts ? (
              <NativeSubscription
                environmentId={environmentId}
                instanceId={quota.providerInstanceId}
                nowMs={nowMs}
              />
            ) : null}
          </div>
          {bucketSummary ? (
            <p className="mt-1 text-3xs text-muted-foreground">{bucketSummary}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={quota.enabled || disabled}
            aria-label={
              hidden ? gt`Show ${{ provider: quota.label }}` : gt`Hide ${{ provider: quota.label }}`
            }
            title={
              quota.enabled
                ? gt`Disable this provider to hide it`
                : hidden
                  ? gt`Show provider`
                  : gt`Hide provider`
            }
            onClick={() => onHiddenChange(!hidden)}
          >
            {hidden ? <EyeOffIcon /> : <EyeIcon />}
          </Button>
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
      </div>

      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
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
        <span className="flex flex-wrap items-baseline gap-x-3 text-2xs text-muted-foreground tabular-nums">
          {weekly !== null ? (
            <span>
              {gt`${{ pct: weekly.toFixed(1) }}% used`}
              {quota.weeklyBurnRatePerHour !== null
                ? ` · ${gt`${{ rate: quota.weeklyBurnRatePerHour.toFixed(1) }}%/hr`}`
                : ""}
            </span>
          ) : null}
          {quota.sessionUsedPercent !== null ? (
            <span>{gt`5h session: ${{ pct: quota.sessionUsedPercent.toFixed(0) }}% used`}</span>
          ) : null}
          {accounts ? null : <ResetLine quota={quota} nowMs={nowMs} />}
        </span>
      </div>

      <div className="mt-2">
        <WeeklyDrainBar
          quota={quota}
          color={weeklyColor}
          disabled={disabled}
          onUpdatePolicy={onUpdatePolicy}
        />
      </div>

      {activeTarget ? (
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
          <FlameIcon className="size-3 shrink-0 text-warning" />
          {burningAccount ? (
            <span className="font-medium text-foreground">{accountShortLabel(burningAccount)}</span>
          ) : null}
          <span>{burnDetail}</span>
          {quota.burnActive && quota.burnModels?.length ? (
            <details className="min-w-0 open:basis-full">
              <summary className="w-fit cursor-pointer hover:text-foreground">
                {gt`Models`} ({quota.burnModels.length})
              </summary>
              <div className="mt-1 max-h-28 overflow-y-auto font-mono wrap-anywhere">
                {quota.burnModels.join(", ")}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      {accounts ? (
        <div className="mt-3 space-y-0.5">
          {accounts.map((account) => (
            <SubscriptionRow
              key={account.key}
              account={account}
              color={providerColor}
              burning={activeTarget?.accountKey === account.key}
              covered={isProviderBurn && account.weeklyUsedPercent < burnStop}
              burnStop={burnStop}
              nowMs={nowMs}
              disabled={disabled || !quota.enabled}
              onBurnChange={(burnTarget) => onUpdatePolicy({ burnTarget })}
            />
          ))}
        </div>
      ) : null}

      {quota.enabled ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/50 pt-3">
          {activeTarget ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xs text-muted-foreground">{gt`After burn`}</span>
              <ToggleGroup
                className="max-w-full flex-wrap"
                aria-label={gt`After burn`}
                disabled={disabled}
                value={[activeTarget.afterBurn ?? "limits"]}
                onValueChange={([afterBurn]) => {
                  if (afterBurn === "limits" || afterBurn === "disable") {
                    onUpdatePolicy({ burnTarget: { ...activeTarget, afterBurn } });
                  }
                }}
              >
                <Toggle value="limits">{gt`Use saved limits`}</Toggle>
                <Toggle value="disable">{gt`Disable provider`}</Toggle>
              </ToggleGroup>
            </div>
          ) : (
            <>
              <CapInput
                label={gt`Soft`}
                ariaLabel={gt`Soft cap (%)`}
                markerClassName="bg-warning"
                value={quota.softLimitPercent}
                disabled={disabled}
                onCommit={(softLimitPercent) => onUpdatePolicy({ softLimitPercent })}
              />
              <CapInput
                label={gt`Hard`}
                ariaLabel={gt`Hard cap (%)`}
                markerClassName="bg-error"
                value={quota.hardLimitPercent}
                disabled={disabled}
                onCommit={(hardLimitPercent) => onUpdatePolicy({ hardLimitPercent })}
              />
              <label
                data-slot="label"
                className="flex cursor-pointer select-none items-center gap-2 text-2xs text-muted-foreground"
              >
                <span>{gt`Auto-resume on reset`}</span>
                <Switch
                  checked={autoResumeOnReset}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    onUpdatePolicy({ autoResumeOnReset: Boolean(checked) })
                  }
                  aria-label={gt`Auto-resume ${{ provider: quota.label }} on reset`}
                />
              </label>
            </>
          )}
          {!burningAccount && (activeTarget || accounts?.length !== 1) ? (
            <Tooltip>
              <TooltipTrigger render={<span className="ms-auto inline-flex" />}>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled || (!activeTarget && !wholeTarget)}
                  onClick={() => onUpdatePolicy({ burnTarget: activeTarget ? null : wholeTarget })}
                >
                  <FlameIcon className={cn("size-3", activeTarget && "text-warning")} />
                  {activeTarget
                    ? isProviderBurn
                      ? gt`Stop burning all`
                      : gt`Stop burning`
                    : accounts
                      ? gt`Burn all subscriptions`
                      : gt`Burn until reset`}
                </Button>
              </TooltipTrigger>
              <TooltipPopup>
                {activeTarget ? gt`Stop burning and use saved limits` : wholeHint}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      ) : (
        <div className="mt-3 flex items-center gap-1.5 border-t border-border/50 pt-3 text-2xs text-muted-foreground">
          <BanIcon className="size-3.5 shrink-0" />
          <span>{gt`Blocked: orchestrator cannot spawn chats on this provider.`}</span>
        </div>
      )}
    </div>
  );
}

export function SwarmQuotaPanel({
  confirmLeaveRef,
  threadKey,
  surfaceId,
  environmentId,
  quotas,
  limits,
  samples,
  modelBuckets,
  modelPolicyNote,
  disabled = false,
  pausedProviders,
  onResume,
  onUpdateLimits,
  timeRange,
  onTimeRangeChange,
  burnBucket,
  onBurnBucketChange,
  burnChartKind,
  onBurnChartKindChange,
  hiddenBurnProviders,
  onHiddenBurnProvidersChange,
  hiddenQuotaProviders,
  onHiddenQuotaProvidersChange,
  onRefresh,
}: {
  readonly confirmLeaveRef: Ref<() => boolean>;
  readonly threadKey: string;
  readonly surfaceId: string;
  readonly environmentId?: EnvironmentId | undefined;
  readonly onRefresh?: (() => Promise<void>) | undefined;
  readonly quotas: ReadonlyArray<SwarmProviderLiveQuota>;
  readonly limits: SwarmLimits;
  readonly samples: ReadonlyArray<SwarmMetricSample>;
  readonly modelBuckets?: ReadonlyArray<SwarmModelBucketEntry> | undefined;
  readonly modelPolicyNote?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly pausedProviders?: Readonly<Record<string, SwarmProviderPauseState>> | undefined;
  readonly onResume?: (() => void) | undefined;
  readonly onUpdateLimits: (next: SwarmLimits) => void | Promise<boolean | void>;
  readonly timeRange?: SwarmChartTimeRange | undefined;
  readonly onTimeRangeChange?: ((next: SwarmChartTimeRange) => void) | undefined;
  readonly burnBucket: SwarmBurnBucket;
  readonly onBurnBucketChange: (next: SwarmBurnBucket) => void;
  readonly burnChartKind: SwarmBurnChartKind;
  readonly onBurnChartKindChange: (next: SwarmBurnChartKind) => void;
  readonly hiddenBurnProviders: ReadonlyArray<string>;
  readonly onHiddenBurnProvidersChange: (next: ReadonlyArray<string>) => void;
  readonly hiddenQuotaProviders: ReadonlyArray<string>;
  readonly onHiddenQuotaProvidersChange: (next: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const providerInstances = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noEnvironmentSettingsAtom,
    (settings) => settings?.providerInstances,
  );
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

  const [providerTab, setProviderTab] = useState<"visible" | "hidden">("visible");
  const [refreshing, setRefreshing] = useState(false);
  const [edits, setEdits] = useState<Record<string, QuotaEdit>>({});
  const [saveState, setSaveState] = useState<"idle" | "saving" | "failed">("idle");
  const saving = saveState === "saving";

  const savedPolicies = { ...limits.providerQuotas };
  for (const quota of quotas) {
    const id = quota.providerInstanceId;
    const saved = savedPolicies[id];
    // Usage can show the completed burn before the saved policy catches up.
    if (saved?.burnTarget && !quota.burnActive && quota.state !== "unavailable") {
      savedPolicies[id] = { ...saved, enabled: quota.enabled, burnTarget: null };
    }
  }
  const updatePolicy = (providerId: string, patch: PolicyPatch) => {
    const policy = savedPolicies[providerId] ?? defaultPolicy;
    const edit = { ...edits[providerId], ...patch };
    if (patch.softLimitPercent !== undefined) edit.lastCap = "softLimitPercent";
    if (patch.hardLimitPercent !== undefined) edit.lastCap = "hardLimitPercent";
    if (patch.burnTarget !== undefined) edit.originalBurn = policy.burnTarget ?? null;
    for (const field of [
      "enabled",
      "softLimitPercent",
      "hardLimitPercent",
      "autoResumeOnReset",
    ] as const) {
      if (edit[field] === policy[field]) delete edit[field];
    }
    if (
      sameBurnTarget(edit.burnTarget, policy.burnTarget) &&
      (edit.burnTarget?.afterBurn ?? "limits") === (policy.burnTarget?.afterBurn ?? "limits")
    ) {
      delete edit.burnTarget;
      delete edit.originalBurn;
    }
    setEdits({ ...edits, [providerId]: edit });
    setSaveState("idle");
  };

  const { dirty, displayQuotas, providerQuotas } = quotaDraft(quotas, savedPolicies, edits, nowMs);
  const confirmLeave = () => !dirty || window.confirm(gt`Discard unsaved quota changes?`);
  useImperativeHandle(confirmLeaveRef, () => confirmLeave, [confirmLeave]);
  useBlocker({
    disabled: !dirty,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && !confirmLeave(),
    enableBeforeUnload: dirty,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- workspace tabs can unmount this page without router navigation
  useEffect(() => {
    if (dirty) return registerSurfaceLeaveGuard(threadKey, surfaceId, confirmLeave);
  }, [dirty, threadKey, surfaceId, confirmLeave]);

  const discard = () => {
    setEdits({});
    setSaveState("idle");
  };
  const save = async () => {
    if (!dirty || saving) return;
    setSaveState("saving");
    try {
      const saved = await onUpdateLimits({
        ...limits,
        providerQuotas,
      });
      if (saved === false) setSaveState("failed");
      else discard();
    } catch {
      setSaveState("failed");
    }
  };

  const settingsRank = new Map<string, number>(
    orderProviderInstanceSettingsSlots(
      providerInstances ?? {},
      providerClients.definitions.map((definition) => definition.driverKind),
    ).map((slot, index) => [slot.instanceId, index]),
  );
  const rankOf = (quota: SwarmProviderLiveQuota) =>
    settingsRank.get(quota.providerInstanceId) ?? Number.MAX_SAFE_INTEGER;
  const sortedQuotas = displayQuotas.toSorted((a, b) => rankOf(a) - rankOf(b));

  const chartSeries = sortedQuotas.flatMap((q, idx) => {
    const values = samples.map((s) => s.providerWeeklyPercent[q.providerInstanceId] ?? null);
    return values.some((value) => value !== null)
      ? [
          {
            id: q.providerInstanceId,
            label: q.label,
            color: SERIES_COLORS[idx % SERIES_COLORS.length]!,
            values,
          },
        ]
      : [];
  });

  const enabledHiddenIds = hiddenQuotaProviders.filter((id) =>
    quotas.some((quota) => quota.enabled && quota.providerInstanceId === id),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- providers can be enabled on the server, which must unhide them for good
  useEffect(() => {
    if (enabledHiddenIds.length === 0) return;
    onHiddenQuotaProvidersChange(
      hiddenQuotaProviders.filter((id) => !enabledHiddenIds.includes(id)),
    );
  }, [enabledHiddenIds, hiddenQuotaProviders, onHiddenQuotaProvidersChange]);

  const isHidden = (quota: SwarmProviderLiveQuota) =>
    !quota.enabled && hiddenQuotaProviders.includes(quota.providerInstanceId);
  const shownQuotas = sortedQuotas.filter((q) => !isHidden(q));
  const hiddenQuotas = sortedQuotas.filter(isHidden);
  const tabQuotas = providerTab === "visible" ? shownQuotas : hiddenQuotas;
  const setQuotaHidden = (providerId: string, hidden: boolean) => {
    const rest = hiddenQuotaProviders.filter((id) => id !== providerId);
    onHiddenQuotaProvidersChange(hidden ? [...rest, providerId] : rest);
  };

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4 scrollbar-gutter-both">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium text-foreground">{gt`Provider Weekly Quotas`}</h3>
            <p className="text-xs text-muted-foreground">
              {gt`Usage updates live. Save changes to apply limits and burns across providers.`}
            </p>
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={refreshing || !onRefresh}
            aria-busy={refreshing}
            onClick={() => {
              if (!onRefresh) return;
              setRefreshing(true);
              void onRefresh().finally(() => setRefreshing(false));
            }}
          >
            <RefreshCwIcon className={refreshing ? "size-3 animate-spin" : "size-3"} />
            {refreshing ? gt`Refreshing…` : gt`Refresh`}
          </Button>
        </div>

        <SwarmBurnChart
          title={gt`Quota burn`}
          subtitle={gt`Weekly quota used per bar, by provider`}
          timestamps={samples.map((s) => s.sampledAt)}
          series={chartSeries}
          hiddenIds={hiddenBurnProviders}
          onHiddenIdsChange={onHiddenBurnProvidersChange}
          bucket={burnBucket}
          onBucketChange={onBurnBucketChange}
          kind={burnChartKind}
          onKindChange={onBurnChartKindChange}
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
          <div className="min-w-0 space-y-3">
            <ToggleGroup
              variant="segmented"
              value={[providerTab]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "visible" || value === "hidden") setProviderTab(value);
              }}
              data-swarm-quota-tabs
            >
              <Toggle value="visible">
                <span className="inline-flex items-baseline gap-1.5">
                  <span>{gt`Visible`}</span>
                  <span className="text-2xs tabular-nums opacity-60">{shownQuotas.length}</span>
                </span>
              </Toggle>
              <Toggle value="hidden">
                <span className="inline-flex items-baseline gap-1.5">
                  <span>{gt`Hidden`}</span>
                  <span className="text-2xs tabular-nums opacity-60">{hiddenQuotas.length}</span>
                </span>
              </Toggle>
            </ToggleGroup>
            {tabQuotas.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
                {providerTab === "visible"
                  ? gt`Every provider is hidden.`
                  : gt`No hidden providers. Disabled providers can be hidden with their eye button.`}
              </div>
            ) : null}
            {tabQuotas.map((quota) => (
              <QuotaCard
                environmentId={environmentId}
                key={quota.providerInstanceId}
                quota={quota}
                hidden={isHidden(quota)}
                onHiddenChange={(hidden) => setQuotaHidden(quota.providerInstanceId, hidden)}
                autoResumeOnReset={
                  providerQuotas[quota.providerInstanceId]?.autoResumeOnReset ??
                  DEFAULT_SWARM_AUTO_RESUME_ON_RESET
                }
                bucketSummary={
                  summarizeProviderModelBuckets(modelBuckets, quota.providerInstanceId, tierLabels)
                    .summary
                }
                nowMs={nowMs}
                disabled={disabled || saving}
                pause={pausedProviders?.[quota.providerInstanceId] ?? null}
                onResume={onResume}
                onUpdatePolicy={(patch) => updatePolicy(quota.providerInstanceId, patch)}
              />
            ))}
          </div>
        )}
      </div>
      {dirty ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-background px-4 pt-3">
          <span
            role="status"
            className={cn(
              "me-auto px-1 text-xs",
              saveState === "failed" ? "text-error" : "text-muted-foreground",
            )}
          >
            {saveState === "failed"
              ? gt`Could not save quota changes. Try again.`
              : gt`Unsaved changes`}
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={saving}
            onClick={discard}
          >{gt`Discard`}</Button>
          <Button size="xs" disabled={disabled || saving} onClick={save}>
            {saving ? gt`Saving…` : gt`Save changes`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
