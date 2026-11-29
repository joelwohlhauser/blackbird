import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_DEFAULTS,
  IsoDateTime,
  ProjectId,
  SwarmId,
  ThreadId,
  defaultSwarmLimitsFromDefaults,
} from "@t3tools/contracts";

import type { SwarmStoredData } from "./BoardStore.ts";
import { buildSwarmAgentContext } from "./SwarmContextPrompt.ts";

function makeSwarmData(overrides?: { readonly brief?: string }): SwarmStoredData {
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
      status: "running",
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
    ],
    comments: [],
    samples: [],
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

it("keeps orchestrator board-driven while documenting brief updates, thread_send, and worktree discipline", () => {
  const data = makeSwarmData();
  const prompt = buildSwarmAgentContext(data, {
    threadId: data.swarm.rootThreadId,
    isRoot: true,
  });

  assert.include(prompt, "Brief: Ship OAuth cookie hardening safely.");
  assert.include(prompt, "update_brief");
  assert.include(prompt, "never put routine status updates");
  assert.include(prompt, "thread_send");
  assert.include(prompt, "do not read full worker chat transcripts");
  assert.include(prompt, "start investigation/read-only chats on the main checkout");
  assert.include(prompt, "Board Tasks: 1 open/blocked, 1 in_progress");
});
