import { expect, it } from "vite-plus/test";

import { countFailedScheduledTasks } from "./scheduledTaskFailures.ts";

it("counts only enabled tasks whose last run failed", () => {
  expect(
    countFailedScheduledTasks([
      { enabled: true, lastRunStatus: "failed" },
      { enabled: false, lastRunStatus: "failed" },
      { enabled: true, lastRunStatus: "succeeded" },
      { enabled: true, lastRunStatus: "running" },
      { enabled: true, lastRunStatus: "never" },
      { enabled: true, lastRunStatus: "failed" },
    ]),
  ).toBe(2);
});

it("returns zero for an empty list or when all failed tasks are paused", () => {
  expect(countFailedScheduledTasks([])).toBe(0);
  expect(countFailedScheduledTasks([{ enabled: false, lastRunStatus: "failed" }])).toBe(0);
});
