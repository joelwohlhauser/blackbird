import { makeFakePlatform } from "../../testkit/FakePlatform.ts";
import { type DesktopSshEnvironmentTarget, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  RelayConnectionRegistration,
  SshConnectionProfile,
  type ConnectionCredential,
  type ConnectionProfile,
} from "./catalog.ts";
import * as ConnectionDriver from "./driver.ts";
import { connectionRoutes } from "./routes.ts";
import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
  type PersistedConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "./model.ts";
import { connectionCatalogLabel } from "./presentation.ts";
import * as EnvironmentRegistry from "./registry.ts";
import * as RpcSession from "../rpc/session.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";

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
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: null,
  target: TARGET,
};

const RELAY_TARGET = new RelayConnectionTarget({
  environmentId: EnvironmentId.make("environment-relay"),
  label: "Relay environment",
});
const BEARER_CREDENTIAL = new BearerConnectionCredential({
  token: "bearer-token",
});

const SSH_TARGET: DesktopSshEnvironmentTarget = {
  alias: "test",
  hostname: "test.example.test",
  username: "developer",
  port: 22,
};
const SSH_CONNECTION = new SshConnectionTarget({
  environmentId: EnvironmentId.make("environment-ssh"),
  label: "SSH environment",
  connectionId: "ssh-connection",
});
const SSH_PROFILE = new SshConnectionProfile({
  connectionId: SSH_CONNECTION.connectionId,
  environmentId: SSH_CONNECTION.environmentId,
  label: SSH_CONNECTION.label,
  target: SSH_TARGET,
});

const makeHarness = Effect.fn("TestEnvironmentRegistry.makeHarness")(function* (
  initialTargets: ReadonlyArray<PersistedConnectionTarget>,
  initialProfiles: ReadonlyArray<ConnectionProfile> = [],
  initialCredentials: ReadonlyArray<readonly [string, ConnectionCredential]> = [],
) {
  const platform = yield* makeFakePlatform();
  const { targetsByEnv, profiles, credentials } = platform.storage;
  for (const target of initialTargets) {
    targetsByEnv.set(target.environmentId, [
      ...(targetsByEnv.get(target.environmentId) ?? []),
      target,
    ]);
  }
  for (const profile of initialProfiles) profiles.set(profile.connectionId, profile);
  for (const [id, credential] of initialCredentials) credentials.set(id, credential);
  const releasedSessions = yield* Ref.make(0);
  const driver = ConnectionDriver.ConnectionDriver.of({
    connect: (entry) =>
      Effect.gen(function* () {
        const target = connectionRoutes(entry)[0]!.target;
        const prepared = {
          ...PREPARED,
          environmentId: target.environmentId,
          label: target.label,
          target,
        };
        const session = yield* Effect.acquireRelease(
          Effect.succeed({
            client: {} as RpcSession.RpcSession["client"],
            initialConfig: Effect.never,
            subscribeServerConfig: () => Stream.never,
            ready: Effect.void,
            probe: Effect.void,
            inboundFrames: Effect.succeed(0),
            awaitingReply: Effect.succeed(false),
            closed: Effect.never,
          } satisfies RpcSession.RpcSession),
          () => Ref.update(releasedSessions, (count) => count + 1),
        );
        return { prepared, session, refusedRouteIds: [] };
      }),
    preflight: () => Effect.succeed<ConnectionDriver.RoutePreflight>("unchecked"),
    checkHost: () => Effect.succeed<ConnectionDriver.RouteCheck>("unchecked"),
  });
  const layer = EnvironmentRegistry.layer.pipe(
    Layer.provide(platform.makeLayer()),
    Layer.provide(Layer.succeed(ConnectionDriver.ConnectionDriver, driver)),
  );
  return { layer, targetsByEnv, profiles, releasedSessions };
});

function awaitConnectionState(
  registry: EnvironmentRegistry.EnvironmentRegistry["Service"],
  environmentId: EnvironmentId,
  predicate: (state: SupervisorConnectionState) => boolean,
) {
  return Effect.gen(function* () {
    const current = yield* registry.state(environmentId);
    if (predicate(current)) {
      return current;
    }
    return yield* registry
      .stateChanges(environmentId)
      .pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));
  });
}

describe("EnvironmentRegistry routes", () => {
  const LAN_TARGET = new BearerConnectionTarget({
    environmentId: RELAY_TARGET.environmentId,
    label: RELAY_TARGET.label,
    connectionId: "bearer:lan",
  });
  const LAN_PROFILE = new BearerConnectionProfile({
    connectionId: LAN_TARGET.connectionId,
    environmentId: LAN_TARGET.environmentId,
    label: LAN_TARGET.label,
    httpBaseUrl: "http://192.0.2.10:3773/",
    wsBaseUrl: "ws://192.0.2.10:3773/",
  });
  it.effect("a rename reaches every route, keeps the session, and survives re-pairing", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(
        [LAN_TARGET, RELAY_TARGET],
        [LAN_PROFILE],
        [[LAN_TARGET.connectionId, BEARER_CREDENTIAL]],
      );
      yield* Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const environmentId = LAN_TARGET.environmentId;
        yield* registry.start;
        yield* awaitConnectionState(
          registry,
          environmentId,
          (state) => state.phase === "connected",
        );

        yield* registry.rename(environmentId, "  Renamed environment  ");

        expect(yield* Ref.get(harness.releasedSessions)).toBe(0);
        expect(harness.profiles.get(LAN_PROFILE.connectionId)).toEqual(LAN_PROFILE);
        yield* registry.register(
          new RelayConnectionRegistration({
            target: new RelayConnectionTarget({ environmentId, label: "Server name" }),
          }),
        );

        const stored = harness.targetsByEnv.get(environmentId) ?? [];
        expect(stored.map((target) => target.label)).toEqual([
          "Renamed environment",
          "Renamed environment",
        ]);
        expect(yield* Effect.flip(registry.rename(environmentId, "   "))).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "configuration",
        });

        yield* registry.register(
          new RelayConnectionRegistration({
            target: new RelayConnectionTarget({ environmentId, label: "Edited environment" }),
          }),
          { label: "Edited environment" },
        );
        expect(harness.targetsByEnv.get(environmentId) ?? []).toMatchObject([
          { label: "Edited environment", customLabel: true },
          { label: "Edited environment", customLabel: true },
        ]);
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    }),
  );

  it.effect("a rename keeps durable streams on their supervisor", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([RELAY_TARGET]);
      yield* Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const firstObserved = yield* Deferred.make<void>();
        const nextObserved = yield* Deferred.make<void>();
        const labels = yield* Ref.make<ReadonlyArray<string>>([]);
        yield* registry.start;
        yield* awaitConnectionState(
          registry,
          RELAY_TARGET.environmentId,
          (state) => state.phase === "connected",
        );
        const subscription = yield* Effect.forkChild(
          registry
            .followStream(
              RELAY_TARGET.environmentId,
              Stream.unwrap(
                EnvironmentSupervisor.EnvironmentSupervisor.pipe(
                  Effect.map((supervisor) =>
                    Stream.concat(Stream.succeed(supervisor.target.label), Stream.never),
                  ),
                ),
              ),
            )
            .pipe(
              Stream.tap((label) =>
                Ref.updateAndGet(labels, (current) => [...current, label]).pipe(
                  Effect.flatMap((current) =>
                    Deferred.succeed(
                      current.length === 1 ? firstObserved : nextObserved,
                      undefined,
                    ),
                  ),
                ),
              ),
              Stream.runDrain,
            ),
        );

        yield* Deferred.await(firstObserved).pipe(Effect.timeout("1 second"));
        yield* registry.rename(RELAY_TARGET.environmentId, "Renamed environment");
        yield* registry.register(new RelayConnectionRegistration({ target: RELAY_TARGET }));
        yield* Deferred.await(nextObserved).pipe(Effect.timeout("1 second"));
        yield* Fiber.interrupt(subscription);

        expect(yield* Ref.get(labels)).toEqual([RELAY_TARGET.label, "Renamed environment"]);
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    }),
  );

  it.effect("a renamed SSH environment shows its name and keeps its saved profile", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([SSH_CONNECTION], [SSH_PROFILE]);
      yield* Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        yield* registry.rename(SSH_CONNECTION.environmentId, "Renamed environment");

        const entry = (yield* SubscriptionRef.get(registry.entries)).get(
          SSH_CONNECTION.environmentId,
        );
        expect(entry === undefined ? null : connectionCatalogLabel(entry)).toBe(
          "Renamed environment",
        );
        expect(harness.profiles.get(SSH_PROFILE.connectionId)).toEqual(SSH_PROFILE);
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    }),
  );
});
