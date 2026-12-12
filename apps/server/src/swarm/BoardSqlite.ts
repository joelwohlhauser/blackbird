import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";

export class BoardSqlClient extends Context.Service<BoardSqlClient, SqlClient.SqlClient>()(
  "t3/swarm/BoardSqlite/BoardSqlClient",
) {}

const BOARD_DDL_STATEMENTS: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS swarms (
    swarm_id TEXT PRIMARY KEY,
    root_thread_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    context_json TEXT,
    brief TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    limits_json TEXT NOT NULL,
    heartbeat_interval_sec INTEGER NOT NULL,
    next_heartbeat_at TEXT,
    advisor_interval_sec INTEGER NOT NULL DEFAULT 7200,
    next_advisor_at TEXT,
    paused_providers_json TEXT NOT NULL DEFAULT '{}',
    completion_summary TEXT,
    next_task_seq INTEGER NOT NULL DEFAULT 1,
    next_worker_seq INTEGER NOT NULL DEFAULT 1,
    dashboard_html TEXT,
    dashboard_updated_at TEXT,
    dashboard_last_duration_ms INTEGER,
    dashboard_update_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_swarms_root_thread ON swarms (root_thread_id)`,
  `CREATE INDEX IF NOT EXISTS idx_swarms_status ON swarms (status)`,
  `CREATE TABLE IF NOT EXISTS board_channels (
    channel_id TEXT PRIMARY KEY,
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (swarm_id, name)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_channels_swarm ON board_channels (swarm_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS board_messages (
    message_id TEXT PRIMARY KEY,
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES board_channels(channel_id) ON DELETE CASCADE,
    parent_message_id TEXT,
    author_thread_id TEXT,
    author_label TEXT NOT NULL,
    body TEXT NOT NULL,
    notify INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_messages_channel ON board_messages (channel_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_board_messages_swarm ON board_messages (swarm_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_board_messages_parent ON board_messages (parent_message_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_board_messages_swarm_parent_created ON board_messages (swarm_id, parent_message_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS board_tasks (
    task_id TEXT PRIMARY KEY,
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    task_key TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT 'medium',
    labels_json TEXT NOT NULL DEFAULT '[]',
    blocked_by_json TEXT NOT NULL DEFAULT '[]',
    assignee_thread_id TEXT,
    lease_expires_at TEXT,
    claim_epoch INTEGER NOT NULL DEFAULT 0,
    branch_name TEXT,
    worktree_path TEXT,
    soft_timeout_minutes INTEGER,
    claimed_at TEXT,
    conclude_sent_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (swarm_id, task_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_tasks_swarm_status ON board_tasks (swarm_id, status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_board_tasks_assignee ON board_tasks (swarm_id, assignee_thread_id)`,
  `CREATE TABLE IF NOT EXISTS board_task_comments (
    comment_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES board_tasks(task_id) ON DELETE CASCADE,
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    author_thread_id TEXT,
    author_label TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_task_comments_task ON board_task_comments (task_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS board_subscriptions (
    subscription_id TEXT PRIMARY KEY,
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'all',
    one_shot INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE (swarm_id, thread_id, kind, target)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_subscriptions_lookup ON board_subscriptions (swarm_id, kind, target)`,
  `CREATE INDEX IF NOT EXISTS idx_board_subscriptions_thread ON board_subscriptions (swarm_id, thread_id)`,
  `CREATE TABLE IF NOT EXISTS board_locks (
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    resource TEXT NOT NULL,
    holder_thread_id TEXT NOT NULL,
    holder_label TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    lease_expires_at TEXT NOT NULL,
    waiters_json TEXT NOT NULL DEFAULT '[]',
    acquired_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (swarm_id, resource)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_locks_holder ON board_locks (swarm_id, holder_thread_id)`,
  `CREATE TABLE IF NOT EXISTS swarm_metric_samples (
    sample_id TEXT PRIMARY KEY,
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    sampled_at TEXT NOT NULL,
    cpu_percent REAL,
    swarm_cpu_percent REAL,
    memory_percent REAL NOT NULL,
    provider_weekly_percent_json TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE INDEX IF NOT EXISTS idx_swarm_metric_samples_swarm_time ON swarm_metric_samples (swarm_id, sampled_at)`,
  `CREATE TABLE IF NOT EXISTS swarm_advisor_runs (
    run_id TEXT PRIMARY KEY,
    swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    trigger TEXT NOT NULL,
    status TEXT NOT NULL,
    outcome TEXT,
    posted_message_id TEXT,
    summary TEXT,
    duration_ms INTEGER,
    started_at TEXT NOT NULL,
    completed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_swarm_advisor_runs_swarm_time ON swarm_advisor_runs (swarm_id, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_swarm_advisor_runs_thread ON swarm_advisor_runs (swarm_id, thread_id)`,
];

const initializeBoardSchema = Effect.fn("BoardSqlite.initializeBoardSchema")(function* (
  sql: SqlClient.SqlClient,
  isFileDatabase: boolean,
) {
  if (isFileDatabase) {
    yield* sql.unsafe("PRAGMA journal_mode = WAL");
    yield* sql.unsafe("PRAGMA synchronous = NORMAL");
  }
  yield* sql.unsafe("PRAGMA foreign_keys = ON");
  yield* sql.unsafe("PRAGMA busy_timeout = 5000");

  for (const statement of BOARD_DDL_STATEMENTS) {
    yield* sql.unsafe(statement);
  }

  const swarmColumns = yield* sql.unsafe<{ readonly name: string }>("PRAGMA table_info(swarms)");
  if (!swarmColumns.some((col) => col.name === "context_json")) {
    yield* sql.unsafe("ALTER TABLE swarms ADD COLUMN context_json TEXT");
  }
  if (!swarmColumns.some((col) => col.name === "brief")) {
    yield* sql.unsafe("ALTER TABLE swarms ADD COLUMN brief TEXT NOT NULL DEFAULT ''");
  }
  if (!swarmColumns.some((col) => col.name === "next_worker_seq")) {
    yield* sql.unsafe("ALTER TABLE swarms ADD COLUMN next_worker_seq INTEGER NOT NULL DEFAULT 1");
  }
  if (!swarmColumns.some((col) => col.name === "dashboard_html")) {
    yield* sql.unsafe("ALTER TABLE swarms ADD COLUMN dashboard_html TEXT");
  }
  if (!swarmColumns.some((col) => col.name === "dashboard_updated_at")) {
    yield* sql.unsafe("ALTER TABLE swarms ADD COLUMN dashboard_updated_at TEXT");
  }
  if (!swarmColumns.some((col) => col.name === "dashboard_last_duration_ms")) {
    yield* sql.unsafe("ALTER TABLE swarms ADD COLUMN dashboard_last_duration_ms INTEGER");
  }
  if (!swarmColumns.some((col) => col.name === "dashboard_update_count")) {
    yield* sql.unsafe(
      "ALTER TABLE swarms ADD COLUMN dashboard_update_count INTEGER NOT NULL DEFAULT 0",
    );
  }
  if (!swarmColumns.some((col) => col.name === "advisor_interval_sec")) {
    yield* sql.unsafe(
      "ALTER TABLE swarms ADD COLUMN advisor_interval_sec INTEGER NOT NULL DEFAULT 7200",
    );
  }
  if (!swarmColumns.some((col) => col.name === "next_advisor_at")) {
    yield* sql.unsafe("ALTER TABLE swarms ADD COLUMN next_advisor_at TEXT");
  }

  const taskColumns = yield* sql.unsafe<{ readonly name: string }>(
    "PRAGMA table_info(board_tasks)",
  );
  if (!taskColumns.some((col) => col.name === "blocked_by_json")) {
    yield* sql.unsafe(
      "ALTER TABLE board_tasks ADD COLUMN blocked_by_json TEXT NOT NULL DEFAULT '[]'",
    );
  }
  if (!taskColumns.some((col) => col.name === "soft_timeout_minutes")) {
    yield* sql.unsafe("ALTER TABLE board_tasks ADD COLUMN soft_timeout_minutes INTEGER");
  }
  if (!taskColumns.some((col) => col.name === "claimed_at")) {
    yield* sql.unsafe("ALTER TABLE board_tasks ADD COLUMN claimed_at TEXT");
  }
  if (!taskColumns.some((col) => col.name === "conclude_sent_at")) {
    yield* sql.unsafe("ALTER TABLE board_tasks ADD COLUMN conclude_sent_at TEXT");
  }

  const metricSampleColumns = yield* sql.unsafe<{ readonly name: string }>(
    "PRAGMA table_info(swarm_metric_samples)",
  );
  if (!metricSampleColumns.some((col) => col.name === "swarm_cpu_percent")) {
    yield* sql.unsafe("ALTER TABLE swarm_metric_samples ADD COLUMN swarm_cpu_percent REAL");
  }

  // Flatten any pre-existing multi-level reply chains of arbitrary depth to their top-level root.
  yield* sql.unsafe(`
    WITH RECURSIVE root_chain(message_id, root_id, path) AS (
      SELECT message_id, parent_message_id, ',' || message_id || ',' || parent_message_id || ','
      FROM board_messages
      WHERE parent_message_id IS NOT NULL
      UNION ALL
      SELECT rc.message_id, bm.parent_message_id, rc.path || bm.parent_message_id || ','
      FROM root_chain rc
      JOIN board_messages bm ON bm.message_id = rc.root_id
      WHERE bm.parent_message_id IS NOT NULL
        AND instr(rc.path, ',' || bm.parent_message_id || ',') = 0
    ),
    resolved_roots(message_id, root_id) AS (
      SELECT rc.message_id, rc.root_id
      FROM root_chain rc
      JOIN board_messages bm ON bm.message_id = rc.root_id
      WHERE bm.parent_message_id IS NULL
    )
    UPDATE board_messages
    SET parent_message_id = (
      SELECT rr.root_id FROM resolved_roots rr WHERE rr.message_id = board_messages.message_id
    )
    WHERE message_id IN (SELECT message_id FROM resolved_roots)
      AND parent_message_id != (
        SELECT rr.root_id FROM resolved_roots rr WHERE rr.message_id = board_messages.message_id
      )
  `);
  yield* sql.unsafe(`UPDATE board_tasks SET status = 'open' WHERE status = 'backlog'`);
});

const buildBoardSqlClient = Effect.fn("BoardSqlite.buildBoardSqlClient")(function* (
  dbPath: string,
) {
  const isFileDatabase = dbPath !== ":memory:" && dbPath !== "";
  const built = yield* Layer.build(
    NodeSqliteClient.layer({
      filename: dbPath,
      readerWorker: isFileDatabase,
      writerWorker: isFileDatabase,
      spanAttributes: {
        "db.name": isFileDatabase ? "boards.sqlite" : ":memory:",
        "service.name": "t3code-server",
      },
    }),
  );
  const sql = Context.get(built, SqlClient.SqlClient);
  yield* initializeBoardSchema(sql, isFileDatabase);
  return BoardSqlClient.of(sql);
});

export const makeLayer = (
  dbPath: string,
): Layer.Layer<BoardSqlClient, SqlError, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    BoardSqlClient,
    Effect.gen(function* () {
      if (dbPath !== ":memory:" && dbPath !== "") {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true }).pipe(Effect.orDie);
      }
      return yield* buildBoardSqlClient(dbPath);
    }),
  );

export const layerMemory: Layer.Layer<BoardSqlClient, SqlError> = Layer.effect(
  BoardSqlClient,
  buildBoardSqlClient(":memory:"),
);

export const layer: Layer.Layer<
  BoardSqlClient,
  SqlError,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> = Layer.effect(
  BoardSqlClient,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(config.stateDir, { recursive: true }).pipe(Effect.orDie);
    return yield* buildBoardSqlClient(path.join(config.stateDir, "boards.sqlite"));
  }),
);
