import type { ScopedThreadRef, SwarmControlAction, SwarmSnapshot } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { part, plural, useGT } from "gt-react";
import { CheckCircle2Icon, CirclePauseIcon, CircleStopIcon, TimerIcon } from "lucide-react";
import { memo, type ReactNode, useState } from "react";

import { tickTextContent } from "~/lib/tickTextContent";
import { useRightPanelStore } from "~/rightPanelStore";
import { swarmEnvironment } from "~/state/swarm";
import { useAtomCommand } from "~/state/use-atom-command";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ThreadNowLine, type ThreadNowItem } from "../chat/ThreadNow";

function formatSwarmCountdown(remainingMs: number): string | null {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return null;
  }
  const totalSeconds = Math.ceil(remainingMs / 1_000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  if (totalSeconds < 3_600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function formatHeartbeatInterval(intervalSec: number): string {
  const total = Math.max(1, Math.round(intervalSec));
  if (total < 60) return `${total}s`;
  if (total < 3_600) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  const h = Math.floor(total / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export interface SwarmThreadNowContentProps {
  readonly snapshot: SwarmSnapshot;
  readonly onControl: (action: SwarmControlAction) => Promise<void>;
  readonly onOpenSwarmTab: () => void;
}

export function SwarmThreadNowContent({
  snapshot,
  onControl,
  onOpenSwarmTab,
}: SwarmThreadNowContentProps) {
  const gt = useGT();
  const [pendingAction, setPendingAction] = useState<SwarmControlAction | null>(null);
  const { swarm, chats, tasks } = snapshot;

  const runningChats = chats.filter(
    (c) => !c.isOrchestrator && (c.status === "running" || c.status === "waiting"),
  ).length;
  const openTasks = tasks.filter(
    (t) => t.status === "open" || t.status === "in_progress" || t.status === "blocked",
  ).length;

  const runAction = async (action: SwarmControlAction) => {
    if (pendingAction !== null) return;
    setPendingAction(action);
    try {
      await onControl(action);
      setPendingAction(null);
    } catch (error) {
      setPendingAction(null);
      throw error;
    }
  };

  let item: ThreadNowItem;

  if (swarm.status === "running") {
    const parsedHeartbeatMs = swarm.nextHeartbeatAt ? Date.parse(swarm.nextHeartbeatAt) : NaN;
    const nextHeartbeatMs = Number.isFinite(parsedHeartbeatMs) ? parsedHeartbeatMs : null;
    const intervalLabel = formatHeartbeatInterval(swarm.heartbeatIntervalSec);
    const nextClockLabel =
      nextHeartbeatMs === null
        ? null
        : new Date(nextHeartbeatMs).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          });

    const chatsSummary =
      runningChats > 0
        ? gt`${plural(
            { count: runningChats },
            {
              one: part`${{ count: runningChats }} chat running`,
              other: part`${{ count: runningChats }} chats running`,
            },
          )}`
        : null;
    const tasksSummary =
      openTasks > 0
        ? gt`${plural(
            { count: openTasks },
            {
              one: part`${{ count: openTasks }} task open`,
              other: part`${{ count: openTasks }} tasks open`,
            },
          )}`
        : null;
    const baseDescription =
      chatsSummary && tasksSummary
        ? `${chatsSummary} · ${tasksSummary}`
        : (chatsSummary ?? tasksSummary ?? gt`Board quiet`);
    const directEdits = snapshot.orchestratorDirectEditCount ?? 0;
    const description: ReactNode =
      directEdits >= 3 ? (
        <>
          {baseDescription}
          {" · "}
          <span className="text-warning-foreground">
            {gt`${plural(
              { count: directEdits },
              {
                one: part`${{ count: directEdits }} direct edit`,
                other: part`${{ count: directEdits }} direct edits`,
              },
            )}`}
          </span>
        </>
      ) : (
        baseDescription
      );

    item = {
      id: `swarm-now:${swarm.id}`,
      icon: <TimerIcon />,
      title: (
        <Popover>
          <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
            {pendingAction === "check_now" ? (
              gt`Checking swarm board…`
            ) : nextHeartbeatMs !== null ? (
              <span
                className="tabular-nums"
                ref={tickTextContent((nowMs) => {
                  const remaining = formatSwarmCountdown(nextHeartbeatMs - nowMs);
                  return remaining
                    ? gt`Waiting · next check in ${{ time: remaining }}`
                    : gt`Waiting · checking shortly…`;
                }, true)}
              />
            ) : (
              gt`Waiting · swarm active`
            )}
          </PopoverTrigger>
          <PopoverPopup
            side="top"
            width="md"
            padding="compact"
            aria-label={gt`Swarm heartbeat schedule`}
          >
            <div className="space-y-1.5 text-xs">
              <div className="font-medium text-foreground">
                {nextClockLabel
                  ? gt`Checks every ${{ interval: intervalLabel }} · next at ${{ time: nextClockLabel }}`
                  : gt`Checks every ${{ interval: intervalLabel }}`}
              </div>
              <p className="text-muted-foreground">
                {gt`New messages in #general and finished tasks wake the orchestrator immediately. Quiet checks are skipped automatically.`}
              </p>
              <div>
                <InlineButton onClick={onOpenSwarmTab}>{gt`Open Swarm tab`}</InlineButton>
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      ),
      description,
      actions: (
        <>
          <InlineButton
            disabled={pendingAction !== null}
            onClick={() => void runAction("check_now")}
          >
            {pendingAction === "check_now" ? gt`Checking…` : gt`Check now`}
          </InlineButton>
          <span aria-hidden="true">·</span>
          <InlineButton
            tone="muted"
            disabled={pendingAction !== null}
            onClick={() => void runAction("pause")}
          >
            {gt`Pause`}
          </InlineButton>
        </>
      ),
    };
  } else if (swarm.status === "draining") {
    item = {
      id: `swarm-now:${swarm.id}`,
      icon: <TimerIcon className="text-warning-foreground" />,
      title: (
        <span>
          {runningChats > 0
            ? gt`${plural(
                { count: runningChats },
                {
                  one: part`Draining · waiting for ${{ count: runningChats }} chat`,
                  other: part`Draining · waiting for ${{ count: runningChats }} chats`,
                },
              )}`
            : gt`Draining swarm`}
        </span>
      ),
      description: gt`No new chats will spawn`,
      actions: (
        <>
          <InlineButton disabled={pendingAction !== null} onClick={() => void runAction("resume")}>
            {gt`Resume`}
          </InlineButton>
          <span aria-hidden="true">·</span>
          <InlineButton
            tone="muted"
            disabled={pendingAction !== null}
            onClick={() => void runAction("stop")}
          >
            {gt`Stop`}
          </InlineButton>
        </>
      ),
    };
  } else if (swarm.status === "paused_budget") {
    const resetTimesMs = Object.values(swarm.pausedProviders)
      .map((state) => (state.resetsAt ? Date.parse(state.resetsAt) : Number.NaN))
      .filter((ms) => Number.isFinite(ms));
    const earliestResetMs = resetTimesMs.length > 0 ? Math.min(...resetTimesMs) : null;

    item = {
      id: `swarm-now:${swarm.id}`,
      icon: <TimerIcon className="text-warning-foreground" />,
      title:
        earliestResetMs !== null ? (
          <span
            ref={tickTextContent((nowMs) => {
              const remaining = formatSwarmCountdown(earliestResetMs - nowMs);
              return remaining
                ? gt`Paused · quota resets in ${{ time: remaining }}`
                : gt`Paused · quota resetting shortly…`;
            }, true)}
            className="tabular-nums"
          />
        ) : (
          gt`Paused · weekly quota limit reached`
        ),
      description: Object.keys(swarm.pausedProviders).some(
        (providerInstanceId) =>
          swarm.limits.providerQuotas[providerInstanceId]?.autoResumeOnReset === true,
      )
        ? gt`Auto-resume enabled`
        : gt`Manual resume required`,
      actions: (
        <>
          <InlineButton onClick={onOpenSwarmTab}>{gt`Open Swarm`}</InlineButton>
          <span aria-hidden="true">·</span>
          <InlineButton
            tone="muted"
            disabled={pendingAction !== null}
            onClick={() => void runAction("resume")}
          >
            {gt`Resume`}
          </InlineButton>
        </>
      ),
    };
  } else if (swarm.status === "completed" || swarm.status === "stopped") {
    item = {
      id: `swarm-now:${swarm.id}`,
      icon:
        swarm.status === "completed" ? (
          <CheckCircle2Icon className="text-muted-foreground" />
        ) : (
          <CircleStopIcon className="text-muted-foreground" />
        ),
      title: <span>{swarm.status === "completed" ? gt`Swarm completed` : gt`Swarm stopped`}</span>,
      description: gt`Solo mode · heartbeats off`,
      actions: (
        <>
          <InlineButton disabled={pendingAction !== null} onClick={() => void runAction("resume")}>
            {gt`Resume`}
          </InlineButton>
          <span aria-hidden="true">·</span>
          <InlineButton tone="muted" onClick={onOpenSwarmTab}>
            {gt`Open Swarm`}
          </InlineButton>
        </>
      ),
    };
  } else {
    item = {
      id: `swarm-now:${swarm.id}`,
      icon: <CirclePauseIcon />,
      title: <span>{gt`Swarm paused`}</span>,
      description:
        openTasks > 0
          ? gt`${plural(
              { count: openTasks },
              {
                one: part`${{ count: openTasks }} task open`,
                other: part`${{ count: openTasks }} tasks open`,
              },
            )}`
          : gt`Heartbeat paused`,
      actions: (
        <>
          <InlineButton disabled={pendingAction !== null} onClick={() => void runAction("resume")}>
            {gt`Resume`}
          </InlineButton>
          <span aria-hidden="true">·</span>
          <InlineButton tone="muted" onClick={onOpenSwarmTab}>
            {gt`Open Swarm`}
          </InlineButton>
        </>
      ),
    };
  }

  return <ThreadNowLine item={item} />;
}

export const SwarmThreadNowLine = memo(function SwarmThreadNowLine(props: {
  readonly threadRef: ScopedThreadRef;
}) {
  const snapshotResult = useAtomValue(
    swarmEnvironment.byRootThread({
      environmentId: props.threadRef.environmentId,
      input: { rootThreadId: props.threadRef.threadId },
    }),
  );
  const controlSwarm = useAtomCommand(swarmEnvironment.control);
  const snapshot = snapshotResult._tag === "Success" ? snapshotResult.value : null;
  if (!snapshot) return null;

  return (
    <SwarmThreadNowContent
      snapshot={snapshot}
      onControl={async (action) => {
        await controlSwarm({
          environmentId: props.threadRef.environmentId,
          input: { swarmId: snapshot.swarm.id, action },
        });
      }}
      onOpenSwarmTab={() => {
        useRightPanelStore
          .getState()
          .ensureSwarmSurface(props.threadRef, snapshot.swarm.id, snapshot.swarm.rootThreadId, {
            activate: true,
          });
      }}
    />
  );
});
