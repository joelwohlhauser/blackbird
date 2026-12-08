import {
  type BoardMessage,
  DEFAULT_SWARM_ADVISOR_INTERVAL_SEC,
  type IsoDateTime,
  type SwarmAdvisorRun,
  type SwarmStatus,
  type ThreadId,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import {
  ClockIcon,
  CompassIcon,
  ExternalLinkIcon,
  HashIcon,
  PlayIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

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

function formatTimeAgo(
  iso: IsoDateTime,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string {
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs)) return "";
  const diffMs = Math.max(0, nowMs - targetMs);
  if (diffMs < 60_000) return gt`Just now`;
  return gt`${{ duration: formatDuration(diffMs, m) }} ago`;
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
  if (advisorRunning) return gt`Running audit now…`;
  if (swarmStatus !== "running") return gt`Paused while swarm is not running`;
  if (!nextAdvisorAt) return gt`Scheduled on next tick`;
  const targetMs = Date.parse(nextAdvisorAt);
  if (!Number.isFinite(targetMs)) return gt`Scheduled`;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return gt`Next check in <1m`;
  return gt`Next check in ${{ duration: formatDuration(diffMs, m) }}`;
}

export function SwarmAdvisorPanel({
  swarmStatus,
  rootThreadId,
  advisorIntervalSec,
  nextAdvisorAt,
  advisorRunning,
  advisorRuns,
  messages,
  onRunAdvisor,
  onSetAdvisorInterval,
  onOpenAdvisorMessage,
  onOpenChat,
}: {
  readonly swarmStatus: SwarmStatus;
  readonly rootThreadId: ThreadId;
  readonly advisorIntervalSec: number | undefined;
  readonly nextAdvisorAt: IsoDateTime | null | undefined;
  readonly advisorRunning: boolean;
  readonly advisorRuns: ReadonlyArray<SwarmAdvisorRun>;
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly onRunAdvisor?: (() => Promise<void>) | undefined;
  readonly onSetAdvisorInterval?: ((intervalSec: number) => Promise<void>) | undefined;
  readonly onOpenAdvisorMessage?: ((messageId: string) => void) | undefined;
  readonly onOpenChat: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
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
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <CompassIcon className="size-4 shrink-0 text-muted-foreground" />
            <h3 className="text-sm font-medium text-foreground">{gt`Swarm Advisor`}</h3>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {gt`Periodic read-only audit with fresh context on the Orchestrator's model. Defaults to silence when healthy; posts high-leverage advice to #advisor.`}
          </p>
        </div>
        {onRunAdvisor ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy || advisorDisabled || swarmStatus === "stopped"}
            onClick={() => void handleRunNow()}
          >
            {busy ? (
              <RefreshCwIcon className="size-3 animate-spin" />
            ) : (
              <PlayIcon className="size-3" />
            )}
            {busy ? gt`Running…` : gt`Run Advisor now`}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/30 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{gt`Cadence`}</span>
          {onSetAdvisorInterval ? (
            <Select
              value={String(effectiveIntervalSec)}
              onValueChange={(value) => void handleIntervalChange(value)}
              disabled={savingInterval}
            >
              <SelectTrigger size="sm" aria-label={gt`Advisor cadence`} className="w-36">
                <SelectValue>
                  {(value: string | null) =>
                    formatCadenceOption(Number(value ?? effectiveIntervalSec), gt)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {cadenceOptions.map((seconds) => (
                  <SelectItem key={seconds} value={String(seconds)}>
                    {formatCadenceOption(seconds, gt)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <span className="font-medium text-foreground">
              {formatCadenceOption(effectiveIntervalSec, gt)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <ClockIcon className="size-3.5 shrink-0" />
          {!advisorDisabled && nextAdvisorAt && swarmStatus === "running" && !busy ? (
            <Tooltip>
              <TooltipTrigger render={<span className="cursor-default" />}>
                {nextRunText}
              </TooltipTrigger>
              <TooltipPopup>{new Date(nextAdvisorAt).toLocaleString()}</TooltipPopup>
            </Tooltip>
          ) : (
            <span>{nextRunText}</span>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {advisorRuns.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
            {advisorDisabled
              ? gt`Swarm Advisor is disabled. Pick a cadence above to enable periodic audits.`
              : gt`No advisor runs yet. The first check runs on schedule or when you click Run Advisor now.`}
          </div>
        ) : (
          advisorRuns.map((run) => {
            const hasOrchestratorReply =
              run.orchestratorReplied ??
              (run.postedMessageId !== null &&
                orchestratorReplyByParentId.has(run.postedMessageId));
            const totalReplies =
              run.replyCount ??
              (run.postedMessageId !== null
                ? (replyCountByParentId.get(run.postedMessageId) ?? 0)
                : 0);

            return (
              <div
                key={run.id}
                data-swarm-advisor-run-id={run.id}
                className="rounded-lg border border-border/60 bg-card/40 px-3 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {run.status === "running" ? (
                      <Badge variant="warning" size="sm">
                        {gt`Running`}
                      </Badge>
                    ) : run.status === "failed" ? (
                      <Badge variant="error" size="sm">
                        {gt`Failed`}
                      </Badge>
                    ) : run.outcome === "posted" ? (
                      <Badge variant="info" size="sm">
                        {gt`Posted advice`}
                      </Badge>
                    ) : (
                      <Badge variant="outline" size="sm">
                        {gt`Silent (no advice)`}
                      </Badge>
                    )}

                    <Badge variant="outline" size="sm">
                      {run.trigger === "manual" ? gt`Manual` : gt`Scheduled`}
                    </Badge>

                    {run.postedMessageId !== null ? (
                      hasOrchestratorReply ? (
                        <Badge variant="success" size="sm">
                          {gt`Orchestrator replied`}
                        </Badge>
                      ) : (
                        <Badge variant="outline" size="sm">
                          {totalReplies > 0
                            ? gt`${{ count: totalReplies }} replies`
                            : gt`Awaiting Orchestrator reply`}
                        </Badge>
                      )
                    ) : null}
                  </div>

                  <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                    {run.durationMs !== null ? (
                      <span>{formatRunDuration(run.durationMs, gt, m)}</span>
                    ) : null}
                    <Tooltip>
                      <TooltipTrigger render={<span className="cursor-default" />}>
                        {formatTimeAgo(run.startedAt, nowMs, gt, m)}
                      </TooltipTrigger>
                      <TooltipPopup>{new Date(run.startedAt).toLocaleString()}</TooltipPopup>
                    </Tooltip>
                  </div>
                </div>

                {run.summary ? (
                  <p
                    className={`mt-1.5 text-xs ${
                      run.status === "failed"
                        ? "line-clamp-3 text-destructive"
                        : "line-clamp-2 text-muted-foreground"
                    }`}
                  >
                    {run.summary}
                  </p>
                ) : null}

                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {(() => {
                    const postedMessageId = run.postedMessageId;
                    return postedMessageId !== null && onOpenAdvisorMessage ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => onOpenAdvisorMessage(postedMessageId)}
                      >
                        <HashIcon className="size-3" />
                        {gt`View in #advisor`}
                      </Button>
                    ) : null;
                  })()}
                  <Button size="xs" variant="ghost" onClick={() => onOpenChat(run.threadId)}>
                    <ExternalLinkIcon className="size-3" />
                    {gt`Inspect transcript`}
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
