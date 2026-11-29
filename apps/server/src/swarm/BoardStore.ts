import {
  type BoardChannel,
  type BoardMessage,
  type BoardTask,
  type BoardTaskComment,
  type BoardTaskPriority,
  type BoardTaskStatus,
  IsoDateTime,
  ProjectId,
  SwarmId,
  type SwarmLimits,
  type SwarmMetricSample,
  type SwarmProviderPauseState,
  type SwarmRecord,
  SwarmRequestError,
  type SwarmStatus,
  ThreadId,
  truncateSwarmBrief,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { BoardSqlClient } from "./BoardSqlite.ts";

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const DEFAULT_LEASE_TTL_MS = 5 * 60_000;
const METRIC_RETENTION_MS = 24 * 60 * 60 * 1000;
const METRIC_MAX_SAMPLES_PER_SWARM = 3000;
const CHANNEL_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;

export interface BoardChangeEvent {
  readonly swarmId: SwarmId;
  readonly kind: "swarm" | "channel" | "message" | "task" | "comment" | "metrics" | "purged";
}

export interface SwarmStoredData {
  readonly swarm: SwarmRecord;
  readonly channels: ReadonlyArray<BoardChannel>;
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly comments: ReadonlyArray<BoardTaskComment>;
  readonly samples: ReadonlyArray<SwarmMetricSample>;
}

interface SwarmRow {
  readonly swarm_id: string;
  readonly root_thread_id: string;
  readonly project_id: string;
  readonly title: string;
  readonly brief: string;
  readonly status: string;
  readonly limits_json: string;
  readonly heartbeat_interval_sec: number;
  readonly next_heartbeat_at: string | null;
  readonly paused_providers_json: string;
  readonly completion_summary: string | null;
  readonly next_task_seq: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ChannelRow {
  readonly channel_id: string;
  readonly swarm_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly created_at: string;
}

interface MessageRow {
  readonly message_id: string;
  readonly swarm_id: string;
  readonly channel_id: string;
  readonly parent_message_id: string | null;
  readonly author_thread_id: string | null;
  readonly author_label: string;
  readonly body: string;
  readonly notify: number;
  readonly created_at: string;
}

interface TaskRow {
  readonly task_id: string;
  readonly swarm_id: string;
  readonly task_key: string;
  readonly title: string;
  readonly description: string;
  readonly status: string;
  readonly priority: string;
  readonly labels_json: string;
  readonly assignee_thread_id: string | null;
  readonly lease_expires_at: string | null;
  readonly claim_epoch: number;
  readonly branch_name: string | null;
  readonly worktree_path: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TaskCommentRow {
  readonly comment_id: string;
  readonly task_id: string;
  readonly swarm_id: string;
  readonly author_thread_id: string | null;
  readonly author_label: string;
  readonly body: string;
  readonly created_at: string;
}

interface MetricSampleRow {
  readonly sample_id: string;
  readonly swarm_id: string;
  readonly sampled_at: string;
  readonly cpu_percent: number | null;
  readonly memory_percent: number;
  readonly provider_weekly_percent_json: string;
}

const nowIso = (): Effect.Effect<IsoDateTime> =>
  Effect.map(Clock.currentTimeMillis, (ms) =>
    IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms))),
  );

const addMsIso = (baseIso: string, deltaMs: number): IsoDateTime =>
  IsoDateTime.make(
    DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(baseIso), { milliseconds: deltaMs })),
  );

const normalizeChannelName = (rawName: string): Effect.Effect<string, SwarmRequestError> => {
  const normalized = rawName.trim().replace(/^#+/, "").toLowerCase();
  if (!CHANNEL_NAME_PATTERN.test(normalized)) {
    return Effect.fail(
      new SwarmRequestError({
        code: "invalid_input",
        message: `Invalid channel name "${rawName}". Use 1-48 lowercase letters, numbers, '.', '-', or '_'.`,
      }),
    );
  }
  return Effect.succeed(normalized);
};

const parseJsonRecord = <T>(raw: string, fallback: T): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const decodeSwarmRow = (row: SwarmRow): SwarmRecord => ({
  id: SwarmId.make(row.swarm_id),
  rootThreadId: ThreadId.make(row.root_thread_id),
  projectId: ProjectId.make(row.project_id),
  title: row.title,
  brief: row.brief,
  status: row.status as SwarmStatus,
  limits: parseJsonRecord<SwarmLimits>(row.limits_json, {
    compute: { maxCpuPercent: 50, maxMemoryPercent: 50 },
    providerQuotas: {},
    autoResumeOnReset: true,
  }),
  heartbeatIntervalSec: Number(row.heartbeat_interval_sec),
  nextHeartbeatAt: row.next_heartbeat_at === null ? null : IsoDateTime.make(row.next_heartbeat_at),
  pausedProviders: parseJsonRecord<Record<string, SwarmProviderPauseState>>(
    row.paused_providers_json,
    {},
  ),
  completionSummary: row.completion_summary,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const decodeChannelRow = (row: ChannelRow): BoardChannel => ({
  id: row.channel_id,
  swarmId: SwarmId.make(row.swarm_id),
  name: row.name,
  description: row.description,
  createdAt: IsoDateTime.make(row.created_at),
});

const decodeMessageRow = (row: MessageRow): BoardMessage => ({
  id: row.message_id,
  swarmId: SwarmId.make(row.swarm_id),
  channelId: row.channel_id,
  parentMessageId: row.parent_message_id,
  authorThreadId: row.author_thread_id === null ? null : ThreadId.make(row.author_thread_id),
  authorLabel: row.author_label,
  body: row.body,
  notify: Boolean(row.notify),
  createdAt: IsoDateTime.make(row.created_at),
});

const decodeTaskRow = (row: TaskRow): BoardTask => ({
  id: row.task_id,
  swarmId: SwarmId.make(row.swarm_id),
  key: row.task_key,
  title: row.title,
  description: row.description,
  status: row.status as BoardTaskStatus,
  priority: row.priority as BoardTaskPriority,
  labels: parseJsonRecord<ReadonlyArray<string>>(row.labels_json, []),
  assigneeThreadId: row.assignee_thread_id === null ? null : ThreadId.make(row.assignee_thread_id),
  leaseExpiresAt: row.lease_expires_at === null ? null : IsoDateTime.make(row.lease_expires_at),
  claimEpoch: Number(row.claim_epoch),
  branchName: row.branch_name,
  worktreePath: row.worktree_path,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const decodeTaskCommentRow = (row: TaskCommentRow): BoardTaskComment => ({
  id: row.comment_id,
  taskId: row.task_id,
  swarmId: SwarmId.make(row.swarm_id),
  authorThreadId: row.author_thread_id === null ? null : ThreadId.make(row.author_thread_id),
  authorLabel: row.author_label,
  body: row.body,
  createdAt: IsoDateTime.make(row.created_at),
});

const decodeMetricSampleRow = (row: MetricSampleRow): SwarmMetricSample => ({
  sampledAt: IsoDateTime.make(row.sampled_at),
  cpuPercent: row.cpu_percent === null ? null : Number(row.cpu_percent),
  memoryPercent: Number(row.memory_percent),
  providerWeeklyPercent: parseJsonRecord<Record<string, number>>(
    row.provider_weekly_percent_json,
    {},
  ),
});

export class BoardStore extends Context.Service<
  BoardStore,
  {
    readonly changes: Stream.Stream<BoardChangeEvent>;
    readonly createSwarm: (input: {
      readonly swarmId?: SwarmId | undefined;
      readonly rootThreadId: ThreadId;
      readonly projectId: ProjectId;
      readonly title: string;
      readonly brief?: string | undefined;
      readonly limits: SwarmLimits;
      readonly heartbeatIntervalSec: number;
      readonly initialTaskTitle?: string | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<
      {
        readonly swarm: SwarmRecord;
        readonly generalChannel: BoardChannel;
        readonly initialTask: BoardTask | null;
      },
      SwarmRequestError
    >;
    readonly getSwarm: (swarmId: SwarmId) => Effect.Effect<Option.Option<SwarmRecord>>;
    readonly requireSwarm: (swarmId: SwarmId) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly getSwarmByRootThread: (
      rootThreadId: ThreadId,
    ) => Effect.Effect<Option.Option<SwarmRecord>>;
    readonly listSwarms: (input?: {
      readonly includeEnded?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<SwarmRecord>>;
    readonly listSwarmData: (swarmId: SwarmId) => Effect.Effect<SwarmStoredData, SwarmRequestError>;
    readonly updateSwarmLimits: (input: {
      readonly swarmId: SwarmId;
      readonly limits: SwarmLimits;
    }) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly updateSwarmBrief: (input: {
      readonly swarmId: SwarmId;
      readonly brief: string;
    }) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly updateSwarmState: (input: {
      readonly swarmId: SwarmId;
      readonly status?: SwarmStatus | undefined;
      readonly heartbeatIntervalSec?: number | undefined;
      readonly nextHeartbeatAt?: string | null | undefined;
      readonly pausedProviders?: Readonly<Record<string, SwarmProviderPauseState>> | undefined;
      readonly completionSummary?: string | null | undefined;
    }) => Effect.Effect<SwarmRecord, SwarmRequestError>;
    readonly createChannel: (input: {
      readonly swarmId: SwarmId;
      readonly name: string;
      readonly description?: string | null | undefined;
    }) => Effect.Effect<BoardChannel, SwarmRequestError>;
    readonly listChannels: (
      swarmId: SwarmId,
    ) => Effect.Effect<ReadonlyArray<BoardChannel>, SwarmRequestError>;
    readonly findChannel: (
      swarmId: SwarmId,
      channelIdOrName: string,
    ) => Effect.Effect<BoardChannel, SwarmRequestError>;
    readonly postMessage: (input: {
      readonly swarmId: SwarmId;
      readonly channelId: string;
      readonly authorThreadId?: ThreadId | null | undefined;
      readonly authorLabel: string;
      readonly body: string;
      readonly parentMessageId?: string | null | undefined;
      readonly notify?: boolean | undefined;
    }) => Effect.Effect<BoardMessage, SwarmRequestError>;
    readonly listMessages: (input: {
      readonly swarmId: SwarmId;
      readonly channelId?: string | undefined;
      readonly limit?: number | undefined;
      readonly afterIso?: string | undefined;
    }) => Effect.Effect<ReadonlyArray<BoardMessage>, SwarmRequestError>;
    readonly createTask: (input: {
      readonly swarmId: SwarmId;
      readonly title: string;
      readonly description?: string | undefined;
      readonly status?: BoardTaskStatus | undefined;
      readonly priority?: BoardTaskPriority | undefined;
      readonly labels?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly getTask: (
      swarmId: SwarmId,
      taskIdOrKey: string,
    ) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly listTasks: (
      swarmId: SwarmId,
      status?: BoardTaskStatus,
    ) => Effect.Effect<ReadonlyArray<BoardTask>, SwarmRequestError>;
    readonly updateTask: (input: {
      readonly swarmId: SwarmId;
      readonly taskId: string;
      readonly title?: string | undefined;
      readonly description?: string | undefined;
      readonly status?: BoardTaskStatus | undefined;
      readonly priority?: BoardTaskPriority | undefined;
      readonly labels?: ReadonlyArray<string> | undefined;
      readonly assigneeThreadId?: ThreadId | null | undefined;
      readonly branchName?: string | null | undefined;
      readonly worktreePath?: string | null | undefined;
      readonly expectedClaimEpoch?: number | undefined;
    }) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly claimTask: (input: {
      readonly swarmId: SwarmId;
      readonly taskId: string;
      readonly threadId: ThreadId;
      readonly expectedClaimEpoch?: number | undefined;
      readonly leaseTtlMs?: number | undefined;
      readonly branchName?: string | null | undefined;
      readonly worktreePath?: string | null | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<BoardTask, SwarmRequestError>;
    readonly renewLeasesForThread: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly leaseTtlMs?: number | undefined;
      readonly nowIso?: IsoDateTime | undefined;
    }) => Effect.Effect<number>;
    readonly releaseLeasesForThread: (input: {
      readonly swarmId: SwarmId;
      readonly threadId: ThreadId;
      readonly resetStatusToOpen?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<BoardTask>>;
    readonly reclaimExpiredLeases: (
      swarmId: SwarmId,
      nowIso?: IsoDateTime,
    ) => Effect.Effect<ReadonlyArray<BoardTask>>;
    readonly addTaskComment: (input: {
      readonly swarmId: SwarmId;
      readonly taskId: string;
      readonly authorThreadId?: ThreadId | null | undefined;
      readonly authorLabel: string;
      readonly body: string;
    }) => Effect.Effect<
      { readonly comment: BoardTaskComment; readonly task: BoardTask },
      SwarmRequestError
    >;
    readonly listTaskComments: (
      swarmId: SwarmId,
      taskId?: string,
    ) => Effect.Effect<ReadonlyArray<BoardTaskComment>, SwarmRequestError>;
    readonly appendMetricSample: (
      swarmId: SwarmId,
      sample: SwarmMetricSample,
    ) => Effect.Effect<void>;
    readonly purgeByRootThreadIds: (
      rootThreadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ReadonlyArray<SwarmId>>;
  }
>()("t3/swarm/BoardStore") {}

const make = Effect.gen(function* () {
  const sql = yield* BoardSqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const changesPubSub = yield* PubSub.unbounded<BoardChangeEvent>();

  const emit = (event: BoardChangeEvent) =>
    PubSub.publish(changesPubSub, event).pipe(Effect.asVoid);

  const mapTxError = <A>(
    effect: Effect.Effect<A, SwarmRequestError | SqlError>,
  ): Effect.Effect<A, SwarmRequestError> => effect.pipe(Effect.catchTags({ SqlError: Effect.die }));

  const requireSwarmRow = Effect.fn("BoardStore.requireSwarmRow")(function* (swarmId: SwarmId) {
    const rows = yield* sql<SwarmRow>`
      SELECT * FROM swarms WHERE swarm_id = ${swarmId}
    `.pipe(Effect.orDie);
    const row = rows[0];
    if (!row) {
      return yield* new SwarmRequestError({
        code: "not_found",
        message: `Swarm "${swarmId}" was not found.`,
      });
    }
    return row;
  });

  const requireSwarm: (swarmId: SwarmId) => Effect.Effect<SwarmRecord, SwarmRequestError> =
    Effect.fn("BoardStore.requireSwarm")(function* (swarmId: SwarmId) {
      const row = yield* requireSwarmRow(swarmId).pipe(NodeSqliteClient.readOnly);
      return decodeSwarmRow(row);
    });

  const createSwarm: BoardStore["Service"]["createSwarm"] = Effect.fn("BoardStore.createSwarm")(
    function* (input) {
      const title = input.title.trim() || "Swarm";
      const brief = truncateSwarmBrief(input.brief ?? "");
      const createdAt = input.nowIso ?? (yield* nowIso());
      const swarmId = input.swarmId ?? SwarmId.make(yield* random.uuidV4());
      const generalChannelId = yield* random.uuidV4();
      const nextHeartbeatAt = addMsIso(createdAt, input.heartbeatIntervalSec * 1000);
      const initialTaskTitle = input.initialTaskTitle?.trim();
      const initialTaskId = initialTaskTitle ? yield* random.uuidV4() : null;

      const created = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const existingByRoot = yield* sql<{ readonly swarm_id: string }>`
              SELECT swarm_id FROM swarms WHERE root_thread_id = ${input.rootThreadId}
            `;
            if (existingByRoot.length > 0) {
              return yield* new SwarmRequestError({
                code: "conflict",
                message: `Thread "${input.rootThreadId}" already owns a swarm.`,
              });
            }

            const limitsJson = encodeUnknownJson(input.limits);
            const nextTaskSeq = initialTaskTitle ? 2 : 1;

            const swarmRows = yield* sql<SwarmRow>`
              INSERT INTO swarms (
                swarm_id,
                root_thread_id,
                project_id,
                title,
                brief,
                status,
                limits_json,
                heartbeat_interval_sec,
                next_heartbeat_at,
                paused_providers_json,
                completion_summary,
                next_task_seq,
                created_at,
                updated_at
              )
              VALUES (
                ${swarmId},
                ${input.rootThreadId},
                ${input.projectId},
                ${title},
                ${brief},
                'running',
                ${limitsJson},
                ${input.heartbeatIntervalSec},
                ${nextHeartbeatAt},
                '{}',
                NULL,
                ${nextTaskSeq},
                ${createdAt},
                ${createdAt}
              )
              RETURNING *
            `;

            const channelRows = yield* sql<ChannelRow>`
              INSERT INTO board_channels (
                channel_id,
                swarm_id,
                name,
                description,
                created_at
              )
              VALUES (
                ${generalChannelId},
                ${swarmId},
                'general',
                'Main swarm coordination channel',
                ${createdAt}
              )
              RETURNING *
            `;

            let initialTask: BoardTask | null = null;
            if (initialTaskTitle && initialTaskId) {
              const taskRows = yield* sql<TaskRow>`
                INSERT INTO board_tasks (
                  task_id,
                  swarm_id,
                  task_key,
                  title,
                  description,
                  status,
                  priority,
                  labels_json,
                  assignee_thread_id,
                  lease_expires_at,
                  claim_epoch,
                  branch_name,
                  worktree_path,
                  created_at,
                  updated_at
                )
                VALUES (
                  ${initialTaskId},
                  ${swarmId},
                  'SWM-1',
                  ${initialTaskTitle},
                  '',
                  'open',
                  'medium',
                  '[]',
                  NULL,
                  NULL,
                  0,
                  NULL,
                  NULL,
                  ${createdAt},
                  ${createdAt}
                )
                RETURNING *
              `;
              if (taskRows[0]) {
                initialTask = decodeTaskRow(taskRows[0]);
              }
            }

            return {
              swarm: decodeSwarmRow(swarmRows[0]!),
              generalChannel: decodeChannelRow(channelRows[0]!),
              initialTask,
            };
          }),
        ),
      );

      yield* emit({ swarmId: created.swarm.id, kind: "swarm" });
      return created;
    },
  );

  return BoardStore.of({
    changes: Stream.fromPubSub(changesPubSub),

    createSwarm,

    getSwarm: Effect.fn("BoardStore.getSwarm")(function* (swarmId) {
      const rows = yield* sql<SwarmRow>`
        SELECT * FROM swarms WHERE swarm_id = ${swarmId}
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      return rows[0] ? Option.some(decodeSwarmRow(rows[0])) : Option.none();
    }),

    requireSwarm,

    getSwarmByRootThread: Effect.fn("BoardStore.getSwarmByRootThread")(function* (rootThreadId) {
      const rows = yield* sql<SwarmRow>`
        SELECT * FROM swarms WHERE root_thread_id = ${rootThreadId}
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      return rows[0] ? Option.some(decodeSwarmRow(rows[0])) : Option.none();
    }),

    listSwarms: Effect.fn("BoardStore.listSwarms")(function* (input) {
      const includeEnded = input?.includeEnded ?? false;
      const rows = yield* (
        includeEnded
          ? sql<SwarmRow>`SELECT * FROM swarms ORDER BY updated_at DESC`
          : sql<SwarmRow>`
            SELECT * FROM swarms
            WHERE status NOT IN ('completed', 'stopped')
            ORDER BY updated_at DESC
          `
      ).pipe(NodeSqliteClient.readOnly, Effect.orDie);
      return rows.map(decodeSwarmRow);
    }),

    listSwarmData: Effect.fn("BoardStore.listSwarmData")(function* (swarmId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              const swarmRow = yield* requireSwarmRow(swarmId);
              const [channels, messages, tasks, comments, samples] = yield* Effect.all([
                sql<ChannelRow>`
                SELECT * FROM board_channels WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
              `,
                sql<MessageRow>`
                SELECT * FROM board_messages WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
              `,
                sql<TaskRow>`
                SELECT * FROM board_tasks WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
              `,
                sql<TaskCommentRow>`
                SELECT * FROM board_task_comments WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
              `,
                sql<MetricSampleRow>`
                SELECT * FROM swarm_metric_samples WHERE swarm_id = ${swarmId} ORDER BY sampled_at ASC, rowid ASC
              `,
              ]);
              return {
                swarm: decodeSwarmRow(swarmRow),
                channels: channels.map(decodeChannelRow),
                messages: messages.map(decodeMessageRow),
                tasks: tasks.map(decodeTaskRow),
                comments: comments.map(decodeTaskCommentRow),
                samples: samples.map(decodeMetricSampleRow),
              };
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    updateSwarmLimits: Effect.fn("BoardStore.updateSwarmLimits")(function* (input) {
      const updatedAt = yield* nowIso();
      const limitsJson = encodeUnknownJson(input.limits);
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* sql<SwarmRow>`
              UPDATE swarms
              SET limits_json = ${limitsJson},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
              RETURNING *
            `;
            return decodeSwarmRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: updated.id, kind: "swarm" });
      return updated;
    }),

    updateSwarmBrief: Effect.fn("BoardStore.updateSwarmBrief")(function* (input) {
      const updatedAt = yield* nowIso();
      const brief = truncateSwarmBrief(input.brief);
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const rows = yield* sql<SwarmRow>`
              UPDATE swarms
              SET brief = ${brief},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
              RETURNING *
            `;
            return decodeSwarmRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: updated.id, kind: "swarm" });
      return updated;
    }),

    updateSwarmState: Effect.fn("BoardStore.updateSwarmState")(function* (input) {
      const updatedAt = yield* nowIso();
      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const current = decodeSwarmRow(yield* requireSwarmRow(input.swarmId));
            const nextStatus = input.status ?? current.status;
            const nextInterval = input.heartbeatIntervalSec ?? current.heartbeatIntervalSec;
            const nextHeartbeatAt =
              input.nextHeartbeatAt === undefined ? current.nextHeartbeatAt : input.nextHeartbeatAt;
            const nextPausedProviders = input.pausedProviders ?? current.pausedProviders;
            const pausedProvidersJson = encodeUnknownJson(nextPausedProviders);
            const nextCompletionSummary =
              input.completionSummary === undefined
                ? current.completionSummary
                : input.completionSummary;

            const rows = yield* sql<SwarmRow>`
              UPDATE swarms
              SET status = ${nextStatus},
                  heartbeat_interval_sec = ${nextInterval},
                  next_heartbeat_at = ${nextHeartbeatAt},
                  paused_providers_json = ${pausedProvidersJson},
                  completion_summary = ${nextCompletionSummary},
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
              RETURNING *
            `;
            return decodeSwarmRow(rows[0]!);
          }),
        ),
      );
      yield* emit({ swarmId: updated.id, kind: "swarm" });
      return updated;
    }),

    createChannel: Effect.fn("BoardStore.createChannel")(function* (input) {
      const name = yield* normalizeChannelName(input.name);
      const description = input.description?.trim() ? input.description.trim() : null;
      const createdAt = yield* nowIso();
      const channelId = yield* random.uuidV4();

      const channel = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const existing = yield* sql<ChannelRow>`
              SELECT * FROM board_channels WHERE swarm_id = ${input.swarmId} AND name = ${name}
            `;
            if (existing[0]) {
              return yield* new SwarmRequestError({
                code: "conflict",
                message: `Channel "#${name}" already exists in this swarm.`,
              });
            }
            const rows = yield* sql<ChannelRow>`
              INSERT INTO board_channels (channel_id, swarm_id, name, description, created_at)
              VALUES (${channelId}, ${input.swarmId}, ${name}, ${description}, ${createdAt})
              RETURNING *
            `;
            return decodeChannelRow(rows[0]!);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "channel" });
      return channel;
    }),

    listChannels: Effect.fn("BoardStore.listChannels")(function* (swarmId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* sql<ChannelRow>`
              SELECT * FROM board_channels WHERE swarm_id = ${swarmId} ORDER BY created_at ASC, rowid ASC
            `;
              return rows.map(decodeChannelRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    findChannel: Effect.fn("BoardStore.findChannel")(function* (swarmId, channelIdOrName) {
      const normalized = channelIdOrName.trim().replace(/^#+/, "").toLowerCase();
      const rows = yield* sql<ChannelRow>`
        SELECT * FROM board_channels
        WHERE swarm_id = ${swarmId} AND (channel_id = ${channelIdOrName} OR name = ${normalized})
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      const row = rows[0];
      if (!row) {
        return yield* new SwarmRequestError({
          code: "not_found",
          message: `Channel "${channelIdOrName}" was not found in swarm "${swarmId}".`,
        });
      }
      return decodeChannelRow(row);
    }),

    postMessage: Effect.fn("BoardStore.postMessage")(function* (input) {
      const body = input.body.trim();
      if (!body) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Message body cannot be empty.",
        });
      }
      const createdAt = yield* nowIso();
      const messageId = yield* random.uuidV4();
      const notify = input.notify ?? true;

      const message = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* requireSwarmRow(input.swarmId);
            const channelRows = yield* sql<ChannelRow>`
              SELECT * FROM board_channels WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId}
            `;
            if (channelRows.length === 0) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Channel "${input.channelId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            if (input.parentMessageId) {
              const parentRows = yield* sql<{ readonly message_id: string }>`
                SELECT message_id FROM board_messages
                WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId} AND message_id = ${input.parentMessageId}
              `;
              if (parentRows.length === 0) {
                return yield* new SwarmRequestError({
                  code: "not_found",
                  message: `Parent message "${input.parentMessageId}" was not found in channel "${input.channelId}".`,
                });
              }
            }
            const rows = yield* sql<MessageRow>`
              INSERT INTO board_messages (
                message_id,
                swarm_id,
                channel_id,
                parent_message_id,
                author_thread_id,
                author_label,
                body,
                notify,
                created_at
              )
              VALUES (
                ${messageId},
                ${input.swarmId},
                ${input.channelId},
                ${input.parentMessageId ?? null},
                ${input.authorThreadId ?? null},
                ${input.authorLabel},
                ${body},
                ${notify ? 1 : 0},
                ${createdAt}
              )
              RETURNING *
            `;
            yield* sql`
              UPDATE swarms SET updated_at = ${createdAt} WHERE swarm_id = ${input.swarmId}
            `;
            return decodeMessageRow(rows[0]!);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "message" });
      return message;
    }),

    listMessages: Effect.fn("BoardStore.listMessages")(function* (input) {
      const limit = Math.max(1, Math.min(input.limit ?? 200, 1000));
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(input.swarmId);
              const rows = yield* input.channelId && input.afterIso
                ? sql<MessageRow>`
                  SELECT * FROM board_messages
                  WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId} AND created_at > ${input.afterIso}
                  ORDER BY created_at ASC, rowid ASC
                  LIMIT ${limit}
                `
                : input.channelId
                  ? sql<MessageRow>`
                    SELECT * FROM board_messages
                    WHERE swarm_id = ${input.swarmId} AND channel_id = ${input.channelId}
                    ORDER BY created_at ASC, rowid ASC
                    LIMIT ${limit}
                  `
                  : input.afterIso
                    ? sql<MessageRow>`
                      SELECT * FROM board_messages
                      WHERE swarm_id = ${input.swarmId} AND created_at > ${input.afterIso}
                      ORDER BY created_at ASC, rowid ASC
                      LIMIT ${limit}
                    `
                    : sql<MessageRow>`
                      SELECT * FROM board_messages
                      WHERE swarm_id = ${input.swarmId}
                      ORDER BY created_at ASC, rowid ASC
                      LIMIT ${limit}
                    `;
              return rows.map(decodeMessageRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    createTask: Effect.fn("BoardStore.createTask")(function* (input) {
      const title = input.title.trim();
      if (!title) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Task title cannot be empty.",
        });
      }
      const createdAt = yield* nowIso();
      const taskId = yield* random.uuidV4();
      const status = input.status ?? "open";
      const priority = input.priority ?? "medium";
      const labelsJson = encodeUnknownJson(input.labels ?? []);
      const description = input.description ?? "";

      const task = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const swarmRow = yield* requireSwarmRow(input.swarmId);
            const seq = Number(swarmRow.next_task_seq);
            const taskKey = `SWM-${seq}`;
            yield* sql`
              UPDATE swarms
              SET next_task_seq = ${seq + 1},
                  updated_at = ${createdAt}
              WHERE swarm_id = ${input.swarmId}
            `;
            const rows = yield* sql<TaskRow>`
              INSERT INTO board_tasks (
                task_id,
                swarm_id,
                task_key,
                title,
                description,
                status,
                priority,
                labels_json,
                assignee_thread_id,
                lease_expires_at,
                claim_epoch,
                branch_name,
                worktree_path,
                created_at,
                updated_at
              )
              VALUES (
                ${taskId},
                ${input.swarmId},
                ${taskKey},
                ${title},
                ${description},
                ${status},
                ${priority},
                ${labelsJson},
                NULL,
                NULL,
                0,
                NULL,
                NULL,
                ${createdAt},
                ${createdAt}
              )
              RETURNING *
            `;
            return decodeTaskRow(rows[0]!);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "task" });
      return task;
    }),

    getTask: Effect.fn("BoardStore.getTask")(function* (swarmId, taskIdOrKey) {
      const rows = yield* sql<TaskRow>`
        SELECT * FROM board_tasks
        WHERE swarm_id = ${swarmId}
          AND (task_id = ${taskIdOrKey} OR UPPER(task_key) = UPPER(${taskIdOrKey}))
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly, Effect.orDie);
      const row = rows[0];
      if (!row) {
        return yield* new SwarmRequestError({
          code: "not_found",
          message: `Task "${taskIdOrKey}" was not found in swarm "${swarmId}".`,
        });
      }
      return decodeTaskRow(row);
    }),

    listTasks: Effect.fn("BoardStore.listTasks")(function* (swarmId, status) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* status
                ? sql<TaskRow>`
                  SELECT * FROM board_tasks
                  WHERE swarm_id = ${swarmId} AND status = ${status}
                  ORDER BY created_at ASC, rowid ASC
                `
                : sql<TaskRow>`
                  SELECT * FROM board_tasks
                  WHERE swarm_id = ${swarmId}
                  ORDER BY created_at ASC, rowid ASC
                `;
              return rows.map(decodeTaskRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    updateTask: Effect.fn("BoardStore.updateTask")(function* (input) {
      if (input.title !== undefined && !input.title.trim()) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Task title cannot be empty.",
        });
      }
      const updatedAt = yield* nowIso();

      const updated = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<TaskRow>`
              SELECT * FROM board_tasks
              WHERE swarm_id = ${input.swarmId}
                AND (task_id = ${input.taskId} OR UPPER(task_key) = UPPER(${input.taskId}))
              LIMIT 1
            `;
            const existingRow = rows[0];
            if (!existingRow) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Task "${input.taskId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            const existing = decodeTaskRow(existingRow);
            if (
              input.expectedClaimEpoch !== undefined &&
              existing.claimEpoch !== input.expectedClaimEpoch
            ) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" claim epoch mismatch (expected ${input.expectedClaimEpoch}, actual ${existing.claimEpoch}).`,
              });
            }

            const nextStatus = input.status ?? existing.status;
            const nextAssignee =
              input.assigneeThreadId === undefined
                ? existing.assigneeThreadId
                : input.assigneeThreadId;
            const shouldClearLease =
              nextStatus === "done" ||
              nextStatus === "cancelled" ||
              nextStatus === "backlog" ||
              nextStatus === "open" ||
              nextAssignee === null;
            const nextLease = shouldClearLease ? null : existing.leaseExpiresAt;
            const labelsJson = encodeUnknownJson(input.labels ?? existing.labels);

            const savedRows = yield* sql<TaskRow>`
              UPDATE board_tasks
              SET title = ${input.title !== undefined ? input.title.trim() : existing.title},
                  description = ${input.description ?? existing.description},
                  status = ${nextStatus},
                  priority = ${input.priority ?? existing.priority},
                  labels_json = ${labelsJson},
                  assignee_thread_id = ${nextAssignee},
                  lease_expires_at = ${nextLease},
                  branch_name = ${
                    input.branchName === undefined ? existing.branchName : input.branchName
                  },
                  worktree_path = ${
                    input.worktreePath === undefined ? existing.worktreePath : input.worktreePath
                  },
                  updated_at = ${updatedAt}
              WHERE swarm_id = ${input.swarmId}
                AND task_id = ${existing.id}
                AND claim_epoch = ${existing.claimEpoch}
              RETURNING *
            `;
            if (!savedRows[0]) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" was modified concurrently.`,
              });
            }
            yield* sql`
              UPDATE swarms SET updated_at = ${updatedAt} WHERE swarm_id = ${input.swarmId}
            `;
            return decodeTaskRow(savedRows[0]);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "task" });
      return updated;
    }),

    claimTask: Effect.fn("BoardStore.claimTask")(function* (input) {
      const now = input.nowIso ?? (yield* nowIso());
      const leaseTtlMs = Math.max(5_000, input.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS);
      const leaseExpiresAt = addMsIso(now, leaseTtlMs);

      const claimed = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<TaskRow>`
              SELECT * FROM board_tasks
              WHERE swarm_id = ${input.swarmId}
                AND (task_id = ${input.taskId} OR UPPER(task_key) = UPPER(${input.taskId}))
              LIMIT 1
            `;
            const existingRow = rows[0];
            if (!existingRow) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Task "${input.taskId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            const existing = decodeTaskRow(existingRow);
            if (existing.status === "done" || existing.status === "cancelled") {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" is already ${existing.status}.`,
              });
            }
            if (
              input.expectedClaimEpoch !== undefined &&
              existing.claimEpoch !== input.expectedClaimEpoch
            ) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" claim epoch mismatch (expected ${input.expectedClaimEpoch}, actual ${existing.claimEpoch}).`,
              });
            }
            if (
              existing.assigneeThreadId !== null &&
              existing.assigneeThreadId !== input.threadId &&
              existing.leaseExpiresAt !== null &&
              existing.leaseExpiresAt > now
            ) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" is currently claimed by thread "${existing.assigneeThreadId}".`,
              });
            }

            const updatedRows = yield* sql<TaskRow>`
              UPDATE board_tasks
              SET status = 'in_progress',
                  assignee_thread_id = ${input.threadId},
                  claim_epoch = claim_epoch + 1,
                  lease_expires_at = ${leaseExpiresAt},
                  branch_name = ${
                    input.branchName === undefined ? existing.branchName : input.branchName
                  },
                  worktree_path = ${
                    input.worktreePath === undefined ? existing.worktreePath : input.worktreePath
                  },
                  updated_at = ${now}
              WHERE swarm_id = ${input.swarmId}
                AND task_id = ${existing.id}
                AND claim_epoch = ${existing.claimEpoch}
              RETURNING *
            `;
            if (!updatedRows[0]) {
              return yield* new SwarmRequestError({
                code: "claim_lost",
                message: `Task "${existing.key}" was claimed concurrently by another thread.`,
              });
            }
            yield* sql`
              UPDATE swarms SET updated_at = ${now} WHERE swarm_id = ${input.swarmId}
            `;
            return decodeTaskRow(updatedRows[0]);
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "task" });
      return claimed;
    }),

    renewLeasesForThread: Effect.fn("BoardStore.renewLeasesForThread")(function* (input) {
      const now = input.nowIso ?? (yield* nowIso());
      const leaseTtlMs = Math.max(5_000, input.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS);
      const nextLeaseIso = addMsIso(now, leaseTtlMs);
      const rows = yield* sql<{ readonly task_id: string }>`
        UPDATE board_tasks
        SET lease_expires_at = ${nextLeaseIso}
        WHERE swarm_id = ${input.swarmId}
          AND assignee_thread_id = ${input.threadId}
          AND status = 'in_progress'
        RETURNING task_id
      `.pipe(Effect.orDie);
      return rows.length;
    }),

    releaseLeasesForThread: Effect.fn("BoardStore.releaseLeasesForThread")(function* (input) {
      const updatedAt = yield* nowIso();
      const resetStatusToOpen = input.resetStatusToOpen ?? true;
      const releasedRows = yield* sql
        .withTransaction(
          resetStatusToOpen
            ? sql<TaskRow>`
                UPDATE board_tasks
                SET status = 'open',
                    assignee_thread_id = NULL,
                    lease_expires_at = NULL,
                    claim_epoch = claim_epoch + 1,
                    updated_at = ${updatedAt}
                WHERE swarm_id = ${input.swarmId}
                  AND assignee_thread_id = ${input.threadId}
                  AND status = 'in_progress'
                RETURNING *
              `
            : sql<TaskRow>`
                UPDATE board_tasks
                SET lease_expires_at = NULL,
                    claim_epoch = claim_epoch + 1,
                    updated_at = ${updatedAt}
                WHERE swarm_id = ${input.swarmId}
                  AND assignee_thread_id = ${input.threadId}
                  AND status = 'in_progress'
                RETURNING *
              `,
        )
        .pipe(Effect.orDie);
      const tasks = releasedRows.map(decodeTaskRow);
      if (tasks.length > 0) {
        yield* emit({ swarmId: input.swarmId, kind: "task" });
      }
      return tasks;
    }),

    reclaimExpiredLeases: Effect.fn("BoardStore.reclaimExpiredLeases")(
      function* (swarmId, nowOverride) {
        const now = nowOverride ?? (yield* nowIso());
        const reclaimedRows = yield* sql<TaskRow>`
        UPDATE board_tasks
        SET status = 'open',
            assignee_thread_id = NULL,
            lease_expires_at = NULL,
            claim_epoch = claim_epoch + 1,
            updated_at = ${now}
        WHERE swarm_id = ${swarmId}
          AND status = 'in_progress'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at <= ${now}
        RETURNING *
      `.pipe(Effect.orDie);
        const tasks = reclaimedRows.map(decodeTaskRow);
        if (tasks.length > 0) {
          yield* emit({ swarmId, kind: "task" });
        }
        return tasks;
      },
    ),

    addTaskComment: Effect.fn("BoardStore.addTaskComment")(function* (input) {
      const body = input.body.trim();
      if (!body) {
        return yield* new SwarmRequestError({
          code: "invalid_input",
          message: "Comment body cannot be empty.",
        });
      }
      const createdAt = yield* nowIso();
      const commentId = yield* random.uuidV4();

      const result = yield* mapTxError(
        sql.withTransaction(
          Effect.gen(function* () {
            const taskRows = yield* sql<TaskRow>`
              SELECT * FROM board_tasks
              WHERE swarm_id = ${input.swarmId}
                AND (task_id = ${input.taskId} OR UPPER(task_key) = UPPER(${input.taskId}))
              LIMIT 1
            `;
            if (!taskRows[0]) {
              return yield* new SwarmRequestError({
                code: "not_found",
                message: `Task "${input.taskId}" was not found in swarm "${input.swarmId}".`,
              });
            }
            const task = decodeTaskRow(taskRows[0]);
            const rows = yield* sql<TaskCommentRow>`
              INSERT INTO board_task_comments (
                comment_id,
                task_id,
                swarm_id,
                author_thread_id,
                author_label,
                body,
                created_at
              )
              VALUES (
                ${commentId},
                ${task.id},
                ${input.swarmId},
                ${input.authorThreadId ?? null},
                ${input.authorLabel},
                ${body},
                ${createdAt}
              )
              RETURNING *
            `;
            yield* sql`
              UPDATE board_tasks SET updated_at = ${createdAt} WHERE task_id = ${task.id}
            `;
            yield* sql`
              UPDATE swarms SET updated_at = ${createdAt} WHERE swarm_id = ${input.swarmId}
            `;
            return {
              comment: decodeTaskCommentRow(rows[0]!),
              task,
            };
          }),
        ),
      );

      yield* emit({ swarmId: input.swarmId, kind: "comment" });
      return result;
    }),

    listTaskComments: Effect.fn("BoardStore.listTaskComments")(function* (swarmId, taskId) {
      return yield* mapTxError(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* requireSwarmRow(swarmId);
              const rows = yield* taskId
                ? sql<TaskCommentRow>`
                  SELECT * FROM board_task_comments
                  WHERE swarm_id = ${swarmId} AND task_id = ${taskId}
                  ORDER BY created_at ASC, rowid ASC
                `
                : sql<TaskCommentRow>`
                  SELECT * FROM board_task_comments
                  WHERE swarm_id = ${swarmId}
                  ORDER BY created_at ASC, rowid ASC
                `;
              return rows.map(decodeTaskCommentRow);
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      );
    }),

    appendMetricSample: Effect.fn("BoardStore.appendMetricSample")(function* (swarmId, sample) {
      const sampleId = yield* random.uuidV4();
      const cutoffIso = addMsIso(sample.sampledAt, -METRIC_RETENTION_MS);
      const providerWeeklyPercentJson = encodeUnknownJson(sample.providerWeeklyPercent);
      const exists = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const swarmRows = yield* sql<{ readonly swarm_id: string }>`
              SELECT swarm_id FROM swarms WHERE swarm_id = ${swarmId}
            `;
            if (swarmRows.length === 0) {
              return false;
            }
            yield* sql`
              INSERT INTO swarm_metric_samples (
                sample_id,
                swarm_id,
                sampled_at,
                cpu_percent,
                memory_percent,
                provider_weekly_percent_json
              )
              VALUES (
                ${sampleId},
                ${swarmId},
                ${sample.sampledAt},
                ${sample.cpuPercent},
                ${sample.memoryPercent},
                ${providerWeeklyPercentJson}
              )
            `;
            yield* sql`
              DELETE FROM swarm_metric_samples
              WHERE swarm_id = ${swarmId} AND sampled_at < ${cutoffIso}
            `;
            yield* sql`
              DELETE FROM swarm_metric_samples
              WHERE swarm_id = ${swarmId}
                AND sample_id NOT IN (
                  SELECT sample_id
                  FROM swarm_metric_samples
                  WHERE swarm_id = ${swarmId}
                  ORDER BY sampled_at DESC, rowid DESC
                  LIMIT ${METRIC_MAX_SAMPLES_PER_SWARM}
                )
            `;
            return true;
          }),
        )
        .pipe(Effect.orDie);

      if (exists) {
        yield* emit({ swarmId, kind: "metrics" });
      }
    }),

    purgeByRootThreadIds: Effect.fn("BoardStore.purgeByRootThreadIds")(function* (rootThreadIds) {
      if (rootThreadIds.length === 0) {
        return [];
      }
      const deletedSwarmIds = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const ids: Array<SwarmId> = [];
            for (const rootThreadId of rootThreadIds) {
              const rows = yield* sql<{ readonly swarm_id: string }>`
                DELETE FROM swarms
                WHERE root_thread_id = ${rootThreadId}
                RETURNING swarm_id
              `;
              for (const row of rows) {
                ids.push(SwarmId.make(row.swarm_id));
              }
            }
            return ids;
          }),
        )
        .pipe(Effect.orDie);

      for (const swarmId of deletedSwarmIds) {
        yield* emit({ swarmId, kind: "purged" });
      }
      return deletedSwarmIds;
    }),
  });
});

export const layer = Layer.effect(BoardStore, make);
