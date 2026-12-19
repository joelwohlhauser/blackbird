import { makeInMemoryStorage } from "../../testkit/FakePlatform.ts";
import {
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { ThreadSnapshotLoadResult } from "./threadSnapshotHttp.ts";
import * as RpcSession from "../rpc/session.ts";
import { makeEnvironmentShellState, ShellSnapshotScope } from "./environmentShells.ts";
import * as ShellSnapshotLoader from "./shellSnapshotHttp.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";
import { v2Projection, v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: TARGET.wsBaseUrl,
  httpAuthorization: null,
  target: TARGET,
};

const LIVE_SHELL_SNAPSHOT: OrchestrationV2ShellSnapshot = {
  ...v2ShellSnapshot,
  snapshotSequence: 1,
};

function session(client: WsRpcProtocolClient): RpcSession.RpcSession {
  return {
    client,
    initialConfig: Effect.succeed({
      shellResumeCompletionMarker: true,
      environment: { serverVersion: "1.0.0" },
    } as never),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

describe("environment shell synchronization", () => {
  it.effect("keeps older settled threads when the client lists every thread", () =>
    Effect.gen(function* () {
      const subscribeInput = yield* Deferred.make<unknown>();
      const loadOptions = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: (input: unknown) =>
          Stream.unwrap(Deferred.succeed(subscribeInput, input).pipe(Effect.as(Stream.never))),
      } as unknown as WsRpcProtocolClient;
      const familySession: RpcSession.RpcSession = {
        ...session(client),
        initialConfig: Effect.succeed({
          shellResumeCompletionMarker: true,
          shellThreadFamilies: true,
          shellOlderSettled: true,
          environment: { serverVersion: "1.0.0" },
        } as never),
      };
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(familySession)),
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provide(makeInMemoryStorage().makeLayer()),
        Effect.provideService(
          ShellSnapshotLoader.ShellSnapshotLoader,
          ShellSnapshotLoader.ShellSnapshotLoader.of({
            load: (_prepared, options) =>
              Ref.update(loadOptions, (all) => [...all, options]).pipe(
                Effect.as(Option.some(LIVE_SHELL_SNAPSHOT)),
              ),
          }),
        ),
        Effect.provideService(ShellSnapshotScope, { includeOlderSettled: true }),
      );

      const input = yield* Deferred.await(subscribeInput);
      expect(input).toMatchObject({ omitIdleSubagents: true });
      expect(input).not.toHaveProperty("omitOlderSettled");
      expect(yield* Ref.get(loadOptions)).toEqual([
        { omitIdleSubagents: true, omitOlderSettled: false },
      ]);
    }),
  );

  it.effect("forgets deleted threads but not archived ones", () =>
    Effect.gen(function* () {
      const archivedId = ThreadId.make("thread-archived");
      const deletedId = ThreadId.make("thread-deleted");
      const httpSnapshot: OrchestrationV2ShellSnapshot = {
        ...LIVE_SHELL_SNAPSHOT,
        threads: [
          { ...v2ThreadShell, id: archivedId },
          { ...v2ThreadShell, id: deletedId },
        ],
      };
      const events = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => Stream.fromQueue(events),
      } as unknown as WsRpcProtocolClient;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(session(client))),
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const removedThreads = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
      const forgottenThreads = yield* Queue.unbounded<ThreadId>();
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeedNone,
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeedNone,
        saveThread: () => Effect.void,
        removeThread: (_environmentId, threadId) =>
          Ref.update(removedThreads, (current) => [...current, threadId]),
        loadServerConfig: () => Effect.succeedNone,
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeedNone,
        saveVcsRefs: () => Effect.void,
        removeVcsRefs: () => Effect.void,
        clearVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });
      yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(Persistence.EnvironmentCacheStore, cache),
        Effect.provideService(
          ShellSnapshotLoader.ShellSnapshotLoader,
          ShellSnapshotLoader.ShellSnapshotLoader.of({
            load: () => Effect.succeedSome(httpSnapshot),
          }),
        ),
        Effect.provideService(Persistence.ThreadOwnedDataCleanup, {
          threadIds: () => Effect.succeed([]),
          clear: (_environmentId, threadId) => Queue.offer(forgottenThreads, threadId),
        }),
      );

      yield* Queue.offerAll(events, [
        { kind: "thread.removed", sequence: 2, location: "active", threadId: archivedId },
        {
          kind: "thread.removed",
          sequence: 3,
          location: "active",
          threadId: deletedId,
          deleted: true,
        },
      ]);

      expect(yield* Queue.take(forgottenThreads)).toBe(deletedId);
      expect(yield* Ref.get(removedThreads)).toEqual([deletedId]);
    }),
  );

  it.effect("forgets persisted threads only when the server reports them missing", () =>
    Effect.gen(function* () {
      const activeId = ThreadId.make("thread-active");
      const archivedId = ThreadId.make("thread-archived");
      const missingId = ThreadId.make("thread-missing");
      const erroredId = ThreadId.make("thread-errored");
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => Stream.never,
        [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () =>
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: LIVE_SHELL_SNAPSHOT.snapshotSequence,
            projects: [],
            threads: [
              {
                ...v2ThreadShell,
                id: archivedId,
                archivedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
              },
            ],
          }),
      } as unknown as WsRpcProtocolClient;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(session(client))),
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const checkedThreads = yield* Queue.unbounded<ThreadId>();
      const forgottenThreads = yield* Queue.unbounded<ThreadId>();
      const removedThreads = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeedNone,
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeedNone,
        saveThread: () => Effect.void,
        removeThread: (_environmentId, threadId) =>
          Ref.update(removedThreads, (current) => [...current, threadId]),
        listThreadIds: () => Effect.succeed([archivedId, activeId, missingId]),
        loadServerConfig: () => Effect.succeedNone,
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeedNone,
        saveVcsRefs: () => Effect.void,
        removeVcsRefs: () => Effect.void,
        clearVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });
      const threadSnapshots = ThreadSnapshotLoader.ThreadSnapshotLoader.of({
        load: (_prepared, threadId) =>
          Queue.offer(checkedThreads, threadId).pipe(
            Effect.as(
              threadId === missingId
                ? ({ _tag: "missing" } satisfies ThreadSnapshotLoadResult)
                : threadId === erroredId
                  ? ({ _tag: "unavailable" } satisfies ThreadSnapshotLoadResult)
                  : ({
                      _tag: "present",
                      snapshot: {
                        snapshotSequence: 1,
                        projection: {
                          ...v2Projection,
                          thread: {
                            ...v2Projection.thread,
                            id: threadId,
                            archivedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
                          },
                        },
                      },
                    } satisfies ThreadSnapshotLoadResult),
            ),
          ),
      });
      yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(Persistence.EnvironmentCacheStore, cache),
        Effect.provideService(
          ShellSnapshotLoader.ShellSnapshotLoader,
          ShellSnapshotLoader.ShellSnapshotLoader.of({
            load: () =>
              Effect.succeedSome({
                ...LIVE_SHELL_SNAPSHOT,
                threads: [{ ...v2ThreadShell, id: activeId }],
              }),
          }),
        ),
        Effect.provideService(ThreadSnapshotLoader.ThreadSnapshotLoader, threadSnapshots),
        Effect.provideService(Persistence.ThreadOwnedDataCleanup, {
          threadIds: () => Effect.succeed([erroredId]),
          clear: (_environmentId, threadId) => Queue.offer(forgottenThreads, threadId),
        }),
      );

      const checked = [yield* Queue.take(checkedThreads), yield* Queue.take(checkedThreads)];
      expect(yield* Queue.take(forgottenThreads)).toBe(missingId);
      expect(checked.toSorted()).toEqual([erroredId, missingId].toSorted());
      expect(yield* Queue.size(checkedThreads)).toBe(0);
      expect(yield* Queue.size(forgottenThreads)).toBe(0);
      expect(yield* Ref.get(removedThreads)).toEqual([missingId]);
    }),
  );

  it.effect("rechecks a confirmed thread only after reconnecting", () =>
    Effect.gen(function* () {
      const presentId = ThreadId.make("thread-present");
      const missingId = ThreadId.make("thread-missing");
      const events = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => Stream.fromQueue(events),
        [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () =>
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: LIVE_SHELL_SNAPSHOT.snapshotSequence,
            projects: [],
            threads: [],
          }),
      } as unknown as WsRpcProtocolClient;
      const sessionRef = yield* SubscriptionRef.make(Option.some(session(client)));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: sessionRef,
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const checkedThreads = yield* Queue.unbounded<ThreadId>();
      const forgottenThreads = yield* Queue.unbounded<ThreadId>();
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeedNone,
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeedNone,
        saveThread: () => Effect.void,
        removeThread: () => Effect.void,
        listThreadIds: () => Effect.succeed([presentId, missingId]),
        loadServerConfig: () => Effect.succeedNone,
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeedNone,
        saveVcsRefs: () => Effect.void,
        removeVcsRefs: () => Effect.void,
        clearVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });
      const threadSnapshots = ThreadSnapshotLoader.ThreadSnapshotLoader.of({
        load: (_prepared, threadId) =>
          Queue.offer(checkedThreads, threadId).pipe(
            Effect.as(
              threadId === missingId
                ? ({ _tag: "missing" } satisfies ThreadSnapshotLoadResult)
                : ({
                    _tag: "present",
                    snapshot: {
                      snapshotSequence: 1,
                      projection: {
                        ...v2Projection,
                        thread: { ...v2Projection.thread, id: threadId },
                      },
                    },
                  } satisfies ThreadSnapshotLoadResult),
            ),
          ),
      });
      yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(Persistence.EnvironmentCacheStore, cache),
        Effect.provideService(
          ShellSnapshotLoader.ShellSnapshotLoader,
          ShellSnapshotLoader.ShellSnapshotLoader.of({
            load: () => Effect.succeedSome({ ...LIVE_SHELL_SNAPSHOT, threads: [] }),
          }),
        ),
        Effect.provideService(ThreadSnapshotLoader.ThreadSnapshotLoader, threadSnapshots),
        Effect.provideService(Persistence.ThreadOwnedDataCleanup, {
          threadIds: () => Effect.succeed([]),
          clear: (_environmentId, threadId) => Queue.offer(forgottenThreads, threadId),
        }),
      );

      const firstChecks = [yield* Queue.take(checkedThreads), yield* Queue.take(checkedThreads)];
      expect(firstChecks.toSorted()).toEqual([missingId, presentId].toSorted());
      expect(yield* Queue.take(forgottenThreads)).toBe(missingId);

      yield* Queue.offer(events, {
        kind: "snapshot",
        snapshot: { ...LIVE_SHELL_SNAPSHOT, snapshotSequence: 5, threads: [] },
      });
      expect(yield* Queue.take(forgottenThreads)).toBe(missingId);
      expect(yield* Queue.take(checkedThreads)).toBe(missingId);
      expect(yield* Queue.size(checkedThreads)).toBe(0);

      yield* SubscriptionRef.set(sessionRef, Option.some(session(client)));
      expect(yield* Queue.take(forgottenThreads)).toBe(missingId);
      const reconnectChecks = [
        yield* Queue.take(checkedThreads),
        yield* Queue.take(checkedThreads),
      ];
      expect(reconnectChecks.toSorted()).toEqual([missingId, presentId].toSorted());
    }),
  );

  it.effect("reruns reconciliation for a session that arrived while one was running", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-deleted-offline");
      const subscriptions = yield* Ref.make(0);
      const secondSubscription = yield* Deferred.make<void>();
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
          Stream.unwrap(
            Ref.updateAndGet(subscriptions, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count === 2 ? Deferred.succeed(secondSubscription, undefined) : Effect.void,
              ),
              Effect.as(Stream.never),
            ),
          ),
        [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () =>
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: LIVE_SHELL_SNAPSHOT.snapshotSequence,
            projects: [],
            threads: [],
          }),
      } as unknown as WsRpcProtocolClient;
      const sessionRef = yield* SubscriptionRef.make(Option.some(session(client)));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: sessionRef,
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const firstCheckStarted = yield* Deferred.make<void>();
      const releaseFirstCheck = yield* Deferred.make<void>();
      const checks = yield* Ref.make(0);
      const forgottenThreads = yield* Queue.unbounded<ThreadId>();
      const presentResult = {
        _tag: "present",
        snapshot: {
          snapshotSequence: 1,
          projection: { ...v2Projection, thread: { ...v2Projection.thread, id: threadId } },
        },
      } satisfies ThreadSnapshotLoadResult;
      const threadSnapshots = ThreadSnapshotLoader.ThreadSnapshotLoader.of({
        load: () =>
          Effect.gen(function* () {
            if ((yield* Ref.getAndUpdate(checks, (count) => count + 1)) > 0) {
              return { _tag: "missing" } satisfies ThreadSnapshotLoadResult;
            }
            yield* Deferred.succeed(firstCheckStarted, undefined);
            yield* Deferred.await(releaseFirstCheck);
            return presentResult;
          }),
      });
      yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(Persistence.EnvironmentCacheStore, {
          loadShell: () => Effect.succeedNone,
          saveShell: () => Effect.void,
          loadThread: () => Effect.succeedNone,
          saveThread: () => Effect.void,
          removeThread: () => Effect.void,
          listThreadIds: () => Effect.succeed([threadId]),
          loadServerConfig: () => Effect.succeedNone,
          saveServerConfig: () => Effect.void,
          loadVcsRefs: () => Effect.succeedNone,
          saveVcsRefs: () => Effect.void,
          removeVcsRefs: () => Effect.void,
          clearVcsRefs: () => Effect.void,
          clear: () => Effect.void,
        }),
        Effect.provideService(
          ShellSnapshotLoader.ShellSnapshotLoader,
          ShellSnapshotLoader.ShellSnapshotLoader.of({
            load: () => Effect.succeedSome({ ...LIVE_SHELL_SNAPSHOT, threads: [] }),
          }),
        ),
        Effect.provideService(ThreadSnapshotLoader.ThreadSnapshotLoader, threadSnapshots),
        Effect.provideService(Persistence.ThreadOwnedDataCleanup, {
          threadIds: () => Effect.succeed([]),
          clear: (_environmentId, forgotten) => Queue.offer(forgottenThreads, forgotten),
        }),
      );

      yield* Deferred.await(firstCheckStarted);
      yield* SubscriptionRef.set(sessionRef, Option.some(session(client)));
      yield* Deferred.await(secondSubscription);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(releaseFirstCheck, undefined);

      expect(yield* Queue.take(forgottenThreads)).toBe(threadId);
      expect(yield* Ref.get(checks)).toBe(2);
    }),
  );
});
