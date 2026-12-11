import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_DEFAULTS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  SWARM_ADVISOR_TAG,
  SWARM_COORDINATOR_TAG,
  SwarmId,
  ThreadId,
  defaultSwarmLimits,
  swarmDepthTag,
  swarmTagForId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as SwarmRuntimeService from "../../../swarm/SwarmRuntimeService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as SwarmHandlers from "./handlers.ts";
import { SwarmToolkit } from "./tools.ts";

const swarmId = SwarmId.make("swarm-mcp-1");
const rootThreadId = ThreadId.make("thread-root-mcp");

const handlersWith = (
  runtime: Partial<SwarmRuntimeService.SwarmRuntimeService["Service"]>,
  scope: Partial<McpInvocationContext.McpInvocationScope> = {},
  shellTagsByThreadId: Record<string, ReadonlyArray<string>> = {},
) =>
  McpToolAccess.HandlersLayer.layer(SwarmHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeCrypto.layer,
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed(
              id === rootThreadId
                ? {
                    ...McpToolAccessTestkit.liveThreadShell(id),
                    projectId: ProjectId.make("proj-1"),
                    tags: shellTagsByThreadId[id] ?? ["swarm:root", swarmTagForId(swarmId)],
                  }
                : {
                    ...McpToolAccessTestkit.liveThreadShell(id),
                    projectId: ProjectId.make("proj-1"),
                    lineage: {
                      parentThreadId: rootThreadId,
                      relationshipToParent: "subagent",
                      rootThreadId,
                    },
                    tags: shellTagsByThreadId[id] ?? [swarmTagForId(swarmId)],
                  },
            ),
        }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:swarm"),
          requestNamespace: "thread:root",
          thread: {
            threadId: rootThreadId,
            providerSessionId: "session-root",
            providerInstanceId: "codex" as never,
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          ...scope,
        }),
        Layer.mock(SwarmRuntimeService.SwarmRuntimeService)({
          resolveSwarmChatThreadId: (_swarmId, identifier) =>
            Effect.succeed(ThreadId.make(identifier)),
          ...runtime,
        }),
      ),
    ),
  );

it.effect(
  "defaults swarmId from caller thread tag and lets orchestrator spawn chats + post on board",
  () =>
    Effect.gen(function* () {
      const spawnResultCalls: Array<unknown> = [];
      const briefCalls: Array<unknown> = [];
      const postCalls: Array<unknown> = [];
      const channelCalls: Array<unknown> = [];

      yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        yield* toolkit
          .handle("t3_swarm", {
            action: "spawn_chat",
            title: "Auditor",
            prompt: "Audit routes",
            taskId: "SWM-1",
          })
          .pipe(Stream.unwrap, Stream.runCollect);

        yield* toolkit
          .handle("t3_swarm", {
            action: "update_brief",
            brief: "Focus on API auth routes first.",
          })
          .pipe(Stream.unwrap, Stream.runCollect);

        yield* toolkit
          .handle("t3_board", {
            action: "create_channel",
            name: "backend",
            description: "Backend API & auth work",
          })
          .pipe(Stream.unwrap, Stream.runCollect);

        yield* toolkit
          .handle("t3_board", {
            action: "post",
            channel: "#general",
            body: "Kicked off Auditor chat.",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
      }).pipe(
        Effect.provide(
          handlersWith({
            getSnapshotByRootThread: () =>
              Effect.succeedSome({
                swarm: {
                  id: swarmId,
                  rootThreadId,
                  projectId: ProjectId.make("proj-1"),
                  title: "MCP Swarm",
                  brief: "",
                  status: "running",
                  limits: defaultSwarmLimits(),
                  heartbeatIntervalSec: 180,
                  nextHeartbeatAt: null,
                  pausedProviders: {},
                  completionSummary: null,
                  dashboardHtml: null,
                  dashboardUpdatedAt: null,
                  dashboardUpdateCount: 0,
                  createdAt: "2026-01-03T12:00:00.000Z" as never,
                  updatedAt: "2026-01-03T12:00:00.000Z" as never,
                },
                channels: [],
                messages: [],
                tasks: [],
                comments: [],
                chats: [],
                quotas: [],
                compute: {
                  cpuPercent: 10,
                  memoryPercent: 20,
                  cpuCount: 8,
                  totalMemoryBytes: 16_000_000_000,
                  availableMemoryBytes: 12_000_000_000,
                  maxCpuPercent: 50,
                  maxMemoryPercent: 50,
                  sliceName: null,
                  linuxCgroupActive: false,
                },
                samples: [],
              }),
            spawnSwarmChat: (input) =>
              Effect.sync(() => {
                spawnResultCalls.push(input);
                return {
                  threadId: ThreadId.make("thread-child-mcp"),
                  workerKey: "W-1",
                  title: input.title,
                  branch: "main",
                  worktreePath: null,
                  taskKey: "SWM-1",
                  role: "worker" as const,
                  depth: 1,
                };
              }),
            updateBrief: (input) =>
              Effect.sync(() => {
                briefCalls.push(input);
                return {
                  swarm: {
                    id: swarmId,
                    rootThreadId,
                    projectId: ProjectId.make("proj-1"),
                    title: "MCP Swarm",
                    brief: input.brief,
                    status: "running",
                    limits: defaultSwarmLimits(),
                    heartbeatIntervalSec: 180,
                    nextHeartbeatAt: null,
                    pausedProviders: {},
                    completionSummary: null,
                    dashboardHtml: null,
                    dashboardUpdatedAt: null,
                    dashboardUpdateCount: 0,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                    updatedAt: "2026-01-03T12:00:00.000Z" as never,
                  },
                  channels: [],
                  messages: [],
                  tasks: [],
                  comments: [],
                  chats: [],
                  quotas: [],
                  compute: {
                    cpuPercent: 10,
                    memoryPercent: 20,
                    cpuCount: 8,
                    totalMemoryBytes: 16_000_000_000,
                    availableMemoryBytes: 12_000_000_000,
                    maxCpuPercent: 50,
                    maxMemoryPercent: 50,
                    sliceName: null,
                    linuxCgroupActive: false,
                  },
                  samples: [],
                };
              }),
            createChannel: (input) =>
              Effect.sync(() => {
                channelCalls.push(input);
                return {
                  id: "ch-backend",
                  swarmId: input.swarmId,
                  name: input.name,
                  description: input.description ?? null,
                  createdAt: "2026-01-03T12:00:00.000Z" as never,
                };
              }),
            postMessageWithDelivery: (input) =>
              Effect.sync(() => {
                postCalls.push(input);
                return {
                  message: {
                    id: "msg-1",
                    swarmId: input.swarmId,
                    channelId: input.channelId,
                    parentMessageId: null,
                    authorThreadId: input.authorThreadId ?? null,
                    authorLabel: input.authorLabel ?? "Orchestrator",
                    body: input.body,
                    notify: true,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                  },
                  deliveryNote: "Not woken: @W-3 (finished; check notes/ or thread_read).",
                };
              }),
          }),
        ),
      );

      expect(spawnResultCalls).toHaveLength(1);
      expect((spawnResultCalls[0] as { swarmId: SwarmId }).swarmId).toBe(swarmId);
      expect(briefCalls).toEqual([{ swarmId, brief: "Focus on API auth routes first." }]);
      expect(channelCalls).toHaveLength(1);
      expect(channelCalls[0]).toMatchObject({
        swarmId,
        name: "backend",
        description: "Backend API & auth work",
      });
      expect(postCalls).toHaveLength(1);
      expect((postCalls[0] as { authorLabel: string }).authorLabel).toBe("Orchestrator");
    }),
);

it.effect(
  "blocks subagent swarm chats from spawning new chats while letting them claim board tasks",
  () =>
    Effect.gen(function* () {
      const claimed: Array<unknown> = [];
      const childId = ThreadId.make("thread-child-mcp");

      const results = yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        const denySpawn = yield* toolkit
          .handle("t3_swarm", {
            action: "spawn_chat",
            title: "Unauthorized",
            prompt: "Should fail",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const denyBrief = yield* toolkit
          .handle("t3_swarm", {
            action: "update_brief",
            brief: "Unauthorized overwrite",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const claimOk = yield* toolkit
          .handle("t3_board", {
            action: "claim_task",
            taskId: "SWM-1",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        return { denySpawn, denyBrief, claimOk };
      }).pipe(
        Effect.provide(
          handlersWith(
            {
              claimTask: (input) =>
                Effect.sync(() => {
                  claimed.push(input);
                  return {
                    id: "task-1",
                    swarmId: input.swarmId,
                    key: "SWM-1",
                    title: "Task",
                    description: "",
                    status: "in_progress",
                    priority: "medium",
                    labels: [],
                    assigneeThreadId: ThreadId.make(input.threadId),
                    leaseExpiresAt: "2026-01-03T12:05:00.000Z" as never,
                    claimEpoch: 1,
                    branchName: null,
                    worktreePath: null,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                    updatedAt: "2026-01-03T12:00:00.000Z" as never,
                  };
                }),
            },
            {
              thread: {
                threadId: childId,
                providerSessionId: "session-child",
                providerInstanceId: "codex" as never,
                subagent: true,
              },
            },
          ),
        ),
      );

      const denyResult = Array.from(results.denySpawn).at(-1) as {
        readonly isFailure?: boolean;
        readonly result: { readonly code?: string };
      };
      expect(denyResult.isFailure).toBe(true);
      expect(denyResult.result).toMatchObject({ code: "capability_denied" });
      const denyBriefResult = Array.from(results.denyBrief).at(-1) as {
        readonly isFailure?: boolean;
        readonly result: { readonly code?: string };
      };
      expect(denyBriefResult.isFailure).toBe(true);
      expect(denyBriefResult.result).toMatchObject({ code: "capability_denied" });
      expect(claimed).toHaveLength(1);
      expect((claimed[0] as { threadId: ThreadId }).threadId).toBe(childId);
    }),
);

it.effect(
  "caps settled chats in swarm status by default, supports optional prompt + reset_session, and delegates board read pagination",
  () =>
    Effect.gen(function* () {
      const readCalls: Array<unknown> = [];
      const spawnCalls: Array<unknown> = [];
      const controlCalls: Array<unknown> = [];

      const baseSwarm = {
        id: swarmId,
        rootThreadId,
        projectId: ProjectId.make("proj-1"),
        title: "MCP Swarm",
        brief: "",
        status: "running" as const,
        limits: defaultSwarmLimits(),
        heartbeatIntervalSec: 180,
        nextHeartbeatAt: null,
        pausedProviders: {},
        completionSummary: null,
        dashboardHtml: null,
        dashboardUpdatedAt: null,
        dashboardUpdateCount: 0,
        createdAt: "2026-01-03T12:00:00.000Z" as never,
        updatedAt: "2026-01-03T12:00:00.000Z" as never,
      };
      const makeChat = (
        idx: number,
        opts: {
          isOrchestrator?: boolean;
          role?: "orchestrator" | "coordinator" | "worker";
          status?: string;
          updatedMin?: string;
        },
      ) => ({
        threadId: ThreadId.make(`thread-c-${idx}`),
        title: `Chat ${idx}`,
        isOrchestrator: opts.isOrchestrator ?? false,
        role: opts.role ?? (opts.isOrchestrator ? "orchestrator" : "worker"),
        depth: opts.isOrchestrator ? 0 : 1,
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
        modelLabel: "GPT-5",
        status: opts.status ?? "idle",
        branch: null,
        worktreePath: null,
        updatedAt: `2026-01-03T12:${opts.updatedMin ?? String(idx).padStart(2, "0")}:00.000Z`,
      });
      const chats = [
        makeChat(0, {
          isOrchestrator: true,
          role: "orchestrator",
          status: "running",
          updatedMin: "00",
        }),
        makeChat(1, { role: "coordinator", status: "idle", updatedMin: "01" }),
        makeChat(2, { status: "running", updatedMin: "02" }),
        ...Array.from({ length: 12 }, (_, i) =>
          makeChat(10 + i, { status: "completed", updatedMin: String(10 + i).padStart(2, "0") }),
        ),
      ];

      const results = yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        const statusDefault = yield* toolkit
          .handle("t3_swarm", { action: "status" })
          .pipe(Stream.unwrap, Stream.runCollect);
        const statusAll = yield* toolkit
          .handle("t3_swarm", { action: "status", includeSettledChats: true })
          .pipe(Stream.unwrap, Stream.runCollect);
        yield* toolkit
          .handle("t3_swarm", { action: "spawn_chat", title: "Task Only", taskId: "SWM-1" })
          .pipe(Stream.unwrap, Stream.runCollect);
        yield* toolkit
          .handle("t3_swarm", { action: "control", controlAction: "reset_session" })
          .pipe(Stream.unwrap, Stream.runCollect);
        const boardRead = yield* toolkit
          .handle("t3_board", {
            action: "read",
            channel: "general",
            limit: 10,
            since: "2026-01-03T12:00:00.000Z",
            includeDescriptions: true,
            full: true,
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        return { statusDefault, statusAll, boardRead };
      }).pipe(
        Effect.provide(
          handlersWith({
            getSnapshot: () =>
              Effect.succeed({
                swarm: baseSwarm,
                channels: [],
                messages: [],
                tasks: [],
                comments: [],
                chats,
                quotas: [],
                compute: {
                  cpuPercent: 10,
                  memoryPercent: 20,
                  cpuCount: 8,
                  totalMemoryBytes: 16_000_000_000,
                  availableMemoryBytes: 12_000_000_000,
                  maxCpuPercent: 50,
                  maxMemoryPercent: 50,
                  sliceName: null,
                  linuxCgroupActive: false,
                },
                samples: [],
              }),
            spawnSwarmChat: (input) =>
              Effect.sync(() => {
                spawnCalls.push(input);
                return {
                  threadId: ThreadId.make("thread-child-taskonly"),
                  workerKey: "W-1",
                  title: input.title,
                  branch: null,
                  worktreePath: null,
                  taskKey: "SWM-1",
                  role: "worker" as const,
                  depth: 1,
                };
              }),
            control: (input) =>
              Effect.sync(() => {
                controlCalls.push(input);
                return {
                  swarm: baseSwarm,
                  channels: [],
                  messages: [],
                  tasks: [],
                  comments: [],
                  chats: [],
                  quotas: [],
                  compute: {
                    cpuPercent: 10,
                    memoryPercent: 20,
                    cpuCount: 8,
                    totalMemoryBytes: 16_000_000_000,
                    availableMemoryBytes: 12_000_000_000,
                    maxCpuPercent: 50,
                    maxMemoryPercent: 50,
                    sliceName: null,
                    linuxCgroupActive: false,
                  },
                  samples: [],
                };
              }),
            readBoard: (input) =>
              Effect.sync(() => {
                readCalls.push(input);
                return { channels: [], messages: [], totalTaskCount: 5, hasMore: true };
              }),
          }),
        ),
      );

      const defaultPayload = Array.from(results.statusDefault).at(-1) as {
        readonly result: {
          readonly chats: ReadonlyArray<{ threadId: string }>;
          readonly totalChatCount: number;
        };
      };
      expect(defaultPayload.result.totalChatCount).toBe(15);
      // 3 pinned (orchestrator + coordinator + running) + 10 newest settled = 13 chats
      expect(defaultPayload.result.chats).toHaveLength(13);
      expect(defaultPayload.result.chats.some((c) => c.threadId === "thread-c-10")).toBe(false);
      expect(defaultPayload.result.chats.some((c) => c.threadId === "thread-c-21")).toBe(true);

      const allPayload = Array.from(results.statusAll).at(-1) as {
        readonly result: {
          readonly chats: ReadonlyArray<unknown>;
          readonly totalChatCount: number;
        };
      };
      expect(allPayload.result.chats).toHaveLength(15);

      expect(spawnCalls).toHaveLength(1);
      expect(spawnCalls[0]).toMatchObject({ taskId: "SWM-1", callerDepth: 0 });
      expect(controlCalls).toEqual([{ swarmId, action: "reset_session" }]);
      expect(readCalls).toEqual([
        {
          swarmId,
          channel: "general",
          limit: 10,
          since: "2026-01-03T12:00:00.000Z",
          includeDescriptions: true,
          full: true,
        },
      ]);
      const readPayload = Array.from(results.boardRead).at(-1) as {
        readonly result: { readonly totalTaskCount: number; readonly hasMore: boolean };
      };
      expect(readPayload.result.totalTaskCount).toBe(5);
      expect(readPayload.result.hasMore).toBe(true);
    }),
);

it.effect(
  "allows depth-1 coordinators to spawn leaf workers & assign tasks, restricts nested coordinators, and lets workers use locks & subscriptions",
  () =>
    Effect.gen(function* () {
      const coordId = ThreadId.make("thread-coord-1");
      const workerId = ThreadId.make("thread-worker-1");
      const coordSpawns: Array<unknown> = [];
      const assigns: Array<unknown> = [];
      const lockOps: Array<unknown> = [];
      const subOps: Array<unknown> = [];

      const coordResults = yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        const spawnOk = yield* toolkit
          .handle("t3_swarm", {
            action: "spawn_chat",
            title: "Leaf Worker",
            prompt: "Do scoped subtask",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const denyNestedCoord = yield* toolkit
          .handle("t3_swarm", {
            action: "spawn_chat",
            title: "Nested Coord",
            prompt: "Should be denied",
            role: "coordinator",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const denyControl = yield* toolkit
          .handle("t3_swarm", {
            action: "control",
            controlAction: "stop",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const assignOk = yield* toolkit
          .handle("t3_board", {
            action: "assign_task",
            taskId: "SWM-3",
            assigneeThreadId: workerId,
            note: "Reuse worker",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        return { spawnOk, denyNestedCoord, denyControl, assignOk };
      }).pipe(
        Effect.provide(
          handlersWith(
            {
              spawnSwarmChat: (input) =>
                Effect.sync(() => {
                  coordSpawns.push(input);
                  return {
                    threadId: workerId,
                    workerKey: "W-1",
                    title: input.title,
                    branch: null,
                    worktreePath: null,
                    taskKey: null,
                    role: "worker" as const,
                    depth: 2,
                  };
                }),
              assignTask: (input) =>
                Effect.sync(() => {
                  assigns.push(input);
                  return {
                    id: "task-3",
                    swarmId: input.swarmId,
                    key: "SWM-3",
                    title: "Reused task",
                    description: "",
                    status: "in_progress",
                    priority: "medium",
                    labels: [],
                    assigneeThreadId: ThreadId.make(input.threadId),
                    leaseExpiresAt: "2026-01-03T12:05:00.000Z" as never,
                    claimEpoch: 1,
                    branchName: null,
                    worktreePath: null,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                    updatedAt: "2026-01-03T12:00:00.000Z" as never,
                  };
                }),
            },
            {
              thread: {
                threadId: coordId,
                providerSessionId: "session-coord",
                providerInstanceId: "codex" as never,
                subagent: true,
              },
            },
            {
              [coordId]: [SWARM_COORDINATOR_TAG, swarmDepthTag(1), swarmTagForId(swarmId)],
            },
          ),
        ),
      );

      expect(coordSpawns).toHaveLength(1);
      expect(coordSpawns[0]).toMatchObject({ role: "worker", callerDepth: 1 });
      expect(
        (
          Array.from(coordResults.denyNestedCoord).at(-1) as {
            readonly isFailure?: boolean;
            readonly result: { readonly code?: string };
          }
        ).result,
      ).toMatchObject({
        code: "capability_denied",
      });
      expect(
        (
          Array.from(coordResults.denyControl).at(-1) as {
            readonly isFailure?: boolean;
            readonly result: { readonly code?: string };
          }
        ).result,
      ).toMatchObject({
        code: "capability_denied",
      });
      expect(assigns).toEqual([
        { swarmId, taskId: "SWM-3", threadId: workerId, note: "Reuse worker" },
      ]);

      const workerResults = yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        const denyAssign = yield* toolkit
          .handle("t3_board", {
            action: "assign_task",
            taskId: "SWM-3",
            assigneeThreadId: workerId,
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const subOk = yield* toolkit
          .handle("t3_board", {
            action: "subscribe",
            kind: "channel",
            target: "arch",
            mode: "mentions",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const unsubOk = yield* toolkit
          .handle("t3_board", {
            action: "unsubscribe",
            kind: "channel",
            target: "arch",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const acqOk = yield* toolkit
          .handle("t3_board", {
            action: "acquire_lock",
            resource: "docker-db",
            reason: "DB migration",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const relOk = yield* toolkit
          .handle("t3_board", {
            action: "release_lock",
            resource: "docker-db",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        return { denyAssign, subOk, unsubOk, acqOk, relOk };
      }).pipe(
        Effect.provide(
          handlersWith(
            {
              subscribeBoard: (input) =>
                Effect.sync(() => {
                  subOps.push(input);
                  return {
                    id: "sub-1",
                    swarmId: input.swarmId,
                    threadId: input.threadId,
                    kind: input.kind,
                    target: input.target,
                    mode: input.mode ?? "all",
                    oneShot: input.oneShot ?? false,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                  };
                }),
              unsubscribeBoard: () => Effect.succeed(1),
              acquireLock: (input) =>
                Effect.sync(() => {
                  lockOps.push(input);
                  return {
                    acquired: true,
                    queued: false,
                    lock: {
                      swarmId: input.swarmId,
                      resource: input.resource,
                      holderThreadId: input.threadId,
                      holderLabel: input.label,
                      reason: input.reason ?? "",
                      leaseExpiresAt: "2026-01-03T12:05:00.000Z" as never,
                      waiters: [],
                      acquiredAt: "2026-01-03T12:00:00.000Z" as never,
                      updatedAt: "2026-01-03T12:00:00.000Z" as never,
                    },
                  };
                }),
              releaseLock: () =>
                Effect.succeed({
                  resource: "docker-db",
                  released: true,
                  grantedTo: null,
                  lock: null,
                }),
            },
            {
              thread: {
                threadId: workerId,
                providerSessionId: "session-worker",
                providerInstanceId: "codex" as never,
                subagent: true,
              },
            },
          ),
        ),
      );

      expect(
        (
          Array.from(workerResults.denyAssign).at(-1) as {
            readonly isFailure?: boolean;
            readonly result: { readonly code?: string };
          }
        ).result,
      ).toMatchObject({
        code: "capability_denied",
      });
      expect(subOps).toHaveLength(1);
      expect(lockOps[0]).toMatchObject({
        resource: "docker-db",
        threadId: workerId,
        reason: "DB migration",
      });
      expect(
        (
          Array.from(workerResults.unsubOk).at(-1) as {
            readonly result: { readonly removedCount: number };
          }
        ).result.removedCount,
      ).toBe(1);
      expect(
        (
          Array.from(workerResults.relOk).at(-1) as {
            readonly result: { readonly released: boolean };
          }
        ).result.released,
      ).toBe(true);
    }),
);

it.effect(
  "exposes workerKey, filtered modelPolicy on status, softTimeoutMinutes on tasks, and resolves short worker IDs",
  () =>
    Effect.gen(function* () {
      const workerId = ThreadId.make("thread-worker-short-1");
      const createdInputs: Array<unknown> = [];
      const updatedInputs: Array<unknown> = [];
      const assignedInputs: Array<unknown> = [];
      const baseSwarm = {
        id: swarmId,
        rootThreadId,
        projectId: ProjectId.make("proj-1"),
        title: "MCP Swarm v2.1",
        brief: "",
        status: "running" as const,
        limits: {
          ...defaultSwarmLimits(),
          providerQuotas: {
            codex: {
              enabled: true,
              softLimitPercent: 60,
              hardLimitPercent: 75,
              autoResumeOnReset: true,
            },
            claude: {
              enabled: false,
              softLimitPercent: 60,
              hardLimitPercent: 75,
              autoResumeOnReset: true,
            },
          },
        },
        heartbeatIntervalSec: 180,
        nextHeartbeatAt: null,
        pausedProviders: {},
        completionSummary: null,
        dashboardHtml: null,
        dashboardUpdatedAt: null,
        dashboardUpdateCount: 0,
        createdAt: "2026-01-03T12:00:00.000Z" as never,
        updatedAt: "2026-01-03T12:00:00.000Z" as never,
      };

      const res = yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        const spawned = yield* toolkit
          .handle("t3_swarm", {
            action: "spawn_chat",
            title: "Worker One",
            prompt: "Run checks",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const status = yield* toolkit
          .handle("t3_swarm", { action: "status" })
          .pipe(Stream.unwrap, Stream.runCollect);
        yield* toolkit
          .handle("t3_board", {
            action: "create_task",
            title: "Timeboxed task",
            softTimeoutMinutes: 15,
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        yield* toolkit
          .handle("t3_board", {
            action: "update_task",
            taskId: "SWM-1",
            assigneeThreadId: "W-1",
            softTimeoutMinutes: 25,
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        yield* toolkit
          .handle("t3_board", {
            action: "assign_task",
            taskId: "SWM-1",
            assigneeThreadId: "W-1",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        return { spawned, status };
      }).pipe(
        Effect.provide(
          Layer.merge(
            handlersWith({
              resolveSwarmChatThreadId: (_id, identifier) =>
                identifier === "W-1" ? Effect.succeed(workerId) : Effect.die("unexpected id"),
              spawnSwarmChat: (input) =>
                Effect.succeed({
                  threadId: workerId,
                  workerKey: "W-1",
                  title: input.title,
                  branch: null,
                  worktreePath: null,
                  taskKey: null,
                  role: "worker" as const,
                  depth: 1,
                }),
              getSnapshot: () =>
                Effect.succeed({
                  swarm: baseSwarm,
                  channels: [],
                  messages: [],
                  tasks: [],
                  comments: [],
                  chats: [],
                  quotas: [],
                  compute: {
                    cpuPercent: 10,
                    memoryPercent: 20,
                    cpuCount: 8,
                    totalMemoryBytes: 16_000_000_000,
                    availableMemoryBytes: 12_000_000_000,
                    maxCpuPercent: 50,
                    maxMemoryPercent: 50,
                    sliceName: null,
                    linuxCgroupActive: false,
                  },
                  samples: [],
                }),
              createTask: (input) =>
                Effect.sync(() => {
                  createdInputs.push(input);
                  return {
                    id: "task-1",
                    swarmId: input.swarmId,
                    key: "SWM-1",
                    title: input.title,
                    description: "",
                    status: "open" as const,
                    priority: "medium" as const,
                    labels: [],
                    assigneeThreadId: null,
                    leaseExpiresAt: null,
                    claimEpoch: 0,
                    branchName: null,
                    worktreePath: null,
                    softTimeoutMinutes: input.softTimeoutMinutes ?? null,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                    updatedAt: "2026-01-03T12:00:00.000Z" as never,
                  };
                }),
              updateTask: (input) =>
                Effect.sync(() => {
                  updatedInputs.push(input);
                  return {
                    id: "task-1",
                    swarmId: input.swarmId,
                    key: "SWM-1",
                    title: "Timeboxed task",
                    description: "",
                    status: "open" as const,
                    priority: "medium" as const,
                    labels: [],
                    assigneeThreadId: input.assigneeThreadId ?? null,
                    leaseExpiresAt: null,
                    claimEpoch: 0,
                    branchName: null,
                    worktreePath: null,
                    softTimeoutMinutes: input.softTimeoutMinutes ?? null,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                    updatedAt: "2026-01-03T12:00:00.000Z" as never,
                  };
                }),
              assignTask: (input) =>
                Effect.sync(() => {
                  assignedInputs.push(input);
                  return {
                    id: "task-1",
                    swarmId: input.swarmId,
                    key: "SWM-1",
                    title: "Timeboxed task",
                    description: "",
                    status: "in_progress" as const,
                    priority: "medium" as const,
                    labels: [],
                    assigneeThreadId: workerId,
                    leaseExpiresAt: "2026-01-03T12:05:00.000Z" as never,
                    claimEpoch: 1,
                    branchName: null,
                    worktreePath: null,
                    createdAt: "2026-01-03T12:00:00.000Z" as never,
                    updatedAt: "2026-01-03T12:00:00.000Z" as never,
                  };
                }),
            }),
            ServerSettings.layerTest({
              swarmDefaults: {
                ...DEFAULT_SWARM_DEFAULTS,
                modelBuckets: [
                  {
                    instanceId: ProviderInstanceId.make("codex"),
                    model: "gpt-5.4-mini",
                    tier: "primary",
                    note: "Default worker",
                  },
                  {
                    instanceId: ProviderInstanceId.make("claude"),
                    model: "claude-opus",
                    tier: "rare",
                    note: "Disabled in this swarm",
                  },
                ],
                modelPolicyNote: "Prefer primary for routine fixes.",
              },
            }),
          ),
        ),
      );

      const spawnOut = Array.from(res.spawned).at(-1) as {
        readonly result: { readonly spawned?: { readonly workerKey?: string } };
      };
      expect(spawnOut.result.spawned?.workerKey).toBe("W-1");

      const statusOut = Array.from(res.status).at(-1) as {
        readonly result: {
          readonly modelPolicy?: {
            readonly buckets: ReadonlyArray<{
              readonly instanceId: string;
              readonly model: string;
            }>;
            readonly note: string;
          };
        };
      };
      expect(statusOut.result.modelPolicy?.buckets).toHaveLength(1);
      expect(statusOut.result.modelPolicy?.buckets[0]?.instanceId).toBe("codex");
      expect(statusOut.result.modelPolicy?.note).toBe("Prefer primary for routine fixes.");

      expect(createdInputs[0]).toMatchObject({ softTimeoutMinutes: 15 });
      expect(updatedInputs[0]).toMatchObject({
        assigneeThreadId: workerId,
        softTimeoutMinutes: 25,
      });
      expect(assignedInputs[0]).toMatchObject({ threadId: workerId });
    }),
);

it.effect(
  "enforces Swarm Advisor read-only MCP boundaries: allows reads and top-level #advisor posts, denies other channels and all other writes",
  () =>
    Effect.gen(function* () {
      const advisorThreadId = ThreadId.make("thread-advisor-mcp");
      const postCalls: Array<unknown> = [];
      const readCalls: Array<unknown> = [];

      const advisorLayer = handlersWith(
        {
          readBoard: (input) =>
            Effect.sync(() => {
              readCalls.push(input);
              return { channels: [], messages: [] };
            }),
          postMessageWithDelivery: (input) =>
            Effect.sync(() => {
              postCalls.push(input);
              return {
                message: {
                  id: "msg-adv-1",
                  swarmId: input.swarmId,
                  channelId: input.channelId,
                  parentMessageId: input.parentMessageId ?? null,
                  authorThreadId: input.authorThreadId ?? null,
                  authorLabel: input.authorLabel ?? "Advisor",
                  body: input.body,
                  notify: true,
                  createdAt: "2026-01-03T12:00:00.000Z" as never,
                },
              };
            }),
          getSnapshot: () =>
            Effect.succeed({
              swarm: {
                id: swarmId,
                rootThreadId,
                projectId: ProjectId.make("proj-1"),
                title: "MCP Swarm",
                brief: "",
                status: "running" as const,
                limits: defaultSwarmLimits(),
                heartbeatIntervalSec: 180,
                nextHeartbeatAt: null,
                pausedProviders: {},
                completionSummary: null,
                dashboardHtml: null,
                dashboardUpdatedAt: null,
                dashboardUpdateCount: 0,
                createdAt: "2026-01-03T12:00:00.000Z" as never,
                updatedAt: "2026-01-03T12:00:00.000Z" as never,
              },
              channels: [
                {
                  id: "ch-general",
                  swarmId,
                  name: "general",
                  description: null,
                  createdAt: "2026-01-03T12:00:00.000Z" as never,
                },
                {
                  id: "ch-advisor",
                  swarmId,
                  name: "advisor",
                  description: null,
                  createdAt: "2026-01-03T12:00:00.000Z" as never,
                },
              ],
              messages: [],
              tasks: [],
              comments: [],
              chats: [],
              quotas: [],
              compute: {
                cpuPercent: 10,
                memoryPercent: 20,
                cpuCount: 8,
                totalMemoryBytes: 16_000_000_000,
                availableMemoryBytes: 12_000_000_000,
                maxCpuPercent: 50,
                maxMemoryPercent: 50,
                sliceName: null,
                linuxCgroupActive: false,
              },
              samples: [],
            }),
        },
        {
          requestNamespace: "thread:advisor",
          thread: {
            threadId: advisorThreadId,
            providerSessionId: "session-advisor",
            providerInstanceId: "codex" as never,
            subagent: true,
          },
        },
        {
          [advisorThreadId]: [swarmTagForId(swarmId), SWARM_ADVISOR_TAG],
        },
      );

      const results = yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        const listSwarms = yield* toolkit
          .handle("t3_swarm", { action: "list" })
          .pipe(Stream.unwrap, Stream.runCollect);
        const readThread = yield* toolkit
          .handle("t3_board", { action: "read", parentMessageId: "msg-parent-1" })
          .pipe(Stream.unwrap, Stream.runCollect);
        const postAdvisor = yield* toolkit
          .handle("t3_board", {
            action: "post",
            channel: "advisor",
            body: "Consider simplifying the pipeline.",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const postGeneral = yield* toolkit
          .handle("t3_board", {
            action: "post",
            channel: "general",
            body: "Should be blocked",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const postOtherSwarm = yield* toolkit
          .handle("t3_board", {
            action: "post",
            swarmId: "swarm-other-999",
            channel: "advisor",
            body: "Cross-swarm post must be blocked",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const createTask = yield* toolkit
          .handle("t3_board", {
            action: "create_task",
            title: "Should be blocked",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const spawnChat = yield* toolkit
          .handle("t3_swarm", {
            action: "spawn_chat",
            title: "Should be blocked",
            prompt: "Do work",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        return {
          listSwarms,
          readThread,
          postAdvisor,
          postGeneral,
          postOtherSwarm,
          createTask,
          spawnChat,
        };
      }).pipe(Effect.provide(advisorLayer));

      const listedSwarms = (
        Array.from(results.listSwarms).at(-1) as {
          readonly result?: { readonly swarms?: ReadonlyArray<{ readonly id: string }> };
        }
      )?.result?.swarms;
      expect(listedSwarms?.map((s) => s.id)).toEqual([swarmId]);

      expect(readCalls[0]).toMatchObject({ parentMessageId: "msg-parent-1" });
      expect(postCalls).toHaveLength(1);
      expect(postCalls[0]).toMatchObject({
        channelId: "ch-advisor",
        exactChannelId: true,
        authorThreadId: advisorThreadId,
        authorLabel: "Advisor",
      });

      const extractCode = (chunk: Iterable<unknown>) =>
        (
          Array.from(chunk).at(-1) as {
            readonly isFailure?: boolean;
            readonly result?: { readonly code?: string };
          }
        )?.result?.code;
      expect(extractCode(results.postGeneral)).toBe("capability_denied");
      expect(extractCode(results.postOtherSwarm)).toBe("capability_denied");
      expect(extractCode(results.createTask)).toBe("capability_denied");
      expect(extractCode(results.spawnChat)).toBe("capability_denied");

      // Fail closed if the calling thread lookup fails in either McpToolAccess or the handler.
      let lookupCount = 0;
      const brokenLookupLayer = McpToolAccess.HandlersLayer.layer(SwarmHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.sync(() => {
                  lookupCount += 1;
                  // Let McpToolAccess see the live Advisor shell, then fail on the handler's lookup.
                  if (lookupCount === 1) {
                    return {
                      ...McpToolAccessTestkit.liveThreadShell(id),
                      projectId: ProjectId.make("proj-1"),
                      tags: [swarmTagForId(swarmId), SWARM_ADVISOR_TAG],
                    };
                  }
                  return null;
                }),
            }),
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:swarm"),
              requestNamespace: "thread:missing",
              thread: {
                threadId: advisorThreadId,
                providerSessionId: "session-advisor",
                providerInstanceId: "codex" as never,
                subagent: true,
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
            Layer.mock(SwarmRuntimeService.SwarmRuntimeService)({}),
          ),
        ),
      );
      const missingCallerResult = yield* Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        return yield* toolkit
          .handle("t3_board", {
            action: "post",
            swarmId,
            channel: "advisor",
            body: "Unverified caller must fail closed",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
      }).pipe(Effect.provide(brokenLookupLayer));
      expect(extractCode(missingCallerResult)).toBe("capability_denied");
    }),
);
