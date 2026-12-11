import {
  IsoDateTime,
  ProjectId,
  SwarmId,
  type SwarmSnapshot,
  type SwarmStatus,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import { SwarmThreadNowContent } from "./SwarmThreadNowLine";

const BASE_NOW_MS = Date.parse("2026-11-29T20:00:00.000Z");

function makeSnapshot(overrides?: {
  readonly status?: SwarmStatus;
  readonly nextHeartbeatAt?: string | null;
  readonly autoResumeOnReset?: boolean;
  readonly pausedProviders?: SwarmSnapshot["swarm"]["pausedProviders"];
  readonly orchestratorDirectEditCount?: number;
}): SwarmSnapshot {
  const swarmId = SwarmId.make("swarm-now-1");
  const rootThreadId = ThreadId.make("root-now-1");
  const childThreadId = ThreadId.make("child-now-1");
  const t1 = IsoDateTime.make("2026-11-29T19:59:00.000Z");
  const nextHeartbeatAt =
    overrides?.nextHeartbeatAt === undefined
      ? IsoDateTime.make(new Date(BASE_NOW_MS + 120_000).toISOString())
      : overrides.nextHeartbeatAt === null
        ? null
        : IsoDateTime.make(overrides.nextHeartbeatAt);
  return {
    swarm: {
      id: swarmId,
      rootThreadId,
      projectId: ProjectId.make("proj-1"),
      title: "Swarm Timer Test",
      brief: "Verify auth cookies across routes",
      status: overrides?.status ?? "running",
      limits: {
        compute: { maxCpuPercent: 50, maxMemoryPercent: 50 },
        providerQuotas: {
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: overrides?.autoResumeOnReset ?? true,
          },
        },
      },
      heartbeatIntervalSec: 180,
      nextHeartbeatAt,
      pausedProviders: overrides?.pausedProviders ?? {},
      completionSummary: null,
      dashboardHtml: null,
      dashboardUpdatedAt: null,
      dashboardUpdateCount: 0,
      createdAt: t1,
      updatedAt: t1,
    },
    channels: [
      {
        id: "ch-general",
        swarmId,
        name: "general",
        description: "Main swarm coordination channel",
        createdAt: t1,
      },
    ],
    messages: [],
    tasks: [
      {
        id: "task-1",
        swarmId,
        key: "SWM-1",
        title: "Verify auth cookies",
        description: "",
        status: "in_progress",
        priority: "high",
        labels: [],
        assigneeThreadId: childThreadId,
        leaseExpiresAt: nextHeartbeatAt,
        claimEpoch: 1,
        branchName: null,
        worktreePath: null,
        createdAt: t1,
        updatedAt: t1,
      },
    ],
    comments: [],
    chats: [
      {
        threadId: rootThreadId,
        title: "Orchestrator",
        status: "idle",
        modelLabel: "4 Neon",
        providerInstanceId: "antigravity",
        branch: "main",
        worktreePath: null,
        isOrchestrator: true,
        updatedAt: t1,
      },
      {
        threadId: childThreadId,
        title: "Auth verifier",
        status: "running",
        modelLabel: "GPT-5",
        providerInstanceId: "codex",
        branch: "main",
        worktreePath: null,
        isOrchestrator: false,
        updatedAt: t1,
      },
    ],
    quotas: [],
    compute: {
      cpuPercent: 18,
      memoryPercent: 32,
      cpuCount: 8,
      totalMemoryBytes: 16 * 1024 ** 3,
      availableMemoryBytes: 11 * 1024 ** 3,
      maxCpuPercent: 50,
      maxMemoryPercent: 50,
      sliceName: null,
      linuxCgroupActive: false,
    },
    samples: [],
    ...(overrides?.orchestratorDirectEditCount !== undefined
      ? { orchestratorDirectEditCount: overrides.orchestratorDirectEditCount }
      : {}),
  };
}

it("counts down running heartbeat, supports Check now & Pause actions, and transitions past deadline", async () => {
  using _timers = fakeTimers({ now: BASE_NOW_MS });
  const onControl = vi.fn(async () => {});
  const onOpenSwarmTab = vi.fn();

  await using screen = await render(
    <SwarmThreadNowContent
      snapshot={makeSnapshot()}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );

  await expect.element(page.getByText("Waiting · next check in 2m 00s")).toBeVisible();
  await expect.element(page.getByText("1 chat running · 1 task open")).toBeVisible();

  await act(async () => {
    vi.advanceTimersByTime(1_000);
  });
  await expect.element(page.getByText("Waiting · next check in 1m 59s")).toBeVisible();

  await act(async () => {
    vi.advanceTimersByTime(120_000);
  });
  await expect.element(page.getByText("Waiting · checking shortly…")).toBeVisible();

  await page.getByRole("button", { name: "Check now" }).click();
  expect(onControl).toHaveBeenCalledWith("check_now");

  await page.getByRole("button", { name: "Pause" }).click();
  expect(onControl).toHaveBeenCalledWith("pause");
  expect(screen.container.querySelector('[data-thread-now-line="true"]')).not.toBeNull();
});

it("renders paused_budget quota countdown, draining, paused_user, ended solo mode, and direct-edit warning", async () => {
  using _timers = fakeTimers({ now: BASE_NOW_MS });
  const onControl = vi.fn(async () => {});
  const onOpenSwarmTab = vi.fn();

  await using screen = await render(
    <SwarmThreadNowContent
      snapshot={makeSnapshot({
        status: "paused_budget",
        pausedProviders: {
          codex: {
            reason: "hard_limit",
            resetsAt: IsoDateTime.make(new Date(BASE_NOW_MS + 90 * 60_000).toISOString()),
            pausedAt: IsoDateTime.make(new Date(BASE_NOW_MS - 60_000).toISOString()),
          },
        },
      })}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );

  await expect.element(page.getByText("Paused · quota resets in 1h 30m")).toBeVisible();
  await expect.element(page.getByText("Auto-resume enabled")).toBeVisible();
  await page.getByRole("button", { name: "Open Swarm" }).click();
  expect(onOpenSwarmTab).toHaveBeenCalledTimes(1);

  await screen.rerender(
    <SwarmThreadNowContent
      snapshot={makeSnapshot({ status: "draining" })}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );
  await expect.element(page.getByText("Draining · waiting for 1 chat")).toBeVisible();
  await expect.element(page.getByText("No new chats will spawn")).toBeVisible();

  await screen.rerender(
    <SwarmThreadNowContent
      snapshot={makeSnapshot({ status: "paused_user" })}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );
  await expect.element(page.getByText("Swarm paused")).toBeVisible();

  await screen.rerender(
    <SwarmThreadNowContent
      snapshot={makeSnapshot({ status: "completed" })}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );
  expect(screen.container.querySelector('[data-thread-now-line="true"]')).not.toBeNull();
  await expect.element(page.getByText("Swarm completed")).toBeVisible();
  await expect.element(page.getByText("Solo mode · heartbeats off")).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  expect(onControl).toHaveBeenCalledWith("resume");

  await screen.rerender(
    <SwarmThreadNowContent
      snapshot={makeSnapshot({ status: "stopped" })}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );
  expect(screen.container.querySelector('[data-thread-now-line="true"]')).not.toBeNull();
  await expect.element(page.getByText("Swarm stopped")).toBeVisible();

  await screen.rerender(
    <SwarmThreadNowContent
      snapshot={makeSnapshot({ status: "running", orchestratorDirectEditCount: 2 })}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );
  await expect.element(page.getByText(/direct edit/)).not.toBeInTheDocument();

  await screen.rerender(
    <SwarmThreadNowContent
      snapshot={makeSnapshot({ status: "running", orchestratorDirectEditCount: 3 })}
      onControl={onControl}
      onOpenSwarmTab={onOpenSwarmTab}
    />,
  );
  await expect.element(page.getByText("3 direct edits")).toBeVisible();
});
