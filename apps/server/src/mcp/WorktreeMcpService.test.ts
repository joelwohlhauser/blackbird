// oxlint-disable effecttsgo/node-builtin-import -- The tests create temporary Git repositories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { describe, expect, it, vi } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  QUICK_CHATS_PROJECT_ID,
  ThreadId,
  WorktreeMcpHandoffInput,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";

const environmentId = EnvironmentId.make("environment-worktree-test");
const threadId = ThreadId.make("thread-worktree-test");
const projectId = ProjectId.make("project-worktree-test");
const workspaceRoot = "/repo/project";
const destinationProjectId = ProjectId.make("project-destination");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const claudeAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: claudeInstanceId,
  driver: claudeDriver,
  getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("No provider process needed"),
};

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "provider-session-worktree-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-worktree-test",
    providerInstanceId: claudeInstanceId,
  },
  client: undefined,
  capabilities: new Set(["preview", "worktree"]),
  issuedAt: 1,
};

interface ThreadFixture {
  readonly projectId?: ProjectId;
  readonly linkOrigin?: OrchestrationV2ThreadProjection["thread"]["linkOrigin"];
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
}

interface HarnessOptions {
  readonly git?: Partial<GitWorkflowService.GitWorkflowService["Service"]>;
  readonly thread?: ThreadFixture;
  readonly currentBranch?: string | null;
  readonly notARepo?: boolean;
  readonly projectNewWorktreesStartFromOrigin?: boolean;
  readonly dispatchDies?: boolean;
  readonly dispatchInterrupts?: boolean;
  readonly dispatchGate?: Effect.Effect<void>;
  readonly existingBranchWorktreePath?: string | null;
  readonly worktreeBaseMissing?: boolean;
  readonly detectedRepository?: { readonly rootPath: string; readonly metadataPath: string };
}

const makeHarness = (options: HarnessOptions = {}) => {
  const thread = options.thread ?? {};
  const dispatch = vi.fn(
    (
      command: Parameters<
        ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
      >[0],
    ) => command,
  );
  const listLocalBranchNames = vi.fn((_: string) =>
    Effect.succeed(
      options.existingBranchWorktreePath === undefined
        ? ["dev"]
        : ["dev", "feature/taken", "feature/taken-idle"],
    ),
  );
  const removeWorktree = vi.fn((_: unknown) => Effect.void);
  const deleteLocalBranch = vi.fn((_: unknown) => Effect.void);
  const fetchWorktreeBaseCommit = vi.fn((_: unknown) =>
    options.worktreeBaseMissing
      ? Effect.succeed(null)
      : Effect.succeed({ commitSha: "abc123", remoteRefName: "origin/dev" }),
  );
  const createWorktree = vi.fn(
    (input: {
      readonly refName: string;
      readonly newRefName?: string | undefined;
      readonly path: string | null;
    }) =>
      Effect.succeed({
        worktree: {
          path: input.path ?? `/worktrees/project/${input.newRefName ?? input.refName}`,
          refName: input.newRefName ?? input.refName,
        },
      }),
  );
  const bootstrap = vi.fn((input: { readonly workspaceRoot: string; readonly title: string }) =>
    Effect.succeed({
      project: {
        id: destinationProjectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
      },
      created: true,
    }),
  );
  const detect = vi.fn((_: unknown) =>
    Effect.succeed(
      options.detectedRepository === undefined
        ? null
        : ({
            kind: "git",
            repository: {
              kind: "git",
              rootPath: options.detectedRepository.rootPath,
              metadataPath: options.detectedRepository.metadataPath,
            },
          } as never),
    ),
  );
  const listRefs = vi.fn((input: { readonly cwd: string; readonly query?: string | undefined }) =>
    Effect.succeed({
      refs:
        options.existingBranchWorktreePath === undefined
          ? []
          : [
              {
                name: input.query ?? "",
                current: false,
                isDefault: false,
                worktreePath: options.existingBranchWorktreePath,
              },
            ],
      isRepo: true,
      hasPrimaryRemote: true,
      nextCursor: null,
      totalCount: options.existingBranchWorktreePath === undefined ? 0 : 1,
    }),
  );
  const localStatus = vi.fn((_: unknown) =>
    Effect.succeed({
      isRepo: !options.notARepo,
      hasPrimaryRemote: !options.notARepo,
      isDefaultRef: false,
      refName: options.notARepo
        ? null
        : options.currentBranch === undefined
          ? "dev"
          : options.currentBranch,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
    }),
  );
  const refreshAfterCheckout = vi.fn((_: string) => Effect.void);
  const runForThread = vi.fn((input: { readonly worktreePath: string }) =>
    Effect.succeed({
      status: "started",
      async: false,
      scriptId: "setup",
      scriptName: "Setup",
      scriptCommand: "vp install",
      terminalId: "setup-terminal",
      cwd: input.worktreePath,
    } as const),
  );

  const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const layerConfig = ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-worktree-mcp-test-",
  }).pipe(Layer.provide(NodeServices.layer));
  const layerSettings = ServerSettings.layerTest({
    newWorktreesStartFromOrigin: false,
    ...(options.projectNewWorktreesStartFromOrigin === undefined
      ? {}
      : {
          projectSettingsOverrides: {
            [projectId]: {
              newWorktreesStartFromOrigin: options.projectNewWorktreesStartFromOrigin,
            },
          },
        }),
  });
  const layerEnvironment = Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(environmentId),
      getDescriptor: Effect.succeed(descriptorOf(environmentId, "Worktree Test")),
    }),
  );
  const layerSecrets = ServerSecretStore.layer.pipe(
    Layer.provide(layerConfig),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provide(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase), Layer.provide(NodeCrypto.layer)),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "worktree-mcp-service" },
    ProviderAdapterRegistry.layerFromAdapters([claudeAdapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const layerBaseThreads = ThreadManagementService.layer.pipe(
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, layerSettings)),
    Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
    Layer.provideMerge(layerStores),
  );
  const layerPeers = PeerMcpClient.layer.pipe(
    Layer.provideMerge(PeerLinks.layer),
    Layer.provide(FetchHttpClient.layer),
  );
  const layerSupport = McpToolkitSupport.layerMcpToolkitSupport.pipe(
    Layer.provideMerge(layerPeers),
    Layer.provideMerge(layerBaseThreads),
    Layer.provideMerge(layerSecrets),
    Layer.provideMerge(layerEnvironment),
    Layer.provideMerge(layerSettings),
    Layer.provideMerge(layerConfig),
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const seedProjectId = thread.projectId ?? projectId;
      const seedWorkspaceRoot =
        seedProjectId === QUICK_CHATS_PROJECT_ID ? "/home/user" : workspaceRoot;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:worktree"),
        aggregateKind: "project",
        aggregateId: seedProjectId,
        occurredAt: "2026-01-01T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId: seedProjectId,
          title: seedProjectId === QUICK_CHATS_PROJECT_ID ? "Quick chats" : "Worktree test project",
          workspaceRoot: seedWorkspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("seed:thread:worktree"),
        threadId,
        projectId: seedProjectId,
        title: "Worktree test thread",
        modelSelection: { instanceId: claudeInstanceId, model: "claude-test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: thread.branch ?? null,
        worktreePath: thread.worktreePath ?? null,
        ...(thread.linkOrigin === undefined ? {} : { linkOrigin: thread.linkOrigin }),
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("seed:run:worktree"),
        threadId,
        messageId: MessageId.make("seed:msg:worktree"),
        text: "Move to a worktree.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
    }),
  );
  const layerWrappedThreads = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
      ThreadManagementService.ThreadManagementService.of({
        ...real,
        dispatch: (command) =>
          Effect.sync(() => dispatch(command)).pipe(
            Effect.andThen(options.dispatchGate ?? Effect.void),
            Effect.andThen(
              options.dispatchInterrupts
                ? Effect.interrupt
                : options.dispatchDies
                  ? Effect.die(new Error("dispatch defect"))
                  : real.dispatch(command),
            ),
          ),
      }),
    ),
  );
  const layerWrappedGit = Layer.effect(
    GitWorkflowService.GitWorkflowService,
    Effect.map(GitWorkflowService.GitWorkflowService, (real) =>
      GitWorkflowService.GitWorkflowService.of({
        ...real,
        listRefs,
        listLocalBranchNames,
        localStatus,
        fetchWorktreeBaseCommit,
        createWorktree,
        removeWorktree,
        deleteLocalBranch,
        ...options.git,
      }),
    ),
  );
  const layerWrappedProjects = Layer.effect(
    ProjectService.ProjectService,
    Effect.gen(function* () {
      const real = yield* ProjectService.ProjectService;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      return ProjectService.ProjectService.of({
        ...real,
        bootstrap: (input) =>
          bootstrap(input).pipe(
            Effect.tap((bootstrapped) =>
              projectStore
                .apply({
                  sequence: 2,
                  eventId: EventId.make("seed:project:destination"),
                  aggregateKind: "project",
                  aggregateId: bootstrapped.project.id,
                  occurredAt: "2026-01-01T00:00:00.000Z",
                  commandId: null,
                  causationEventId: null,
                  correlationId: null,
                  metadata: {},
                  type: "project.created",
                  payload: {
                    projectId: bootstrapped.project.id,
                    title: bootstrapped.project.title,
                    workspaceRoot: bootstrapped.project.workspaceRoot,
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                  },
                })
                .pipe(Effect.orDie),
            ),
          ),
      });
    }),
  );
  const layerWrappedVcsRegistry = Layer.effect(
    VcsDriverRegistry.VcsDriverRegistry,
    Effect.map(VcsDriverRegistry.VcsDriverRegistry, (real) =>
      VcsDriverRegistry.VcsDriverRegistry.of({
        ...real,
        detect,
      }),
    ),
  );
  const layerWrappedSetupRunner = Layer.effect(
    ProjectSetupScriptRunner.ProjectSetupScriptRunner,
    Effect.map(ProjectSetupScriptRunner.ProjectSetupScriptRunner, (real) =>
      ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
        ...real,
        runForThread,
      }),
    ),
  );
  const layerVcsBroadcaster = Layer.effect(
    VcsStatusBroadcaster.VcsStatusBroadcaster,
    Effect.map(VcsStatusBroadcaster.VcsStatusBroadcaster, (real) =>
      VcsStatusBroadcaster.VcsStatusBroadcaster.of({
        ...real,
        refreshAfterCheckout,
      }),
    ),
  ).pipe(
    Layer.provide(
      VcsStatusBroadcaster.layer.pipe(
        Layer.provide(VcsStatusBroadcaster.layerAutoPullPolicy),
        Layer.provide(
          BackgroundPolicy.layer.pipe(
            Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
          ),
        ),
      ),
    ),
  );

  const layer = WorktreeMcpService.layer.pipe(
    Layer.provide(layerSeed),
    Layer.provide(layerWrappedThreads),
    Layer.provide(layerWrappedGit),
    Layer.provide(layerWrappedProjects),
    Layer.provide(layerWrappedVcsRegistry),
    Layer.provide(layerWrappedSetupRunner),
    Layer.provide(layerVcsBroadcaster),
    Layer.provide(layerSupport),
  );

  return {
    layer,
    scope,
    dispatch,
    refreshAfterCheckout,
    fetchWorktreeBaseCommit,
    createWorktree,
    removeWorktree,
    deleteLocalBranch,
    runForThread,
    bootstrap,
  };
};

const expectTypedFailure = (exit: Exit.Exit<unknown, unknown>, expected: object): void => {
  if (!Exit.isFailure(exit)) {
    expect.fail(`Expected a failure exit, got: ${JSON.stringify(exit)}`);
  }
  const reason = exit.cause.reasons[0];
  if (reason?._tag !== "Fail") {
    expect.fail(`Expected a typed Fail cause, got: ${reason?._tag ?? "no reason"}`);
  }
  expect(reason.error).toMatchObject(expected);
};

const runHandoff = (
  harness: ReturnType<typeof makeHarness>,
  input: Parameters<WorktreeMcpService.WorktreeMcpService["Service"]["handoff"]>[1],
) =>
  Effect.gen(function* () {
    const service = yield* WorktreeMcpService.WorktreeMcpService;
    return yield* service.handoff(harness.scope, input);
  }).pipe(Effect.provide(harness.layer));

const decodeHandoffInput = Schema.decodeUnknownEffect(WorktreeMcpHandoffInput);

describe("t3_worktree_handoff", () => {
  it.effect("queues a default continuation when no continuationPrompt is given", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/no-continuation" });
      expect(result.continuation).toEqual({ status: "scheduled", delivery: "queued" });
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "thread.metadata.update",
          continuation: expect.objectContaining({
            text: "You are now in /worktrees/project/feature/no-continuation on branch feature/no-continuation. Continue with the task, or briefly confirm the switch if nothing is left to do.",
          }),
        }),
      );
    });
  });

  // regression: #22971 a separate send let the detach settle the run before its follow-up existed
  it.effect("commits the continuation with the thread binding", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        branch: "feature/continue",
        continuationPrompt: "Keep going.",
      });
      expect(result.continuation).toEqual({ status: "scheduled", delivery: "queued" });
      expect(harness.dispatch).toHaveBeenCalledTimes(1);
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "thread.metadata.update",
          worktreePath: "/worktrees/project/feature/continue",
          continuation: expect.objectContaining({ text: "Keep going." }),
        }),
      );
    });
  });

  it.effect("hands off a thread that already works in a worktree", () => {
    const harness = makeHarness({
      thread: { branch: "feature/existing", worktreePath: "/worktrees/project/existing" },
    });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/second" });
      expect(result.worktreePath).toBe("/worktrees/project/feature/second");
      expect(harness.createWorktree).toHaveBeenCalledTimes(1);
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "thread.metadata.update",
          branch: "feature/second",
          worktreePath: "/worktrees/project/feature/second",
          expectedWorktreePath: "/worktrees/project/existing",
        }),
      );
    });
  });

  it.effect("switches to the worktree that already has an existing branch checked out", () => {
    const harness = makeHarness({ existingBranchWorktreePath: "/elsewhere/checkout" });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/taken" });
      expect(result).toMatchObject({
        worktreePath: "/elsewhere/checkout",
        branch: "feature/taken",
        baseRef: null,
        setupScript: { status: "skipped" },
      });
      expect(harness.createWorktree).not.toHaveBeenCalled();
      expect(harness.fetchWorktreeBaseCommit).not.toHaveBeenCalled();
      expect(harness.runForThread).not.toHaveBeenCalled();
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "thread.metadata.update",
          branch: "feature/taken",
          worktreePath: "/elsewhere/checkout",
          expectedWorktreePath: null,
        }),
      );
    });
  });

  it.effect("checks out an existing branch that is not checked out anywhere", () => {
    const harness = makeHarness({ existingBranchWorktreePath: null });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/taken-idle" });
      expect(result.branch).toBe("feature/taken-idle");
      expect(result.baseRef).toBeNull();
      expect(harness.createWorktree).toHaveBeenCalledWith({
        cwd: workspaceRoot,
        refName: "feature/taken-idle",
        path: null,
      });
      expect(harness.fetchWorktreeBaseCommit).not.toHaveBeenCalled();
    });
  });

  it.effect("keeps a reused branch when the binding fails", () => {
    const harness = makeHarness({ existingBranchWorktreePath: null, dispatchDies: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/taken-idle" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "operation_failed" });
      expect(harness.removeWorktree).toHaveBeenCalledTimes(1);
      expect(harness.deleteLocalBranch).not.toHaveBeenCalled();
    });
  });

  it.effect("requires branch or repositoryPath", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, {}));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "invalid_request" });
      expect(harness.dispatch).not.toHaveBeenCalled();
    });
  });

  it.effect("requires repositoryPath to leave a Quick chat", () => {
    const harness = makeHarness({ thread: { projectId: QUICK_CHATS_PROJECT_ID } });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/quick" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "invalid_request" });
      expect(harness.createWorktree).not.toHaveBeenCalled();
    });
  });

  it.effect("moves a Quick chat into a repository without creating a worktree", () => {
    const harness = makeHarness({
      thread: { projectId: QUICK_CHATS_PROJECT_ID },
      detectedRepository: { rootPath: "/repos/other", metadataPath: ".git" },
    });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        repositoryPath: NodeOS.tmpdir(),
        continuationPrompt: "Keep going",
      });
      expect(result).toMatchObject({
        projectId: destinationProjectId,
        worktreePath: "/repos/other",
        branch: "dev",
        setupScript: { status: "skipped" },
      });
      expect(harness.bootstrap).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceRoot: "/repos/other", title: "other" }),
      );
      expect(harness.createWorktree).not.toHaveBeenCalled();
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "thread.metadata.update",
          projectId: destinationProjectId,
          branch: "dev",
          worktreePath: null,
          expectedWorktreePath: null,
          continuation: expect.objectContaining({ text: "Keep going" }),
        }),
      );
    });
  });

  it.effect("creates a worktree in another repository's project", () => {
    const harness = makeHarness({
      detectedRepository: { rootPath: "/repos/other", metadataPath: ".git" },
    });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        repositoryPath: NodeOS.tmpdir(),
        branch: "feature/elsewhere",
        baseRef: "main",
      });
      expect(result.projectId).toBe(destinationProjectId);
      expect(harness.createWorktree).toHaveBeenCalledWith({
        cwd: "/repos/other",
        refName: "main",
        newRefName: "feature/elsewhere",
        baseRefName: "main",
        path: null,
      });
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: destinationProjectId,
          worktreePath: "/worktrees/project/feature/elsewhere",
        }),
      );
    });
  });

  it.effect("switches to a plain folder as its own project", () => {
    const harness = makeHarness({ notARepo: true });
    const folder = NodeFS.realpathSync(NodeOS.tmpdir());
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { repositoryPath: NodeOS.tmpdir() });
      expect(result).toMatchObject({ worktreePath: folder, projectId: destinationProjectId });
      expect(harness.bootstrap).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceRoot: folder }),
      );
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: destinationProjectId, worktreePath: null }),
      );
    });
  });

  it.effect("rejects a repositoryPath that is not a directory", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(
        runHandoff(harness, { repositoryPath: "/definitely/not/a/folder/t3-handoff" }),
      );
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "invalid_request" });
      expect(harness.bootstrap).not.toHaveBeenCalled();
    });
  });

  it.effect("propagates an interrupted dispatch without rolling back the worktree", () => {
    const harness = makeHarness({ dispatchInterrupts: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/dispatch-int" }));
      if (!Exit.isFailure(exit)) {
        return expect.fail("expected a failure exit");
      }
      expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(harness.removeWorktree).not.toHaveBeenCalled();
    });
  });

  it.effect("falls back to the local base when no remote holds it", () => {
    const harness = makeHarness({ worktreeBaseMissing: true });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        branch: "feature/local-fallback",
        baseRef: "dev",
        startFromOrigin: true,
      });
      expect(harness.createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ refName: "dev", baseRefName: "dev" }),
      );
      expect(result.startedFromOrigin).toBe(false);
    });
  });

  it.effect("defaults startFromOrigin to the project's override", () => {
    const harness = makeHarness({ projectNewWorktreesStartFromOrigin: true });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/project-origin" });
      expect(harness.fetchWorktreeBaseCommit).toHaveBeenCalled();
      expect(result.startedFromOrigin).toBe(true);
    });
  });

  it.effect("removes the created worktree when the thread update dies with a defect", () => {
    const harness = makeHarness({ dispatchDies: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/dispatch-defect" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "operation_failed" });
      expect(harness.removeWorktree).toHaveBeenCalledWith({
        cwd: workspaceRoot,
        path: "/worktrees/project/feature/dispatch-defect",
        force: true,
      });
    });
  });

  it.effect("skips the setup script when the handoff lacks project command permission", () => {
    const harness = makeHarness({
      thread: {
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "auto-accept-edits",
        },
      },
    });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/linked" });
      expect(result.setupScript).toEqual({ status: "skipped" });
      expect(harness.runForThread).not.toHaveBeenCalled();
    });
  });

  it.effect("runs the setup script even when interrupted during the binding dispatch", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      const harness = makeHarness({
        dispatchGate: Deferred.succeed(reached, undefined).pipe(
          Effect.andThen(Deferred.await(gate)),
        ),
      });

      const fiber = yield* Effect.forkChild(
        runHandoff(harness, {
          branch: "feature/interrupted",
          continuationPrompt: "Keep going in the worktree.",
        }),
      );
      yield* Deferred.await(reached);
      const interruption = yield* Effect.forkChild(Fiber.interrupt(fiber));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.await(fiber);
      yield* Fiber.join(interruption);

      expect(harness.dispatch).toHaveBeenCalledTimes(1);
      expect(harness.runForThread).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("creates the worktree in the managed directory even when a call names a path", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const input = yield* decodeHandoffInput({
        branch: "feature/elsewhere",
        path: "/home/user/.ssh/checkout",
      });
      const result = yield* runHandoff(harness, input);
      expect(harness.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ path: null }));
      expect(result.worktreePath).toBe("/worktrees/project/feature/elsewhere");
    });
  });
});

describe("t3_worktree_status", () => {
  // regression: #51676 status returned the recorded branch after the agent switched it in the shell
  it.effect("reports the branch Git has checked out in the thread's worktree", () => {
    const harness = makeHarness({
      thread: { branch: "feature/start", worktreePath: "/worktrees/project/feature/start" },
      currentBranch: "feature/switched",
      git: { currentBranch: () => Effect.succeed("feature/switched") },
    });
    return Effect.gen(function* () {
      const service = yield* WorktreeMcpService.WorktreeMcpService;
      const result = yield* service.status(harness.scope);
      expect(result.branch).toBe("feature/switched");
      expect(harness.refreshAfterCheckout).toHaveBeenCalledWith("/worktrees/project/feature/start");
    }).pipe(Effect.provide(harness.layer));
  });
});
