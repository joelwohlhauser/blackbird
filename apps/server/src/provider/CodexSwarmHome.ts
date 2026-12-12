import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

// Codex reads global AGENTS.md and AGENTS.override.md from the process home even
// with project_doc_max_bytes=0. Its rollout index stores absolute paths, so this
// home must survive a restart. Keep credentials and their locks with their owner.
export const prepareCodexSwarmHome = Effect.fn("prepareCodexSwarmHome")(function* (
  stateDir: string,
  homePath: string,
  environment: NodeJS.ProcessEnv,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const owner = path.resolve(
    homePath ||
      environment.CODEX_HOME ||
      path.join(environment.HOME || (yield* HostProcess.HomeDirectory), ".codex"),
  );
  const key = Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(owner)));
  const home = path.join(stateDir, "providers", "codex", "swarm", key);
  yield* fs.makeDirectory(home, { recursive: true, mode: 0o700 });
  const directories = [
    "sessions",
    "archived_sessions",
    "thread-writer-locks",
    "mcp-oauth-locks",
    "skills",
  ];
  for (const name of directories) {
    yield* fs.makeDirectory(path.join(owner, name), { recursive: true });
  }
  const files = (yield* fs.readDirectory(owner)).filter(
    (name) => name.endsWith(".config.toml") || name === "rules",
  );
  // Codex follows auth.json links when refreshing. Its separate MCP OAuth store
  // refuses linked files on write, so that store stays local to this home.
  for (const name of [...directories, ...files, "auth.json", "auth.lock", "config.toml"]) {
    const target = path.join(owner, name);
    const link = path.join(home, name);
    yield* fs.symlink(target, link).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "AlreadyExists",
        (error) =>
          fs
            .readLink(link)
            .pipe(
              Effect.flatMap((current) => (current === target ? Effect.void : Effect.fail(error))),
            ),
      ),
    );
  }
  return {
    homePath: home,
    environment: {
      ...environment,
      CODEX_HOME: home,
      CODEX_SQLITE_HOME: environment.CODEX_SQLITE_HOME || owner,
    },
  };
});
