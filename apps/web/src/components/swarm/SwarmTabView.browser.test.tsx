import "~/index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_SWARM_CONTEXT,
  EnvironmentId,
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

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useSwarmTabStore } from "~/swarmTabStore";
import { fakeTimers, render } from "../../../test/render";
import { SwarmTabViewContent } from "./SwarmTabView";

const TEST_NOW = new Date("2026-11-29T18:05:00.000Z");

function cleanSwarmTabStore(): Disposable {
  useSwarmTabStore.getState().resetSwarmTabStore();
  return {
    [Symbol.dispose]: () => useSwarmTabStore.getState().resetSwarmTabStore(),
  };
}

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
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 75,
            autoResumeOnReset: true,
          },
          claude: {
            enabled: false,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
        },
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
        key: "TASK-1",
        title: "Write regression coverage",
        description: "Add browser coverage for swarm views",
        status: "in_progress",
        priority: "high",
        labels: ["tests"],
        assigneeThreadId: childThreadId,
        leaseExpiresAt: t2,
        claimEpoch: 1,
        branchName: "swarm/task-1",
        worktreePath: "/tmp/worktrees/task-1",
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
  using _tabStore = cleanSwarmTabStore();
  using _timers = fakeTimers();
  vi.setSystemTime(TEST_NOW);
  const snapshot = makeFixtureSnapshot();
  const onControl = vi.fn(async () => {});
  const onUpdateLimits = vi.fn();
  const onUpdateBrief = vi.fn(async () => {});
  const onUpdateContext = vi
    .fn(async (context: typeof DEFAULT_SWARM_CONTEXT): Promise<SwarmSnapshot["swarm"] | null> => ({
      ...snapshot.swarm,
      context,
      updatedAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
    }))
    .mockResolvedValueOnce(null);
  const onCreateChannel = vi.fn(async () => {});
  const onPostMessage = vi.fn(async () => {});
  const onCreateTask = vi.fn(async () => {});
  const onUpdateTask = vi.fn(async () => {});
  const onAddComment = vi.fn(async () => {});
  const onOpenChat = vi.fn();
  const onRefreshQuotas = vi.fn(async () => {});

  await using screen = await render(
    <div style={{ width: 960, height: 640 }}>
      <SwarmTabViewContent
        snapshot={snapshot}
        onControl={onControl}
        onUpdateLimits={onUpdateLimits}
        environmentId={EnvironmentId.make("env-test")}
        onUpdateContext={onUpdateContext}
        onUpdateBrief={onUpdateBrief}
        onCreateChannel={onCreateChannel}
        onPostMessage={onPostMessage}
        onCreateTask={onCreateTask}
        onUpdateTask={onUpdateTask}
        onAddComment={onAddComment}
        onOpenChat={onOpenChat}
        onRefreshQuotas={onRefreshQuotas}
        modelBuckets={[
          {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4-mini",
            tier: "primary",
            note: "Fast loop",
          },
        ]}
        modelPolicyNote="Prefer Primary models for workers."
      />
    </div>,
  );

  // Redundant top title heading was removed; footer shows status + controls in the rail.
  await expect
    .element(page.getByRole("heading", { name: "Fix Test Suite Swarm" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Running")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Drain" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Pause" })).toBeVisible();
  const actions = page.getByRole("button", { name: "Swarm actions" });
  await actions.click();
  await expect.element(page.getByRole("menuitem", { name: "Drain" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Stop" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  expect(onControl).not.toHaveBeenCalled();

  const railSections = Array.from(
    screen.container.querySelectorAll("[data-swarm-rail-section]"),
    (el) => el.getAttribute("data-swarm-rail-section"),
  );
  expect(railSections).toEqual(["RESOURCES", "BOARD", "CHANNELS"]);
  const boardButtons = Array.from(
    screen.container.querySelectorAll('[data-swarm-rail-section="BOARD"] button'),
    (el) => el.textContent?.trim(),
  ).filter((label) => Boolean(label));
  expect(boardButtons).toEqual([
    "Brief",
    "Context",
    expect.stringMatching(/^Tasks/),
    "Agents1",
    "Advisor",
  ]);

  // Channel descriptions are hidden in the left sidebar rail.
  const channelsSection = screen.container.querySelector('[data-swarm-rail-section="CHANNELS"]');
  expect(channelsSection?.textContent).not.toContain("Primary swarm coordination channel");

  await expect.element(page.getByText("Ship release telemetry & fix flaky tests.")).toBeVisible();

  // Tasks default to "In progress", put "All" on the far right, show counts on every tab,
  // render priority icons, hide details until selected, and support ArrowDown/Escape navigation.
  await page.getByRole("button", { name: /^Tasks/ }).click();
  const taskTabButtons = Array.from(
    screen.container.querySelectorAll("[data-swarm-task-tabs] button"),
    (el) => el.textContent?.trim(),
  );
  expect(taskTabButtons).toEqual([
    "Open0",
    "In progress1",
    "Blocked0",
    "Done0",
    "Cancelled0",
    "All1",
  ]);
  expect(screen.container.querySelector('[data-swarm-task-priority="high"]')).not.toBeNull();
  expect(screen.container.querySelector("[data-swarm-task-details]")).toBeNull();
  expect(screen.container.querySelector("main")?.textContent?.includes("Implement tests")).toBe(
    false,
  );

  const search = page.getByPlaceholder("Search tasks");
  await search.fill("missing");
  await expect.element(page.getByText("No tasks match this filter.")).toBeVisible();
  await search.fill("W-1");
  await expect
    .element(page.getByRole("button", { name: /Write regression coverage/ }))
    .toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  // Clicking a task reveals the right details panel with the assignee button; closing hides it again.
  await page.getByRole("button", { name: /Write regression coverage/ }).click();
  expect(screen.container.querySelector("[data-swarm-task-details]")).not.toBeNull();
  await expect.element(page.getByRole("button", { name: /W-1.*Implement tests/ })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(screen.container.querySelector("[data-swarm-task-details]")).toBeNull();
  await userEvent.keyboard("{ArrowDown}");
  expect(screen.container.querySelector("[data-swarm-task-details]")).not.toBeNull();
  await page.getByRole("button", { name: "Close task details" }).click();
  expect(screen.container.querySelector("[data-swarm-task-details]")).toBeNull();

  // Brief tab: view seeded brief, edit, and save
  await page.getByRole("button", { name: "Brief" }).click();
  await expect.element(page.getByText("Ship release telemetry & fix flaky tests.")).toBeVisible();
  await page.getByRole("button", { name: "Edit" }).click();
  const briefTextarea = page.getByPlaceholder(
    "Describe the high-level goal and key direction for this swarm…",
  );
  await briefTextarea.fill("Ship release telemetry and stabilize CI.");
  {
    using confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await page.getByRole("button", { name: /^Tasks/ }).click();
    expect(confirm).toHaveBeenCalledOnce();
    await expect.element(briefTextarea).toHaveValue("Ship release telemetry and stabilize CI.");
  }
  onUpdateBrief.mockRejectedValueOnce(new Error("Connection lost"));
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Connection lost");
  await expect.element(briefTextarea).toHaveValue("Ship release telemetry and stabilize CI.");
  await page.getByRole("button", { name: "Save" }).click();
  expect(onUpdateBrief).toHaveBeenCalledWith("Ship release telemetry and stabilize CI.");

  await page.getByRole("button", { name: "Context", exact: true }).click();
  await expect.element(page.getByText(/keeps its original context/)).toBeVisible();
  expect(onUpdateContext).not.toHaveBeenCalled();
  const instructions = page.getByRole("textbox", { name: "Standing instructions" });
  await instructions.fill("Check every result.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.element(instructions).toHaveValue("Check every result.");
  await page.getByRole("button", { name: "Discard" }).click();
  await expect.element(instructions).toHaveValue("");
  await page.getByRole("button", { name: "Save changes" }).click();
  expect(onUpdateContext).toHaveBeenLastCalledWith(DEFAULT_SWARM_CONTEXT);
  await instructions.fill("Keep this while the subscription catches up.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.element(instructions).toHaveValue("Keep this while the subscription catches up.");
  await expect.element(page.getByRole("button", { name: "Save changes" })).toBeDisabled();

  // Quota tab: readings and changes across providers share one draft.
  await page.getByRole("button", { name: "Quota" }).click();
  await expect.element(page.getByRole("img", { name: "Quota burn" })).toBeVisible();
  const refreshQuotasButton = page.getByRole("button", { name: "Refresh", exact: true });
  const heading = page.getByRole("heading", { name: "Provider Weekly Quotas" });
  expect(refreshQuotasButton.element().getBoundingClientRect().top).toBeLessThan(
    heading.element().getBoundingClientRect().bottom,
  );
  await refreshQuotasButton.click();
  expect(onRefreshQuotas).toHaveBeenCalledTimes(1);
  await expect.element(page.getByText("Resets in 2d 5h")).toBeVisible();
  await expect.element(page.getByText("5h session: 42% used")).toBeVisible();
  await expect.element(page.getByText("Primary: gpt-5.4-mini")).toBeVisible();
  await expect.element(page.getByText(/Prefer Primary models for workers\./)).toBeVisible();
  const softCapInput = page.getByLabelText("Soft cap (%)").first();
  await softCapInput.click();
  await softCapInput.fill("55");
  await userEvent.keyboard("{Enter}");
  const softMarker = page.getByRole("slider", { name: "Soft limit" });
  await userEvent.dragAndDrop(softMarker, page.getByRole("slider", { name: "Hard limit" }), {
    steps: 8,
  });
  await expect.element(softCapInput).toHaveValue(75);
  await softCapInput.fill("50");
  softMarker.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(softCapInput).toHaveValue(51);
  await page.getByRole("switch", { name: "Allow Claude in swarm" }).click();
  expect(onUpdateLimits).not.toHaveBeenCalled();
  using confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await page.getByRole("button", { name: "Compute" }).click();
  expect(confirm).toHaveBeenCalledOnce();
  await page.getByRole("button", { name: "Save changes" }).click();
  expect(onUpdateLimits).toHaveBeenCalledTimes(1);
  expect(onUpdateLimits).toHaveBeenCalledWith(
    expect.objectContaining({
      providerQuotas: expect.objectContaining({
        codex: expect.objectContaining({ enabled: true, softLimitPercent: 51 }),
        claude: expect.objectContaining({ enabled: true }),
      }),
    }),
  );
  await expect
    .element(page.getByText("Blocked: orchestrator cannot spawn chats on this provider."))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Hide Codex" })).toBeDisabled();
  await page.getByRole("button", { name: "Hide Claude" }).click();
  await expect
    .element(page.getByText("Blocked: orchestrator cannot spawn chats on this provider."))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: /^Hidden/ }).click();
  await page.getByRole("button", { name: "Show Claude" }).click();
  await expect.element(page.getByText("No hidden providers.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Area chart" }).click();
  await expect
    .element(page.getByRole("button", { name: "Area chart" }))
    .toHaveAttribute("aria-pressed", "true");

  // Compute tab: SVG chart and live gauges
  await page.getByRole("button", { name: "Compute" }).click();
  await expect
    .element(page.getByRole("img", { name: "Compute Utilization History" }))
    .toBeVisible();
  await expect.element(page.getByText(/24\.5% \/ 50%/)).toBeVisible();
  const history = page.getByRole("slider", { name: "Compute Utilization History" });
  history.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  expect(history.element().getAttribute("aria-valuetext")).toContain("Host CPU % 20.0%");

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
  await page.getByPlaceholder("Message #general…").fill("Focus on flaky tests.");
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
  await page.getByRole("button", { name: /^All/ }).click();
  const taskLink = screen.container.querySelector<HTMLButtonElement>(
    '[data-swarm-agent-task="task-1"]',
  )!;
  await userEvent.click(taskLink);
  await expect.element(page.getByRole("button", { name: "Close task details" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Agents" }).click();
  await expect
    .element(page.getByRole("button", { name: /^All/ }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => document.activeElement === taskLink).toBe(true);
  await page
    .getByRole("button", { name: /Implement tests/ })
    .first()
    .click();
  expect(onOpenChat).toHaveBeenCalledWith(ThreadId.make("child-thread-1"));
});

it("keeps live settings and drops a completed burn while drafting a targeted burn", async () => {
  using _tabStore = cleanSwarmTabStore();
  using _timers = fakeTimers();
  vi.setSystemTime(TEST_NOW);
  const base = makeFixtureSnapshot();
  const { codex, claude } = base.swarm.limits.providerQuotas;
  const resetsAt = base.quotas[0]!.weeklyResetsAt!;
  const burnTarget = { accountKey: "old", resetsAt };
  const target = {
    key: "new",
    email: "alpha@example.com",
    label: "Alpha",
    weeklyUsedPercent: 97,
    weeklyResetsAt: resetsAt,
    sessionUsedPercent: 98,
    resetCreditExpiresAt: resetsAt,
  };
  const pool = {
    ...base.quotas[0]!,
    burnStopPercent: 99,
    accounts: [
      { ...target, key: "full", email: "bravo@example.com", weeklyUsedPercent: 99 },
      target,
    ],
  };
  const enabled = { ...claude!, enabled: true };
  const snapshot: SwarmSnapshot = {
    ...base,
    swarm: {
      ...base.swarm,
      limits: {
        ...base.swarm.limits,
        providerQuotas: { codex: codex!, claude: { ...enabled, burnTarget } },
      },
    },
    quotas: [
      pool,
      {
        ...base.quotas[1]!,
        enabled: true,
        state: "ok",
        accounts: [{ ...target, key: "old", email: "charlie@example.com" }],
        burnActive: true,
        burnTarget,
        burnPaused: "session",
      },
    ],
  };
  const onUpdateLimits = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const threadRef = scopeThreadRef(EnvironmentId.make("swarm-test"), base.swarm.rootThreadId);
  const panels = useRightPanelStore.getState();
  panels.ensureSwarmSurface(threadRef, base.swarm.id, threadRef.threadId, { activate: true });
  using _panel = { [Symbol.dispose]: () => panels.removeThread(threadRef) };
  const view = (data: SwarmSnapshot) => (
    <div style={{ width: 960, height: 640 }}>
      <SwarmTabViewContent
        threadRef={threadRef}
        snapshot={data}
        onControl={async () => {}}
        onUpdateLimits={onUpdateLimits}
        onUpdateBrief={async () => {}}
        onCreateChannel={async () => {}}
        onPostMessage={async () => {}}
        onCreateTask={async () => {}}
        onUpdateTask={async () => {}}
        onAddComment={async () => {}}
        onOpenChat={() => {}}
      />
    </div>
  );
  await using screen = await render(view(snapshot));
  await page.getByRole("button", { name: "Quota" }).click();
  await expect.element(page.getByText("Waiting for 5h reset")).toBeVisible();
  expect(screen.container.textContent).not.toContain(target.email);
  await page.getByRole("button", { name: "Toggle account email visibility" }).nth(1).click();
  await expect.element(page.getByText(target.email)).toBeVisible();
  await page.getByRole("button", { name: "Disable provider" }).click();
  await expect.element(page.getByRole("button", { name: "Burn BE until reset" })).toBeDisabled();
  await page.getByRole("button", { name: "Burn AE until reset" }).click();
  await expect.element(page.getByRole("slider", { name: "Soft limit" })).not.toBeInTheDocument();
  await expect.element(page.getByLabelText("Burn stops at 99% used").first()).toBeVisible();
  await page.getByRole("button", { name: "Disable provider" }).first().click();
  expect(onUpdateLimits).not.toHaveBeenCalled();
  using confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  panels.activateMainChat(threadRef);
  expect(confirm).toHaveBeenCalledOnce();
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef)
      .activeMainSurfaceId,
  ).toBe(`swarm:${base.swarm.id}`);
  const limits = {
    compute: { maxCpuPercent: 55, maxMemoryPercent: 80 },
    providerQuotas: { codex: { ...codex!, hardLimitPercent: 81 }, claude: claude! },
  };
  await screen.rerender(
    view({
      ...base,
      swarm: { ...base.swarm, limits },
      quotas: [{ ...pool, weeklyUsedPercent: 52 }, base.quotas[1]!],
    }),
  );
  await expect.element(page.getByText("52.0% used", { exact: false })).toBeVisible();
  const save = page.getByRole("button", { name: "Save changes" });
  await save.click();
  await expect.element(page.getByText("Could not save quota changes. Try again.")).toBeVisible();
  await save.click();
  expect(onUpdateLimits).toHaveBeenLastCalledWith({
    ...limits,
    providerQuotas: {
      codex: {
        ...limits.providerQuotas.codex,
        burnTarget: { accountKey: "new", resetsAt, afterBurn: "disable" },
      },
      claude,
    },
  });
  await expect.element(save).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Burn all subscriptions" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  expect(onUpdateLimits).toHaveBeenCalledTimes(2);
  await expect.element(save).not.toBeInTheDocument();
});

it("wraps long unbroken text without horizontal overflow across swarm tab panels", async () => {
  using _tabStore = cleanSwarmTabStore();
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
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await page.getByRole("button", { name: new RegExp(titleToken.slice(0, 24)) }).click();
  await expect.element(page.getByText(/connect_token=toktok/)).toBeVisible();
  const descriptionEl = page.getByText(/connect_token=toktok/).element() as HTMLElement;
  const commentEl = page.getByText(/CommentPayload_/).element() as HTMLElement;
  const detailCard = descriptionEl.closest("[data-swarm-task-details]") as HTMLElement | null;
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
  const msgRow = msgEl.closest("[data-swarm-message-id]") as HTMLElement | null;
  if (!msgRow) throw new Error("Expected channel message row");
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  expect(msgRow.scrollWidth).toBeLessThanOrEqual(msgRow.clientWidth);
  expect(sysEl.getBoundingClientRect().right).toBeLessThanOrEqual(
    main.getBoundingClientRect().right + 1,
  );
  expect(msgEl.getBoundingClientRect().right).toBeLessThanOrEqual(
    main.getBoundingClientRect().right + 1,
  );

  // 4. Agents panel
  await page.getByRole("button", { name: /^Agents/ }).click();
  await expect.element(page.getByRole("heading", { name: "Agents" })).toBeVisible();
  const chatButton = Array.from(main.querySelectorAll("[data-swarm-agent-row]")).find((btn) =>
    btn.textContent?.includes(assigneeTitle),
  ) as HTMLElement | undefined;
  if (!chatButton) throw new Error("Expected chat button");
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  expect(chatButton.getBoundingClientRect().right).toBeLessThanOrEqual(
    main.getBoundingClientRect().right + 1,
  );
});

it("renders Reset context control, active resource locks bar, and blockedBy dependency badges", async () => {
  using _tabStore = cleanSwarmTabStore();
  const base = makeFixtureSnapshot();
  const t1 = base.tasks[0]!;
  const snapshot: SwarmSnapshot = {
    ...base,
    tasks: [
      { ...t1, status: "done" },
      {
        id: "task-2",
        swarmId: base.swarm.id,
        key: "TASK-2",
        title: "Verify downstream integration",
        description: "Runs after TASK-1 and TASK-3",
        status: "open",
        priority: "high",
        labels: [],
        blockedBy: ["TASK-1", "TASK-3"],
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
    <div style={{ width: 960, height: 640 }}>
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
      />
    </div>,
  );

  await page.getByRole("button", { name: /^Tasks/ }).click();
  await expect.element(page.getByText("docker-db")).toBeVisible();
  await expect.element(page.getByText("+1 waiting")).toBeVisible();
  await page.getByRole("button", { name: /^Open/ }).click();
  await expect.element(page.getByText("after TASK-1").first()).toBeVisible();
  await expect.element(page.getByText("after TASK-3").first()).toBeVisible();

  await page.getByRole("button", { name: /^All/ }).click();
  await page.getByRole("button", { name: /Write regression coverage/ }).click();
  const comment = page.getByRole("textbox", { name: "Add comment" });
  await comment.fill("Only for TASK-1");
  await page.getByPlaceholder("Search tasks").fill("downstream");
  await page.getByRole("button", { name: /Verify downstream integration/ }).click();
  await expect.element(comment).toHaveValue("");
  await page.getByRole("button", { name: "Clear search" }).click();
  await page.getByRole("button", { name: /Write regression coverage/ }).click();
  await expect.element(comment).toHaveValue("Only for TASK-1");

  await page.getByRole("button", { name: "Swarm actions" }).click();
  await page.getByRole("menuitem", { name: "Reset context" }).click();
  expect(onControl).not.toHaveBeenCalled();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reset context" }).click();
  expect(onControl).toHaveBeenCalledWith("reset_session");

  const main = screen.container.querySelector("main");
  if (!main) throw new Error("Expected SwarmTabView <main> container");
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
});

it("sorts Agents newest-first, renders restrained markdown, and opens channels scrolled to bottom", async () => {
  using _tabStore = cleanSwarmTabStore();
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
    screen.container.querySelectorAll("[data-swarm-agent-row]"),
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
  using _tabStore = cleanSwarmTabStore();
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
  expect(screen.container.textContent).not.toContain("app-t3code-swarm-test.slice");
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

it("persists Swarm tab state across remounts, filters Agents by status, supports custom chart ranges, and collapses sidebar on narrow widths", async () => {
  using _tabStore = cleanSwarmTabStore();
  const base = makeFixtureSnapshot();
  const snapshot: SwarmSnapshot = {
    ...base,
    chats: [
      ...base.chats,
      {
        threadId: ThreadId.make("child-completed"),
        workerKey: "W-2",
        title: "Finished Worker",
        status: "completed",
        modelLabel: "GPT-5",
        providerInstanceId: "codex",
        branch: "swarm/done",
        worktreePath: null,
        isOrchestrator: false,
        updatedAt: base.swarm.updatedAt,
      },
      {
        threadId: ThreadId.make("child-failed"),
        workerKey: "W-3",
        title: "Crashed Worker",
        status: "failed",
        modelLabel: "GPT-5",
        providerInstanceId: "codex",
        branch: null,
        worktreePath: null,
        isOrchestrator: false,
        updatedAt: base.swarm.updatedAt,
      },
    ],
  };

  {
    await using firstMount = await render(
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
    await page.getByRole("button", { name: /^Tasks/ }).click();
    await page.getByRole("button", { name: /^All/ }).click();
    await page.getByRole("button", { name: /Write regression coverage/ }).click();
    expect(firstMount.container.querySelector("[data-swarm-task-details]")).not.toBeNull();
  }

  // Remounting restores Tasks subpage, All filter, and selected task details.
  {
    await using secondMount = await render(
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
    expect(secondMount.container.querySelector("[data-swarm-task-details]")).not.toBeNull();

    // Agents default to Running tab, hiding Completed & Failed until selected.
    await page.getByRole("button", { name: /^Agents/ }).click();
    await expect.element(page.getByText("Implement tests")).toBeVisible();
    await expect.element(page.getByText("Finished Worker")).not.toBeInTheDocument();
    await page.getByRole("button", { name: /^Completed/ }).click();
    await expect.element(page.getByText("Finished Worker")).toBeVisible();
    await expect.element(page.getByText("Implement tests")).not.toBeInTheDocument();
    await page.getByRole("button", { name: /^Failed/ }).click();
    await expect.element(page.getByText("Crashed Worker")).toBeVisible();

    // Compute chart supports custom time ranges with From/To controls.
    await page.getByRole("button", { name: "Compute" }).click();
    await page.getByRole("button", { name: "Custom" }).click();
    await expect.element(page.getByLabelText("From")).toBeVisible();
    await expect.element(page.getByLabelText("To")).toBeVisible();
  }

  // Narrow width collapses inline sidebar into an overlay drawer.
  await using narrowMount = await render(
    <div style={{ width: 520, height: 560 }}>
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
  expect(narrowMount.container.querySelector("aside")).toBeNull();
  await page.getByRole("button", { name: "Open swarm menu" }).click();
  expect(narrowMount.container.querySelector("[data-swarm-rail-drawer]")).not.toBeNull();
  await page.getByRole("button", { name: "Brief" }).click();
  expect(narrowMount.container.querySelector("[data-swarm-rail-drawer]")).toBeNull();
  await expect.element(page.getByText("Ship release telemetry & fix flaky tests.")).toBeVisible();
});

it("scopes task shortcuts to panel focus, keeps drawer Escape isolated, keeps exiting details mounted, and plots single-point & wide-SVG chart hovers accurately", async () => {
  using _tabStore = cleanSwarmTabStore();
  const base = makeFixtureSnapshot();
  const baseMs = Date.parse("2026-11-29T18:00:00.000Z");
  const fiveSamples = [0, 1, 2, 3, 4].map((idx) => ({
    sampledAt: IsoDateTime.make(new Date(baseMs + idx * 10 * 60_000 + 45_000).toISOString()),
    cpuPercent: 10 + idx * 15,
    memoryPercent: 30 + idx * 5,
    providerWeeklyPercent: { codex: 20 + idx * 5, claude: 18 },
  }));
  const snapshot: SwarmSnapshot = {
    ...base,
    samples: fiveSamples,
  };

  // 1. Focus outside the Tasks panel must NOT trigger task selection on ArrowDown;
  //    closing an open task keeps the outgoing card mounted during exit transition.
  {
    await using wideMount = await render(
      <div style={{ width: 1280, height: 640 }}>
        <button type="button" data-outside-chat-control>
          Adjacent chat control
        </button>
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

    await page.getByRole("button", { name: /^Tasks/ }).click();
    (wideMount.container.querySelector("[data-outside-chat-control]") as HTMLElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(wideMount.container.querySelector("[data-swarm-task-details]")).toBeNull();

    // Selecting inside Tasks and closing keeps outgoing card mounted with exiting attribute.
    await page.getByRole("button", { name: /Write regression coverage/ }).click();
    expect(wideMount.container.querySelector("[data-swarm-task-details]")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(wideMount.container.querySelector("[data-swarm-task-details]")).toBeNull();
    expect(wideMount.container.querySelector("[data-swarm-task-details-exiting]")).not.toBeNull();

    // Changing the task filter while a task is open also routes through exit animation.
    await page.getByRole("button", { name: /Write regression coverage/ }).click();
    expect(wideMount.container.querySelector("[data-swarm-task-details]")).not.toBeNull();
    await page.getByRole("button", { name: /^All/ }).click();
    expect(wideMount.container.querySelector("[data-swarm-task-details]")).toBeNull();
    expect(wideMount.container.querySelector("[data-swarm-task-details-exiting]")).not.toBeNull();

    // 2. Wide 1280px Compute chart hover over the first sample hits sample #0 (10.0%), not #1 (25.0%),
    //    and custom range ending at the latest sample's minute (omitting :45) still includes it + paints a single point.
    await page.getByRole("button", { name: "Compute" }).click();
    const svg = wideMount.container.querySelector(
      'svg[aria-label="Compute Utilization History"]',
    ) as SVGSVGElement | null;
    if (!svg) throw new Error("Expected Compute Utilization History SVG");
    const ctm = svg.getScreenCTM();
    if (!ctm) throw new Error("Expected SVG screen CTM");
    const firstPoint = svg.createSVGPoint();
    firstPoint.x = 36;
    firstPoint.y = 88;
    const screenPt = firstPoint.matrixTransform(ctm);
    svg.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        clientX: screenPt.x,
        clientY: screenPt.y,
      }),
    );
    await expect.element(page.getByText("10.0%")).toBeVisible();

    await page.getByRole("button", { name: "Custom" }).click();
    // Narrow From to the exact last sample's minute (omitting seconds) so only the final :45 sample qualifies.
    const toInput = page.getByLabelText("To").element() as HTMLInputElement;
    const lastMinuteValue = toInput.value;
    await page.getByLabelText("From").fill(lastMinuteValue);
    await expect
      .element(page.getByText("No telemetry samples in the selected time range."))
      .not.toBeInTheDocument();
    expect(wideMount.container.querySelectorAll("[data-swarm-chart-point]").length).toBeGreaterThan(
      0,
    );
  }

  // 3. Narrow layout: compact overlay focus/inert, drawer Escape/resize, and navigation focus.
  {
    useSwarmTabStore.getState().patchSwarmUiState(snapshot.swarm.id, {
      section: { kind: "tasks" },
      selectedTaskId: snapshot.tasks[0]!.id,
    });
    const renderAtWidth = (width: number) => (
      <div style={{ width, height: 560 }}>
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
      </div>
    );
    await using narrowMount = await render(renderAtWidth(520));
    const compactDetails = narrowMount.container.querySelector("[data-swarm-task-details]");
    expect(compactDetails).not.toBeNull();
    const coveredTaskRow = narrowMount.container.querySelector<HTMLElement>(
      `[data-swarm-task-id="${snapshot.tasks[0]!.id}"]`,
    );
    expect(coveredTaskRow?.closest("[inert]")).not.toBeNull();
    expect(compactDetails?.parentElement?.contains(document.activeElement)).toBe(true);

    // Live snapshot updates replacing task object references must NOT steal focus from the comment input.
    const commentInput = page.getByPlaceholder("Add comment").element() as HTMLInputElement;
    commentInput.focus();
    expect(document.activeElement).toBe(commentInput);
    const refreshedSnapshot: SwarmSnapshot = {
      ...snapshot,
      tasks: snapshot.tasks.map((task) => ({ ...task })),
    };
    await narrowMount.rerender(
      <div style={{ width: 520, height: 560 }}>
        <SwarmTabViewContent
          snapshot={refreshedSnapshot}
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
    expect(document.activeElement).toBe(commentInput);

    // Escape inside the open drawer closes ONLY the drawer without clearing the selected task.
    await page.getByRole("button", { name: "Open swarm menu" }).click();
    expect(narrowMount.container.querySelector("[data-swarm-rail-drawer]")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(narrowMount.container.querySelector("[data-swarm-rail-drawer]")).toBeNull();
    expect(narrowMount.container.querySelector("[data-swarm-task-details]")).not.toBeNull();

    // Closing compact task details via Back restores focus to the task row.
    await page.getByRole("button", { name: "Back" }).click();
    expect(narrowMount.container.querySelector("[data-swarm-task-details]")).toBeNull();
    await expect.poll(() => document.activeElement).toBe(coveredTaskRow);

    // Opening drawer, widening, then re-narrowing keeps the drawer closed.
    await page.getByRole("button", { name: "Open swarm menu" }).click();
    expect(narrowMount.container.querySelector("[data-swarm-rail-drawer]")).not.toBeNull();
    await narrowMount.rerender(renderAtWidth(960));
    await expect
      .poll(() => narrowMount.container.querySelector("[data-swarm-rail-drawer]"))
      .toBeNull();
    await narrowMount.rerender(renderAtWidth(520));
    expect(narrowMount.container.querySelector("[data-swarm-rail-drawer]")).toBeNull();

    // Navigating from the narrow drawer moves focus into the destination panel, not document.body.
    await page.getByRole("button", { name: "Open swarm menu" }).click();
    await page.getByRole("button", { name: "Brief" }).click();
    await page.getByRole("button", { name: "Open swarm menu" }).click();
    await page.getByRole("button", { name: /^Tasks/ }).click();
    await expect
      .poll(() =>
        narrowMount.container
          .querySelector("[data-swarm-tasks-panel]")
          ?.contains(document.activeElement),
      )
      .toBe(true);
  }
});

it("renders Advisor subpage, deep-links into #advisor threads, and supports Slack-style 1-level channel threads", async () => {
  using _tabStore = cleanSwarmTabStore();
  const base = makeFixtureSnapshot();
  const advisorChannelId = "ch-advisor";
  const advisorThreadId = ThreadId.make("thread-advisor-run-1");
  const silentAdvisorThreadId = ThreadId.make("thread-advisor-run-2");
  const advisorMsgId = "msg-advisor-1";
  const generalParentId = "msg-general-parent";

  using _clock = fakeTimers();
  const today = new Date(base.swarm.updatedAt);
  vi.setSystemTime(today);
  const twoDaysAgo = new Date(today);
  twoDaysAgo.setDate(today.getDate() - 2);
  const snapshot: SwarmSnapshot = {
    ...base,
    swarm: {
      ...base.swarm,
      advisorIntervalSec: 7200,
      nextAdvisorAt: IsoDateTime.make("2026-11-29T20:00:00.000Z"),
    },
    channels: [
      base.channels[0]!,
      {
        id: advisorChannelId,
        swarmId: base.swarm.id,
        name: "advisor",
        description: "Periodic read-only strategic advice from the Swarm Advisor",
        createdAt: base.swarm.createdAt,
      },
      ...base.channels.slice(1),
    ],
    messages: [
      {
        id: generalParentId,
        swarmId: base.swarm.id,
        channelId: base.channels[0]!.id,
        parentMessageId: null,
        authorThreadId: base.chats[1]!.threadId,
        authorLabel: "Implement tests",
        body: "Shared benchmark harness ready at scripts/bench.ts",
        notify: true,
        replyCount: 1,
        lastReplyAt: base.swarm.updatedAt,
        replyParticipantLabels: ["Orchestrator"],
        createdAt: IsoDateTime.make(twoDaysAgo.toISOString()),
      },
      {
        id: "msg-general-reply-1",
        swarmId: base.swarm.id,
        channelId: base.channels[0]!.id,
        parentMessageId: generalParentId,
        authorThreadId: base.swarm.rootThreadId,
        authorLabel: "Orchestrator",
        body: "Nice, pointing W-2 to reuse scripts/bench.ts.",
        notify: false,
        createdAt: IsoDateTime.make(today.toISOString()),
      },
      {
        id: advisorMsgId,
        swarmId: base.swarm.id,
        channelId: advisorChannelId,
        parentMessageId: null,
        authorThreadId: advisorThreadId,
        authorLabel: "Advisor",
        body: "Split verification into a fast smoke pass before full runs.",
        notify: true,
        replyCount: 1,
        lastReplyAt: base.swarm.updatedAt,
        replyParticipantLabels: ["Orchestrator"],
        createdAt: base.swarm.createdAt,
      },
      {
        id: "msg-advisor-reply-1",
        swarmId: base.swarm.id,
        channelId: advisorChannelId,
        parentMessageId: advisorMsgId,
        authorThreadId: base.swarm.rootThreadId,
        authorLabel: "Orchestrator",
        body: "Adopting this in TASK-4.",
        notify: false,
        createdAt: base.swarm.updatedAt,
      },
    ],
    advisorRuns: [
      {
        id: "adv-run-2",
        swarmId: base.swarm.id,
        threadId: silentAdvisorThreadId,
        trigger: "scheduled",
        status: "completed",
        outcome: "silent",
        postedMessageId: null,
        summary: "Swarm is making steady progress with no bottlenecks.",
        durationMs: 9_200,
        startedAt: base.swarm.updatedAt,
        completedAt: base.swarm.updatedAt,
      },
      {
        id: "adv-run-1",
        swarmId: base.swarm.id,
        threadId: advisorThreadId,
        trigger: "manual",
        status: "completed",
        outcome: "posted",
        postedMessageId: advisorMsgId,
        summary: "Split verification into a fast smoke pass before full runs.",
        durationMs: 18_000,
        startedAt: base.swarm.createdAt,
        completedAt: base.swarm.updatedAt,
      },
    ],
    advisorRunning: false,
  };

  const onPostMessage = vi.fn(async () => {});
  const onRunAdvisor = vi.fn(async () => {});
  const onSetAdvisorInterval = vi.fn(async () => {});
  const onOpenChat = vi.fn();

  await using screen = await render(
    <div style={{ width: 980, height: 640 }}>
      <SwarmTabViewContent
        snapshot={snapshot}
        onControl={async () => {}}
        onUpdateLimits={() => {}}
        onUpdateBrief={async () => {}}
        onCreateChannel={async () => {}}
        onPostMessage={onPostMessage}
        onCreateTask={async () => {}}
        onUpdateTask={async () => {}}
        onAddComment={async () => {}}
        onOpenChat={onOpenChat}
        onRunAdvisor={onRunAdvisor}
        onSetAdvisorInterval={onSetAdvisorInterval}
      />
    </div>,
  );

  // Advisor nav sits in BOARD right below Agents; #advisor sits right below #general in CHANNELS.
  const boardButtons = Array.from(
    screen.container.querySelectorAll<HTMLButtonElement>(
      '[data-swarm-rail-section="BOARD"] button',
    ),
  )
    .map((btn) => btn.textContent?.trim() ?? "")
    .filter((label) => label.length > 0);
  const agentsIdx = boardButtons.findIndex((label) => label.startsWith("Agents"));
  const advisorIdx = boardButtons.findIndex((label) => label.startsWith("Advisor"));
  expect(agentsIdx).toBeGreaterThan(-1);
  expect(advisorIdx).toBe(agentsIdx + 1);

  const channelButtons = Array.from(
    screen.container.querySelectorAll<HTMLButtonElement>(
      '[data-swarm-rail-section="CHANNELS"] button',
    ),
  )
    .map((btn) => btn.textContent?.trim() ?? "")
    .filter((label) => label.length > 0);
  expect(channelButtons[0]).toBe("general");
  expect(channelButtons[1]).toBe("advisor");

  // 1. Open #general: reply is hidden from the main feed and shown behind the thread summary bar.
  await page.getByRole("button", { name: /^general/ }).click();
  await expect
    .element(page.getByText("Shared benchmark harness ready at scripts/bench.ts"))
    .toBeVisible();
  expect(
    screen.container.querySelector("[data-swarm-channel-messages]")?.textContent,
  ).not.toContain("Nice, pointing W-2 to reuse scripts/bench.ts.");
  const summaryBtn = screen.container.querySelector<HTMLButtonElement>(
    `[data-swarm-thread-summary="${generalParentId}"]`,
  );
  expect(summaryBtn).not.toBeNull();
  expect(summaryBtn?.textContent).toContain("1 reply");
  summaryBtn!.click();

  await expect
    .element(page.getByText("Nice, pointing W-2 to reuse scripts/bench.ts."))
    .toBeVisible();
  const times = screen.container.querySelectorAll("[data-swarm-thread-drawer] time");
  expect(times[0]?.textContent).toMatch(/^2 days ago · /);
  expect(times[1]?.textContent).toMatch(/^Today · /);
  expect(times[1]?.getAttribute("datetime")).toBe(today.toISOString());
  const replyInput = page.getByPlaceholder("Reply in thread…");
  await replyInput.fill("Confirmed, benchmarks are passing.");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  expect(onPostMessage).toHaveBeenCalledWith({
    channelId: base.channels[0]!.id,
    body: "Confirmed, benchmarks are passing.",
    parentMessageId: generalParentId,
  });

  // 2. Open Advisor subpage: inspect silent & posted runs, trigger manual run, inspect transcript, and deep-link to #advisor thread.
  await page.getByRole("button", { name: /^Advisor/ }).click();
  await expect.element(page.getByRole("heading", { name: "Swarm Advisor" })).toBeVisible();
  await expect.element(page.getByText("Silent (no advice)")).toBeVisible();
  await expect.element(page.getByText("Posted advice")).toBeVisible();
  await expect.element(page.getByText("Orchestrator replied")).toBeVisible();

  await page.getByRole("button", { name: "Run Advisor now" }).click();
  expect(onRunAdvisor).toHaveBeenCalledTimes(1);

  await page.getByRole("button", { name: "Inspect transcript" }).first().click();
  expect(onOpenChat).toHaveBeenCalledWith(silentAdvisorThreadId);

  await page.getByRole("button", { name: /^Advice/ }).click();
  await page.getByRole("button", { name: "View in #advisor" }).click();
  await page.getByRole("button", { name: "Back to Advisor" }).click();
  await expect
    .element(page.getByRole("button", { name: /^Advice/ }))
    .toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "View in #advisor" }).click();
  await expect.element(page.getByText("Adopting this in TASK-4.")).toBeVisible();
  expect(screen.container.querySelector("[data-swarm-thread-drawer]")).not.toBeNull();

  // 3. Per-thread reply drafts stay isolated when switching between threads and survive a failed send.
  await page.getByPlaceholder("Reply in thread…").fill("Draft only for #advisor thread");
  await page.getByRole("button", { name: /^general/ }).click();
  await page.getByRole("button", { name: /1 reply/ }).click();
  await expect.element(page.getByPlaceholder("Reply in thread…")).toBeVisible();
  const generalReplyInput = page.getByPlaceholder("Reply in thread…").element() as HTMLInputElement;
  expect(generalReplyInput.value).toBe("");

  onPostMessage.mockRejectedValueOnce(new Error("network failure"));
  await page.getByPlaceholder("Reply in thread…").fill("Unsent draft must survive failure");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect.poll(() => generalReplyInput.value).toBe("Unsent draft must survive failure");
});

it("paginates Load more replies from the fetched cursor even when newer snapshot replies are present", async () => {
  const rootThreadId = ThreadId.make("thread-root-cursor-ui");
  const generalChannelId = "ch-general-cursor";
  const parentMessageId = "msg-parent-cursor";

  const parentMsg = {
    id: parentMessageId,
    swarmId: SwarmId.make("swarm-cursor-ui"),
    channelId: generalChannelId,
    parentMessageId: null,
    authorThreadId: rootThreadId,
    authorLabel: "Orchestrator",
    body: "Long thread parent",
    notify: true,
    createdAt: IsoDateTime.make("2026-01-03T12:00:00.000Z"),
    replyCount: 5,
    lastReplyAt: IsoDateTime.make("2026-01-03T12:05:00.000Z"),
    replyParticipantLabels: ["Worker-1"],
  };
  const reply1 = {
    id: "msg-r1",
    swarmId: SwarmId.make("swarm-cursor-ui"),
    channelId: generalChannelId,
    parentMessageId,
    authorThreadId: ThreadId.make("thread-w1"),
    authorLabel: "Worker-1",
    body: "Reply 1",
    notify: false,
    createdAt: IsoDateTime.make("2026-01-03T12:01:00.000Z"),
  };
  const reply2 = {
    id: "msg-r2",
    swarmId: SwarmId.make("swarm-cursor-ui"),
    channelId: generalChannelId,
    parentMessageId,
    authorThreadId: ThreadId.make("thread-w1"),
    authorLabel: "Worker-1",
    body: "Reply 2",
    notify: false,
    createdAt: IsoDateTime.make("2026-01-03T12:02:00.000Z"),
  };
  const reply3 = {
    id: "msg-r3",
    swarmId: SwarmId.make("swarm-cursor-ui"),
    channelId: generalChannelId,
    parentMessageId,
    authorThreadId: ThreadId.make("thread-w1"),
    authorLabel: "Worker-1",
    body: "Middle reply 3",
    notify: false,
    createdAt: IsoDateTime.make("2026-01-03T12:03:00.000Z"),
  };
  const reply5 = {
    id: "msg-r5",
    swarmId: SwarmId.make("swarm-cursor-ui"),
    channelId: generalChannelId,
    parentMessageId,
    authorThreadId: ThreadId.make("thread-w1"),
    authorLabel: "Worker-1",
    body: "Newest snapshot reply 5",
    notify: false,
    createdAt: IsoDateTime.make("2026-01-03T12:05:00.000Z"),
  };

  const base = makeFixtureSnapshot();
  const snapshot: SwarmSnapshot = {
    ...base,
    swarm: { ...base.swarm, id: SwarmId.make("swarm-cursor-ui"), rootThreadId },
    channels: [
      {
        id: generalChannelId,
        swarmId: SwarmId.make("swarm-cursor-ui"),
        name: "general",
        description: "General",
        createdAt: IsoDateTime.make("2026-01-03T12:00:00.000Z"),
      },
    ],
    // Snapshot carries parent + newest reply 5 (simulating replies 1-4 outside the 500-msg window).
    messages: [parentMsg, reply5],
  };

  const onLoadThread = vi.fn(
    async (
      _parentId: string,
      options?: {
        readonly afterIso?: IsoDateTime | undefined;
        readonly afterMessageId?: string | undefined;
      },
    ) => {
      if (!options?.afterIso) {
        return {
          parent: parentMsg,
          replies: [reply1, reply2],
          hasMore: true,
          nextCursor: { afterIso: reply2.createdAt, afterMessageId: reply2.id },
        };
      }
      return {
        parent: parentMsg,
        replies: [reply3],
        hasMore: false,
        nextCursor: null,
      };
    },
  );

  await page.viewport(1280, 900);
  await using _screen = await render(
    <div style={{ width: 1200, height: 800 }}>
      <SwarmTabViewContent
        snapshot={snapshot}
        onControl={vi.fn(async () => {})}
        onUpdateLimits={vi.fn(async () => {})}
        onUpdateBrief={vi.fn(async () => {})}
        onCreateChannel={vi.fn(async () => {})}
        onPostMessage={vi.fn(async () => {})}
        onLoadThread={onLoadThread}
        onCreateTask={vi.fn(async () => {})}
        onUpdateTask={vi.fn(async () => {})}
        onAddComment={vi.fn(async () => {})}
        onOpenChat={vi.fn()}
      />
    </div>,
  );

  await page.getByRole("button", { name: /^general/ }).click();
  await page.getByRole("button", { name: /5 replies/ }).click();
  await expect.element(page.getByText("Reply 2")).toBeVisible();
  await expect.element(page.getByText("Newest snapshot reply 5")).toBeVisible();

  await page.getByRole("button", { name: "Load more replies" }).click();
  await expect.element(page.getByText("Middle reply 3")).toBeVisible();
  expect(onLoadThread).toHaveBeenLastCalledWith(parentMessageId, {
    afterIso: reply2.createdAt,
    afterMessageId: reply2.id,
  });
});
