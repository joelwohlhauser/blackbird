import type { SwarmControlAction, SwarmStatus } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  EllipsisIcon,
  HourglassIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SwarmControls({
  status,
  onControl,
}: {
  readonly status: SwarmStatus;
  readonly onControl: (action: SwarmControlAction) => Promise<void>;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<SwarmControlAction | null>(null);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const running = status === "running";
  const actions = [
    {
      action: "drain",
      available: running,
      icon: HourglassIcon,
      label: gt`Drain`,
      hint: gt`Give workers 5 minutes to finish.`,
      description: gt`Stop launching new workers, give active workers 5 minutes to wrap up before interrupting any still running, and leave the swarm in draining.`,
    },
    {
      action: "reset_session",
      available: running,
      icon: RotateCcwIcon,
      label: gt`Reset context`,
      hint: gt`Restart the Orchestrator with fresh context.`,
      description: gt`Start a fresh orchestrator session while keeping the visible chat transcript, brief, tasks, channels, and workers.`,
    },
    {
      action: "stop",
      available: status !== "completed" && status !== "stopped",
      icon: SquareIcon,
      label: gt`Stop`,
      hint: gt`Interrupt all runs immediately.`,
      description: gt`Stop the swarm, cancel heartbeats, and immediately interrupt all active runs.`,
    },
  ] as const;
  const available = actions.filter((item) => item.available);
  const confirmation = available.find((item) => item.action === pending);
  const run = async (action: SwarmControlAction) => {
    setPending(null);
    setBusy(true);
    await onControl(action).finally(() => setBusy(false));
  };

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="xs"
              variant="outline"
              className="flex-1"
              disabled={busy}
              onClick={() => void run(running ? "pause" : "resume")}
            />
          }
        >
          {running ? <PauseIcon /> : <PlayIcon />}
          {running ? gt`Pause` : gt`Resume`}
        </TooltipTrigger>
        <TooltipPopup>
          {running
            ? gt`Immediately interrupt active orchestrator and worker runs, cancel queued runs, and pause the swarm until you resume.`
            : gt`Resume the swarm, re-enable heartbeats, and wake the orchestrator to continue scheduling workers.`}
        </TooltipPopup>
      </Tooltip>
      {available.length > 0 && (
        <Menu>
          <MenuTrigger
            render={
              <Button
                ref={trigger}
                variant="ghost"
                size="icon-xs"
                disabled={busy}
                aria-label={gt`Swarm actions`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup side="top" align="end" className="w-72">
            {available.map(({ action, icon: Icon, label, hint }) => (
              <MenuItem
                key={action}
                aria-label={label}
                variant={action === "stop" ? "destructive" : "default"}
                onClick={() => setPending(action)}
              >
                <Icon />
                <span className="min-w-0 py-0.5 text-xs">
                  <span className="font-medium">{label}</span>
                  <span className="block whitespace-normal text-2xs text-muted-foreground">
                    {hint}
                  </span>
                </span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
      <AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <AlertDialogPopup initialFocus={cancel} finalFocus={trigger}>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.label}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="bare">
            <Button
              ref={cancel}
              variant="outline"
              onClick={() => setPending(null)}
            >{gt`Cancel`}</Button>
            <Button
              variant={pending === "stop" ? "destructive" : "default"}
              onClick={() => confirmation && void run(confirmation.action)}
            >
              {confirmation?.label}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
