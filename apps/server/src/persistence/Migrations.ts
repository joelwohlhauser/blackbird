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

import Migration0001 from "./Migrations/001_OrchestrationEvents.ts";
import Migration0002 from "./Migrations/002_OrchestrationCommandReceipts.ts";
import Migration0003 from "./Migrations/003_CheckpointDiffBlobs.ts";
import Migration0004 from "./Migrations/004_ProviderSessionRuntime.ts";
import Migration0005 from "./Migrations/005_Projections.ts";
import Migration0006 from "./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts";
import Migration0007 from "./Migrations/007_ProjectionThreadMessageAttachments.ts";
import Migration0008 from "./Migrations/008_ProjectionThreadActivitySequence.ts";
import Migration0009 from "./Migrations/009_ProviderSessionRuntimeMode.ts";
import Migration0010 from "./Migrations/010_ProjectionThreadsRuntimeMode.ts";
import Migration0011 from "./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts";
import Migration0012 from "./Migrations/012_ProjectionThreadsInteractionMode.ts";
import Migration0013 from "./Migrations/013_ProjectionThreadProposedPlans.ts";
import Migration0014 from "./Migrations/014_ProjectionThreadProposedPlanImplementation.ts";
import Migration0015 from "./Migrations/015_ProjectionTurnsSourceProposedPlan.ts";
import Migration0016 from "./Migrations/016_CanonicalizeModelSelections.ts";
import Migration0017 from "./Migrations/017_ProjectionThreadsArchivedAt.ts";
import Migration0018 from "./Migrations/018_ProjectionThreadsArchivedAtIndex.ts";
import Migration0019 from "./Migrations/019_ProjectionSnapshotLookupIndexes.ts";
import Migration0020 from "./Migrations/020_AuthAccessManagement.ts";
import Migration0021 from "./Migrations/021_AuthSessionClientMetadata.ts";
import Migration0022 from "./Migrations/022_AuthSessionLastConnectedAt.ts";
import Migration0023 from "./Migrations/023_ProjectionThreadShellSummary.ts";
import Migration0024 from "./Migrations/024_BackfillProjectionThreadShellSummary.ts";
import Migration0025 from "./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts";
import Migration0026 from "./Migrations/026_CanonicalizeModelSelectionOptions.ts";
import Migration0027 from "./Migrations/027_ProviderSessionRuntimeInstanceId.ts";
import Migration0028 from "./Migrations/028_ProjectionThreadSessionInstanceId.ts";
import Migration0029 from "./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts";
import Migration0030 from "./Migrations/030_ProjectionThreadShellArchiveIndexes.ts";
import Migration0031 from "./Migrations/031_AuthAuthorizationScopes.ts";
import Migration0032 from "./Migrations/032_AuthPairingProofKeyThumbprint.ts";
import Migration0033 from "./Migrations/033_ProjectionThreadsSettled.ts";
import Migration0034 from "./Migrations/034_ProjectionThreadsSnoozed.ts";
import Migration0035 from "./Migrations/035_ProjectionThreadTitleRegeneration.ts";
import Migration0036 from "./Migrations/036_ProjectionThreadsPinned.ts";
import Migration0037 from "./Migrations/037_ProjectionTurnsKeysetIndex.ts";
import Migration0038 from "./Migrations/038_ProjectionThreadsPinOrderKey.ts";
import Migration0039 from "./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts";
import Migration0040 from "./Migrations/040_ProjectionProjectFaviconPath.ts";
import Migration0041 from "./Migrations/041_AuthSessionClientConnection.ts";
import Migration0042 from "./Migrations/042_ProjectionThreadLinkedPullRequest.ts";
import Migration0043 from "./Migrations/043_ProjectionThreadsUnsettledAt.ts";
import Migration0044 from "./Migrations/044_WorkspaceHandoffs.ts";
import Migration0045 from "./Migrations/045_ProjectionThreadLinkedPullRequestRepair.ts";
import Migration0046 from "./Migrations/046_ClearAutomaticProjectModelDefaults.ts";
import Migration0047 from "./Migrations/047_ProjectionProjectIcon.ts";
import Migration0048 from "./Migrations/048_ProjectionProjectsAutoPull.ts";
import Migration0049 from "./Migrations/049_RepairAutomaticSettlementTimestamps.ts";
import Migration0050 from "./Migrations/050_ProjectionThreadBranchPullRequest.ts";
import Migration0051 from "./Migrations/051_ProjectionThreadsActiveOrderKey.ts";
import Migration0052 from "./Migrations/052_ProjectionThreadPullRequests.ts";
import Migration0053 from "./Migrations/053_ProjectionThreadMessageContext.ts";
import Migration0054 from "./Migrations/054_ProjectionThreadTitleState.ts";
import Migration0055 from "./Migrations/055_PullRequestFilesViewed.ts";
import Migration0056 from "./Migrations/056_ProjectionThreadsAutoSettleDisabledAt.ts";
import Migration0057 from "./Migrations/057_OrchestrationV2.ts";
import Migration0058 from "./Migrations/058_RemoveRedundantProjectionIndexes.ts";
import Migration0059 from "./Migrations/059_ScheduledTaskWebhooks.ts";
import Migration0060 from "./Migrations/060_WebhookRelayDeliveries.ts";
import Migration0061 from "./Migrations/061_AuthSessionClientConnectionRepair.ts";
import Migration0062 from "./Migrations/062_McpAppModelContext.ts";
import Migration0063 from "./Migrations/063_ThreadSnapshotWindowIndexes.ts";
import Migration0064 from "./Migrations/064_PullRequestReviewGuides.ts";
import Migration0065 from "./Migrations/065_ThreadFailureLookupIndex.ts";
import Migration0066 from "./Migrations/066_DropUnusedV1Projections.ts";
import Migration0067 from "./Migrations/067_CanonicalizeThreadPullRequestLinks.ts";
import Migration0068 from "./Migrations/068_CodexUsageNativeTurnIndex.ts";
import Migration0069 from "./Migrations/069_RepairClientSettlementTimestamps.ts";
import Migration0070 from "./Migrations/070_WebhookDedupe.ts";
import Migration0071 from "./Migrations/071_ShellStopRequestIndex.ts";
import Migration0072 from "./Migrations/072_ThreadMessageSearch.ts";
import Migration0073 from "./Migrations/073_PeerLinks.ts";
import Migration0074 from "./Migrations/074_PeerLinkFence.ts";
import Migration0075 from "./Migrations/075_WaitingLinkRequestIndex.ts";
import Migration0076 from "./Migrations/076_ActiveTurnItemIndexes.ts";
import Migration0077 from "./Migrations/077_ExcludeAttachmentPlaceholdersFromSearch.ts";
import Migration0078 from "./Migrations/078_SubagentDeliveryState.ts";
import Migration0079 from "./Migrations/079_ProjectionProjectsPinArchive.ts";
import Migration0080 from "./Migrations/080_ScheduledTaskCatchUpRecord.ts";
import Migration0081 from "./Migrations/081_RepairBooleanSettledOverride.ts";
import Migration0082 from "./Migrations/082_DropOrchestrationEventCorrelationIndex.ts";
import Migration0083 from "./Migrations/083_DelegatedRecoveryIndexes.ts";
import Migration0084 from "./Migrations/084_ScheduledTaskThreadMode.ts";
import Migration0085 from "./Migrations/085_ScheduledTaskOnceRunAt.ts";
import Migration0086 from "./Migrations/086_SlackInbox.ts";
import Migration0087 from "./Migrations/087_SlackThreadLinks.ts";
import Migration0088 from "./Migrations/088_SlackSidebarLayout.ts";
import Migration0089 from "./Migrations/089_SlackInboxLatestThread.ts";
import Migration0090 from "./Migrations/090_SlackInboxDirectMessageThread.ts";
import Migration0091 from "./Migrations/091_ProjectionMessageSearchText.ts";
import Migration0092 from "./Migrations/092_TurnItemConversationIndex.ts";
import Migration0093 from "./Migrations/093_CommandReadIndexes.ts";
import Migration0094 from "./Migrations/094_LastExecutedRunIndex.ts";
import Migration0095 from "./Migrations/095_TurnItemCounts.ts";
import Migration0096 from "./Migrations/096_QueuedTurnInputIndex.ts";
import Migration0097 from "./Migrations/097_ProjectionProjectsCustomTitle.ts";
import Migration0098 from "./Migrations/098_TurnItemTypeStatusIndex.ts";
import Migration0099 from "./Migrations/099_ShellThreadReadIndexes.ts";
import Migration0100 from "./Migrations/100_AuthConnectDevices.ts";
import Migration0101 from "./Migrations/101_AuthConnectDeniedRequests.ts";
import Migration0102 from "./Migrations/102_DropSlack.ts";
import Migration0103 from "./Migrations/103_QueuedTurnInputIndexJsonValid.ts";
import Migration0104 from "./Migrations/104_ProviderTurnAttemptIndex.ts";
import Migration0105 from "./Migrations/105_TurnItemMessageOrdinalIndex.ts";
import Migration0106 from "./Migrations/106_TurnItemInlineWorkOutput.ts";
import Migration0107 from "./Migrations/107_RepairStaleTitleRegeneration.ts";
import Migration0108 from "./Migrations/108_LinearIssueTagsFromBranch.ts";
import Migration0109 from "./Migrations/109_IssueTrackerBindings.ts";
import Migration0110 from "./Migrations/110_ActiveShellIndexIndexes.ts";
import Migration0111 from "./Migrations/111_BackgroundRecoveryIndexes.ts";
import Migration0112 from "./Migrations/112_TurnStartReadIndexes.ts";
import Migration0113 from "./Migrations/113_DelegatedTaskReadIndexes.ts";
import Migration0114 from "./Migrations/114_ThreadItemCounts.ts";
import Migration0115 from "./Migrations/115_IssueTrackerAdditionalScopes.ts";
import Migration0116 from "./Migrations/116_ProjectionProjectsTrackedFolders.ts";
import Migration0117 from "./Migrations/117_TaskFolders.ts";
import Migration0118 from "./Migrations/118_WorktreePathKeyIndex.ts";
import Migration0119 from "./Migrations/119_DeferredSlashCommandIndex.ts";
import Migration0120 from "./Migrations/120_IssueTrackerAccounts.ts";
import Migration0121 from "./Migrations/121_Workflows.ts";
import Migration0122 from "./Migrations/122_SupersededRunAttemptIndex.ts";
import Migration0123 from "./Migrations/123_LayoutCommandApprovals.ts";
import Migration0124 from "./Migrations/124_WorkflowSkippedRuns.ts";
import Migration0125 from "./Migrations/125_WorkflowRunIndexes.ts";
import Migration0126 from "./Migrations/126_WorkflowRunTags.ts";
import Migration0127 from "./Migrations/127_ForkHistoryMembership.ts";
import Migration0128 from "./Migrations/128_WorkflowMailSender.ts";
import Migration0129 from "./Migrations/129_WorkflowPools.ts";
import Migration0130 from "./Migrations/130_WorkflowRunSubject.ts";
import Migration0131 from "./Migrations/131_PeerLinkReachabilityErrors.ts";
import Migration0132 from "./Migrations/132_WorkflowOpenedRunReceipts.ts";
import Migration0133 from "./Migrations/133_WorkflowRunTagIndex.ts";
import Migration0134 from "./Migrations/134_PullRequestThreadIndex.ts";
import Migration0135 from "./Migrations/135_WorkflowRunReferenceLookup.ts";
import Migration0136 from "./Migrations/136_ScheduledTaskPendingOutcome.ts";
import Migration0137 from "./Migrations/137_ScheduledRunPromptIndex.ts";
import Migration0138 from "./Migrations/138_RunRestartContinuationIndex.ts";
import Migration0139 from "./Migrations/139_PendingSettleScripts.ts";
import Migration0140 from "./Migrations/140_CleanMessageSearchIndex.ts";
import Migration0141 from "./Migrations/141_WorkflowRunResultPreviews.ts";
import Migration0142 from "./Migrations/142_DropCommandReceiptSequenceIndex.ts";
import Migration0143 from "./Migrations/143_StripStoredToolOutputImageBytes.ts";
import Migration0144 from "./Migrations/144_RefreshLinkLabelSearchText.ts";
import Migration0145 from "./Migrations/145_ScheduledTaskGateScript.ts";
import Migration0146 from "./Migrations/146_DropUnusedNodeAndTurnItemIndexes.ts";
import Migration0147 from "./Migrations/147_EffectClaimIndex.ts";
import Migration0148 from "./Migrations/148_ActiveShellIndexDelegatedFrom.ts";
import Migration0149 from "./Migrations/149_TurnItemFoldPlanningIndexes.ts";
import Migration0150 from "./Migrations/150_LimitRecoveryWakeIndex.ts";
import Migration0151 from "./Migrations/151_PendingHandoffIndex.ts";
import Migration0152 from "./Migrations/152_ThreadWorktreeLookupIndex.ts";
import Migration0153 from "./Migrations/153_IssueThreadIndex.ts";
import Migration0154 from "./Migrations/154_ScheduledTaskSendMode.ts";
import Migration0155 from "./Migrations/155_SubagentResultTransferIndex.ts";
import Migration0156 from "./Migrations/156_EffectOutboxPruneIndex.ts";

const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProjectionThreadsArchivedAt", Migration0017],
  [18, "ProjectionThreadsArchivedAtIndex", Migration0018],
  [19, "ProjectionSnapshotLookupIndexes", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceId", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "ProjectionThreadsSettled", Migration0033],
  [34, "ProjectionThreadsSnoozed", Migration0034],
  [35, "ProjectionThreadTitleRegeneration", Migration0035],
  [36, "ProjectionThreadsPinned", Migration0036],
  [37, "ProjectionTurnsKeysetIndex", Migration0037],
  [38, "ProjectionThreadsPinOrderKey", Migration0038],
  [39, "ProjectionProjectsDefaultThreadEnvMode", Migration0039],
  [40, "ProjectionProjectFaviconPath", Migration0040],
  [41, "AuthSessionClientConnection", Migration0041],
  [42, "ProjectionThreadLinkedPullRequest", Migration0042],
  [43, "ProjectionThreadsUnsettledAt", Migration0043],
  [44, "WorkspaceHandoffs", Migration0044],
  [45, "ProjectionThreadLinkedPullRequestRepair", Migration0045],
  [46, "ClearAutomaticProjectModelDefaults", Migration0046],
  [47, "ProjectionProjectIcon", Migration0047],
  [48, "ProjectionProjectsAutoPull", Migration0048],
  [49, "RepairAutomaticSettlementTimestamps", Migration0049],
  [50, "ProjectionThreadBranchPullRequest", Migration0050],
  [51, "ProjectionThreadsActiveOrderKey", Migration0051],
  [52, "ProjectionThreadPullRequests", Migration0052],
  [53, "ProjectionThreadMessageContext", Migration0053],
  [54, "ProjectionThreadTitleState", Migration0054],
  [55, "PullRequestFilesViewed", Migration0055],
  [56, "ProjectionThreadsAutoSettleDisabledAt", Migration0056],
  // Preserve this migration's schema. Future V2 schema changes need new migrations.
  [57, "OrchestrationV2", Migration0057],
  [58, "RemoveRedundantProjectionIndexes", Migration0058],
  [59, "ScheduledTaskWebhooks", Migration0059],
  [60, "WebhookRelayDeliveries", Migration0060],
  [61, "AuthSessionClientConnectionRepair", Migration0061],
  [62, "McpAppModelContext", Migration0062],
  [63, "ThreadSnapshotWindowIndexes", Migration0063],
  [64, "PullRequestReviewGuides", Migration0064],
  [65, "ThreadFailureLookupIndex", Migration0065],
  [66, "DropUnusedV1Projections", Migration0066],
  [67, "CanonicalizeThreadPullRequestLinks", Migration0067],
  [68, "CodexUsageNativeTurnIndex", Migration0068],
  [69, "RepairClientSettlementTimestamps", Migration0069],
  [70, "WebhookDedupe", Migration0070],
  [71, "ShellStopRequestIndex", Migration0071],
  [72, "ThreadMessageSearch", Migration0072],
  [73, "PeerLinks", Migration0073],
  [74, "PeerLinkFence", Migration0074],
  [75, "WaitingLinkRequestIndex", Migration0075],
  [76, "ActiveTurnItemIndexes", Migration0076],
  [77, "ExcludeAttachmentPlaceholdersFromSearch", Migration0077],
  [78, "SubagentDeliveryState", Migration0078],
  [79, "ProjectionProjectsPinArchive", Migration0079],
  [80, "ScheduledTaskCatchUpRecord", Migration0080],
  [81, "RepairBooleanSettledOverride", Migration0081],
  [82, "DropOrchestrationEventCorrelationIndex", Migration0082],
  [83, "DelegatedRecoveryIndexes", Migration0083],
  [84, "ScheduledTaskThreadMode", Migration0084],
  [85, "ScheduledTaskOnceRunAt", Migration0085],
  [86, "SlackInbox", Migration0086],
  [87, "SlackThreadLinks", Migration0087],
  [88, "SlackSidebarLayout", Migration0088],
  [89, "SlackInboxLatestThread", Migration0089],
  [90, "SlackInboxDirectMessageThread", Migration0090],
  [91, "ProjectionMessageSearchText", Migration0091],
  [92, "TurnItemConversationIndex", Migration0092],
  [93, "CommandReadIndexes", Migration0093],
  [94, "LastExecutedRunIndex", Migration0094],
  [95, "TurnItemCounts", Migration0095],
  [96, "QueuedTurnInputIndex", Migration0096],
  [97, "ProjectionProjectsCustomTitle", Migration0097],
  [98, "TurnItemTypeStatusIndex", Migration0098],
  [99, "ShellThreadReadIndexes", Migration0099],
  [100, "AuthConnectDevices", Migration0100],
  [101, "AuthConnectDeniedRequests", Migration0101],
  [102, "DropSlack", Migration0102],
  [103, "QueuedTurnInputIndexJsonValid", Migration0103],
  [104, "ProviderTurnAttemptIndex", Migration0104],
  [105, "TurnItemMessageOrdinalIndex", Migration0105],
  [106, "TurnItemInlineWorkOutput", Migration0106],
  [107, "RepairStaleTitleRegeneration", Migration0107],
  [108, "LinearIssueTagsFromBranch", Migration0108],
  [109, "IssueTrackerBindings", Migration0109],
  [110, "ActiveShellIndexIndexes", Migration0110],
  [111, "BackgroundRecoveryIndexes", Migration0111],
  [112, "TurnStartReadIndexes", Migration0112],
  [113, "DelegatedTaskReadIndexes", Migration0113],
  [114, "ThreadItemCounts", Migration0114],
  [115, "IssueTrackerAdditionalScopes", Migration0115],
  [116, "ProjectionProjectsTrackedFolders", Migration0116],
  [117, "TaskFolders", Migration0117],
  [118, "WorktreePathKeyIndex", Migration0118],
  [119, "DeferredSlashCommandIndex", Migration0119],
  [120, "IssueTrackerAccounts", Migration0120],
  [121, "Workflows", Migration0121],
  [122, "SupersededRunAttemptIndex", Migration0122],
  [123, "LayoutCommandApprovals", Migration0123],
  [124, "WorkflowSkippedRuns", Migration0124],
  [125, "WorkflowRunIndexes", Migration0125],
  [126, "WorkflowRunTags", Migration0126],
  [127, "ForkHistoryMembership", Migration0127],
  [128, "WorkflowMailSender", Migration0128],
  [129, "WorkflowPools", Migration0129],
  [130, "WorkflowRunSubject", Migration0130],
  [131, "PeerLinkReachabilityErrors", Migration0131],
  [132, "WorkflowOpenedRunReceipts", Migration0132],
  [133, "WorkflowRunTagIndex", Migration0133],
  [134, "PullRequestThreadIndex", Migration0134],
  [135, "WorkflowRunReferenceLookup", Migration0135],
  [136, "ScheduledTaskPendingOutcome", Migration0136],
  [137, "ScheduledRunPromptIndex", Migration0137],
  [138, "RunRestartContinuationIndex", Migration0138],
  [139, "PendingSettleScripts", Migration0139],
  [140, "CleanMessageSearchIndex", Migration0140],
  [141, "WorkflowRunResultPreviews", Migration0141],
  [142, "DropCommandReceiptSequenceIndex", Migration0142],
  [143, "StripStoredToolOutputImageBytes", Migration0143],
  [144, "RefreshLinkLabelSearchText", Migration0144],
  [145, "ScheduledTaskGateScript", Migration0145],
  [146, "DropUnusedNodeAndTurnItemIndexes", Migration0146],
  [147, "EffectClaimIndex", Migration0147],
  [148, "ActiveShellIndexDelegatedFrom", Migration0148],
  [149, "TurnItemFoldPlanningIndexes", Migration0149],
  [150, "LimitRecoveryWakeIndex", Migration0150],
  [151, "PendingHandoffIndex", Migration0151],
  [152, "ThreadWorktreeLookupIndex", Migration0152],
  [153, "IssueThreadIndex", Migration0153],
  [154, "ScheduledTaskSendMode", Migration0154],
  [155, "SubagentResultTransferIndex", Migration0155],
  [156, "EffectOutboxPruneIndex", Migration0156],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const knownBlackbirdLedgerNames = new Map<number, string>([
  [41, "WorkspaceHandoffs"],
  [42, "WorkspaceHandoffs"],
]);

// Each of these scans or rewrites every turn item, event, or message: 149 took 38s on a 10 GB
// database while the rest took milliseconds. Startup screens warn before these, so tag new ones.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  63, 65, 67, 69, 71, 72, 75, 76, 91, 92, 95, 96, 98, 103, 105, 106, 111, 140, 143, 144, 149,
]);

const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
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
