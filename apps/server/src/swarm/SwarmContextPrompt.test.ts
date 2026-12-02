import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_DEFAULTS,
  IsoDateTime,
  ProjectId,
  SwarmId,
  type SwarmStatus,
  ThreadId,
  defaultSwarmLimitsFromDefaults,
} from "@t3tools/contracts";

import type { SwarmStoredData } from "./BoardStore.ts";
import { buildSwarmAgentContext } from "./SwarmContextPrompt.ts";

function makeSwarmData(overrides?: {
  readonly brief?: string;
  readonly status?: SwarmStatus;
  readonly orchestratorDirectEditCount?: number;
  readonly extraTasks?: SwarmStoredData["tasks"];
  readonly locks?: SwarmStoredData["locks"];
}): SwarmStoredData {
  const swarmId = SwarmId.make("swarm-ctx-1");
  const rootThreadId = ThreadId.make("thread-root-ctx");
  const workerAssignedId = ThreadId.make("thread-worker-assigned");
  const now = IsoDateTime.make("2026-11-29T18:00:00.000Z");
  return {
    swarm: {
      id: swarmId,
      rootThreadId,
      projectId: ProjectId.make("proj-1"),
      title: "Auth Hardening Swarm",
      brief: overrides?.brief ?? "Ship OAuth cookie hardening safely.",
      status: overrides?.status ?? "running",
      limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
      heartbeatIntervalSec: 180,
      nextHeartbeatAt: now,
      pausedProviders: {},
      completionSummary: null,
      createdAt: now,
      updatedAt: now,
    },
    channels: [
      {
        id: "ch-general",
        swarmId,
        name: "general",
        description: "Main swarm coordination channel",
        createdAt: now,
      },
      {
        id: "ch-auth",
        swarmId,
        name: "auth",
        description: "Token & cookie notes",
        createdAt: now,
      },
    ],
    messages: [],
    tasks: [
      {
        id: "task-1",
        swarmId,
        key: "SWM-1",
        title: "Tighten cookie SameSite",
        description: "Set SameSite=Lax and add tests.",
        status: "in_progress",
        priority: "high",
        labels: [],
        assigneeThreadId: workerAssignedId,
        leaseExpiresAt: now,
        claimEpoch: 1,
        branchName: null,
        worktreePath: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "task-2",
        swarmId,
        key: "SWM-2",
        title: "Unrelated task title",
        description: "",
        status: "open",
        priority: "low",
        labels: [],
        assigneeThreadId: null,
        leaseExpiresAt: null,
        claimEpoch: 0,
        branchName: null,
        worktreePath: null,
        createdAt: now,
        updatedAt: now,
      },
      ...(overrides?.extraTasks ?? []),
    ],
    comments: [],
    samples: [],
    ...(overrides?.locks ? { locks: overrides.locks } : {}),
    ...(overrides?.orchestratorDirectEditCount !== undefined
      ? { orchestratorDirectEditCount: overrides.orchestratorDirectEditCount }
      : {}),
  };
}

it("builds focused worker context with brief, assigned task, thread_read, worktree rule, and autonomy", () => {
  const data = makeSwarmData();
  const prompt = buildSwarmAgentContext(data, {
    threadId: ThreadId.make("thread-worker-assigned"),
    isRoot: false,
  });

  assert.include(prompt, "Brief: Ship OAuth cookie hardening safely.");
  assert.include(prompt, "Assigned task: SWM-1: Tighten cookie SameSite (already claimed for you)");
  assert.notInclude(prompt, "SWM-2");
  assert.notInclude(prompt, "Unrelated task title");
  assert.include(prompt, "thread_read");
  assert.include(prompt, 'swarm(action="status")');
  assert.include(prompt, "Never sleep, poll, or loop");
  assert.include(prompt, "Never end a turn with a question");
  assert.include(prompt, "start read-only/investigation work on the main checkout");
  assert.include(prompt, "worktree_handoff");
  assert.include(prompt, "acquire_lock");
  assert.include(prompt, "subscribe");
});

it("gives unassigned workers flexible goal-directed guidance", () => {
  const data = makeSwarmData({ brief: "" });
  const prompt = buildSwarmAgentContext(data, {
    threadId: ThreadId.make("thread-worker-open"),
    isRoot: false,
  });

  assert.notInclude(prompt, "Brief:");
  assert.include(
    prompt,
    "Assigned task: None (check the board/channels, pick up unblocked work, or create a new task to make progress toward the goal)",
  );
});

it("keeps orchestrator board-driven while documenting brief updates, blockedBy, assign_task, reset_session, and worktree discipline", () => {
  const data = makeSwarmData();
  const prompt = buildSwarmAgentContext(data, {
    threadId: data.swarm.rootThreadId,
    isRoot: true,
  });

  assert.include(prompt, "Brief: Ship OAuth cookie hardening safely.");
  assert.include(prompt, "update_brief");
  assert.include(prompt, "never put routine status updates");
  assert.include(prompt, "thread_send");
  assert.include(prompt, "assign_task");
  assert.include(prompt, "blockedBy");
  assert.include(prompt, "reset_session");
  assert.include(prompt, "do not read full worker chat transcripts");
  assert.include(prompt, "start investigation/read-only chats on main");
  assert.include(prompt, "Board Tasks: 1 ready, 0 blocked, 1 in_progress, 0 done");
});

it("emits Zombie Solo Mode warning when root swarm is ended or paused", () => {
  for (const status of ["completed", "stopped", "paused_user"] as const) {
    const data = makeSwarmData({ status, orchestratorDirectEditCount: 5 });
    const prompt = buildSwarmAgentContext(data, {
      threadId: data.swarm.rootThreadId,
      isRoot: true,
    });
    assert.include(prompt, `[Swarm ${status}: Solo Mode]`);
    assert.include(prompt, 'controlAction="resume"');
    assert.notInclude(prompt, "direct file edits while coordinating");
  }
});

it("shows soft direct-edit warning at 3+ edits, dependency-waiting counts, active locks, and sub-coordinator role", () => {
  const now = IsoDateTime.make("2026-11-29T18:00:00.000Z");
  const underThreshold = buildSwarmAgentContext(makeSwarmData({ orchestratorDirectEditCount: 2 }), {
    threadId: ThreadId.make("thread-root-ctx"),
    isRoot: true,
  });
  assert.notInclude(underThreshold, "direct file edits while coordinating");

  const dataWithExtras = makeSwarmData({
    orchestratorDirectEditCount: 3,
    extraTasks: [
      {
        id: "task-3",
        swarmId: SwarmId.make("swarm-ctx-1"),
        key: "SWM-3",
        title: "Blocked on SWM-1",
        description: "",
        status: "open",
        priority: "medium",
        labels: [],
        blockedBy: ["SWM-1"],
        assigneeThreadId: null,
        leaseExpiresAt: null,
        claimEpoch: 0,
        branchName: null,
        worktreePath: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    locks: [
      {
        swarmId: SwarmId.make("swarm-ctx-1"),
        resource: "docker-db",
        holderThreadId: ThreadId.make("thread-worker-assigned"),
        holderLabel: "DB Worker",
        reason: "Migration",
        leaseExpiresAt: now,
        waiters: [
          {
            threadId: ThreadId.make("thread-worker-2"),
            label: "API Worker",
            reason: "",
            queuedAt: now,
          },
        ],
        acquiredAt: now,
        updatedAt: now,
      },
    ],
  });

  const rootPrompt = buildSwarmAgentContext(dataWithExtras, {
    threadId: dataWithExtras.swarm.rootThreadId,
    isRoot: true,
  });
  assert.include(rootPrompt, "You have made 3 direct file edits while coordinating");
  assert.include(rootPrompt, "1 ready (1 waiting on deps), 0 blocked, 1 in_progress, 0 done");
  assert.include(rootPrompt, "Active Locks: docker-db (held by DB Worker, +1 waiting)");

  const coordPrompt = buildSwarmAgentContext(dataWithExtras, {
    threadId: ThreadId.make("thread-coord-1"),
    isRoot: false,
    isCoordinator: true,
  });
  assert.include(coordPrompt, "Swarm Sub-Coordinator (depth 1)");
  assert.include(coordPrompt, 'spawn_chat", role="worker"');
  assert.include(coordPrompt, "cannot spawn nested coordinators");
});
