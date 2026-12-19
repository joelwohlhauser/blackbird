import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";

const migrationEntries = [
  [1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")],
  [
    2,
    "OrchestrationCommandReceipts",
    () => import("./Migrations/002_OrchestrationCommandReceipts.ts"),
  ],
  [3, "CheckpointDiffBlobs", () => import("./Migrations/003_CheckpointDiffBlobs.ts")],
  [4, "ProviderSessionRuntime", () => import("./Migrations/004_ProviderSessionRuntime.ts")],
  [5, "Projections", () => import("./Migrations/005_Projections.ts")],
  [
    6,
    "ProjectionThreadSessionRuntimeModeColumns",
    () => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"),
  ],
  [
    7,
    "ProjectionThreadMessageAttachments",
    () => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"),
  ],
  [
    8,
    "ProjectionThreadActivitySequence",
    () => import("./Migrations/008_ProjectionThreadActivitySequence.ts"),
  ],
  [9, "ProviderSessionRuntimeMode", () => import("./Migrations/009_ProviderSessionRuntimeMode.ts")],
  [
    10,
    "ProjectionThreadsRuntimeMode",
    () => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"),
  ],
  [
    11,
    "OrchestrationThreadCreatedRuntimeMode",
    () => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"),
  ],
  [
    12,
    "ProjectionThreadsInteractionMode",
    () => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"),
  ],
  [
    13,
    "ProjectionThreadProposedPlans",
    () => import("./Migrations/013_ProjectionThreadProposedPlans.ts"),
  ],
  [
    14,
    "ProjectionThreadProposedPlanImplementation",
    () => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"),
  ],
  [
    15,
    "ProjectionTurnsSourceProposedPlan",
    () => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"),
  ],
  [
    16,
    "CanonicalizeModelSelections",
    () => import("./Migrations/016_CanonicalizeModelSelections.ts"),
  ],
  [
    17,
    "ProjectionThreadsArchivedAt",
    () => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"),
  ],
  [
    18,
    "ProjectionThreadsArchivedAtIndex",
    () => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"),
  ],
  [
    19,
    "ProjectionSnapshotLookupIndexes",
    () => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"),
  ],
  [20, "AuthAccessManagement", () => import("./Migrations/020_AuthAccessManagement.ts")],
  [21, "AuthSessionClientMetadata", () => import("./Migrations/021_AuthSessionClientMetadata.ts")],
  [
    22,
    "AuthSessionLastConnectedAt",
    () => import("./Migrations/022_AuthSessionLastConnectedAt.ts"),
  ],
  [
    23,
    "ProjectionThreadShellSummary",
    () => import("./Migrations/023_ProjectionThreadShellSummary.ts"),
  ],
  [
    24,
    "BackfillProjectionThreadShellSummary",
    () => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"),
  ],
  [
    25,
    "CleanupInvalidProjectionPendingApprovals",
    () => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"),
  ],
  [
    26,
    "CanonicalizeModelSelectionOptions",
    () => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"),
  ],
  [
    27,
    "ProviderSessionRuntimeInstanceId",
    () => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"),
  ],
  [
    28,
    "ProjectionThreadSessionInstanceId",
    () => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"),
  ],
  [
    29,
    "ProjectionThreadDetailOrderingIndexes",
    () => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"),
  ],
  [
    30,
    "ProjectionThreadShellArchiveIndexes",
    () => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"),
  ],
  [31, "AuthAuthorizationScopes", () => import("./Migrations/031_AuthAuthorizationScopes.ts")],
  [
    32,
    "AuthPairingProofKeyThumbprint",
    () => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"),
  ],
  [33, "ProjectionThreadsSettled", () => import("./Migrations/033_ProjectionThreadsSettled.ts")],
  [34, "ProjectionThreadsSnoozed", () => import("./Migrations/034_ProjectionThreadsSnoozed.ts")],
  [
    35,
    "ProjectionThreadTitleRegeneration",
    () => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"),
  ],
  [36, "ProjectionThreadsPinned", () => import("./Migrations/036_ProjectionThreadsPinned.ts")],
  [
    37,
    "ProjectionTurnsKeysetIndex",
    () => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"),
  ],
  [
    38,
    "ProjectionThreadsPinOrderKey",
    () => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"),
  ],
  [
    39,
    "ProjectionProjectsDefaultThreadEnvMode",
    () => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"),
  ],
  [
    40,
    "ProjectionProjectFaviconPath",
    () => import("./Migrations/040_ProjectionProjectFaviconPath.ts"),
  ],
  [
    41,
    "AuthSessionClientConnection",
    () => import("./Migrations/041_AuthSessionClientConnection.ts"),
  ],
  [
    42,
    "ProjectionThreadLinkedPullRequest",
    () => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"),
  ],
  [
    43,
    "ProjectionThreadsUnsettledAt",
    () => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"),
  ],
  [44, "WorkspaceHandoffs", () => import("./Migrations/044_WorkspaceHandoffs.ts")],
  [
    45,
    "ProjectionThreadLinkedPullRequestRepair",
    () => import("./Migrations/045_ProjectionThreadLinkedPullRequestRepair.ts"),
  ],
  [
    46,
    "ClearAutomaticProjectModelDefaults",
    () => import("./Migrations/046_ClearAutomaticProjectModelDefaults.ts"),
  ],
  [47, "ProjectionProjectIcon", () => import("./Migrations/047_ProjectionProjectIcon.ts")],
  [
    48,
    "ProjectionProjectsAutoPull",
    () => import("./Migrations/048_ProjectionProjectsAutoPull.ts"),
  ],
  [
    49,
    "RepairAutomaticSettlementTimestamps",
    () => import("./Migrations/049_RepairAutomaticSettlementTimestamps.ts"),
  ],
  [
    50,
    "ProjectionThreadBranchPullRequest",
    () => import("./Migrations/050_ProjectionThreadBranchPullRequest.ts"),
  ],
  [
    51,
    "ProjectionThreadsActiveOrderKey",
    () => import("./Migrations/051_ProjectionThreadsActiveOrderKey.ts"),
  ],
  [
    52,
    "ProjectionThreadPullRequests",
    () => import("./Migrations/052_ProjectionThreadPullRequests.ts"),
  ],
  [
    53,
    "ProjectionThreadMessageContext",
    () => import("./Migrations/053_ProjectionThreadMessageContext.ts"),
  ],
  [
    54,
    "ProjectionThreadTitleState",
    () => import("./Migrations/054_ProjectionThreadTitleState.ts"),
  ],
  [55, "PullRequestFilesViewed", () => import("./Migrations/055_PullRequestFilesViewed.ts")],
  [
    56,
    "ProjectionThreadsAutoSettleDisabledAt",
    () => import("./Migrations/056_ProjectionThreadsAutoSettleDisabledAt.ts"),
  ],
  [57, "OrchestrationV2", () => import("./Migrations/057_OrchestrationV2.ts")],
  [
    58,
    "RemoveRedundantProjectionIndexes",
    () => import("./Migrations/058_RemoveRedundantProjectionIndexes.ts"),
  ],
  [59, "ScheduledTaskWebhooks", () => import("./Migrations/059_ScheduledTaskWebhooks.ts")],
  [60, "WebhookRelayDeliveries", () => import("./Migrations/060_WebhookRelayDeliveries.ts")],
  [
    61,
    "AuthSessionClientConnectionRepair",
    () => import("./Migrations/061_AuthSessionClientConnectionRepair.ts"),
  ],
  [62, "McpAppModelContext", () => import("./Migrations/062_McpAppModelContext.ts")],
  [
    63,
    "ThreadSnapshotWindowIndexes",
    () => import("./Migrations/063_ThreadSnapshotWindowIndexes.ts"),
  ],
  [64, "PullRequestReviewGuides", () => import("./Migrations/064_PullRequestReviewGuides.ts")],
  [65, "ThreadFailureLookupIndex", () => import("./Migrations/065_ThreadFailureLookupIndex.ts")],
  [66, "DropUnusedV1Projections", () => import("./Migrations/066_DropUnusedV1Projections.ts")],
  [
    67,
    "CanonicalizeThreadPullRequestLinks",
    () => import("./Migrations/067_CanonicalizeThreadPullRequestLinks.ts"),
  ],
  [68, "CodexUsageNativeTurnIndex", () => import("./Migrations/068_CodexUsageNativeTurnIndex.ts")],
  [
    69,
    "RepairClientSettlementTimestamps",
    () => import("./Migrations/069_RepairClientSettlementTimestamps.ts"),
  ],
  [70, "WebhookDedupe", () => import("./Migrations/070_WebhookDedupe.ts")],
  [71, "ShellStopRequestIndex", () => import("./Migrations/071_ShellStopRequestIndex.ts")],
  [72, "ThreadMessageSearch", () => import("./Migrations/072_ThreadMessageSearch.ts")],
  [73, "PeerLinks", () => import("./Migrations/073_PeerLinks.ts")],
  [74, "PeerLinkFence", () => import("./Migrations/074_PeerLinkFence.ts")],
  [75, "WaitingLinkRequestIndex", () => import("./Migrations/075_WaitingLinkRequestIndex.ts")],
  [76, "ActiveTurnItemIndexes", () => import("./Migrations/076_ActiveTurnItemIndexes.ts")],
  [
    77,
    "ExcludeAttachmentPlaceholdersFromSearch",
    () => import("./Migrations/077_ExcludeAttachmentPlaceholdersFromSearch.ts"),
  ],
  [78, "SubagentDeliveryState", () => import("./Migrations/078_SubagentDeliveryState.ts")],
  [
    79,
    "ProjectionProjectsPinArchive",
    () => import("./Migrations/079_ProjectionProjectsPinArchive.ts"),
  ],
  [
    80,
    "ScheduledTaskCatchUpRecord",
    () => import("./Migrations/080_ScheduledTaskCatchUpRecord.ts"),
  ],
  [
    81,
    "RepairBooleanSettledOverride",
    () => import("./Migrations/081_RepairBooleanSettledOverride.ts"),
  ],
  [
    82,
    "DropOrchestrationEventCorrelationIndex",
    () => import("./Migrations/082_DropOrchestrationEventCorrelationIndex.ts"),
  ],
  [83, "DelegatedRecoveryIndexes", () => import("./Migrations/083_DelegatedRecoveryIndexes.ts")],
  [84, "ScheduledTaskThreadMode", () => import("./Migrations/084_ScheduledTaskThreadMode.ts")],
  [85, "ScheduledTaskOnceRunAt", () => import("./Migrations/085_ScheduledTaskOnceRunAt.ts")],
  [86, "SlackInbox", () => import("./Migrations/086_SlackInbox.ts")],
  [87, "SlackThreadLinks", () => import("./Migrations/087_SlackThreadLinks.ts")],
  [88, "SlackSidebarLayout", () => import("./Migrations/088_SlackSidebarLayout.ts")],
  [89, "SlackInboxLatestThread", () => import("./Migrations/089_SlackInboxLatestThread.ts")],
  [
    90,
    "SlackInboxDirectMessageThread",
    () => import("./Migrations/090_SlackInboxDirectMessageThread.ts"),
  ],
  [
    91,
    "ProjectionMessageSearchText",
    () => import("./Migrations/091_ProjectionMessageSearchText.ts"),
  ],
  [92, "TurnItemConversationIndex", () => import("./Migrations/092_TurnItemConversationIndex.ts")],
  [93, "CommandReadIndexes", () => import("./Migrations/093_CommandReadIndexes.ts")],
  [94, "LastExecutedRunIndex", () => import("./Migrations/094_LastExecutedRunIndex.ts")],
  [95, "TurnItemCounts", () => import("./Migrations/095_TurnItemCounts.ts")],
  [96, "QueuedTurnInputIndex", () => import("./Migrations/096_QueuedTurnInputIndex.ts")],
  [
    97,
    "ProjectionProjectsCustomTitle",
    () => import("./Migrations/097_ProjectionProjectsCustomTitle.ts"),
  ],
  [98, "TurnItemTypeStatusIndex", () => import("./Migrations/098_TurnItemTypeStatusIndex.ts")],
  [99, "ShellThreadReadIndexes", () => import("./Migrations/099_ShellThreadReadIndexes.ts")],
  [100, "AuthConnectDevices", () => import("./Migrations/100_AuthConnectDevices.ts")],
  [101, "AuthConnectDeniedRequests", () => import("./Migrations/101_AuthConnectDeniedRequests.ts")],
  [102, "DropSlack", () => import("./Migrations/102_DropSlack.ts")],
  [
    103,
    "QueuedTurnInputIndexJsonValid",
    () => import("./Migrations/103_QueuedTurnInputIndexJsonValid.ts"),
  ],
  [104, "ProviderTurnAttemptIndex", () => import("./Migrations/104_ProviderTurnAttemptIndex.ts")],
  [
    105,
    "TurnItemMessageOrdinalIndex",
    () => import("./Migrations/105_TurnItemMessageOrdinalIndex.ts"),
  ],
  [106, "TurnItemInlineWorkOutput", () => import("./Migrations/106_TurnItemInlineWorkOutput.ts")],
  [
    107,
    "RepairStaleTitleRegeneration",
    () => import("./Migrations/107_RepairStaleTitleRegeneration.ts"),
  ],
  [108, "LinearIssueTagsFromBranch", () => import("./Migrations/108_LinearIssueTagsFromBranch.ts")],
  [109, "IssueTrackerBindings", () => import("./Migrations/109_IssueTrackerBindings.ts")],
  [110, "ActiveShellIndexIndexes", () => import("./Migrations/110_ActiveShellIndexIndexes.ts")],
  [111, "BackgroundRecoveryIndexes", () => import("./Migrations/111_BackgroundRecoveryIndexes.ts")],
  [112, "TurnStartReadIndexes", () => import("./Migrations/112_TurnStartReadIndexes.ts")],
  [113, "DelegatedTaskReadIndexes", () => import("./Migrations/113_DelegatedTaskReadIndexes.ts")],
  [114, "ThreadItemCounts", () => import("./Migrations/114_ThreadItemCounts.ts")],
  [
    115,
    "IssueTrackerAdditionalScopes",
    () => import("./Migrations/115_IssueTrackerAdditionalScopes.ts"),
  ],
  [
    116,
    "ProjectionProjectsTrackedFolders",
    () => import("./Migrations/116_ProjectionProjectsTrackedFolders.ts"),
  ],
  [117, "TaskFolders", () => import("./Migrations/117_TaskFolders.ts")],
  [118, "WorktreePathKeyIndex", () => import("./Migrations/118_WorktreePathKeyIndex.ts")],
  [119, "DeferredSlashCommandIndex", () => import("./Migrations/119_DeferredSlashCommandIndex.ts")],
  [120, "IssueTrackerAccounts", () => import("./Migrations/120_IssueTrackerAccounts.ts")],
  [121, "Workflows", () => import("./Migrations/121_Workflows.ts")],
  [122, "SupersededRunAttemptIndex", () => import("./Migrations/122_SupersededRunAttemptIndex.ts")],
  [123, "LayoutCommandApprovals", () => import("./Migrations/123_LayoutCommandApprovals.ts")],
  [124, "WorkflowSkippedRuns", () => import("./Migrations/124_WorkflowSkippedRuns.ts")],
  [125, "WorkflowRunIndexes", () => import("./Migrations/125_WorkflowRunIndexes.ts")],
  [126, "WorkflowRunTags", () => import("./Migrations/126_WorkflowRunTags.ts")],
  [127, "ForkHistoryMembership", () => import("./Migrations/127_ForkHistoryMembership.ts")],
  [128, "WorkflowMailSender", () => import("./Migrations/128_WorkflowMailSender.ts")],
  [129, "WorkflowPools", () => import("./Migrations/129_WorkflowPools.ts")],
  [130, "WorkflowRunSubject", () => import("./Migrations/130_WorkflowRunSubject.ts")],
  [
    131,
    "PeerLinkReachabilityErrors",
    () => import("./Migrations/131_PeerLinkReachabilityErrors.ts"),
  ],
  [132, "WorkflowOpenedRunReceipts", () => import("./Migrations/132_WorkflowOpenedRunReceipts.ts")],
  [133, "WorkflowRunTagIndex", () => import("./Migrations/133_WorkflowRunTagIndex.ts")],
  [134, "PullRequestThreadIndex", () => import("./Migrations/134_PullRequestThreadIndex.ts")],
  [
    135,
    "WorkflowRunReferenceLookup",
    () => import("./Migrations/135_WorkflowRunReferenceLookup.ts"),
  ],
  [
    136,
    "ScheduledTaskPendingOutcome",
    () => import("./Migrations/136_ScheduledTaskPendingOutcome.ts"),
  ],
  [137, "ScheduledRunPromptIndex", () => import("./Migrations/137_ScheduledRunPromptIndex.ts")],
  [
    138,
    "RunRestartContinuationIndex",
    () => import("./Migrations/138_RunRestartContinuationIndex.ts"),
  ],
  [139, "PendingSettleScripts", () => import("./Migrations/139_PendingSettleScripts.ts")],
  [140, "CleanMessageSearchIndex", () => import("./Migrations/140_CleanMessageSearchIndex.ts")],
  [141, "WorkflowRunResultPreviews", () => import("./Migrations/141_WorkflowRunResultPreviews.ts")],
  [
    142,
    "DropCommandReceiptSequenceIndex",
    () => import("./Migrations/142_DropCommandReceiptSequenceIndex.ts"),
  ],
  [
    143,
    "StripStoredToolOutputImageBytes",
    () => import("./Migrations/143_StripStoredToolOutputImageBytes.ts"),
  ],
  [
    144,
    "RefreshLinkLabelSearchText",
    () => import("./Migrations/144_RefreshLinkLabelSearchText.ts"),
  ],
  [145, "ScheduledTaskGateScript", () => import("./Migrations/145_ScheduledTaskGateScript.ts")],
  [
    146,
    "DropUnusedNodeAndTurnItemIndexes",
    () => import("./Migrations/146_DropUnusedNodeAndTurnItemIndexes.ts"),
  ],
  [147, "EffectClaimIndex", () => import("./Migrations/147_EffectClaimIndex.ts")],
  [
    148,
    "ActiveShellIndexDelegatedFrom",
    () => import("./Migrations/148_ActiveShellIndexDelegatedFrom.ts"),
  ],
  [
    149,
    "TurnItemFoldPlanningIndexes",
    () => import("./Migrations/149_TurnItemFoldPlanningIndexes.ts"),
  ],
  [150, "LimitRecoveryWakeIndex", () => import("./Migrations/150_LimitRecoveryWakeIndex.ts")],
  [151, "PendingHandoffIndex", () => import("./Migrations/151_PendingHandoffIndex.ts")],
  [152, "ThreadWorktreeLookupIndex", () => import("./Migrations/152_ThreadWorktreeLookupIndex.ts")],
  [153, "IssueThreadIndex", () => import("./Migrations/153_IssueThreadIndex.ts")],
  [154, "ScheduledTaskSendMode", () => import("./Migrations/154_ScheduledTaskSendMode.ts")],
  [
    155,
    "SubagentResultTransferIndex",
    () => import("./Migrations/155_SubagentResultTransferIndex.ts"),
  ],
  [156, "EffectOutboxPruneIndex", () => import("./Migrations/156_EffectOutboxPruneIndex.ts")],
  [157, "WorkflowStepThreadIndex", () => import("./Migrations/157_WorkflowStepThreadIndex.ts")],
  [158, "HomeWidgets", () => import("./Migrations/158_HomeWidgets.ts")],
  [
    159,
    "HomeWidgetInlineWorkOutput",
    () => import("./Migrations/159_HomeWidgetInlineWorkOutput.ts"),
  ],
  [160, "ActiveThreadGroupIndex", () => import("./Migrations/160_ActiveThreadGroupIndex.ts")],
  [161, "WebhookTaskDueIndex", () => import("./Migrations/161_WebhookTaskDueIndex.ts")],
  [162, "GuestShareLookupIndex", () => import("./Migrations/162_GuestShareLookupIndex.ts")],
  [163, "RunUpdatedEventIndex", () => import("./Migrations/163_RunUpdatedEventIndex.ts")],
  [
    164,
    "WorkflowRunsByWorkflowIndex",
    () => import("./Migrations/164_WorkflowRunsByWorkflowIndex.ts"),
  ],
  [165, "WorkflowExpiryIndexes", () => import("./Migrations/165_WorkflowExpiryIndexes.ts")],
  [166, "WorkflowRunningStepIndex", () => import("./Migrations/166_WorkflowRunningStepIndex.ts")],
  [167, "FreshContextRunIndex", () => import("./Migrations/167_FreshContextRunIndex.ts")],
  [
    168,
    "WorkflowRunsParentWaitIndex",
    () => import("./Migrations/168_WorkflowRunsParentWaitIndex.ts"),
  ],
  [169, "LiveRunForkIndex", () => import("./Migrations/169_LiveRunForkIndex.ts")],
  [
    170,
    "ProjectSettledThreadsIndex",
    () => import("./Migrations/170_ProjectSettledThreadsIndex.ts"),
  ],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const knownBlackbirdLedgerNames = new Map<number, string>([
  [41, "WorkspaceHandoffs"],
  [42, "WorkspaceHandoffs"],
]);

// Each of these scans or rewrites every turn item, event, or message: 149 took 38s on a 10 GB
// database while the rest took milliseconds. Startup screens warn before these, so tag new ones.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  63, 65, 67, 69, 71, 72, 75, 76, 91, 92, 95, 96, 98, 103, 105, 106, 111, 140, 143, 144, 149, 159,
]);

const makeMigrationLoader = (throughId?: number): Migrator.Loader<never> =>
  Effect.succeed(
    migrationEntries
      .filter(([id]) => throughId === undefined || id <= throughId)
      .map(([id, name, load]) => [id, name, Effect.promise(load)] as const),
  );

const FIRST_V2_MIGRATION_ID = 57;
const manifestNames = new Map<number, string>(migrationManifest);
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));
type MigrationRow = { readonly id: number; readonly name: string };

// A track switch is safe only when this build knows the recorded V2 history. Older
// databases can have site-local migrations before V2, so those remain warnings.
export function checkMigrationHistory(
  recorded: ReadonlyArray<MigrationRow>,
  throughId = BUILD_MIGRATION_HEAD,
) {
  const unknown = recorded.findLast(
    ({ id }) => id >= FIRST_V2_MIGRATION_ID && !manifestNames.has(id),
  );
  if (unknown) {
    return {
      reason: `This Blackbird build does not support database migration ${unknown.id}_${unknown.name}. Its latest migration is ${BUILD_MIGRATION_HEAD}. Start the build that wrote the database or update to a release that includes this migration.`,
    };
  }

  const latest = recorded.at(-1)?.id ?? 0;
  const names = new Map(recorded.map(({ id, name }) => [id, name]));
  for (const [id, name] of migrationManifest) {
    if (id < FIRST_V2_MIGRATION_ID || id > latest || id > throughId) continue;
    const actual = names.get(id);
    if (actual !== name) {
      return {
        reason: `This database's migration history would skip ${id}_${name} (recorded: ${actual ?? "nothing"}). Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
      };
    }
  }
  return { latest };
}

export const checkMigrations = Effect.fn("checkMigrations")(function* (throughId?: number) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return { latest: 0 };
  const recorded = yield* sql<MigrationRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  const result = checkMigrationHistory(recorded, throughId);
  if (result.reason !== undefined) {
    return yield* new Migrator.MigrationError({ kind: "BadState", message: result.reason });
  }
  const divergent = recorded.flatMap(({ id, name }) => {
    const expected = manifestNames.get(id);
    return expected === name || knownBlackbirdLedgerNames.get(id) === name
      ? []
      : [`${id}:${name} (this build: ${expected ?? "unknown"})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return { latest: result.latest };
});

export const isDatabaseBusy = (cause: unknown) =>
  SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError";

// Closing a writer can checkpoint a WAL left by a crashed server, even without a single write.
export const checkDatabaseFile = Effect.fn("checkDatabaseFile")(function* (
  filename: string,
  options?: {
    readonly writerWorker?: boolean;
    readonly sqliteClientLayer?: typeof NodeSqliteClient.layer;
  },
) {
  const clientLayer = options?.sqliteClientLayer ?? NodeSqliteClient.layer;
  yield* checkMigrations().pipe(
    Effect.provide(
      clientLayer({
        ...(options?.writerWorker === undefined ? {} : { writerWorker: options.writerWorker }),
        filename,
        readonly: true,
      }),
    ),
  );
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  const { latest: latestRecordedId } = yield* checkMigrations(toMigrationInclusive);
  // The desktop waits past its readiness budget until the finished line follows this one.
  if (latestRecordedId < (toMigrationInclusive ?? BUILD_MIGRATION_HEAD)) {
    yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  }
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [];
  yield* Effect.gen(function* () {
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) ? { long: true } : {}),
      };
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, step);
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(formatDatabaseMigrationProgress(step)).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
