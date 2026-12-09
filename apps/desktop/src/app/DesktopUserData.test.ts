import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { clearStaleGpuCaches, resolveUserDataPath } from "./DesktopUserData.ts";

it.effect.each([
  { platform: "win32", isDevelopment: false },
  { platform: "win32", isDevelopment: true },
  { platform: "darwin", isDevelopment: false },
  { platform: "darwin", isDevelopment: true },
  { platform: "linux", isDevelopment: false },
  { platform: "linux", isDevelopment: true },
] as const)(
  "isolates the browser profile from T3 Code on $platform (development: $isDevelopment)",
  ({ platform, isDevelopment }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "blackbird-profile-" });
      const state = '{"os_crypt":{"encrypted_key":"upstream-test-key"}}';
      const upstreamNames = [
        "t3code",
        "t3code-v2",
        "t3code-dev",
        "T3 Code (Alpha)",
        "T3 Code (Dev)",
      ];
      for (const name of upstreamNames) {
        const source = path.join(directory, name);
        yield* fs.makeDirectory(path.join(source, "IndexedDB"), { recursive: true });
        yield* fs.writeFileString(path.join(source, "Local State"), state);
        yield* fs.writeFileString(path.join(source, "IndexedDB", "LOCK"), "upstream browser");
      }
      const destination = yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment,
        platform,
      });
      assert.equal(
        destination,
        path.join(directory, isDevelopment ? "blackbird-dev" : "blackbird"),
      );
      assert.isFalse(yield* fs.exists(destination));
      for (const name of upstreamNames) {
        assert.equal(yield* fs.readFileString(path.join(directory, name, "Local State")), state);
      }
      yield* fs.makeDirectory(destination, { recursive: true });
      yield* fs.writeFileString(path.join(destination, "Local State"), "Blackbird credential key");
      assert.equal(
        yield* resolveUserDataPath({ appDataDirectory: directory, isDevelopment, platform }),
        destination,
      );
      assert.equal(
        yield* fs.readFileString(path.join(destination, "Local State")),
        "Blackbird credential key",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect.each([{ profile: "written by Electron 44.10.0", marker: "44.10.0" }])(
  "clears GPU caches $profile once when Electron 44.10.1 starts",
  ({ marker }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-cache-" });
      for (const name of gpuCacheDirectories) {
        yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
        yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
      }
      yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
      yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
      if (marker !== undefined) {
        yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
      }

      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

      const survivingCaches: Array<string> = [];
      for (const name of gpuCacheDirectories) {
        if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
      }
      assert.deepStrictEqual(survivingCaches, []);
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
        "profile",
      );
      assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

      yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
      yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
        "44.10.1 shaders",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
