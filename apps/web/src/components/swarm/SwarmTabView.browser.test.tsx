import {
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  SwarmId,
  type SwarmSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SwarmTabViewContent } from "./SwarmTabView";

function makeFixtureSnapshot(): SwarmSnapshot {
  const swarmId = SwarmId.make("swarm-test-1");
  const rootThreadId = ThreadId.make("root-thread-1");
  const childThreadId = ThreadId.make("child-thread-1");
  const t1 = IsoDateTime.make("2026-11-29T18:00:00.000Z");
  const t2 = IsoDateTime.make("2026-11-29T18:05:00.000Z");
  return {
    swarm: {
      id: swarmId,
      rootThreadId,
      projectId: ProjectId.make("proj-1"),
      title: "Fix Test Suite Swarm",
      brief: "Ship release telemetry & fix flaky tests.",
      status: "running",
      limits: {
        compute: { maxCpuPercent: 50, maxMemoryPercent: 60 },
        providerQuotas: {
          codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 75 },
          claude: { enabled: false, softLimitPercent: 65, hardLimitPercent: 70 },
        },
        autoResumeOnReset: true,
      },
      heartbeatIntervalSec: 180,
      nextHeartbeatAt: t2,
      pausedProviders: {},
      completionSummary: null,
      createdAt: t1,
      updatedAt: t2,
    },
    channels: [
      {
        id: "ch-general",
        swarmId,
        name: "general",
        description: "Primary swarm coordination channel",
        createdAt: t1,
      },
    ],
    messages: [
      {
        id: "msg-sys-1",
        swarmId,
        channelId: "ch-general",
        parentMessageId: null,
        authorThreadId: null,
        authorLabel: "System",
        body: "Channel #backend was created: API routes & tests",
        notify: false,
        createdAt: t1,
      },
    ],
    tasks: [
      {
        id: "task-1",
        swarmId,
        key: "SWM-1",
        title: "Write regression coverage",
        description: "Add browser coverage for swarm views",
        status: "in_progress",
        priority: "high",
        labels: ["tests"],
        assigneeThreadId: childThreadId,
        leaseExpiresAt: t2,
        claimEpoch: 1,
        branchName: "swarm/swm-1",
        worktreePath: "/tmp/worktrees/swm-1",
        createdAt: t1,
        updatedAt: t2,
      },
    ],
    comments: [],
    chats: [
      {
        threadId: rootThreadId,
        title: "Orchestrator Chat",
        status: "running",
        modelLabel: "4 Neon",
        providerInstanceId: "antigravity",
        branch: "main",
        worktreePath: null,
        isOrchestrator: true,
        updatedAt: t2,
      },
      {
        threadId: childThreadId,
        title: "Implement tests",
        status: "running",
        modelLabel: "GPT-5",
        providerInstanceId: "codex",
        branch: "swarm/swm-1",
        worktreePath: "/tmp/worktrees/swm-1",
        isOrchestrator: false,
        updatedAt: t2,
      },
    ],
    quotas: [
      {
        providerInstanceId: "codex",
        driver: ProviderDriverKind.make("codex"),
        label: "Codex",
        enabled: true,
        softLimitPercent: 65,
        hardLimitPercent: 75,
        weeklyUsedPercent: 31.4,
        weeklyResetsAt: IsoDateTime.make("2026-12-06T00:00:00.000Z"),
        weeklyBurnRatePerHour: 2.1,
        sessionUsedPercent: 42,
        sessionResetsAt: IsoDateTime.make("2026-11-29T23:00:00.000Z"),
        state: "ok",
      },
      {
        providerInstanceId: "claude",
        driver: ProviderDriverKind.make("claudeAgent"),
        label: "Claude",
        enabled: false,
        softLimitPercent: 65,
        hardLimitPercent: 70,
        weeklyUsedPercent: 18,
        weeklyResetsAt: null,
        weeklyBurnRatePerHour: null,
        sessionUsedPercent: null,
        sessionResetsAt: null,
        state: "blocked",
      },
    ],
    compute: {
      cpuPercent: 24.5,
      memoryPercent: 41.2,
      cpuCount: 8,
      totalMemoryBytes: 16 * 1024 ** 3,
      availableMemoryBytes: 9 * 1024 ** 3,
      maxCpuPercent: 50,
      maxMemoryPercent: 60,
      sliceName: null,
      linuxCgroupActive: false,
    },
    samples: [
      {
        sampledAt: t1,
        cpuPercent: 20,
        memoryPercent: 39,
        providerWeeklyPercent: { codex: 30, claude: 18 },
      },
      {
        sampledAt: t2,
        cpuPercent: 24.5,
        memoryPercent: 41.2,
        providerWeeklyPercent: { codex: 31.4, claude: 18 },
      },
    ],
  };
}

it("renders rail sections in strict order, charts Quota & Compute, and wires board/channel/chat actions", async () => {
  const snapshot = makeFixtureSnapshot();
  const onControl = vi.fn(async () => {});
  const onUpdateLimits = vi.fn();
  const onUpdateBrief = vi.fn(async () => {});
  const onCreateChannel = vi.fn(async () => {});
  const onPostMessage = vi.fn(async () => {});
  const onCreateTask = vi.fn(async () => {});
  const onUpdateTask = vi.fn(async () => {});
  const onAddComment = vi.fn(async () => {});
  const onOpenChat = vi.fn();

  await using screen = await render(
    <SwarmTabViewContent
      snapshot={snapshot}
      onControl={onControl}
      onUpdateLimits={onUpdateLimits}
      onUpdateBrief={onUpdateBrief}
      onCreateChannel={onCreateChannel}
      onPostMessage={onPostMessage}
      onCreateTask={onCreateTask}
      onUpdateTask={onUpdateTask}
      onAddComment={onAddComment}
      onOpenChat={onOpenChat}
    />,
  );

  // Redundant top title heading was removed; footer shows status + controls in the rail.
  await expect
    .element(page.getByRole("heading", { name: "Fix Test Suite Swarm" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Running")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Drain" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Stop" })).toBeVisible();

  // Strict rail section order: RESOURCES -> BOARD -> CHANNELS -> CHATS, with Brief above Tasks
  const railSections = Array.from(
    screen.container.querySelectorAll("[data-swarm-rail-section]"),
    (el) => el.getAttribute("data-swarm-rail-section"),
  );
  expect(railSections).toEqual(["RESOURCES", "BOARD", "CHANNELS", "CHATS"]);
  const boardButtons = Array.from(
    screen.container.querySelectorAll('[data-swarm-rail-section="BOARD"] button'),
    (el) => el.textContent?.trim(),
  );
  expect(boardButtons[0]).toBe("Brief");
  expect(boardButtons[1]?.startsWith("Tasks")).toBe(true);

  // Brief tab: view seeded brief, edit, and save
  await page.getByRole("button", { name: "Brief" }).click();
  await expect.element(page.getByText("Ship release telemetry & fix flaky tests.")).toBeVisible();
  await page.getByRole("button", { name: "Edit" }).click();
  const briefTextarea = page.getByPlaceholder(
    "Describe the high-level goal and key direction for this swarm…",
  );
  await briefTextarea.fill("Ship release telemetry and stabilize CI.");
  await page.getByRole("button", { name: "Save" }).click();
  expect(onUpdateBrief).toHaveBeenCalledWith("Ship release telemetry and stabilize CI.");

  // Orchestrator chat is excluded from CHATS rail and SwarmChatsPanel.
  const chatsSection = screen.container.querySelector('[data-swarm-rail-section="CHATS"]');
  expect(chatsSection?.textContent).not.toContain("Orchestrator Chat");
  expect(chatsSection?.textContent).toContain("Implement tests");

  // Quota tab: SVG chart, read-only 5h pacing badge, and live limit update callback
  await page.getByRole("button", { name: "Quota" }).click();
  await expect.element(page.getByRole("img", { name: "Weekly Quota History" })).toBeVisible();
  await expect.element(page.getByText("5h session: 42% (pacing only)")).toBeVisible();
  await expect
    .element(page.getByText("Blocked: orchestrator cannot spawn chats on this provider."))
    .toBeVisible();
  const softCapInput = page.getByLabelText("Soft cap (%)").first();
  await softCapInput.click();
  await softCapInput.fill("55");
  await userEvent.keyboard("{Enter}");
  expect(onUpdateLimits).toHaveBeenCalledWith(
    expect.objectContaining({
      providerQuotas: expect.objectContaining({
        codex: expect.objectContaining({ enabled: true, softLimitPercent: 55 }),
      }),
    }),
  );

  // Compute tab: SVG chart and live gauges
  await page.getByRole("button", { name: "Compute" }).click();
  await expect
    .element(page.getByRole("img", { name: "Compute Utilization History" }))
    .toBeVisible();
  await expect.element(page.getByText(/24\.5% \/ 50%/)).toBeVisible();

  // Tasks: create a board task
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await page.getByRole("button", { name: "New task" }).click();
  await page.getByPlaceholder("Task title").fill("Audit IPC auth");
  await page.getByRole("button", { name: "Create task" }).click();
  expect(onCreateTask).toHaveBeenCalledWith({
    title: "Audit IPC auth",
    description: "",
    priority: "medium",
  });

  // Channels: add channel with short description and post into #general
  await page.getByRole("button", { name: "Add channel" }).click();
  await page.getByPlaceholder("channel-name").fill("backend");
  await page.getByPlaceholder("Short description (optional)").fill("API routes & tests");
  await page.getByRole("button", { name: "Create" }).click();
  expect(onCreateChannel).toHaveBeenCalledWith({
    name: "backend",
    description: "API routes & tests",
  });

  await page.getByRole("button", { name: /^general/ }).click();
  await expect
    .element(page.getByText("Channel #backend was created: API routes & tests"))
    .toBeVisible();
  await page
    .getByPlaceholder("Message #general (wakes Orchestrator)…")
    .fill("Focus on flaky tests.");
  await page.getByRole("button", { name: "Send" }).click();
  expect(onPostMessage).toHaveBeenCalledWith({
    channelId: "ch-general",
    body: "Focus on flaky tests.",
  });

  // Chats panel + rail both exclude orchestrator and open spawned chat directly
  await page.getByRole("button", { name: /^CHATS/ }).click();
  await expect.element(page.getByText("Orchestrator Chat")).not.toBeInTheDocument();
  await page
    .getByRole("button", { name: /^Implement tests/ })
    .first()
    .click();
  expect(onOpenChat).toHaveBeenCalledWith(ThreadId.make("child-thread-1"));
});
