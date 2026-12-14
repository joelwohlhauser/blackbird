import { SwarmFilterTabs } from "./SwarmFilterTabs";
import {
  type BoardMessage,
  DEFAULT_SWARM_ADVISOR_INTERVAL_SEC,
  type EnvironmentId,
  type ScopedThreadRef,
  type IsoDateTime,
  type SwarmAdvisorRun,
  type SwarmStatus,
  type ThreadId,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ExternalLinkIcon, MessageSquareIcon, PlayIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

import { SwarmMarkdown } from "./SwarmMarkdown";
import { SwarmPageHeader } from "./SwarmPageHeader";

export type AdvisorFilter = "all" | "advice" | "failed";

const ADVISOR_CADENCE_OPTIONS = [
  0, // off / disabled
  900, // 15m
  1_800, // 30m
  3_600, // 1h
  7_200, // 2h
  14_400, // 4h
  21_600, // 6h
  43_200, // 12h
  86_400, // 24h
] as const;

function formatCadenceOption(seconds: number, gt: ReturnType<typeof useGT>): string {
  if (seconds <= 0) {
    return gt`Off (disabled)`;
  }
  if (seconds < 3_600) {
    return gt`Every ${{ minutes: Math.round(seconds / 60) }}m`;
  }
  const hours = seconds / 3_600;
  if (Number.isInteger(hours)) {
    return hours === 1 ? gt`Every 1 hour` : gt`Every ${{ hours }} hours`;
  }
  return gt`Every ${{ minutes: Math.round(seconds / 60) }}m`;
}

function formatRunDuration(
  durationMs: number,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string {
  if (durationMs < 1_000) {
    return gt`took ${{ ms: Math.max(1, Math.round(durationMs)) }}ms`;
  }
  if (durationMs < 60_000) {
    const seconds =
      durationMs < 10_000 ? (durationMs / 1_000).toFixed(1) : Math.round(durationMs / 1_000);
    return gt`took ${{ seconds }}s`;
  }
  return gt`took ${{ duration: formatDuration(durationMs, m) }}`;
}

function formatNextRun(
  nextAdvisorAt: IsoDateTime | null | undefined,
  advisorDisabled: boolean,
  swarmStatus: SwarmStatus,
  advisorRunning: boolean,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string {
  if (advisorDisabled) return gt`Disabled`;
  if (advisorRunning) return gt`Checking now…`;
  if (swarmStatus !== "running") return gt`Checks paused`;
  if (!nextAdvisorAt) return gt`Next check pending`;
  const targetMs = Date.parse(nextAdvisorAt);
  if (!Number.isFinite(targetMs)) return gt`Scheduled`;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return gt`Next check in <1m`;
  return gt`Next check in ${{ duration: formatDuration(diffMs, m) }}`;
}

export function SwarmAdvisorPanel({
  swarmStatus,
  rootThreadId,
  cwd,
  environmentId,
  threadRef,
  advisorIntervalSec,
  nextAdvisorAt,
  advisorRunning,
  advisorRuns,
  filter,
  onFilterChange,
  messages,
  onRunAdvisor,
  onSetAdvisorInterval,
  onOpenAdvisorMessage,
  onOpenChat,
}: {
  readonly swarmStatus: SwarmStatus;
  readonly rootThreadId: ThreadId;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly advisorIntervalSec: number | undefined;
  readonly nextAdvisorAt: IsoDateTime | null | undefined;
  readonly advisorRunning: boolean;
  readonly advisorRuns: ReadonlyArray<SwarmAdvisorRun>;
  readonly filter: AdvisorFilter;
  readonly onFilterChange: (filter: AdvisorFilter) => void;
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly onRunAdvisor?: (() => Promise<void>) | undefined;
  readonly onSetAdvisorInterval?: ((intervalSec: number) => Promise<void>) | undefined;
  readonly onOpenAdvisorMessage?: ((messageId: string) => void) | undefined;
  readonly onOpenChat: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [triggering, setTriggering] = useState(false);
  const [savingInterval, setSavingInterval] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps next-check countdown and relative run timestamps fresh
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const effectiveIntervalSec = advisorIntervalSec ?? DEFAULT_SWARM_ADVISOR_INTERVAL_SEC;
  const cadenceOptions = ADVISOR_CADENCE_OPTIONS.includes(
    effectiveIntervalSec as (typeof ADVISOR_CADENCE_OPTIONS)[number],
  )
    ? [...ADVISOR_CADENCE_OPTIONS]
    : [...ADVISOR_CADENCE_OPTIONS, effectiveIntervalSec].toSorted((a, b) => a - b);

  const runs = {
    all: advisorRuns,
    advice: advisorRuns.filter((run) => run.outcome === "posted"),
    failed: advisorRuns.filter((run) => run.status === "failed"),
  };
  const filters = [
    ["all", gt`All`],
    ["advice", gt`Advice`],
    ["failed", gt`Failed`],
  ] as const;

  const orchestratorReplyByParentId = new Set<string>();
  const replyCountByParentId = new Map<string, number>();
  for (const msg of messages) {
    if (msg.parentMessageId === null) continue;
    replyCountByParentId.set(
      msg.parentMessageId,
      (replyCountByParentId.get(msg.parentMessageId) ?? 0) + 1,
    );
    if (msg.authorThreadId === rootThreadId || msg.authorLabel === "Orchestrator") {
      orchestratorReplyByParentId.add(msg.parentMessageId);
    }
  }

  const handleRunNow = async () => {
    if (!onRunAdvisor || triggering || advisorRunning) return;
    setTriggering(true);
    try {
      await onRunAdvisor();
      setTriggering(false);
    } catch {
      setTriggering(false);
    }
  };

  const handleIntervalChange = async (value: string | null) => {
    if (!onSetAdvisorInterval || !value) return;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed === effectiveIntervalSec) return;
    setSavingInterval(true);
    try {
      await onSetAdvisorInterval(parsed);
      setSavingInterval(false);
    } catch {
      setSavingInterval(false);
    }
  };

  const advisorDisabled = effectiveIntervalSec <= 0;
  const busy = advisorRunning || triggering;
  const nextRunText = formatNextRun(
    nextAdvisorAt,
    advisorDisabled,
    swarmStatus,
    busy,
    nowMs,
    gt,
    m,
  );

  return (
    <div className="@container flex h-full min-h-0 min-w-0 flex-col gap-3 text-xs">
      <div className="mx-(--swarm-gutter) flex shrink-0 flex-col gap-3">
        <SwarmPageHeader
          title={gt`Advisor`}
          description={gt`Reviews the swarm's progress and posts recommendations in #advisor.`}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2 @max-lg:order-last @max-lg:mt-1 @max-lg:w-full">
            <div className="text-2xs text-muted-foreground tabular-nums">
              {!advisorDisabled && nextAdvisorAt && swarmStatus === "running" && !busy ? (
                <Tooltip>
                  <TooltipTrigger render={<time dateTime={nextAdvisorAt} />}>
                    {nextRunText}
                  </TooltipTrigger>
                  <TooltipPopup>
                    {formatDateTimeTimestamp(nextAdvisorAt, timestampFormat)}
                  </TooltipPopup>
                </Tooltip>
              ) : (
                <span>{nextRunText}</span>
              )}
            </div>
            {onSetAdvisorInterval ? (
              <Select
                value={String(effectiveIntervalSec)}
                onValueChange={(value) => void handleIntervalChange(value)}
                disabled={savingInterval}
              >
                <SelectTrigger
                  size="xs"
                  className="w-fit min-w-0"
                  aria-label={gt`Advisor cadence`}
                  icon={<ChevronDownIcon className="size-3 opacity-70" />}
                >
                  <SelectValue>
                    {(value: string | null) =>
                      formatCadenceOption(Number(value ?? effectiveIntervalSec), gt)
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup matchTriggerWidth={false}>
                  {cadenceOptions.map((seconds) => (
                    <SelectItem key={seconds} value={String(seconds)}>
                      {formatCadenceOption(seconds, gt)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <span className="text-muted-foreground">
                {formatCadenceOption(effectiveIntervalSec, gt)}
              </span>
            )}
          </div>
          {onRunAdvisor ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || advisorDisabled || swarmStatus === "stopped"}
              onClick={() => void handleRunNow()}
            >
              <PlayIcon className="size-3" />
              {busy ? gt`Running…` : gt`Run Advisor now`}
            </Button>
          ) : null}
        </SwarmPageHeader>
        <SwarmFilterTabs
          label={gt`Advisor checks`}
          value={filter}
          onChange={onFilterChange}
          options={filters.map(([value, label]) => ({ value, label, count: runs[value].length }))}
        />
      </div>
      <div key={filter} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-(--swarm-gutter)">
        {runs[filter].length === 0 ? (
          <p className="py-6 text-center text-muted-foreground">
            {filter === "advice"
              ? gt`No advice posted yet.`
              : filter === "failed"
                ? gt`No failed checks.`
                : advisorDisabled
                  ? gt`Swarm Advisor is disabled. Pick a cadence above to enable periodic audits.`
                  : gt`No checks yet.`}
          </p>
        ) : (
          runs[filter].map((run) => {
            const messageId = run.postedMessageId;
            const hasOrchestratorReply =
              run.orchestratorReplied ??
              (messageId !== null && orchestratorReplyByParentId.has(messageId));
            const count =
              run.replyCount ?? (messageId ? (replyCountByParentId.get(messageId) ?? 0) : 0);
            const failed = run.status === "failed";
            const silent = run.status === "completed" && run.outcome !== "posted";
            return (
              <div
                key={run.id}
                data-swarm-advisor-run-id={run.id}
                className={`rounded-lg border border-border/75 bg-card/60 px-3 ${silent ? "py-2 text-muted-foreground" : "py-3 text-foreground"}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    {failed ? (
                      <span className="font-medium text-destructive-foreground">{gt`Failed`}</span>
                    ) : run.status === "running" ? (
                      <span className="font-medium">{gt`Running`}</span>
                    ) : silent ? (
                      <span>{gt`Silent (no advice)`}</span>
                    ) : (
                      <span className="font-medium">{gt`Posted advice`}</span>
                    )}
                    <span className="text-2xs text-muted-foreground">
                      {run.trigger === "manual" ? gt`Manual` : gt`Scheduled`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 text-2xs text-muted-foreground tabular-nums">
                    {run.durationMs !== null ? (
                      <span>{formatRunDuration(run.durationMs, gt, m)}</span>
                    ) : null}
                    <Tooltip>
                      <TooltipTrigger render={<time dateTime={run.startedAt} />}>
                        {formatRelativeTimeLabel(run.startedAt, nowMs, m)}
                      </TooltipTrigger>
                      <TooltipPopup>
                        {formatDateTimeTimestamp(run.startedAt, timestampFormat)}
                      </TooltipPopup>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost-muted"
                            size="icon-xs"
                            aria-label={gt`Inspect transcript`}
                            onClick={() => onOpenChat(run.threadId)}
                          />
                        }
                      >
                        <ExternalLinkIcon className="size-3.5" />
                      </TooltipTrigger>
                      <TooltipPopup>{gt`Inspect transcript`}</TooltipPopup>
                    </Tooltip>
                  </div>
                </div>
                {run.summary ? (
                  <SwarmMarkdown
                    text={run.summary}
                    cwd={cwd}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    className="mt-0.5 min-w-0 wrap-anywhere"
                  />
                ) : null}
                {messageId !== null ? (
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                    {onOpenAdvisorMessage ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => onOpenAdvisorMessage(messageId)}
                      >
                        <MessageSquareIcon className="size-3" />
                        {gt`View in #advisor`}
                      </Button>
                    ) : null}
                    {count > 0 ? (
                      <span>{count === 1 ? gt`1 reply` : gt`${{ count }} replies`}</span>
                    ) : null}
                    <span>
                      {hasOrchestratorReply
                        ? gt`Orchestrator replied`
                        : gt`Awaiting Orchestrator reply`}
                    </span>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
