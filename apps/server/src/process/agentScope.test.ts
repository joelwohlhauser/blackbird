// @effect-diagnostics nodeBuiltinImport:off -- fake systemd binaries live in a temp dir.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { makeCodexAppServerSpawnCommand } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderProcesses from "./providerProcesses.ts";
import {
  cgroupAncestorPaths,
  classifyScope,
  make,
  ownedAgentSlice,
  ownedSwarmSlice,
  parentAgentSliceMemoryBackstopBytes,
  parseCpuListCount,
  swarmSliceMemoryMaxBytes,
  swarmSliceResourceProperties,
  type ScopeState,
} from "./agentScope.ts";

const GiB = 1024 ** 3;
const memory = vi.hoisted(() => ({ total: 16 * 1024 ** 3, swapKb: 2 * 1024 ** 2 }));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  totalmem: () => memory.total,
}));

const running: ScopeState = {
  loadState: "loaded",
  activeState: "active",
  result: "success",
  oomPolicy: "stop",
  oomKills: 0,
  populated: true,
};

describe("classifyScope", () => {
  it("reports an OOM kill only once systemd records it", () => {
    expect(classifyScope({ ...running, activeState: "failed", result: "oom-kill" })).toBe(
      "oom-killed",
    );
    expect(classifyScope({ ...running, oomKills: 1 })).toBe("stopping");
    expect(classifyScope({ ...running, populated: false })).toBe("stopping");
    expect(classifyScope({ ...running, activeState: "deactivating" })).toBe("stopping");
  });
});

interface FakeUnit {
  activeState: string;
  result: string;
  oomPolicy?: string;
  controlGroup?: string;
}

const withFakeSystemd = <A, E>(
  body: (input: {
    readonly scope: Effect.Success<typeof make>;
    readonly units: Map<string, FakeUnit>;
    readonly calls: ReadonlyArray<ReadonlyArray<string>>;
    readonly failingVerbs: Set<string>;
    readonly stateDir: string;
    readonly cgroupRoot: string;
  }) => Effect.Effect<A, E>,
  // A user manager older than systemd 253 rejects OOMPolicy on scopes.
  {
    oomPolicy = true,
    stopFails = false,
    leftovers = false,
    liveOwner = false,
    noBinSh = false,
    noScopes = false,
    relativePath = false,
    procSelfCgroup = "",
    procSelfStatus = "",
    rejectSwapMax = false,
  }: {
    readonly oomPolicy?: boolean;
    readonly stopFails?: boolean;
    readonly leftovers?: boolean;
    readonly liveOwner?: boolean;
    readonly noBinSh?: boolean;
    readonly noScopes?: boolean;
    readonly relativePath?: boolean;
    readonly procSelfCgroup?: string;
    readonly procSelfStatus?: string;
    readonly rejectSwapMax?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-agent-scope-"));
    for (const name of ["systemd-run", "systemctl", "agent", "sh"]) {
      NodeFS.writeFileSync(NodePath.join(bin, name), "", { mode: 0o755 });
    }
    const cgroupRoot = NodePath.join(bin, "cgroup");
    const searchPath = relativePath ? NodePath.relative(process.cwd(), bin) : bin;
    const units = new Map<string, FakeUnit>();
    const calls: Array<ReadonlyArray<string>> = [];
    const failingVerbs = new Set<string>();
    const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });
    const runner = ProcessRunner.ProcessRunner.of({
      run: ({ args }) =>
        Effect.sync(() => {
          calls.push(args);
          if (!oomPolicy && args.some((arg) => arg.startsWith("--property=OOMPolicy="))) {
            return output("", 1);
          }
          if (rejectSwapMax && args.some((arg) => arg.startsWith("MemorySwapMax="))) {
            return output("", 1);
          }
          const [, verb, unit = ""] = args;
          if (failingVerbs.has(verb!)) return output("", 1);
          if (stopFails && verb === "stop") {
            return {
              ...output(""),
              stderr: `Failed to stop ${args.at(-1)}: Unit not loaded.`,
              code: ChildProcessSpawner.ExitCode(5),
            };
          }
          if (verb === "reset-failed") units.delete(unit);
          if (verb !== "show") return output("");
          const state = units.get(unit);
          return output(
            state === undefined
              ? "LoadState=not-found\nActiveState=inactive\nResult=success\n"
              : `LoadState=loaded\nActiveState=${state.activeState}\nResult=${state.result}\n` +
                  `OOMPolicy=${state.oomPolicy ?? ""}\nControlGroup=${state.controlGroup ?? ""}\n`,
          );
        }),
    });
    const fileSystem = yield* FileSystem.FileSystem;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    if (leftovers) {
      units.set(ownedAgentSlice(stateDir), { activeState: "active", result: "success" });
    }
    const scope = yield* make.pipe(
      Effect.provideService(ProviderProcesses.ProviderProcesses, { hasOtherLiveOwner: liveOwner }),
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(
        HostProcess.Environment,
        noScopes ? { PATH: searchPath } : { PATH: searchPath, XDG_RUNTIME_DIR: "/run/user/1" },
      ),
      Effect.provideService(FileSystem.FileSystem, {
        ...fileSystem,
        exists: (path) =>
          noBinSh && path === "/bin/sh" ? Effect.succeed(false) : fileSystem.exists(path),
        readFileString: (path, encoding) => {
          if (path === "/proc/meminfo") {
            return Effect.sync(
              () => `MemTotal:       16384 kB\nSwapTotal:      ${memory.swapKb} kB\n`,
            );
          }
          if (path === "/proc/self/cgroup") return Effect.succeed(procSelfCgroup);
          if (path === "/proc/self/status") return Effect.succeed(procSelfStatus);
          return fileSystem.readFileString(path.replace("/sys/fs/cgroup", cgroupRoot), encoding);
        },
        readDirectory: (path, options) =>
          fileSystem.readDirectory(path.replace("/sys/fs/cgroup", cgroupRoot), options),
        writeFileString: (path, data, options) =>
          fileSystem.writeFileString(path.replace("/sys/fs/cgroup", cgroupRoot), data, options),
      }),
    );
    return yield* body({ scope, units, calls, failingVerbs, stateDir, cgroupRoot }).pipe(
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(bin, { recursive: true, force: true }))),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-agent-scope-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

const unitOf = (launch: Pick<ChildProcess.StandardCommand, "args">) =>
  launch.args
    .map(String)
    .find((arg) => arg.startsWith("--unit="))
    ?.slice("--unit=".length) ?? "";

const sliceOf = (launch: Pick<ChildProcess.StandardCommand, "args">) =>
  launch.args
    .map(String)
    .find((arg) => arg.startsWith("--slice="))
    ?.slice("--slice=".length) ?? "";

/** An active scope as systemd and the kernel report it, with the agent itself gone. */
const exitedAgent = (
  units: Map<string, FakeUnit>,
  cgroupRoot: string,
  unit: string,
  {
    populated,
    oomKills,
    oomPolicy = "stop",
  }: {
    readonly populated: boolean;
    readonly oomKills: number | undefined;
    readonly oomPolicy?: string;
  },
) => {
  const controlGroup = `/${unit}`;
  NodeFS.mkdirSync(NodePath.join(cgroupRoot, controlGroup), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(cgroupRoot, controlGroup, "cgroup.events"),
    `populated ${populated ? 1 : 0}\nfrozen 0\n`,
  );
  // An undefined count leaves memory.events unreadable.
  if (oomKills !== undefined) {
    NodeFS.writeFileSync(
      NodePath.join(cgroupRoot, controlGroup, "memory.events"),
      `low 0\nhigh 0\nmax 0\noom ${oomKills}\noom_kill ${oomKills}\noom_group_kill 0\n`,
    );
  }
  units.set(unit, { activeState: "active", result: "success", oomPolicy, controlGroup });
};

const stopsOf = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls.filter(([, verb]) => verb === "stop");
const launchCodex = (
  scope: Effect.Success<typeof make>,
  threadId: string,
  env?: NodeJS.ProcessEnv,
) =>
  makeCodexAppServerSpawnCommand({ command: "agent", args: ["app-server"], threadId, env }).pipe(
    Effect.provideService(AgentScope, scope),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.map(({ command }) => {
      assert(ChildProcess.isStandardCommand(command));
      return command;
    }),
  );

describe("AgentScope service", () => {
  it.effect("launches through sh from PATH when the host has no /bin/sh", () =>
    Effect.gen(function* () {
      const withScopes = yield* withFakeSystemd(({ scope }) =>
        scope.wrap({ command: "agent", args: [], name: "t" }),
      );
      expect(withScopes.command).toBe("/bin/sh");
      for (const noScopes of [false, true]) {
        for (const relativePath of [false, true]) {
          const launch = yield* withFakeSystemd(
            ({ scope }) => scope.wrap({ command: "agent", args: [], name: "t" }),
            { noBinSh: true, noScopes, relativePath },
          );
          expect(NodePath.basename(launch.command)).toBe("sh");
          expect(launch.command).not.toBe("/bin/sh");
          expect(NodePath.isAbsolute(launch.command)).toBe(true);
          expect(launch.shell).toBe(launch.command);
          expect(NodePath.basename(String(launch.args.at(-1)))).toBe("agent");
          if (noScopes) expect(launch.args).not.toContain("--scope");
        }
      }
    }),
  );

  it.effect("labels a thread from its newest scope until its next session clears it", () =>
    withFakeSystemd(({ scope, units }) =>
      Effect.gen(function* () {
        const first = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        units.set(unitOf(first), { activeState: "failed", result: "oom-kill" });
        const second = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        units.set(unitOf(second), { activeState: "active", result: "success" });
        expect(yield* scope.oomKilled("a")).toBe(false);

        units.set(unitOf(second), { activeState: "failed", result: "oom-kill" });
        expect(yield* scope.oomKilled("a")).toBe(true);
        units.delete(unitOf(second));
        expect(yield* scope.oomKilled("a")).toBe(true);

        yield* scope.clear("a");
        expect(yield* scope.oomKilled("a")).toBe(false);
      }),
    ),
  );

  it.effect(
    "keeps shared Codex scopes running without attributing their OOM to the launch thread",
    () =>
      withFakeSystemd(({ scope, units, calls }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(agent.args).toContain("--property=OOMPolicy=stop");
          units.set(unitOf(agent), { activeState: "failed", result: "oom-kill" });
          expect(yield* scope.oomKilled("a")).toBe(true);

          const executable = String(agent.args.at(-1));
          const codex = yield* launchCodex(scope, "a", {
            PATH: NodePath.relative(process.cwd(), NodePath.dirname(executable)),
          });
          // Anchored to the cwd for systemd-run, with its ".." kept; it names the same file.
          const anchored = String(codex.args.at(-2));
          expect(NodePath.isAbsolute(anchored)).toBe(true);
          expect(NodePath.resolve(anchored)).toBe(executable);
          expect(codex.args).toContain("--property=OOMPolicy=continue");
          expect(codex.args).not.toContain("--property=OOMPolicy=stop");
          expect(codex.args).toContain("--property=TimeoutStopSec=10s");
          expect(codex.args).toContain("--collect");
          units.set(unitOf(codex), { activeState: "active", result: "success" });
          expect(yield* scope.oomKilled("a")).toBe(false);
          units.set(unitOf(codex), { activeState: "failed", result: "oom-kill" });
          expect(yield* scope.oomKilled("a")).toBe(false);
          expect(
            calls.filter(([, verb, unit]) => verb === "show" && unit === unitOf(codex)),
          ).toEqual([]);
        }),
      ),
  );

  it.effect.skipIf(!symlinksSupported)(
    "keeps a symlinked parent in absolute and relative executable paths",
    () =>
      withFakeSystemd(({ scope }) =>
        Effect.gen(function* () {
          const plain = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "s" });
          const bin = NodePath.dirname(String(plain.args.at(-1)));
          NodeFS.mkdirSync(NodePath.join(bin, "real", "sub"), { recursive: true });
          NodeFS.writeFileSync(NodePath.join(bin, "real", "agent"), "", { mode: 0o755 });
          NodeFS.symlinkSync(NodePath.join(bin, "real", "sub"), NodePath.join(bin, "link"));
          // The kernel follows the link before "..", so this names real/agent, not bin/agent.
          const command = `${NodePath.join(bin, "link")}/../agent`;
          const wrapped = yield* scope.wrap({ command, args: [], name: "t", threadId: "s" });
          expect(wrapped.args.at(-1)).toBe(command);
          // A relative path is anchored to the cwd the same way, without collapsing "..".
          const relative = `${NodePath.relative(process.cwd(), NodePath.join(bin, "link"))}/../agent`;
          const anchored = yield* scope.wrap({
            command: relative,
            args: [],
            name: "t",
            threadId: "s",
          });
          expect(anchored.args.at(-1)).toBe(`${process.cwd()}${NodePath.sep}${relative}`);
        }),
      ),
  );

  it.effect.each([{ oomPolicy: true }, { oomPolicy: false }])(
    "Force stop kills a thread's own scope but never a shared Codex scope (OOM policy $oomPolicy)",
    ({ oomPolicy }) =>
      withFakeSystemd(
        ({ scope, units, calls, cgroupRoot }) =>
          Effect.gen(function* () {
            const agent = yield* scope.wrap({
              command: "agent",
              args: [],
              name: "t",
              threadId: "a",
            });
            exitedAgent(units, cgroupRoot, unitOf(agent), { populated: true, oomKills: 0 });
            const codex = yield* launchCodex(scope, "b");
            exitedAgent(units, cgroupRoot, unitOf(codex), { populated: true, oomKills: 0 });

            expect(yield* scope.kill("a")).toBe(true);
            expect(
              NodeFS.readFileSync(NodePath.join(cgroupRoot, unitOf(agent), "cgroup.kill"), "utf8"),
            ).toBe("1");
            expect(yield* scope.kill("b")).toBe(false);
            expect(NodeFS.existsSync(NodePath.join(cgroupRoot, unitOf(codex), "cgroup.kill"))).toBe(
              false,
            );
            expect(calls.filter(([, verb]) => verb === "kill")).toEqual([]);
          }),
        { oomPolicy },
      ),
  );

  it.effect("reports each live agent scope's cgroup with the thread that owns it", () =>
    withFakeSystemd(({ scope, units, cgroupRoot, stateDir }) =>
      Effect.gen(function* () {
        expect(yield* scope.controlGroups).toBeUndefined();
        units.set("app-t3code-agents.slice", {
          activeState: "active",
          result: "success",
          controlGroup: "/agents",
        });
        const agent = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "claude",
          threadId: "a",
        });
        const codex = yield* launchCodex(scope, "b");
        const owned = NodePath.join("/agents", ownedAgentSlice(stateDir));
        for (const unit of [unitOf(agent), unitOf(codex)]) {
          NodeFS.mkdirSync(NodePath.join(cgroupRoot, owned, unit), { recursive: true });
        }

        const groups = yield* scope.controlGroups;
        expect(groups?.slice).toBe("/agents");
        expect(groups?.scopes.toSorted((a, b) => a.agent.localeCompare(b.agent))).toEqual([
          { path: NodePath.join(owned, unitOf(agent)), threadId: "a", agent: "claude" },
          { path: NodePath.join(owned, unitOf(codex)), threadId: undefined, agent: "codex" },
        ]);
      }),
    ),
  );

  it.effect("keeps a running scope while hundreds of other threads launch", () =>
    withFakeSystemd(({ scope, units }) =>
      Effect.gen(function* () {
        const live = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "live" });
        units.set(unitOf(live), { activeState: "active", result: "success" });
        for (let index = 0; index < 600; index++) {
          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: `other-${index}` });
        }
        units.set(unitOf(live), { activeState: "failed", result: "oom-kill" });
        expect(yield* scope.oomKilled("live")).toBe(true);
      }),
    ),
  );

  it.effect("delegates every agent scope so rootless containers can manage their cgroups", () =>
    withFakeSystemd(({ scope }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const codex = yield* launchCodex(scope, "a");
        const terminal = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "terminal",
          survivesRestart: true,
        });
        for (const launch of [agent, codex, terminal]) {
          expect(launch.args).toContain("--property=Delegate=yes");
        }
      }),
    ),
  );

  it.effect("caps agent memory and yields CPU, disk, and tasks to the server", () =>
    withFakeSystemd(({ scope, calls }) =>
      Effect.gen(function* () {
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const setProperties = calls.filter(([, verb]) => verb === "set-property");
        expect(setProperties).toEqual([
          [
            "--user",
            "set-property",
            "--runtime",
            "app-t3code-agents.slice",
            expect.stringMatching(/^MemoryHigh=\d+$/),
            expect.stringMatching(/^MemoryMax=\d+$/),
          ],
          [
            "--user",
            "set-property",
            "--runtime",
            "app-t3code.slice",
            "CPUWeight=10",
            "IOWeight=10",
            "TasksMax=25%",
          ],
        ]);
      }),
    ),
  );

  it.effect("follows a live memory or swap change at the next launch", () => {
    memory.total = 16 * GiB;
    memory.swapKb = 2 * 1024 ** 2;
    return withFakeSystemd(({ scope, calls, failingVerbs }) =>
      Effect.gen(function* () {
        const launch = scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const memoryLimits = () =>
          calls
            .filter(
              ([, verb, , slice]) => verb === "set-property" && slice === "app-t3code-agents.slice",
            )
            .map((args) => args.slice(4));
        yield* launch;
        yield* launch;
        expect(memoryLimits()).toEqual([[`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`]]);

        // A VM balloon or `pct set --memory` grows RAM while the server keeps running.
        memory.total = 22 * GiB;
        failingVerbs.add("set-property");
        yield* launch;
        yield* launch;
        failingVerbs.delete("set-property");
        yield* launch;
        yield* launch;
        const grown = [`MemoryHigh=${16 * GiB}`, `MemoryMax=${18 * GiB}`];
        expect(memoryLimits()).toEqual([
          [`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`],
          grown,
          grown,
          grown,
        ]);

        // Without swap, MemoryHigh only throttles; MemoryMax must OOM-kill the runaway.
        memory.swapKb = 0;
        yield* launch;
        expect(memoryLimits().at(-1)).toEqual(["MemoryHigh=infinity", `MemoryMax=${18 * GiB}`]);
        memory.swapKb = 2 * 1024 ** 2;
      }),
    );
  });

  it.effect("stops agents a killed server left before startup completes", () =>
    withFakeSystemd(
      ({ scope, calls, stateDir }) =>
        Effect.gen(function* () {
          expect(stopsOf(calls)).toEqual([["--user", "stop", ownedAgentSlice(stateDir)]]);
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(sliceOf(agent)).toBe(ownedAgentSlice(stateDir));
          expect(agent.args).toContain("--property=TimeoutStopSec=10s");
          const terminal = yield* scope.wrap({
            command: "agent",
            args: [],
            name: "terminal",
            survivesRestart: true,
          });
          expect(sliceOf(terminal)).toBe("app-t3code-agents.slice");
          expect(stopsOf(calls)).toHaveLength(1);
        }),
      { leftovers: true },
    ),
  );

  it.effect("leaves the slice to another live server sharing this home", () =>
    withFakeSystemd(({ calls }) => Effect.sync(() => expect(stopsOf(calls)).toEqual([])), {
      leftovers: true,
      liveOwner: true,
    }),
  );

  it.effect("stops leftover processes only in an active agent scope", () =>
    withFakeSystemd(({ scope, units, calls, cgroupRoot }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        expect(agent.unit).toBe(unit);

        yield* scope.stop("session-2.scope");
        expect(calls.some((args) => args.includes("session-2.scope"))).toBe(false);
        yield* scope.stop(unit);
        exitedAgent(units, cgroupRoot, unit, { populated: false, oomKills: 0 });
        yield* scope.stop(unit);
        exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: 0 });
        units.get(unit)!.activeState = "deactivating";
        yield* scope.stop(unit);
        expect(stopsOf(calls)).toEqual([]);

        units.get(unit)!.activeState = "active";
        yield* scope.stop(unit);
        expect(stopsOf(calls)).toEqual([["--user", "stop", "--no-block", unit]]);
        expect(yield* scope.oomKilled("a")).toBe(false);
      }),
    ),
  );

  it.effect.each([true, false])(
    "cleans up an OOM exit without losing its diagnosis (OOMPolicy=%s)",
    (oomPolicy) =>
      withFakeSystemd(
        ({ scope, units, calls, cgroupRoot }) =>
          Effect.gen(function* () {
            const agent = yield* scope.wrap({
              command: "agent",
              args: [],
              name: "t",
              threadId: "a",
            });
            const unit = unitOf(agent);
            exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: undefined });
            yield* scope.stop(unit);
            expect(stopsOf(calls)).toEqual(
              oomPolicy ? [] : [["--user", "stop", "--no-block", unit]],
            );

            // The kernel records the kill before systemd records the OOM result.
            exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: 1 });
            yield* scope.stop(unit);
            expect(stopsOf(calls)).toHaveLength(oomPolicy ? 0 : 2);

            if (oomPolicy) {
              units.set(unit, { activeState: "failed", result: "oom-kill" });
              expect(yield* scope.oomKilled("a")).toBe(true);
              units.delete(unit);
              expect(yield* scope.oomKilled("a")).toBe(true);
            }
          }),
        { oomPolicy },
      ),
  );

  it.effect("stops a shared Codex scope after a tool in it was OOM-killed", () =>
    withFakeSystemd(({ scope, units, calls, cgroupRoot }) =>
      Effect.gen(function* () {
        const unit = unitOf(yield* launchCodex(scope, "a"));
        exitedAgent(units, cgroupRoot, unit, {
          populated: true,
          oomKills: 1,
          oomPolicy: "continue",
        });
        yield* scope.stop(unit);
        expect(stopsOf(calls)).toEqual([["--user", "stop", "--no-block", unit]]);
      }),
    ),
  );

  it.effect("reports failed daemon cleanup without failing session teardown", () => {
    const warnings: Array<unknown> = [];
    const logger = Logger.make(({ message }) => {
      warnings.push(message);
    });
    return withFakeSystemd(
      ({ scope, units, cgroupRoot }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          exitedAgent(units, cgroupRoot, unitOf(agent), { populated: true, oomKills: 0 });
          yield* scope.stop(unitOf(agent));
          expect(warnings.flat()).toContain("Could not stop an exited agent's scope");
        }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false }))),
      { stopFails: true },
    );
  });

  it.effect("leaves a quiet slice alone", () =>
    withFakeSystemd(({ scope, calls }) =>
      Effect.gen(function* () {
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(calls.filter(([, verb]) => verb === "stop")).toEqual([]);
      }),
    ),
  );

  it("computes byte-capped MemoryMax, disabled swap, bounded TasksMax, and per-core CPUQuota for swarm slices", () => {
    expect(
      swarmSliceResourceProperties(
        { maxCpuPercent: 50, maxMemoryPercent: 60 },
        { cpuCount: 8, memoryLimitBytes: 16 * GiB, ancestorPidsMax: 65536 },
      ),
    ).toEqual([
      "CPUQuota=400%",
      "CPUWeight=10",
      "IOWeight=10",
      "MemoryHigh=infinity",
      `MemoryMax=${Math.floor(16 * GiB * 0.6)}`,
      "MemorySwapMax=0",
      "TasksMax=4096",
    ]);
    // High requests reserve headroom below the effective ancestor ceiling.
    expect(
      swarmSliceResourceProperties(
        { maxCpuPercent: 25, maxMemoryPercent: 90 },
        { cpuCount: 4, memoryLimitBytes: 16 * GiB, ancestorPidsMax: 1000 },
      ),
    ).toEqual([
      "CPUQuota=100%",
      "CPUWeight=10",
      "IOWeight=10",
      "MemoryHigh=infinity",
      `MemoryMax=${16 * GiB - Math.floor(16 * GiB * 0.2)}`,
      "MemorySwapMax=0",
      "TasksMax=500",
    ]);
  });

  it("walks ancestor cgroups while skipping leaf unit limits and parses CPU lists", () => {
    expect(
      cgroupAncestorPaths(
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/server.service\n",
        { skipLeafUnit: true },
      ),
    ).toEqual([
      "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice",
      "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service",
      "/sys/fs/cgroup/user.slice/user-1000.slice",
      "/sys/fs/cgroup/user.slice",
      "/sys/fs/cgroup",
    ]);
    expect(cgroupAncestorPaths("0::/\n", { skipLeafUnit: true })).toEqual(["/sys/fs/cgroup"]);
    expect(parseCpuListCount("Cpus_allowed_list:\t0-3,8,10-11\n")).toBe(7);
    expect(parseCpuListCount("")).toBeNull();
  });

  it.effect(
    "routes swarm threads and sliceClass=swarm into the sibling swarm slice and updates limits live",
    () => {
      memory.total = 16 * GiB;
      return withFakeSystemd(({ scope, units, calls, cgroupRoot, stateDir }) =>
        Effect.gen(function* () {
          const expectedSwarmSlice = ownedSwarmSlice(stateDir);
          const normal = yield* scope.wrap({
            command: "agent",
            args: [],
            name: "t",
            threadId: "n1",
          });
          expect(sliceOf(normal)).toBe(ownedAgentSlice(stateDir));

          yield* scope.registerSwarmThread!("s1");
          const swarmByThread = yield* scope.wrap({
            command: "agent",
            args: [],
            name: "t",
            threadId: "s1",
          });
          expect(sliceOf(swarmByThread)).toBe(expectedSwarmSlice);

          const codexSwarm = yield* makeCodexAppServerSpawnCommand({
            command: "agent",
            args: ["app-server"],
            threadId: "other",
            sliceClass: "swarm",
          }).pipe(
            Effect.provideService(AgentScope, scope),
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.map((command) => {
              assert(ChildProcess.isStandardCommand(command));
              return command;
            }),
          );
          expect(sliceOf(codexSwarm)).toBe(expectedSwarmSlice);

          yield* scope.updateSwarmLimits!({ maxCpuPercent: 30, maxMemoryPercent: 45 });
          const setPropCalls = calls.filter(
            (args) => args[1] === "set-property" && args[3] === expectedSwarmSlice,
          );
          expect(setPropCalls.length).toBeGreaterThanOrEqual(2);
          const lastCall = setPropCalls.at(-1)!;
          expect(lastCall).toContain(`MemoryMax=${swarmSliceMemoryMaxBytes(45, 16 * GiB)}`);
          expect(lastCall).toContain("MemoryHigh=infinity");
          expect(lastCall).toContain("MemorySwapMax=0");
          expect(lastCall).toContain("TasksMax=4096");

          const parentBackstops = calls.filter(
            (args) =>
              args[1] === "set-property" &&
              args[3] === "app-t3code.slice" &&
              args.includes(`MemoryMax=${parentAgentSliceMemoryBackstopBytes(16 * GiB)}`),
          );
          expect(parentBackstops.length).toBeGreaterThanOrEqual(1);

          const status = yield* scope.swarmSliceStatus!();
          expect(status).toEqual({
            sliceName: expectedSwarmSlice,
            linuxCgroupActive: true,
            cpuUsageMicros: null,
            cpuCapacityCores: expect.any(Number),
            appliedMaxCpuPercent: 30,
          });
          expect(status.cpuCapacityCores).toBeGreaterThan(0);

          units.set(expectedSwarmSlice, {
            activeState: "active",
            result: "success",
            controlGroup: "/swarm",
          });
          NodeFS.mkdirSync(NodePath.join(cgroupRoot, "swarm"), { recursive: true });
          NodeFS.writeFileSync(
            NodePath.join(cgroupRoot, "swarm", "cpu.stat"),
            "usage_usec 48000000\nuser_usec 47000000\nsystem_usec 1000000\n",
          );
          const statusWithUsage = yield* scope.swarmSliceStatus!();
          expect(statusWithUsage).toEqual({
            sliceName: expectedSwarmSlice,
            linuxCgroupActive: true,
            cpuUsageMicros: 48_000_000,
            cpuCapacityCores: status.cpuCapacityCores,
            appliedMaxCpuPercent: 30,
          });
        }),
      );
    },
  );

  it.effect("derives appliedMaxCpuPercent from the rounded CPUQuota sent to systemd", () => {
    memory.total = 8 * GiB;
    const procSelfCgroup =
      "0::/user.slice/user-1000.slice/user@1000.service/app.slice/server.service\n";
    return withFakeSystemd(
      ({ scope, cgroupRoot }) =>
        Effect.gen(function* () {
          const userSliceDir = NodePath.join(cgroupRoot, "user.slice/user-1000.slice");
          const serverUnitDir = NodePath.join(
            userSliceDir,
            "user@1000.service/app.slice/server.service",
          );
          NodeFS.mkdirSync(serverUnitDir, { recursive: true });
          // 0.5 cores effective capacity: requested 5% rounds to CPUQuota=3%, which is 6% of 0.5 cores.
          NodeFS.writeFileSync(NodePath.join(userSliceDir, "cpu.max"), "50000 100000\n");

          yield* scope.updateSwarmLimits!({ maxCpuPercent: 5, maxMemoryPercent: 50 });
          const status = yield* scope.swarmSliceStatus!();
          expect(status.cpuCapacityCores).toBe(0.5);
          expect(status.appliedMaxCpuPercent).toBe(6);
        }),
      { procSelfCgroup },
    );
  });

  it.effect("clamps agent and swarm slices to ancestor cgroup limits rather than host RAM", () => {
    memory.total = 32 * GiB;
    memory.swapKb = 2 * 1024 ** 2;
    const procSelfCgroup =
      "0::/user.slice/user-1000.slice/user@1000.service/app.slice/server.service\n";
    return withFakeSystemd(
      ({ scope, calls, cgroupRoot, stateDir }) =>
        Effect.gen(function* () {
          const userSliceDir = NodePath.join(cgroupRoot, "user.slice/user-1000.slice");
          const serverUnitDir = NodePath.join(
            userSliceDir,
            "user@1000.service/app.slice/server.service",
          );
          NodeFS.mkdirSync(serverUnitDir, { recursive: true });
          NodeFS.writeFileSync(NodePath.join(userSliceDir, "memory.high"), `${16 * GiB}\n`);
          NodeFS.writeFileSync(NodePath.join(userSliceDir, "memory.max"), `${18 * GiB}\n`);
          NodeFS.writeFileSync(NodePath.join(userSliceDir, "memory.swap.max"), `${2 * GiB}\n`);
          NodeFS.writeFileSync(NodePath.join(userSliceDir, "cpu.max"), "400000 100000\n");
          NodeFS.writeFileSync(NodePath.join(userSliceDir, "pids.max"), "10000\n");
          // A unit-only cap on the server's own .service must not shrink sibling agent slices.
          NodeFS.writeFileSync(NodePath.join(serverUnitDir, "memory.max"), `${1 * GiB}\n`);

          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a1" });
          const agentSliceCalls = calls.filter(
            (args) => args[1] === "set-property" && args[3] === "app-t3code-agents.slice",
          );
          expect(agentSliceCalls.at(-1)).toEqual([
            "--user",
            "set-property",
            "--runtime",
            "app-t3code-agents.slice",
            `MemoryHigh=${10 * GiB}`,
            `MemoryMax=${12 * GiB}`,
          ]);

          yield* scope.updateSwarmLimits!({ maxCpuPercent: 90, maxMemoryPercent: 90 });
          const expectedSwarmSlice = ownedSwarmSlice(stateDir);
          const swarmSliceCalls = calls.filter(
            (args) => args[1] === "set-property" && args[3] === expectedSwarmSlice,
          );
          expect(swarmSliceCalls.at(-1)).toEqual([
            "--user",
            "set-property",
            "--runtime",
            expectedSwarmSlice,
            "CPUQuota=360%",
            "CPUWeight=10",
            "IOWeight=10",
            "MemoryHigh=infinity",
            `MemoryMax=${swarmSliceMemoryMaxBytes(90, 16 * GiB)}`,
            "MemorySwapMax=0",
            "TasksMax=4096",
          ]);
        }),
      { procSelfCgroup },
    );
  });

  it.effect("falls back cleanly when systemctl rejects MemorySwapMax on swarm slice", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(
      ({ scope, calls, stateDir }) =>
        Effect.gen(function* () {
          const expectedSwarmSlice = ownedSwarmSlice(stateDir);
          yield* scope.updateSwarmLimits!({ maxCpuPercent: 50, maxMemoryPercent: 50 });
          const swarmCalls = calls.filter(
            (args) => args[1] === "set-property" && args[3] === expectedSwarmSlice,
          );
          expect(swarmCalls).toHaveLength(2);
          expect(swarmCalls[0]).toContain("MemorySwapMax=0");
          expect(swarmCalls[1]).not.toContain("MemorySwapMax=0");
          expect(swarmCalls[1]).toContain(`MemoryMax=${swarmSliceMemoryMaxBytes(50, 16 * GiB)}`);
          expect(swarmCalls[1]).toContain("TasksMax=4096");
        }),
      { rejectSwapMax: true },
    );
  });

  it.effect("reports live swarm scopes in controlGroups alongside regular agent scopes", () =>
    withFakeSystemd(({ scope, units, cgroupRoot, stateDir }) =>
      Effect.gen(function* () {
        units.set("app-t3code-agents.slice", {
          activeState: "active",
          result: "success",
          controlGroup: "/agents",
        });
        units.set(ownedSwarmSlice(stateDir), {
          activeState: "active",
          result: "success",
          controlGroup: "/swarm",
        });
        const agent = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "claude",
          threadId: "normal-1",
        });
        yield* scope.registerSwarmThread!("swarm-1");
        const swarmAgent = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "codex",
          threadId: "swarm-1",
        });
        const ownedAgentsDir = NodePath.join("/agents", ownedAgentSlice(stateDir));
        NodeFS.mkdirSync(NodePath.join(cgroupRoot, ownedAgentsDir, unitOf(agent)), {
          recursive: true,
        });
        NodeFS.mkdirSync(NodePath.join(cgroupRoot, "/swarm", unitOf(swarmAgent)), {
          recursive: true,
        });

        const groups = yield* scope.controlGroups;
        expect(groups?.slice).toBe("/agents");
        expect(groups?.scopes.toSorted((a, b) => a.agent.localeCompare(b.agent))).toEqual([
          {
            path: NodePath.join(ownedAgentsDir, unitOf(agent)),
            threadId: "normal-1",
            agent: "claude",
          },
          {
            path: NodePath.join("/swarm", unitOf(swarmAgent)),
            threadId: "swarm-1",
            agent: "codex",
          },
        ]);
      }),
    ),
  );

  it.effect("stops leftover processes in both agent and swarm slices on boot", () => {
    const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-swarm-leftovers-"));
    for (const name of ["systemd-run", "systemctl", "agent"]) {
      NodeFS.writeFileSync(NodePath.join(bin, name), "", { mode: 0o755 });
    }
    const cgroupRoot = NodePath.join(bin, "cgroup");
    const calls: Array<ReadonlyArray<string>> = [];
    return Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const agentSlice = ownedAgentSlice(stateDir);
      const swarmSlice = ownedSwarmSlice(stateDir);
      const units = new Map<string, FakeUnit>();
      exitedAgent(units, cgroupRoot, agentSlice, { populated: true, oomKills: 0 });
      exitedAgent(units, cgroupRoot, swarmSlice, { populated: true, oomKills: 0 });

      yield* make.pipe(
        Effect.provideService(ProviderProcesses.ProviderProcesses, { hasOtherLiveOwner: false }),
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          ProcessRunner.ProcessRunner.of({
            run: ({ args }) =>
              Effect.sync(() => {
                calls.push(args);
                const [, verb, unit = ""] = args;
                if (verb === "show") {
                  const state = units.get(unit);
                  return {
                    stdout:
                      state === undefined
                        ? "LoadState=not-found\nActiveState=inactive\nResult=success\n"
                        : `LoadState=loaded\nActiveState=${state.activeState}\nResult=${state.result}\nControlGroup=${state.controlGroup ?? ""}\n`,
                    stderr: "",
                    code: ChildProcessSpawner.ExitCode(0),
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  };
                }
                return {
                  stdout: "",
                  stderr: "",
                  code: ChildProcessSpawner.ExitCode(0),
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                };
              }),
          }),
        ),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, {
          PATH: bin,
          XDG_RUNTIME_DIR: "/run/user/1",
        }),
        Effect.provideService(FileSystem.FileSystem, {
          ...fileSystem,
          readFileString: (path, encoding) => {
            if (path === "/proc/meminfo") {
              return Effect.succeed("MemTotal:       16384 kB\nSwapTotal:      0 kB\n");
            }
            if (path === "/proc/self/cgroup" || path === "/proc/self/status") {
              return Effect.succeed("");
            }
            return fileSystem.readFileString(path.replace("/sys/fs/cgroup", cgroupRoot), encoding);
          },
        }),
      );

      expect(stopsOf(calls)).toEqual([
        ["--user", "stop", agentSlice],
        ["--user", "stop", swarmSlice],
      ]);
    }).pipe(
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(bin, { recursive: true, force: true }))),
      Effect.scoped,
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-agent-scope-leftover-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    );
  });
});
