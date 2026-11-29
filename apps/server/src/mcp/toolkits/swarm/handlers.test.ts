import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SWARM_DEFAULTS,
  EnvironmentId,
  ProjectId,
  SwarmId,
  ThreadId,
  defaultSwarmLimitsFromDefaults,
  swarmTagForId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as SwarmRuntimeService from "../../../swarm/SwarmRuntimeService.ts";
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
                    tags: ["swarm:root", swarmTagForId(swarmId)],
                  }
                : {
                    ...McpToolAccessTestkit.liveThreadShell(id),
                    projectId: ProjectId.make("proj-1"),
                    lineage: {
                      parentThreadId: rootThreadId,
                      relationshipToParent: "subagent",
                      rootThreadId,
                    },
                    tags: [swarmTagForId(swarmId)],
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
        Layer.mock(SwarmRuntimeService.SwarmRuntimeService)(runtime),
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
                  limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
                  heartbeatIntervalSec: 180,
                  nextHeartbeatAt: null,
                  pausedProviders: {},
                  completionSummary: null,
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
                  title: input.title,
                  branch: "main",
                  worktreePath: null,
                  taskKey: "SWM-1",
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
                    limits: defaultSwarmLimitsFromDefaults(DEFAULT_SWARM_DEFAULTS),
                    heartbeatIntervalSec: 180,
                    nextHeartbeatAt: null,
                    pausedProviders: {},
                    completionSummary: null,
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
            postMessage: (input) =>
              Effect.sync(() => {
                postCalls.push(input);
                return {
                  id: "msg-1",
                  swarmId: input.swarmId,
                  channelId: input.channelId,
                  parentMessageId: null,
                  authorThreadId: input.authorThreadId ?? null,
                  authorLabel: input.authorLabel ?? "Orchestrator",
                  body: input.body,
                  notify: true,
                  createdAt: "2026-01-03T12:00:00.000Z" as never,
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
                    assigneeThreadId: input.threadId,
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
