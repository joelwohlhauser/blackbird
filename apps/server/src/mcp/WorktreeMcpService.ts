import {
  CommandId,
  type GitCommandError,
  isQuickChatsProjectId,
  type TaskFolderError,
  MessageId,
  ProjectId,
  type OrchestrationV2LinkOrigin,
  type Project,
  type VcsCreateWorktreeInput,
  WorktreeMcpFailure,
  type WorktreeMcpContinuationStatus,
  type WorktreeMcpCreateInput,
  type WorktreeMcpCreateResult,
  type WorktreeMcpHandoffInput,
  type WorktreeMcpHandoffResult,
  type WorktreeMcpSetupScriptStatus,
  type WorktreeMcpStatusResult,
  type WorktreeMcpSwitchDirectoryInput,
  type WorktreeMcpSwitchDirectoryResult,
  type VcsListRefsInput,
  type VcsListRefsResult,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import type { McpInvocationScope, McpThreadInvocationScope } from "./McpInvocationContext.ts";

export class WorktreeMcpService extends Context.Service<
  WorktreeMcpService,
  {
    readonly handoff: (
      scope: McpInvocationScope,
      input: WorktreeMcpHandoffInput,
    ) => Effect.Effect<WorktreeMcpHandoffResult, WorktreeMcpFailure>;
    readonly createWorktree: (
      scope: McpInvocationScope,
      input: WorktreeMcpCreateInput,
    ) => Effect.Effect<WorktreeMcpCreateResult, WorktreeMcpFailure>;
    readonly switchDirectory: (
      scope: McpInvocationScope,
      input: WorktreeMcpSwitchDirectoryInput,
    ) => Effect.Effect<WorktreeMcpSwitchDirectoryResult, WorktreeMcpFailure>;
    readonly status: (
      scope: McpInvocationScope,
    ) => Effect.Effect<WorktreeMcpStatusResult, WorktreeMcpFailure>;
    readonly listRefs: (
      input: Omit<VcsListRefsInput, "cwd"> & {
        readonly worktreePath: string | null;
        readonly workspaceRoot: string;
      },
    ) => Effect.Effect<VcsListRefsResult, GitCommandError | PlatformError.PlatformError>;
  }
>()("t3/mcp/WorktreeMcpService") {}

interface WorkspaceTarget {
  readonly repositoryPath?: string | undefined;
  readonly branch?: string | undefined;
  readonly baseRef?: string | undefined;
  readonly startFromOrigin?: boolean | undefined;
}

interface CreateWorktreePlan {
  readonly type: "create";
  readonly request: VcsCreateWorktreeInput;
  readonly createsBranch: boolean;
  readonly baseRef: string | null;
  readonly startedFromOrigin: boolean;
  readonly taskFolder: {
    readonly plan: TaskFolders.TaskFolderPlan;
    readonly branch: string;
    readonly projectStart: { readonly refName: string; readonly baseRefName: string };
    readonly baseBranch: string | undefined;
    readonly startFromOrigin: boolean;
    readonly projectCommands: Effect.Effect<TaskFolders.ProjectCommands>;
  } | null;
}

type WorktreePlan = { readonly type: "reuse"; readonly path: string } | CreateWorktreePlan;

interface CreatedWorkspace {
  readonly path: string;
  readonly refName: string;
  readonly taskFolder: string | null;
  readonly startedFromOrigin: boolean;
  readonly leftOutDetail: string | undefined;
}

function failure(code: WorktreeMcpFailure["code"], message: string): WorktreeMcpFailure {
  return new WorktreeMcpFailure({ code, message });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

const asOperationFailed = (prefix: string) =>
  Effect.mapError((error: unknown) =>
    failure("operation_failed", `${prefix}: ${errorMessage(error)}`),
  );

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const fileSystem = yield* FileSystem.FileSystem;
  const vcsRegistry = yield* VcsDriverRegistry.VcsDriverRegistry;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const setupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const taskFolders = yield* TaskFolders.TaskFolders;
  // The administrator's limit, fixed for the server's life as it is where turns start.
  const maxRuntimeMode = serverSettings.managedPolicy?.limits?.maxRuntimeMode;

  // Serialize handoffs per thread to avoid creating two worktrees and orphaning one.
  const handoffThreadsInFlight = new Set<string>();

  const requireThreadScope = (scope: McpInvocationScope) =>
    scope.thread === undefined
      ? Effect.fail(
          failure(
            "thread_credential_required",
            "Worktree tools act as the calling Blackbird thread, so they need an agent running inside Blackbird.",
          ),
        )
      : Effect.succeed(scope as McpThreadInvocationScope);

  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("worktree")
      ? Effect.void
      : Effect.fail(
          failure("capability_denied", "This MCP credential does not grant worktree capabilities."),
        );

  const loadThread = (scope: McpThreadInvocationScope) =>
    threadManagement.getThreadRecords(scope.thread.threadId, []).pipe(
      Effect.mapError((error) =>
        error._tag === "OrchestratorProjectionError"
          ? failure("thread_not_found", `Thread '${scope.thread.threadId}' was not found.`)
          : failure(
              "operation_failed",
              `Unable to read thread ${scope.thread.threadId}: ${errorMessage(error)}`,
            ),
      ),
      Effect.filterOrFail(
        (projection) => projection.thread.deletedAt === null,
        () => failure("thread_not_found", `Thread '${scope.thread.threadId}' was not found.`),
      ),
    );

  const loadProject = (scope: McpThreadInvocationScope, projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      asOperationFailed(`Unable to read project ${projectId}`),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              failure(
                "project_not_found",
                `Project '${projectId}' was not found for thread '${scope.thread.threadId}'.`,
              ),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const readDefaultStartFromOrigin = (projectId: ProjectId) =>
    serverSettings.getSettings.pipe(
      Effect.map(
        (settings) =>
          resolveProjectSettings(settings, projectId).settings.newWorktreesStartFromOrigin,
      ),
      asOperationFailed("Unable to read server settings"),
    );

  const handoffIds = (scope: McpThreadInvocationScope) =>
    random.uuidV4().pipe(
      Effect.map((uuid) => {
        const part = (kind: string, operation: string) =>
          [kind, "mcp", encodeURIComponent(scope.thread.providerSessionId), operation, uuid].join(
            ":",
          );
        return {
          projectId: ProjectId.make(uuid),
          projectCommandId: CommandId.make(part("command", "worktree-project")),
          commandId: CommandId.make(part("command", "worktree-handoff")),
          continuationMessageId: MessageId.make(part("message", "worktree-continuation")),
        };
      }),
      Effect.orDie,
    );

  const resolveDestination = Effect.fn("WorktreeMcpService.resolveDestination")(function* (
    repositoryPath: string,
  ) {
    const expanded = expandHomePath(repositoryPath, home);
    if (!path.isAbsolute(expanded)) {
      return yield* failure(
        "invalid_request",
        `Path '${repositoryPath}' must be absolute or start with ~/.`,
      );
    }
    const info = yield* fileSystem.stat(expanded).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "Directory") {
      return yield* failure(
        "invalid_request",
        `'${repositoryPath}' is not an existing directory on this environment.`,
      );
    }
    const folder = yield* fileSystem
      .realPath(expanded)
      .pipe(asOperationFailed(`Unable to resolve '${repositoryPath}'`));
    const handle = yield* vcsRegistry
      .detect({ cwd: folder })
      .pipe(Effect.orElseSucceed(() => null));
    if (handle?.kind !== "git") return { folder, projectRoot: folder };
    const root = handle.repository.rootPath;
    const commonDir =
      handle.repository.metadataPath === null
        ? null
        : path.resolve(root, handle.repository.metadataPath);
    return {
      folder: root,
      projectRoot:
        commonDir !== null && path.basename(commonDir) === ".git" ? path.dirname(commonDir) : root,
    };
  });

  const findOrCreateProject = (workspaceRoot: string, projectId: ProjectId, commandId: CommandId) =>
    projects
      .bootstrap({
        commandId,
        projectId,
        title: path.basename(workspaceRoot) || workspaceRoot,
        workspaceRoot,
      })
      .pipe(
        Effect.map(({ project }) => project),
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            projects.getById(conflict.conflictingProjectId).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.fail(conflict),
                  onSome: (existing) => Effect.succeed(existing),
                }),
              ),
            ),
        }),
        asOperationFailed(`Unable to open the project for '${workspaceRoot}'`),
      );

  const resolveWorkspace = Effect.fn("WorktreeMcpService.resolveWorkspace")(function* (
    scope: McpThreadInvocationScope,
    thread: {
      readonly projectId: ProjectId;
      readonly linkOrigin?: OrchestrationV2LinkOrigin | undefined;
    },
    input: WorkspaceTarget,
  ) {
    const threadProjectId = thread.projectId;
    const inQuickChat = isQuickChatsProjectId(threadProjectId);
    if (input.repositoryPath === undefined && (inQuickChat || input.branch === undefined)) {
      return yield* failure(
        "invalid_request",
        inQuickChat
          ? "This thread is a Quick chat without a repository. Pass the repository or folder path."
          : "Pass branch to hand off to a worktree, or repositoryPath to switch to another repository or folder.",
      );
    }

    const sourceProject = yield* loadProject(scope, threadProjectId);
    // The agent asks, so its thread's modes decide what of the project's own code runs for it:
    // as they are when each piece is about to run, since the fetch in between can take a while.
    const projectCommandsNow = loadThread(scope).pipe(
      Effect.map(({ thread: latestThread }) =>
        TaskFolders.projectCommandsForAgent(latestThread.linkOrigin, latestThread, maxRuntimeMode),
      ),
      // A thread that cannot be read might be below Full access.
      Effect.orElseSucceed((): TaskFolders.ProjectCommands => "agent-below-full-access"),
    );
    // The repository's hooks are its own code: below Full access, Git starts none of them.
    const withRepositoryHooksNow = Effect.provideServiceEffect(
      GitVcsDriver.RepositoryHooks,
      projectCommandsNow.pipe(
        Effect.map((policy): GitVcsDriver.RepositoryHooksPolicy =>
          policy === "permitted" ? { _tag: "all" } : { _tag: "none" },
        ),
      ),
    );

    const destination =
      input.repositoryPath === undefined
        ? { folder: sourceProject.workspaceRoot, projectRoot: sourceProject.workspaceRoot }
        : yield* resolveDestination(input.repositoryPath);
    const ids = yield* handoffIds(scope);
    const project: Project =
      destination.projectRoot === sourceProject.workspaceRoot && !inQuickChat
        ? sourceProject
        : yield* findOrCreateProject(destination.projectRoot, ids.projectId, ids.projectCommandId);
    const projectCwd = project.workspaceRoot;

    const localStatus = yield* gitWorkflow
      .localStatus({ cwd: input.branch === undefined ? destination.folder : projectCwd })
      .pipe(asOperationFailed("Unable to read git status"));

    const plan = yield* planWorktree(
      project,
      destination.folder,
      localStatus,
      input,
      projectCommandsNow,
    ).pipe(withRepositoryHooksNow);
    return {
      ids,
      project,
      projectCwd,
      localStatus,
      plan,
      projectCommandsNow,
      withRepositoryHooksNow,
    };
  });

  const planWorktree = Effect.fn("WorktreeMcpService.planWorktree")(function* (
    project: Project,
    folder: string,
    localStatus: { readonly isRepo: boolean; readonly refName: string | null },
    input: WorkspaceTarget,
    projectCommands: Effect.Effect<TaskFolders.ProjectCommands>,
  ) {
    const projectCwd = project.workspaceRoot;
    const branch = input.branch;
    if (branch === undefined) return { type: "reuse", path: folder } satisfies WorktreePlan;
    const taskPlan = yield* taskFolders
      .plan({ projectId: project.id })
      .pipe(asOperationFailed("Unable to read the project's repositories"));
    yield* TaskFolders.requireSomeRepository(taskPlan).pipe(
      Effect.mapError((error) => failure("invalid_request", error.detail)),
    );
    const projectIsRepository = taskPlan === null || taskPlan.projectIsRepository;
    if (projectIsRepository && !localStatus.isRepo) {
      return yield* failure(
        "invalid_request",
        `Project workspace '${projectCwd}' is not a git repository, so it cannot have worktrees.`,
      );
    }

    const branchExists =
      projectIsRepository &&
      (yield* gitWorkflow
        .listLocalBranchNames(projectCwd)
        .pipe(asOperationFailed("Unable to list branches"))).includes(branch);
    if (branchExists) {
      const existingCheckout = yield* gitWorkflow
        .listRefs({ cwd: projectCwd, query: branch, refKind: "local", refresh: true })
        .pipe(
          Effect.map(
            (result) =>
              result.refs.find((ref) => ref.name === branch && ref.isRemote !== true)
                ?.worktreePath ?? null,
          ),
          asOperationFailed("Unable to list branches"),
        );
      return existingCheckout === null
        ? ({
            type: "create",
            request: { cwd: projectCwd, refName: branch, path: null },
            createsBranch: false,
            baseRef: null,
            startedFromOrigin: false,
            taskFolder: null,
          } satisfies WorktreePlan)
        : ({ type: "reuse", path: existingCheckout } satisfies WorktreePlan);
    }

    const remoteRef = projectIsRepository
      ? yield* gitWorkflow.listRefs({ cwd: projectCwd, query: branch, refKind: "remote" }).pipe(
          Effect.map((result) => {
            const matches = result.refs.filter(
              (ref) => ref.isRemote === true && ref.name === `${ref.remoteName}/${branch}`,
            );
            return matches.find((ref) => ref.remoteName === "origin") ?? matches[0];
          }),
          asOperationFailed("Unable to list remote branches"),
        )
      : undefined;
    if (remoteRef !== undefined) {
      // Checking out the remote ref makes git create a local branch tracking
      // it, so rolling back must not delete a branch the user may already rely on.
      return {
        type: "create",
        request: { cwd: projectCwd, refName: remoteRef.name, path: null },
        createsBranch: false,
        baseRef: null,
        startedFromOrigin: false,
        taskFolder: null,
      } satisfies WorktreePlan;
    }

    const defaultBranch =
      input.baseRef === undefined && projectIsRepository
        ? yield* gitWorkflow.listRefs({ cwd: projectCwd, refKind: "local", limit: 100 }).pipe(
            Effect.map((result) => result.refs.find((ref) => ref.isDefault)?.name),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
    const baseRef =
      input.baseRef ?? (projectIsRepository ? (defaultBranch ?? localStatus.refName) : "HEAD");
    if (baseRef === null) {
      return yield* failure(
        "invalid_request",
        "Could not determine the repository's default branch or the current branch (detached HEAD?). Pass baseRef explicitly.",
      );
    }
    const startFromOrigin =
      input.startFromOrigin ?? (yield* readDefaultStartFromOrigin(project.id));
    const remoteBase =
      startFromOrigin && projectIsRepository
        ? yield* gitWorkflow
            .fetchWorktreeBaseCommit({ cwd: projectCwd, refName: baseRef })
            .pipe(asOperationFailed(`Unable to fetch the remote base of '${baseRef}'`))
        : null;
    const projectStart = {
      refName: remoteBase?.commitSha ?? baseRef,
      baseRefName: remoteBase === null ? baseRef : `refs/remotes/${remoteBase.remoteRefName}`,
    };
    return {
      type: "create",
      request: { cwd: projectCwd, ...projectStart, newRefName: branch, path: null },
      createsBranch: true,
      baseRef,
      startedFromOrigin: remoteBase !== null,
      taskFolder:
        taskPlan === null
          ? null
          : {
              plan: taskPlan,
              branch,
              projectStart,
              baseBranch: input.baseRef,
              startFromOrigin,
              projectCommands,
            },
    } satisfies WorktreePlan;
  });

  const createPlannedWorktree = (
    plan: CreateWorktreePlan,
  ): Effect.Effect<CreatedWorkspace, WorktreeMcpFailure> => {
    const created: Effect.Effect<CreatedWorkspace, GitCommandError | TaskFolderError> =
      plan.taskFolder === null
        ? gitWorkflow.createWorktree(plan.request).pipe(
            Effect.map(({ worktree }) => ({
              path: worktree.path,
              refName: worktree.refName,
              taskFolder: null,
              startedFromOrigin: plan.startedFromOrigin,
              leftOutDetail: undefined,
            })),
          )
        : taskFolders
            .create({
              plan: plan.taskFolder.plan,
              branch: plan.taskFolder.branch,
              projectStart: plan.taskFolder.projectStart,
              baseBranch: plan.taskFolder.baseBranch,
              startFromOrigin: plan.taskFolder.startFromOrigin,
              projectCommands: plan.taskFolder.projectCommands,
            })
            .pipe(
              Effect.map((result) => ({
                path: result.taskFolder.projectPath,
                refName: result.branch,
                taskFolder: result.taskFolder.root,
                // A layout command is handed the branch name, not the fetched commit.
                startedFromOrigin:
                  !result.laidOutByProject &&
                  (plan.startedFromOrigin || result.repositoriesStartedFromOrigin),
                leftOutDetail: TaskFolders.leftOutRepositoriesDetail(result.skippedRepositories),
              })),
            );
    return created.pipe(asOperationFailed("Unable to create the worktree"));
  };

  const runSetupScript = (
    threadId: string,
    project: Project,
    worktreePath: string,
    canWriteCommand: Effect.Effect<boolean>,
  ): Effect.Effect<WorktreeMcpSetupScriptStatus> =>
    setupScriptRunner
      .runForThread({
        threadId,
        projectId: project.id,
        projectCwd: project.workspaceRoot,
        worktreePath,
        canWriteCommand,
        project: {
          id: project.id,
          workspaceRoot: project.workspaceRoot,
          scripts: project.scripts,
        },
      })
      .pipe(
        Effect.map((result): WorktreeMcpSetupScriptStatus =>
          result.status === "started"
            ? {
                status: "started",
                scriptName: result.scriptName,
                terminalId: result.terminalId,
              }
            : result.status === "skipped-for-link"
              ? { status: "skipped" }
              : { status: "no-script" },
        ),
        Effect.catchCause((cause) => {
          const detail = errorMessage(Cause.squash(cause));
          return Effect.logWarning("worktree setup script failed", {
            threadId,
            worktreePath,
            detail,
          }).pipe(Effect.as({ status: "failed", detail } as const));
        }),
      );

  const performHandoff = Effect.fn("WorktreeMcpService.performHandoff")(function* (
    scope: McpThreadInvocationScope,
    input: WorktreeMcpHandoffInput,
  ) {
    const projection = yield* loadThread(scope);
    const originalWorktreePath = projection.thread.worktreePath;
    if (projection.thread.archivedAt !== null) {
      return yield* failure(
        "invalid_request",
        `Thread '${scope.thread.threadId}' is archived and cannot be handed off to another workspace.`,
      );
    }
    const {
      ids,
      project,
      projectCwd,
      localStatus,
      plan,
      projectCommandsNow,
      withRepositoryHooksNow,
    } = yield* resolveWorkspace(scope, projection.thread, input);

    const reusedPath = plan.type === "reuse" ? plan.path : null;
    const projectChanged = project.id !== projection.thread.projectId;
    if (
      reusedPath !== null &&
      !projectChanged &&
      (reusedPath === projectCwd ? null : reusedPath) === originalWorktreePath
    ) {
      return yield* failure(
        "invalid_request",
        `Thread '${scope.thread.threadId}' is already in '${reusedPath}'.`,
      );
    }

    // Mask interruption after worktree creation through setup; binding can detach and interrupt the caller.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const createdWorktree =
          plan.type === "create"
            ? yield* restore(createPlannedWorktree(plan).pipe(withRepositoryHooksNow))
            : null;
        const worktreePath = createdWorktree?.path ?? reusedPath ?? projectCwd;
        const branch =
          createdWorktree?.refName ??
          input.branch ??
          (localStatus.isRepo ? localStatus.refName : null);
        const boundWorktreePath = worktreePath === projectCwd ? null : worktreePath;

        const removeCreatedWorktree =
          createdWorktree === null
            ? Effect.void
            : Effect.suspend((): Effect.Effect<unknown, GitCommandError | TaskFolderError> =>
                createdWorktree.taskFolder !== null
                  ? taskFolders.remove({
                      root: createdWorktree.taskFolder,
                      force: true,
                      forget: true,
                      projectCommands: projectCommandsNow,
                      deleteBranch: createdWorktree.refName,
                    })
                  : gitWorkflow
                      .removeWorktree({ cwd: projectCwd, path: worktreePath, force: true })
                      .pipe(
                        Effect.andThen(
                          plan.type !== "create" || !plan.createsBranch
                            ? Effect.void
                            : Effect.suspend(() =>
                                gitWorkflow.deleteLocalBranch({
                                  cwd: projectCwd,
                                  refName: createdWorktree.refName,
                                  force: true,
                                }),
                              ),
                        ),
                      ),
              ).pipe(withRepositoryHooksNow, Effect.ignoreCause({ log: true }));

        const recheckAndBind = Effect.gen(function* () {
          // A concurrent UI binding may have landed during git work; do not orphan a second worktree.
          const recheck = yield* loadThread(scope);
          if (
            recheck.thread.worktreePath !== originalWorktreePath ||
            recheck.thread.projectId !== projection.thread.projectId
          ) {
            return yield* failure(
              "already_in_worktree",
              `Thread '${scope.thread.threadId}' moved to '${recheck.thread.worktreePath ?? "its project root"}' while the handoff was being prepared; the handoff was rolled back.`,
            );
          }
          if (recheck.thread.archivedAt !== null) {
            return yield* failure(
              "invalid_request",
              `Thread '${scope.thread.threadId}' was archived while the worktree was being created; the handoff was rolled back.`,
            );
          }
          return yield* threadManagement
            .dispatch({
              type: "thread.metadata.update",
              commandId: ids.commandId,
              threadId: scope.thread.threadId,
              ...(projectChanged ? { projectId: project.id } : {}),
              branch,
              worktreePath: boundWorktreePath,
              expectedWorktreePath: originalWorktreePath,
              // Binding detaches the session and ends the caller; a later send could lose the race.
              continuation: {
                messageId: ids.continuationMessageId,
                text:
                  input.continuationPrompt ??
                  `You are now in ${worktreePath}${branch === null ? "" : ` on branch ${branch}`}. Continue with the task, or briefly confirm the switch if nothing is left to do.`,
              },
            })
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause as Cause.Cause<never>)
                  : Effect.fail(
                      failure(
                        "operation_failed",
                        `Unable to re-point the thread at the new workspace: ${errorMessage(Cause.squash(cause))}`,
                      ),
                    ),
              ),
            );
        }).pipe(
          // Do not remove on interruption alone; the thread binding may already have committed.
          Effect.onError((cause) =>
            Cause.hasInterruptsOnly(cause) ? Effect.void : removeCreatedWorktree,
          ),
        );

        const bound = yield* recheckAndBind;
        const continuation: WorktreeMcpContinuationStatus = {
          status: "scheduled",
          delivery: bound.storedEvents.some(
            ({ event }) => event.type === "run.created" && event.payload.status !== "queued",
          )
            ? "started"
            : "queued",
        };

        yield* vcsStatusBroadcaster
          .refreshStatus(worktreePath)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);

        let setupScript: WorktreeMcpSetupScriptStatus = { status: "skipped" };
        const setupPermission =
          createdWorktree === null || input.runSetupScript === false
            ? null
            : yield* projectCommandsNow;
        if (setupPermission === "permitted") {
          setupScript = yield* runSetupScript(
            scope.thread.threadId,
            project,
            worktreePath,
            projectCommandsNow.pipe(Effect.map((policy) => policy === "permitted")),
          );
        }

        const leftOutDetail = createdWorktree?.leftOutDetail;
        const result: WorktreeMcpHandoffResult = {
          projectId: project.id,
          worktreePath,
          branch,
          baseRef: plan.type === "create" ? plan.baseRef : null,
          startedFromOrigin: createdWorktree?.startedFromOrigin ?? false,
          setupScript,
          continuation,
          note: `${
            continuation.status === "scheduled"
              ? "Handoff recorded. Changing the workspace detaches this provider session, so the current turn ends shortly after this call; the queued continuation prompt then starts the next turn in the new workspace with the conversation preserved. Worktrees are not removed automatically when the thread is deleted."
              : "Handoff recorded. Changing the workspace detaches this provider session, so the current turn ends shortly after this call; the conversation continues in the new workspace when the thread receives its next message. Pass continuationPrompt to resume automatically. Worktrees are not removed automatically when the thread is deleted."
          }${
            setupPermission === "agent-below-full-access"
              ? " Project setup scripts do not run for a handoff from a thread below Full access."
              : ""
          }${leftOutDetail === undefined ? "" : ` ${leftOutDetail}`}`,
        };
        return result;
      }),
    );
  });

  const handoff: WorktreeMcpService["Service"]["handoff"] = Effect.fn("WorktreeMcpService.handoff")(
    function* (callerScope, input) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope);
      // Acquire and register cleanup atomically so cancellation cannot strand the guard until restart.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.suspend(() => {
          if (handoffThreadsInFlight.has(scope.thread.threadId)) {
            return Effect.fail(
              failure(
                "handoff_in_progress",
                `A worktree handoff is already in progress for thread '${scope.thread.threadId}'.`,
              ),
            );
          }
          handoffThreadsInFlight.add(scope.thread.threadId);
          return restore(performHandoff(scope, input)).pipe(
            Effect.ensuring(
              Effect.sync(() => handoffThreadsInFlight.delete(scope.thread.threadId)),
            ),
          );
        }),
      );
    },
  );

  const createWorktree: WorktreeMcpService["Service"]["createWorktree"] = Effect.fn(
    "WorktreeMcpService.createWorktree",
  )(function* (callerScope, input) {
    yield* requireCapability(callerScope);
    const scope = yield* requireThreadScope(callerScope);
    const projection = yield* loadThread(scope);
    const { project, plan, projectCommandsNow, withRepositoryHooksNow } = yield* resolveWorkspace(
      scope,
      projection.thread,
      input,
    );
    if (plan.type === "reuse") return { path: plan.path, branch: input.branch, created: false };
    // Uninterruptible once the worktree exists so a client cancel cannot skip its setup.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const worktree = yield* restore(createPlannedWorktree(plan).pipe(withRepositoryHooksNow));
        if ((input.runSetupScript ?? true) && (yield* projectCommandsNow) === "permitted") {
          yield* runSetupScript(
            scope.thread.threadId,
            project,
            worktree.path,
            projectCommandsNow.pipe(Effect.map((policy) => policy === "permitted")),
          );
        }
        return { path: worktree.path, branch: worktree.refName, created: true };
      }),
    );
  });

  const switchDirectory: WorktreeMcpService["Service"]["switchDirectory"] = (scope, input) =>
    handoff(scope, {
      repositoryPath: input.path,
      ...(input.continuationPrompt === undefined
        ? {}
        : { continuationPrompt: input.continuationPrompt }),
    }).pipe(
      Effect.map(({ worktreePath, branch, continuation, note }) => ({
        path: worktreePath,
        branch,
        continuation,
        note,
      })),
    );

  const status: WorktreeMcpService["Service"]["status"] = Effect.fn("WorktreeMcpService.status")(
    function* (callerScope) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope);
      const projection = yield* loadThread(scope);
      const project = yield* loadProject(scope, projection.thread.projectId);

      const defaultStartFromOrigin = yield* readDefaultStartFromOrigin(project.id);
      const { worktreePath, branch: recordedBranch } = projection.thread;
      // The record follows HEAD only while a client watches it or at turn end; ask Git instead.
      const checkedOutBranch =
        worktreePath === null
          ? null
          : yield* gitWorkflow.currentBranch(worktreePath).pipe(Effect.orElseSucceed(() => null));
      if (
        worktreePath !== null &&
        checkedOutBranch !== null &&
        checkedOutBranch !== recordedBranch
      ) {
        // Publishing the branch lets WorktreeBranchSync update every thread on this worktree.
        yield* vcsStatusBroadcaster.refreshAfterCheckout(worktreePath);
      }

      const result: WorktreeMcpStatusResult = {
        attached: worktreePath !== null,
        worktreePath,
        branch: checkedOutBranch ?? recordedBranch,
        projectWorkspaceRoot: project.workspaceRoot,
        defaultStartFromOrigin,
      };
      return result;
    },
  );

  const listRefs: WorktreeMcpService["Service"]["listRefs"] = Effect.fn(
    "WorktreeMcpService.listRefs",
  )(function* ({ worktreePath, workspaceRoot, ...refs }) {
    // Storage cleanup removes a worktree but keeps its path on the thread.
    const cwd =
      worktreePath !== null && (yield* fileSystem.exists(worktreePath))
        ? worktreePath
        : workspaceRoot;
    return yield* gitWorkflow.listRefs({ ...refs, cwd });
  });

  return WorktreeMcpService.of({ handoff, createWorktree, switchDirectory, status, listRefs });
});

export const layer: Layer.Layer<
  WorktreeMcpService,
  never,
  | SecureRandom.SecureRandom
  | Path.Path
  | FileSystem.FileSystem
  | VcsDriverRegistry.VcsDriverRegistry
  | ThreadManagementService.ThreadManagementService
  | ProjectService.ProjectService
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | ProjectSetupScriptRunner.ProjectSetupScriptRunner
  | VcsStatusBroadcaster.VcsStatusBroadcaster
  | TaskFolders.TaskFolders
> = Layer.effect(WorktreeMcpService, make);
