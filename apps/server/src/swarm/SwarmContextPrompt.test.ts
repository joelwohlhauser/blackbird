import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_CONTEXT,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  SwarmId,
  type SwarmStatus,
  ThreadId,
  defaultSwarmLimits,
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
      limits: defaultSwarmLimits(),
      heartbeatIntervalSec: 180,
      nextHeartbeatAt: now,
      pausedProviders: {},
      completionSummary: null,
      dashboardHtml: null,
      dashboardUpdatedAt: null,
      dashboardUpdateCount: 0,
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

it("builds focused worker context with brief, thread_read, worktree rule, and autonomy without volatile lines", () => {
  const data = makeSwarmData();
  const prompt = buildSwarmAgentContext(data, {
    threadId: ThreadId.make("thread-worker-assigned"),
    isRoot: false,
  });

  assert.include(prompt, "Brief: Ship OAuth cookie hardening safely.");
  assert.notInclude(prompt, "Assigned task:");
  assert.notInclude(prompt, "Active Locks:");
  assert.notInclude(prompt, "SWM-2");
  assert.notInclude(prompt, "Unrelated task title");
  assert.include(prompt, "thread_read");
  assert.include(prompt, 'swarm(action="status")');
  assert.include(prompt, "Never sleep, poll, or loop");
  assert.include(prompt, "Never end a turn with a question");
  assert.include(prompt, "Follow the workspace and isolation rules in the brief");
  assert.include(prompt, "worktree_handoff");
  assert.include(prompt, "acquire_lock");
  assert.include(prompt, "@W-N");
  assert.include(prompt, "notes/<TASK-KEY>.md");
  assert.include(prompt, "never paste raw credentials, tokens, or secrets");
  assert.notInclude(prompt, "subscribe");
});

it("omits empty brief while keeping worker context static across task assignments", () => {
  const data = makeSwarmData({ brief: "" });
  const prompt = buildSwarmAgentContext(data, {
    threadId: ThreadId.make("thread-worker-open"),
    isRoot: false,
  });

  assert.notInclude(prompt, "Brief:");
  assert.notInclude(prompt, "Assigned task:");
});

it("keeps orchestrator board-driven as a 30,000-foot strategist with 1:1 workers, worktree attachment, and peer oversight", () => {
  const data = makeSwarmData();
  const prompt = buildSwarmAgentContext(data, {
    threadId: data.swarm.rootThreadId,
    isRoot: true,
  });

  assert.include(prompt, "Swarm Strategist / Orchestrator");
  assert.include(prompt, "Brief: Ship OAuth cookie hardening safely.");
  assert.include(prompt, "update_brief");
  assert.include(prompt, "never put routine status updates");
  assert.include(prompt, "thread_send");
  assert.notInclude(prompt, "assign_task");
  assert.include(prompt, "worktreePath");
  assert.include(prompt, "checkoutExisting");
  assert.include(prompt, "blockedBy");
  assert.include(prompt, "reset_session");
  assert.include(prompt, "do not read full worker chat transcripts");
  assert.include(prompt, "useWorktree: false");
  assert.include(prompt, "merge/integration task");
  assert.include(prompt, "step in immediately if two workers duplicate work");
  assert.notInclude(prompt, "Board Tasks:");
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

it("keeps root and worker prompt prefix identical when tasks, locks, and direct-edit counts change", () => {
  const now = IsoDateTime.make("2026-11-29T18:00:00.000Z");
  const baseline = makeSwarmData({ orchestratorDirectEditCount: 0 });
  const dataWithExtras = makeSwarmData({
    orchestratorDirectEditCount: 5,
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

  const rootBase = buildSwarmAgentContext(baseline, {
    threadId: baseline.swarm.rootThreadId,
    isRoot: true,
  });
  const rootAfter = buildSwarmAgentContext(dataWithExtras, {
    threadId: dataWithExtras.swarm.rootThreadId,
    isRoot: true,
  });
  assert.equal(rootAfter, rootBase);
  assert.notInclude(rootAfter, "direct file edits while coordinating");
  assert.notInclude(rootAfter, "Board Tasks:");
  assert.notInclude(rootAfter, "Active Locks:");

  const workerBase = buildSwarmAgentContext(baseline, {
    threadId: ThreadId.make("thread-worker-assigned"),
    isRoot: false,
  });
  const workerAfter = buildSwarmAgentContext(dataWithExtras, {
    threadId: ThreadId.make("thread-worker-assigned"),
    isRoot: false,
  });
  assert.equal(workerAfter, workerBase);

  const coordPrompt = buildSwarmAgentContext(dataWithExtras, {
    threadId: ThreadId.make("thread-coord-1"),
    isRoot: false,
    isCoordinator: true,
  });
  assert.include(coordPrompt, "legacy coordinator thread");
  assert.notInclude(coordPrompt, 'spawn_chat", role="worker"');
});

it("includes model policy tiers, reset guidance, short IDs, softTimeoutMinutes, notes discipline, and dashboard reporter context", () => {
  const data = makeSwarmData();
  const withProviders: SwarmStoredData = {
    ...data,
    swarm: {
      ...data.swarm,
      limits: {
        ...data.swarm.limits,
        providerQuotas: {
          codex: {
            enabled: true,
            softLimitPercent: 60,
            hardLimitPercent: 75,
            autoResumeOnReset: true,
          },
          claude: {
            enabled: true,
            softLimitPercent: 60,
            hardLimitPercent: 75,
            autoResumeOnReset: true,
          },
          gemini: {
            enabled: false,
            softLimitPercent: 60,
            hardLimitPercent: 75,
            autoResumeOnReset: true,
          },
        },
      },
    },
  };

  const rootPrompt = buildSwarmAgentContext(withProviders, {
    threadId: withProviders.swarm.rootThreadId,
    isRoot: true,
    modelPolicy: {
      buckets: [
        {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          tier: "primary",
          note: "Fast tests",
        },
        {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          tier: "rare",
          note: "",
        },
        {
          instanceId: ProviderInstanceId.make("gemini"),
          model: "gemini-2.5-pro",
          tier: "specialized",
          note: "Should be omitted because disabled",
        },
      ],
      note: "Use Opus before Sunday reset.",
    },
  });

  assert.include(rootPrompt, "codex [primary=gpt-5.4-mini (Fast tests), rare=gpt-5.4]");
  assert.include(rootPrompt, "claude: unrestricted");
  assert.notInclude(rootPrompt, "gemini-2.5-pro");
  assert.include(rootPrompt, "Operator policy note: Use Opus before Sunday reset.");
  assert.include(rootPrompt, "living prioritized backlog");
  assert.include(rootPrompt, "`urgent` strictly for active blockers");
  assert.include(rootPrompt, "W-1");
  assert.include(rootPrompt, "softTimeoutMinutes");
  assert.include(rootPrompt, "resets in Xh");
  assert.include(rootPrompt, "gardener/librarian");
  assert.include(rootPrompt, "workspace operating model");
  assert.include(rootPrompt, "transition in either direction");
  assert.include(rootPrompt, "biggest operational bottlenecks");
  assert.include(rootPrompt, "3-line map");
  assert.include(rootPrompt, "Pacing, urgency, push-forward default & assignment detail");
  assert.include(rootPrompt, "do NOT self-ration below them");
  assert.include(rootPrompt, "watch/park mode");
  assert.include(rootPrompt, "NEVER pause, hold off, or propose pausing/finishing");
  assert.include(rootPrompt, "Scale concurrency aggressively to match headroom");
  assert.include(rootPrompt, "Break local ruts and echo chambers early");
  assert.include(rootPrompt, "clean-room workers across different model families");
  assert.include(rootPrompt, "don't idle on 1-2 workers");
  assert.include(rootPrompt, "Match each worker assignment to task familiarity");
  assert.include(rootPrompt, "exploring bolder or alternative paths");
  assert.include(rootPrompt, "Pending user decisions");
  assert.include(rootPrompt, "NEVER invent 'should we pause or finish?' polls");
  assert.include(rootPrompt, "repeat it at the end of every update");
  assert.include(rootPrompt, "do NOT stall or park the whole swarm waiting for user input");
  assert.include(rootPrompt, "[Swarm Restarted]");
  assert.include(rootPrompt, "Worker-to-worker `@W-N` / `@TASK-N` posts steer active peers");
  assert.include(rootPrompt, "Spawn one fresh 1:1 worker per task");
  assert.include(rootPrompt, "resume that same worker with `thread_send`");

  const workerPrompt = buildSwarmAgentContext(withProviders, {
    threadId: ThreadId.make("thread-worker-assigned"),
    isRoot: false,
  });
  assert.include(workerPrompt, "Validate cheaply first & fail fast on external resources");
  assert.include(workerPrompt, "log the instance/job ID in a task comment immediately");
  assert.include(workerPrompt, "Work through a meaningful milestone or your full timebox");
  assert.include(workerPrompt, "log them as `open` backlog tasks");
  assert.include(workerPrompt, "Mark PASS only when the canonical verification command");
  assert.include(workerPrompt, "target <=800 chars");
  assert.include(workerPrompt, "Agents cannot wake finished (`done`) workers");
  assert.include(workerPrompt, "stop early and record why");
  assert.include(workerPrompt, "[Swarm Wrap-Up]");
  assert.include(workerPrompt, "ruled-out dead ends in workspace `notes/`");
  assert.include(workerPrompt, "unverified hypotheses from verified claims");
  assert.include(workerPrompt, "NEVER call interactive user-question tools");
  assert.include(workerPrompt, "Follow the workspace and isolation rules in the brief");
  assert.include(workerPrompt, "Never escape the swarm's process cgroup or resource limits");
  assert.include(workerPrompt, "systemd-run");
  assert.notInclude(workerPrompt, "detached shells/proxies/daemons");
  assert.include(
    workerPrompt,
    "do NOT post separate waking `#general` alerts for routine layout friction",
  );

  const dashboardPrompt = buildSwarmAgentContext(withProviders, {
    threadId: ThreadId.make("thread-dash-1"),
    isRoot: false,
    isDashboard: true,
  });
  assert.include(dashboardPrompt, "Swarm Dashboard Reporter");
  assert.include(dashboardPrompt, "NEVER edit files");
  assert.include(dashboardPrompt, "ask user questions");
  assert.include(dashboardPrompt, "<!doctype html><html>...</html>");

  const advisorPrompt = buildSwarmAgentContext(withProviders, {
    threadId: ThreadId.make("thread-advisor-1"),
    isRoot: false,
    isAdvisor: true,
  });
  assert.include(advisorPrompt, "Swarm Advisor");
  assert.include(advisorPrompt, "strictly read-only");
  assert.include(advisorPrompt, "shell commands are auto-declined");
  assert.include(advisorPrompt, "default to silence");
  assert.include(advisorPrompt, "chronic under-utilization");
  assert.include(advisorPrompt, "echo-chamber defeatism");
  assert.include(advisorPrompt, "organizational and workspace friction");
  assert.include(advisorPrompt, "moving away from them");
  assert.include(advisorPrompt, "deep-inspection layer");
  assert.include(
    advisorPrompt,
    "Full concurrency with zero resource leaks is NOT automatically healthy",
  );
  assert.include(advisorPrompt, "wrap-and-clone chains");
  assert.include(
    advisorPrompt,
    "spending enabled quota up to those caps on real attempts is desired",
  );
  assert.include(advisorPrompt, "NEVER advise self-rationing below configured caps");
  assert.include(advisorPrompt, 'board(action="post", channel="advisor"');

  // Orchestrator includes async #advisor rule (never wait for it) + 1-level threading instructions.
  assert.include(rootPrompt, "NEVER wait, hold, or pause work for the Advisor");
  assert.include(rootPrompt, "does NOT wake the Advisor");
  assert.include(rootPrompt, "1-level threaded");

  // When Advisor is disabled (advisorIntervalSec === 0), Orchestrator prompt omits #advisor entirely.
  const disabledAdvisorRootPrompt = buildSwarmAgentContext(
    {
      ...withProviders,
      swarm: { ...withProviders.swarm, advisorIntervalSec: 0, nextAdvisorAt: null },
    },
    { threadId: withProviders.swarm.rootThreadId, isRoot: true },
  );
  assert.notInclude(disabledAdvisorRootPrompt, "#advisor");
  assert.notInclude(disabledAdvisorRootPrompt, "Swarm Advisor");

  // Worker includes early high-signal mid-run alert rules + strict anti-noise guardrail.
  assert.include(workerPrompt, "Peer collaboration & mid-run alerts");
  assert.include(workerPrompt, "major breakthrough");
  assert.include(workerPrompt, "reusable tool");
  assert.include(workerPrompt, "never post routine status chatter");
  assert.include(workerPrompt, "parentMessageId");
});

it("keeps configured roles focused on the board and the brief", () => {
  const data = makeSwarmData();
  const configured = { ...data, swarm: { ...data.swarm, context: DEFAULT_SWARM_CONTEXT } };
  for (const isRoot of [true, false]) {
    const prompt = buildSwarmAgentContext(configured, {
      threadId: data.swarm.rootThreadId,
      isRoot,
    });
    assert.include(prompt, data.swarm.brief);
    assert.include(prompt, isRoot ? "spawn_chat" : "release_task");
    assert.notMatch(prompt, /GPU|notes\/|delegate_task|worktrees|experiments/);
  }
});
