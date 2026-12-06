import "~/index.css";
import {
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  SwarmId,
  type SwarmSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers, render } from "../../../test/render";
import { SwarmTabViewContent } from "./SwarmTabView";

const TEST_NOW = new Date("2026-11-29T18:05:00.000Z");

function makeFixtureSnapshot(): SwarmSnapshot {
  const swarmId = SwarmId.make("swarm-test-1");
  const rootThreadId = ThreadId.make("root-thread-1");
  const childThreadId = ThreadId.make("child-thread-1");
  const t1 = IsoDateTime.make("2026-11-29T18:00:00.000Z");
  const t2 = IsoDateTime.make("2026-11-29T18:05:00.000Z");
  const resetFuture = IsoDateTime.make("2026-12-01T23:30:00.000Z");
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
      dashboardHtml: null,
      dashboardUpdatedAt: null,
      dashboardUpdateCount: 0,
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
        workerKey: "W-1",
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
        weeklyResetsAt: resetFuture,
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
  using _timers = fakeTimers();
  vi.setSystemTime(TEST_NOW);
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
  const onRefreshDashboard = vi.fn(async () => {});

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
      onRefreshDashboard={onRefreshDashboard}
      modelBuckets={[
        {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          tier: "primary",
          note: "Fast loop",
        },
      ]}
      modelPolicyNote="Prefer Primary models for workers."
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

  // Strict rail section order: RESOURCES -> BOARD -> CHANNELS (no CHATS section),
  // with Dashboard, Brief, Tasks, and Agents (showing total spawned agents count).
  const railSections = Array.from(
    screen.container.querySelectorAll("[data-swarm-rail-section]"),
    (el) => el.getAttribute("data-swarm-rail-section"),
  );
  expect(railSections).toEqual(["RESOURCES", "BOARD", "CHANNELS"]);
  const boardButtons = Array.from(
    screen.container.querySelectorAll('[data-swarm-rail-section="BOARD"] button'),
    (el) => el.textContent?.trim(),
  );
  expect(boardButtons[0]).toBe("Dashboard");
  expect(boardButtons[1]).toBe("Brief");
  expect(boardButtons[2]?.startsWith("Tasks")).toBe(true);
  expect(boardButtons[3]).toBe("Agents1");

  // Channel descriptions are hidden in the left sidebar rail.
  const channelsSection = screen.container.querySelector('[data-swarm-rail-section="CHANNELS"]');
  expect(channelsSection?.textContent).not.toContain("Primary swarm coordination channel");

  // Tasks default to "In progress", put "All" on the far right, show counts on every tab,
  // hide details until a task is clicked, and omit the agent name from task list rows.
  const taskTabButtons = Array.from(
    screen.container.querySelectorAll("[data-swarm-task-tabs] button"),
    (el) => el.textContent?.trim(),
  );
  expect(taskTabButtons).toEqual([
    "Backlog0",
    "Open0",
    "In progress1",
    "Blocked0",
    "Done0",
    "Cancelled0",
    "All1",
  ]);
  expect(screen.container.querySelector("[data-swarm-task-details]")).toBeNull();
  expect(screen.container.querySelector("main")?.textContent?.includes("Implement tests")).toBe(
    false,
  );

  // Clicking a task reveals the right details panel with the assignee button; closing hides it again.
  await page.getByRole("button", { name: /Write regression coverage/ }).click();
  expect(screen.container.querySelector("[data-swarm-task-details]")).not.toBeNull();
  await expect.element(page.getByRole("button", { name: "Implement tests" })).toBeVisible();
  await page.getByRole("button", { name: "Close task details" }).click();
  expect(screen.container.querySelector("[data-swarm-task-details]")).toBeNull();

  // Dashboard empty state + Generate action
  await page.getByRole("button", { name: "Dashboard" }).click();
  await expect.element(page.getByText("No dashboard generated yet.")).toBeVisible();
  await page.getByRole("button", { name: "Generate dashboard" }).click();
  expect(onRefreshDashboard).toHaveBeenCalledTimes(1);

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

  // Quota tab: SVG chart, relative reset countdown, read-only 5h pacing badge, model bucket hints/note, and live limit update callback
  await page.getByRole("button", { name: "Quota" }).click();
  await expect.element(page.getByRole("img", { name: "Weekly Quota History" })).toBeVisible();
  await expect.element(page.getByText("Resets in 2d 5h")).toBeVisible();
  await expect.element(page.getByText("5h session: 42% (pacing only)")).toBeVisible();
  await expect.element(page.getByText("Primary: gpt-5.4-mini")).toBeVisible();
  await expect.element(page.getByText(/Prefer Primary models for workers\./)).toBeVisible();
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
  await expect.element(page.getByText("Primary swarm coordination channel")).toBeVisible();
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

  // Agents page excludes orchestrator, shows W-1 badge, and opens spawned chat directly
  await page.getByRole("button", { name: /^Agents/ }).click();
  await expect.element(page.getByRole("heading", { name: "Agents" })).toBeVisible();
  await expect.element(page.getByText("Orchestrator Chat")).not.toBeInTheDocument();
  await expect.element(page.getByText("W-1").first()).toBeVisible();
  await page
    .getByRole("button", { name: /Implement tests/ })
    .first()
    .click();
  expect(onOpenChat).toHaveBeenCalledWith(ThreadId.make("child-thread-1"));
});

it("wraps long unbroken text without horizontal overflow across swarm tab panels", async () => {
  const base = makeFixtureSnapshot();
  const titleToken = `LongTaskTitle_${"a".repeat(90)}`;
  const descriptionToken = `https://example.invalid/api/auth/google?mode=connect&connect_token=${"tok".repeat(24)}&code_challenge=${"chal".repeat(22)}&desktop_state=${"state".repeat(20)}`;
  const branchToken = `swarm/very-long-unbroken-branch-name-${"x".repeat(70)}`;
  const assigneeTitle = `LongUnbrokenWorkerThreadTitle_${"w".repeat(80)}`;
  const commentToken = `CommentPayload_${"c".repeat(120)}_https://example.invalid/callback?code=${"z".repeat(60)}`;
  const briefToken = `BriefUrl_${"b".repeat(40)}_https://example.invalid/spec?artifact=${"spec".repeat(30)}`;
  const sysToken = `SystemNotice_${"s".repeat(120)}`;
  const msgToken = `ChannelMessage_${"m".repeat(120)}_https://example.invalid/route/${"seg".repeat(25)}`;

  const existingTask = base.tasks[0]!;
  const existingChildChat = base.chats[1]!;
  const snapshot: SwarmSnapshot = {
    ...base,
    swarm: {
      ...base.swarm,
      brief: `Align all services around ${briefToken}`,
    },
    tasks: [
      {
        ...existingTask,
        title: titleToken,
        description: `Endpoint: ${descriptionToken}\nRepeated long description lines to verify vertical containment inside the detail card.`,
        branchName: branchToken,
      },
    ],
    comments: [
      {
        id: "comment-long-1",
        swarmId: base.swarm.id,
        taskId: existingTask.id,
        authorThreadId: existingChildChat.threadId,
        authorLabel: `Author_${"u".repeat(50)}`,
        body: `Verified failure against ${commentToken}`,
        createdAt: base.swarm.updatedAt,
      },
    ],
    messages: [
      {
        ...base.messages[0]!,
        body: sysToken,
      },
      {
        id: "msg-user-long-1",
        swarmId: base.swarm.id,
        channelId: "ch-general",
        parentMessageId: null,
        authorThreadId: null,
        authorLabel: `Coordinator_${"k".repeat(40)}`,
        body: msgToken,
        notify: false,
        createdAt: base.swarm.updatedAt,
      },
    ],
    chats: [
      base.chats[0]!,
      {
        ...existingChildChat,
        title: assigneeTitle,
        branch: branchToken,
      },
    ],
  };

  await using screen = await render(
    <div style={{ width: 760, height: 520 }}>
      <SwarmTabViewContent
        snapshot={snapshot}
        onControl={async () => {}}
        onUpdateLimits={() => {}}
        onUpdateBrief={async () => {}}
        onCreateChannel={async () => {}}
        onPostMessage={async () => {}}
        onCreateTask={async () => {}}
        onUpdateTask={async () => {}}
        onAddComment={async () => {}}
        onOpenChat={() => {}}
      />
    </div>,
  );

  const main = screen.container.querySelector("main");
  if (!main) throw new Error("Expected SwarmTabView <main> container");

  // 1. Tasks panel (select task to inspect list, detail description, assignee button, comment)
  await page.getByRole("button", { name: new RegExp(titleToken.slice(0, 24)) }).click();
  await expect.element(page.getByText(/connect_token=toktok/)).toBeVisible();
  const descriptionEl = page.getByText(/connect_token=toktok/).element() as HTMLElement;
  const commentEl = page.getByText(/CommentPayload_/).element() as HTMLElement;
  const detailCard = descriptionEl.closest("div.rounded-lg") as HTMLElement | null;
  const detailScrollBody = descriptionEl.closest("div.overflow-y-auto") as HTMLElement | null;
  const assigneeButton = detailScrollBody?.querySelector("button") as HTMLElement | null;
  if (!detailCard || !detailScrollBody || !assigneeButton) {
    throw new Error("Expected task detail card elements");
  }
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  expect(detailCard.scrollWidth).toBeLessThanOrEqual(detailCard.clientWidth);
  expect(detailScrollBody.scrollWidth).toBeLessThanOrEqual(detailScrollBody.clientWidth);
  expect(descriptionEl.getBoundingClientRect().right).toBeLessThanOrEqual(
    detailCard.getBoundingClientRect().right + 1,
  );
  expect(commentEl.getBoundingClientRect().right).toBeLessThanOrEqual(
    detailCard.getBoundingClientRect().right + 1,
  );
  expect(assigneeButton.getBoundingClientRect().right).toBeLessThanOrEqual(
    detailCard.getBoundingClientRect().right + 1,
  );

  // 2. Brief panel
  await page.getByRole("button", { name: "Brief" }).click();
  await expect.element(page.getByText(/BriefUrl_/)).toBeVisible();
  const briefEl = page.getByText(/BriefUrl_/).element() as HTMLElement;
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  expect(briefEl.scrollWidth).toBeLessThanOrEqual(briefEl.clientWidth);
  expect(briefEl.getBoundingClientRect().right).toBeLessThanOrEqual(
    main.getBoundingClientRect().right + 1,
  );

  // 3. #general channel panel (system message + normal message)
  await page.getByRole("button", { name: /^general/ }).click();
  await expect.element(page.getByText(sysToken)).toBeVisible();
  await expect.element(page.getByText(msgToken)).toBeVisible();
  const sysEl = page.getByText(sysToken).element() as HTMLElement;
  const msgEl = page.getByText(msgToken).element() as HTMLElement;
  const msgCard = msgEl.closest("div.rounded-lg") as HTMLElement | null;
  if (!msgCard) throw new Error("Expected channel message card");
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  expect(msgCard.scrollWidth).toBeLessThanOrEqual(msgCard.clientWidth);
  expect(sysEl.getBoundingClientRect().right).toBeLessThanOrEqual(
    main.getBoundingClientRect().right + 1,
  );
  expect(msgEl.getBoundingClientRect().right).toBeLessThanOrEqual(
    main.getBoundingClientRect().right + 1,
  );

  // 4. Agents panel
  await page.getByRole("button", { name: /^Agents/ }).click();
  await expect.element(page.getByRole("heading", { name: "Agents" })).toBeVisible();
  const chatButton = Array.from(main.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes(assigneeTitle),
  ) as HTMLElement | undefined;
  if (!chatButton) throw new Error("Expected chat button");
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  expect(chatButton.getBoundingClientRect().right).toBeLessThanOrEqual(
    main.getBoundingClientRect().right + 1,
  );
});

it("renders Reset context control, active resource locks bar, and blockedBy dependency badges", async () => {
  const base = makeFixtureSnapshot();
  const t1 = base.tasks[0]!;
  const snapshot: SwarmSnapshot = {
    ...base,
    tasks: [
      { ...t1, status: "done" },
      {
        id: "task-2",
        swarmId: base.swarm.id,
        key: "SWM-2",
        title: "Verify downstream integration",
        description: "Runs after SWM-1 and SWM-3",
        status: "open",
        priority: "high",
        labels: [],
        blockedBy: ["SWM-1", "SWM-3"],
        assigneeThreadId: null,
        leaseExpiresAt: null,
        claimEpoch: 0,
        branchName: null,
        worktreePath: null,
        createdAt: base.swarm.createdAt,
        updatedAt: base.swarm.updatedAt,
      },
    ],
    locks: [
      {
        swarmId: base.swarm.id,
        resource: "docker-db",
        holderThreadId: base.chats[1]!.threadId,
        holderLabel: "Implement tests",
        reason: "Migration run",
        leaseExpiresAt: base.swarm.updatedAt,
        waiters: [
          {
            threadId: base.chats[0]!.threadId,
            label: "API worker",
            reason: "",
            queuedAt: base.swarm.createdAt,
          },
        ],
        acquiredAt: base.swarm.createdAt,
        updatedAt: base.swarm.updatedAt,
      },
    ],
  };
  const onControl = vi.fn(async () => {});

  await using screen = await render(
    <SwarmTabViewContent
      snapshot={snapshot}
      onControl={onControl}
      onUpdateLimits={() => {}}
      onUpdateBrief={async () => {}}
      onCreateChannel={async () => {}}
      onPostMessage={async () => {}}
      onCreateTask={async () => {}}
      onUpdateTask={async () => {}}
      onAddComment={async () => {}}
      onOpenChat={() => {}}
    />,
  );

  await expect.element(page.getByText("docker-db")).toBeVisible();
  await expect.element(page.getByText("+1 waiting")).toBeVisible();
  await page.getByRole("button", { name: /^Open/ }).click();
  await expect.element(page.getByText("after SWM-1").first()).toBeVisible();
  await expect.element(page.getByText("after SWM-3").first()).toBeVisible();

  await page.getByRole("button", { name: "Reset context" }).click();
  expect(onControl).toHaveBeenCalledWith("reset_session");

  const main = screen.container.querySelector("main");
  if (!main) throw new Error("Expected SwarmTabView <main> container");
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
});

it("renders sandboxed dashboard iframe with CSP meta without allow-same-origin", async () => {
  const base = makeFixtureSnapshot();
  const snapshot: SwarmSnapshot = {
    ...base,
    swarm: {
      ...base.swarm,
      dashboardHtml: "<!doctype html><html><head></head><body><h1>Swarm Metrics</h1></body></html>",
      dashboardUpdatedAt: base.swarm.updatedAt,
      dashboardUpdateCount: 2,
    },
    dashboardUpdating: false,
  };
  const onRefreshDashboard = vi.fn(async () => {});

  await using screen = await render(
    <SwarmTabViewContent
      snapshot={snapshot}
      onControl={async () => {}}
      onUpdateLimits={() => {}}
      onUpdateBrief={async () => {}}
      onCreateChannel={async () => {}}
      onPostMessage={async () => {}}
      onCreateTask={async () => {}}
      onUpdateTask={async () => {}}
      onAddComment={async () => {}}
      onOpenChat={() => {}}
      onRefreshDashboard={onRefreshDashboard}
    />,
  );

  await page.getByRole("button", { name: "Dashboard" }).click();
  await expect.element(page.getByText(/^Updated /)).toBeVisible();
  const iframe = screen.container.querySelector(
    'iframe[title="Swarm dashboard"]',
  ) as HTMLIFrameElement | null;
  expect(iframe).not.toBeNull();
  expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
  expect(iframe?.getAttribute("sandbox")).not.toContain("allow-same-origin");
  expect(iframe?.getAttribute("srcdoc")).toContain("Content-Security-Policy");
  expect(iframe?.getAttribute("srcdoc")).toContain("<h1>Swarm Metrics</h1>");

  await page.getByRole("button", { name: "Refresh" }).click();
  expect(onRefreshDashboard).toHaveBeenCalledTimes(1);
});

it("sorts Agents newest-first, renders restrained markdown, and opens channels scrolled to bottom", async () => {
  const base = makeFixtureSnapshot();
  const olderCreatedAt = IsoDateTime.make("2026-11-29T18:00:00.000Z");
  const newerCreatedAt = IsoDateTime.make("2026-11-29T18:10:00.000Z");
  const manyMessages = Array.from({ length: 24 }, (_, idx) => ({
    id: `msg-${idx}`,
    swarmId: base.swarm.id,
    channelId: "ch-general",
    parentMessageId: null,
    authorThreadId: base.chats[1]!.threadId,
    authorLabel: "Worker 1",
    body:
      idx === 23
        ? "# Final Heading\n\nLatest **markdown** result with `inline_code`."
        : `Earlier update line ${idx + 1} with enough content to create vertical scroll.`,
    notify: false,
    createdAt: IsoDateTime.make(new Date(Date.parse(olderCreatedAt) + idx * 1000).toISOString()),
  }));

  const snapshot: SwarmSnapshot = {
    ...base,
    swarm: {
      ...base.swarm,
      brief: "# Goal\n\nShip **markdown** brief cleanly.",
    },
    messages: manyMessages,
    tasks: [
      {
        ...base.tasks[0]!,
        description: "# Task Heading\n\nUse `SwarmMarkdown` with **bold** emphasis.",
      },
    ],
    comments: [
      {
        id: "comment-md-1",
        swarmId: base.swarm.id,
        taskId: base.tasks[0]!.id,
        authorThreadId: base.chats[1]!.threadId,
        authorLabel: "Worker 1",
        body: "Verified **fix** in `SwarmTasksPanel.tsx`.",
        createdAt: newerCreatedAt,
      },
    ],
    chats: [
      base.chats[0]!,
      {
        ...base.chats[1]!,
        workerKey: "W-1",
        title: "Older Agent",
        createdAt: olderCreatedAt,
        updatedAt: newerCreatedAt,
      },
      {
        threadId: ThreadId.make("child-thread-2"),
        workerKey: "W-2",
        title: "Newest Agent",
        status: "running",
        modelLabel: "4 Neon",
        providerInstanceId: "antigravity",
        branch: null,
        worktreePath: null,
        isOrchestrator: false,
        createdAt: newerCreatedAt,
        updatedAt: olderCreatedAt,
      },
    ],
  };

  await using screen = await render(
    <div style={{ width: 920, height: 420 }}>
      <SwarmTabViewContent
        snapshot={snapshot}
        onControl={async () => {}}
        onUpdateLimits={() => {}}
        onUpdateBrief={async () => {}}
        onCreateChannel={async () => {}}
        onPostMessage={async () => {}}
        onCreateTask={async () => {}}
        onUpdateTask={async () => {}}
        onAddComment={async () => {}}
        onOpenChat={() => {}}
      />
    </div>,
  );

  // Agents page orders newest agent first (by createdAt, then workerKey).
  await page.getByRole("button", { name: /^Agents/ }).click();
  const agentTitles = Array.from(
    screen.container.querySelectorAll("main button"),
    (el) => el.textContent ?? "",
  );
  expect(agentTitles[0]).toContain("Newest Agent");
  expect(agentTitles[1]).toContain("Older Agent");

  // Task description & comment render markdown with shifted heading levels (aria-level=4) and restrained size.
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await page.getByRole("button", { name: /Write regression coverage/ }).click();
  const taskDetails = screen.container.querySelector("[data-swarm-task-details]") as HTMLElement;
  const taskHeading = taskDetails.querySelector('h1[aria-level="4"]') as HTMLElement | null;
  expect(taskHeading?.textContent).toBe("Task Heading");
  expect(Number.parseFloat(getComputedStyle(taskHeading!).fontSize)).toBeLessThanOrEqual(13.5);
  expect(taskDetails.querySelector("strong")?.textContent).toBe("bold");
  expect(taskDetails.textContent).toContain("SwarmTasksPanel.tsx");

  // Brief renders markdown cleanly.
  await page.getByRole("button", { name: "Brief" }).click();
  const briefMain = screen.container.querySelector("main") as HTMLElement;
  expect(briefMain.querySelector('h1[aria-level="4"]')?.textContent).toBe("Goal");
  expect(briefMain.querySelector("strong")?.textContent).toBe("markdown");

  // Channel opens scrolled to the bottom and renders markdown messages.
  await page.getByRole("button", { name: /^general/ }).click();
  const scrollBox = screen.container.querySelector(
    "[data-swarm-channel-messages]",
  ) as HTMLElement | null;
  expect(scrollBox).not.toBeNull();
  expect(scrollBox!.scrollHeight).toBeGreaterThan(scrollBox!.clientHeight);
  expect(
    Math.abs(scrollBox!.scrollHeight - scrollBox!.clientHeight - scrollBox!.scrollTop),
  ).toBeLessThanOrEqual(4);
  expect(scrollBox!.querySelector('h1[aria-level="4"]')?.textContent).toBe("Final Heading");
  expect(scrollBox!.querySelector("strong")?.textContent).toBe("markdown");
});

it("shows Shared swarm CPU % alongside Host CPU % with effective cap when a Linux cgroup slice is active", async () => {
  const base = makeFixtureSnapshot();
  const snapshot: SwarmSnapshot = {
    ...base,
    swarm: {
      ...base.swarm,
      limits: {
        ...base.swarm.limits,
        compute: { maxCpuPercent: 80, maxMemoryPercent: 80 },
      },
    },
    compute: {
      ...base.compute,
      cpuPercent: 92.4,
      swarmCpuPercent: 49.8,
      cpuCount: 12,
      maxCpuPercent: 80,
      effectiveMaxCpuPercent: 50,
      maxMemoryPercent: 80,
      sliceName: "app-t3code-swarm-test.slice",
      linuxCgroupActive: true,
    },
    samples: base.samples.map((sample, idx) => ({
      ...sample,
      cpuPercent: idx === 0 ? 88.5 : 92.4,
      swarmCpuPercent: idx === 0 ? 49.4 : 49.8,
    })),
  };

  await using screen = await render(
    <div style={{ width: 960, height: 640 }}>
      <SwarmTabViewContent
        snapshot={snapshot}
        onControl={async () => {}}
        onUpdateLimits={() => {}}
        onUpdateBrief={async () => {}}
        onCreateChannel={async () => {}}
        onPostMessage={async () => {}}
        onCreateTask={async () => {}}
        onUpdateTask={async () => {}}
        onAddComment={async () => {}}
        onOpenChat={() => {}}
      />
    </div>,
  );

  await page.getByRole("button", { name: "Compute" }).click();
  await expect.element(page.getByText("Swarm 49.8% / 50% · Host 92.4% (12 cores)")).toBeVisible();
  await expect.element(page.getByText("Max swarm CPU (%)")).toBeVisible();
  await expect.element(page.getByText("Shared swarm CPU %")).toBeVisible();
  await expect.element(page.getByText("Host CPU %")).toBeVisible();
  await expect.element(page.getByText("Host Memory %")).toBeVisible();
  await expect.element(page.getByText("Swarm CPU cap 50%")).toBeVisible();

  // When swarmCpuPercent is not yet sampled on Linux, keep the cap next to Swarm n/a.
  await screen.rerender(
    <div style={{ width: 960, height: 640 }}>
      <SwarmTabViewContent
        snapshot={{
          ...snapshot,
          compute: { ...snapshot.compute, swarmCpuPercent: null },
        }}
        onControl={async () => {}}
        onUpdateLimits={() => {}}
        onUpdateBrief={async () => {}}
        onCreateChannel={async () => {}}
        onPostMessage={async () => {}}
        onCreateTask={async () => {}}
        onUpdateTask={async () => {}}
        onAddComment={async () => {}}
        onOpenChat={() => {}}
      />
    </div>,
  );
  await expect.element(page.getByText("Swarm n/a / 50% · Host 92.4% (12 cores)")).toBeVisible();
});
