import type { ScheduledTask } from "@t3tools/contracts";

/** Enabled scheduled tasks whose most recent run failed; paused tasks stay quiet. */
export function countFailedScheduledTasks(
  tasks: ReadonlyArray<Pick<ScheduledTask, "enabled" | "lastRunStatus">>,
): number {
  let count = 0;
  for (const task of tasks) {
    if (task.enabled && task.lastRunStatus === "failed") count += 1;
  }
  return count;
}
