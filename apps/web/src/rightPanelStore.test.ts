import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { useClosedViewStore } from "./closedViewStore";
import {
  hostRightPanel,
  isPreviewFileSurface,
  migratePersistedRightPanelState,
  resolveAdjacentRightPanelSurface,
  pullRequestSurface,
  pullRequestSurfaceId,
  withPullRequestUrlHost,
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  useRightPanelStore,
  workspaceLayoutProbe,
} from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

const EMPTY_MAIN_TAB_STATE = { mainSurfaces: [], activeMainSurfaceId: null };

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    terminalObservationsByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

async function reloadRightPanelStore() {
  const { storage, name } = useRightPanelStore.persist.getOptions();
  const persisted = await storage!.getItem(name!);
  expect(persisted).not.toBeNull();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await storage!.setItem(name!, persisted!);
  await useRightPanelStore.persist.rehydrate();
  expect(useRightPanelStore.persist.hasHydrated()).toBe(true);
}

describe("rightPanelStore", () => {
  it("opens a hosted side chat's panel actions in its parent's panel until unhosted", () => {
    const store = useRightPanelStore.getState();
    const unhost = hostRightPanel(refB, refA);
    store.openFile(refB, "src/app.ts");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "file:src/app.ts",
    );
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toEqual([]);
    unhost();
    store.openFile(refB, "src/app.ts");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refB)?.id).toBe(
      "file:src/app.ts",
    );
  });

  it("records single and bulk tab closes, newest first", () => {
    const store = useRightPanelStore.getState();
    const pr = pullRequestSurface({
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 42,
    });
    store.openFile(refA, "src/app.ts");
    store.open(refA, "device");
    store.openPullRequest(refA, pr);
    store.open(refA, "diff");
    store.closeSurface(refA, pr.id);
    store.closeSurfacesToRight(refA, "device");
    store.closeOtherSurfaces(refA, "file:src/app.ts");
    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => (entry.kind === "panel-tab" ? entry.surface.id : null)),
    ).toEqual(["device", "diff", pr.id]);
  });

  it("leaves tabs that cannot be reopened out of the closed-tab history", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "new-tab");
    store.openLinear(refA, "linear-tab");
    store.openGitHubPullRequest(refA, "github-tab");
    store.open(refA, "diff");
    store.closeAllSurfaces(refA);

    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => (entry.kind === "panel-tab" ? entry.surface.id : null)),
    ).toEqual(["diff"]);
  });

  it("records closed main-area tabs alongside panel tabs", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openFile(refA, "src/app.ts");
    store.moveSurface(refA, "diff", { container: "main", index: 0 });
    store.closeSurface(refA, "diff");
    store.closeSurface(refA, "file:src/app.ts");

    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => (entry.kind === "panel-tab" ? entry.surface.id : null)),
    ).toEqual(["file:src/app.ts", "diff"]);
  });
  it("gives each host/device its own tab and preserves renamed tabs", () => {
    const store = useRightPanelStore.getState();
    const android = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    const ios = { hostId: "macmini", deviceId: "ios-1", name: "iPhone", platform: "ios" } as const;
    store.open(refA, "device");
    store.openDevice(refA, android);
    store.open(refA, "device");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toHaveLength(2);
    store.openDevice(refA, ios);
    let state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "device:nucbox:emulator-5580",
      "device:macmini:ios-1",
    ]);
    store.renameDevice(refA, "device:nucbox:emulator-5580", "Android test", "Device");
    store.openDevice(refA, android);
    state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces).toHaveLength(2);
    expect(state.surfaces[0]).toMatchObject({ title: "Android test", target: android });
    expect(state.activeSurfaceId).toBe("device:nucbox:emulator-5580");
    store.closeSurface(refA, state.activeSurfaceId!);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([expect.objectContaining({ target: ios })]);
  });

  it.each(["one"])("keeps device tabs dismissed across reload after closing %s", (mode) => {
    const store = useRightPanelStore.getState();
    const target = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    store.open(refA, "files");
    store.openDevice(refA, target);
    if (mode === "one") store.closeSurface(refA, "device:nucbox:emulator-5580");
    if (mode === "all") store.closeAllSurfaces(refA);
    if (mode === "others") store.closeOtherSurfaces(refA, "files");
    if (mode === "right") store.closeSurfacesToRight(refA, "files");
    const persisted = JSON.parse(
      JSON.stringify({ byThreadKey: useRightPanelStore.getState().byThreadKey }),
    );
    useRightPanelStore.setState(migratePersistedRightPanelState(persisted));
    store.openDevice(refA, target, true);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
        (surface) => surface.kind === "device",
      ),
    ).toBe(false);
    store.openDevice(refA, target);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
        (surface) => surface.kind === "device",
      ),
    ).toBe(true);
  });

  it("closes a stopped device's tabs in that environment without dismissing them", () => {
    const store = useRightPanelStore.getState();
    const target = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    const otherEnv = scopeThreadRef("env-2" as EnvironmentId, ThreadId.make("thread-A"));
    for (const ref of [refA, refB, otherEnv]) store.openDevice(ref, target);
    store.closeStoppedDevice("env-1", target);
    const deviceIds = (ref: typeof refA) =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.map(
        (surface) => surface.id,
      );
    expect([deviceIds(refA), deviceIds(refB), deviceIds(otherEnv)]).toEqual([
      [],
      [],
      ["device:nucbox:emulator-5580"],
    ]);
    store.openDevice(refA, target, true);
    expect(deviceIds(refA)).toEqual(["device:nucbox:emulator-5580"]);
  });

  const completedDiff = { kind: "diff", turnId: RunId.make("turn-1") } as const;
  const linkedPullRequest = pullRequestSurface({
    projectId: "project-a",
    repository: "pingdotgg/t3code",
    number: 42,
  });

  it.each([
    { order: "diff-first", surface: linkedPullRequest },
    { order: "pull-request-first", surface: linkedPullRequest },
  ])(
    "prioritizes $surface.kind over browser and diff with $order delivery",
    ({ order, surface }) => {
      const store = useRightPanelStore.getState();
      const revision = store.getUserActionRevision(refA);
      const requests = order === "diff-first" ? [completedDiff, surface] : [surface, completedDiff];
      for (const surface of requests) store.openProactive(refA, surface, revision);

      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
      ).toEqual(surface);

      store.open(refA, "diff");
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    },
  );

  it.each([
    { choice: "file", choose: () => useRightPanelStore.getState().openFile(refA, "src/app.ts") },
    { choice: "hide", choose: () => useRightPanelStore.getState().close(refA) },
  ])("keeps a later $choice choice when automatic requests arrive", ({ choose }) => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    choose();
    const chosen = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
    expect(store.openProactive(refA, linkedPullRequest, revision)).toBe(false);
    expect(
      store.openProactive(refA, { id: "pull-requests", kind: "pull-requests" }, revision),
    ).toBe(false);
    const { isOpen, activeSurfaceId, surfaces } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect({ isOpen, activeSurfaceId, surfaces }).toEqual({
      isOpen: chosen.isOpen,
      activeSurfaceId: chosen.activeSurfaceId,
      surfaces: chosen.surfaces,
    });
  });

  it.each([
    { name: "Linked items", surface: { id: "pull-requests", kind: "pull-requests" } as const },
    { name: "linked pull request", surface: linkedPullRequest },
  ])(
    "keeps a closed proactive $name tab closed when the thread is revisited",
    async ({ surface }) => {
      const store = useRightPanelStore.getState();
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(true);

      store.closeSurface(refA, surface.id);
      await reloadRightPanelStore();
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(false);
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();
    },
  );

  it("offers each completed diff once across dismissal, panel changes, and reload", async () => {
    const store = useRightPanelStore.getState();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");

    store.close(refA);
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    store.open(refA, "files");
    store.openFile(refA, "src/app.ts");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("file");

    store.closeAllSurfaces(refA);
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    const otherEnvironment = scopeThreadRef("env-2" as EnvironmentId, refA.threadId);
    for (const ref of [refB, otherEnvironment]) {
      expect(store.openProactive(ref, completedDiff, store.getUserActionRevision(ref))).toBe(true);
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, ref)).toBe("diff");
    }

    const nextTurn = { ...completedDiff, turnId: RunId.make("turn-2") };
    expect(store.openProactive(refA, nextTurn, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");

    const completedWhileOpen = { ...completedDiff, turnId: RunId.make("turn-3") };
    const existingDiff = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
      existingDiff,
    );
    store.closeSurface(refA, "diff");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    // A later storage migration must preserve the dismissal, just like an ordinary reload.
    const { storage, name, version } = useRightPanelStore.persist.getOptions();
    const persisted = await storage!.getItem(name!);
    await storage!.setItem(name!, { ...persisted!, version: version! - 1 });
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-4") },
        store.getUserActionRevision(refA),
      ),
    ).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    store.closeSurface(refA, "diff");
    store.open(refA, "diff");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("does not treat resource reconciliation as a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    const revision = store.getUserActionRevision(refA);
    store.reconcileBrowserSurfaces(refA, ["agent-browser"]);
    store.reconcileFileSurfaces(refA, false);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("opens a proactive PR in the panel and keeps it ahead of a completed diff", () => {
    const originalIsWide = workspaceLayoutProbe.isWide;
    try {
      workspaceLayoutProbe.isWide = () => false;
      const store = useRightPanelStore.getState();
      const revision = store.getUserActionRevision(refA);
      expect(store.openProactive(refA, linkedPullRequest, revision)).toBe(true);
      expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
      const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      expect(state.mainSurfaces).toEqual([]);
      expect(state.isOpen).toBe(true);
      expect(state.activeSurfaceId).toBe(linkedPullRequest.id);
    } finally {
      workspaceLayoutProbe.isWide = originalIsWide;
    }
  });

  it("opens Linear in the panel, also when its tab sits in the main tab bar", () => {
    const originalIsWide = workspaceLayoutProbe.isWide;
    try {
      workspaceLayoutProbe.isWide = () => false;
      const store = useRightPanelStore.getState();
      store.openLinear(refA, "linear-tab", "https://linear.app/acme/issue/APP-1/");
      const opened = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      expect(opened.mainSurfaces).toEqual([]);
      expect(opened.isOpen).toBe(true);
      expect(opened.activeSurfaceId).toBe("linear");

      store.moveSurface(refA, "linear", { container: "main", index: 0 });
      store.openLinear(refA, "linear-tab-2", "https://linear.app/acme/issue/APP-2/");
      const reopened = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      expect(reopened.mainSurfaces).toEqual([]);
      expect(reopened.activeMainSurfaceId).toBeNull();
      expect(reopened.surfaces).toEqual([
        {
          id: "linear",
          kind: "linear",
          resourceId: "linear-tab-2",
          url: "https://linear.app/acme/issue/APP-2/",
        },
      ]);
      expect(reopened.activeSurfaceId).toBe("linear");
    } finally {
      workspaceLayoutProbe.isWide = originalIsWide;
    }
  });

  it("opens a PR in the panel even when the panel is closed on a narrow window", () => {
    const originalIsWide = workspaceLayoutProbe.isWide;
    try {
      workspaceLayoutProbe.isWide = () => false;
      useRightPanelStore.getState().openPullRequest(refA, linkedPullRequest);
      const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      expect(state.mainSurfaces).toEqual([]);
      expect(state.surfaces).toEqual([linkedPullRequest]);
      expect(state.isOpen).toBe(true);
      expect(state.activeSurfaceId).toBe(linkedPullRequest.id);
    } finally {
      workspaceLayoutProbe.isWide = originalIsWide;
    }
  });

  it("moves a PR tab out of the main tab bar into the panel when it is opened", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openPullRequest(refA, linkedPullRequest);
    store.moveSurface(refA, linkedPullRequest.id, { container: "main", index: 0 });
    store.openPullRequest(refA, linkedPullRequest);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.mainSurfaces).toEqual([]);
    expect(state.activeMainSurfaceId).toBeNull();
    expect(state.surfaces.map((surface) => surface.id)).toEqual(["diff", linkedPullRequest.id]);
    expect(state.activeSurfaceId).toBe(linkedPullRequest.id);
  });

  it("cycles surfaces in both directions with wraparound", () => {
    const surfaces = [
      { id: "diff", kind: "diff" },
      { id: "files", kind: "files" },
      { id: "device", kind: "device" },
    ] as const;

    expect(
      resolveAdjacentRightPanelSurface({ activeSurfaceId: "diff", surfaces }, "next")?.id,
    ).toBe("files");
    expect(
      resolveAdjacentRightPanelSurface({ activeSurfaceId: "diff", surfaces }, "previous")?.id,
    ).toBe("device");
    expect(
      resolveAdjacentRightPanelSurface({ activeSurfaceId: "device", surfaces }, "next")?.id,
    ).toBe("diff");
  });

  it("opens subagents proactively once per key, preserves dismissal across reload, and allows proactive diff after settle", async () => {
    const store = useRightPanelStore.getState();
    const activePanel = () =>
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA);
    const rev = () => store.getUserActionRevision(refA);
    const initialRevision = rev();

    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, initialRevision)).toBe(true);
    expect(activePanel()).toBe("subagents");
    expect(store.openProactive(refA, completedDiff, initialRevision)).toBe(true);
    expect(activePanel()).toBe("diff");
    store.open(refA, "subagents");
    expect(
      store.openProactive(refA, { kind: "diff", turnId: RunId.make("turn-2") }, initialRevision),
    ).toBe(false);
    expect(activePanel()).toBe("subagents");

    store.closeSurface(refA, "diff");
    store.closeSurface(refA, "subagents");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, rev())).toBe(false);
    expect(activePanel()).toBeNull();
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(true);
    expect(activePanel()).toBe("subagents");

    store.close(refA);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(false);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2,c3" }, rev())).toBe(true);
    expect(activePanel()).toBe("subagents");

    store.closeSurface(refA, "subagents");
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(false);
    expect(activePanel()).toBeNull();
    // A follow-up joins its child's entry, which was offered under its spawn record id.
    expect(
      store.openProactive(refA, { kind: "subagents", key: "c1|c4|thread:k1,c2,c3" }, rev()),
    ).toBe(false);
    // Its child stays seen once the spawn record drops out of the loaded window.
    expect(store.openProactive(refA, { kind: "subagents", key: "c4|thread:k1" }, rev())).toBe(
      false,
    );
    expect(activePanel()).toBeNull();
  });

  it("closes an open thread details popover when opening a thread tab while the panel is open", () => {
    const store = useRightPanelStore.getState();
    const popoverOpen = () =>
      selectThreadPanelOpen(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refA,
        "popover",
      );
    store.open(refA, "subagents");
    store.setThreadPanelOpen(refA, "popover", true);
    expect(popoverOpen()).toBe(true);
    store.openThread(refA, ThreadId.make("child-1"));
    expect(popoverOpen()).toBe(false);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "thread:child-1",
    );
  });

  it("keeps saved linked threads it can show and drops surfaces it cannot", () => {
    const linked = {
      id: "linked-thread:stale-id",
      kind: "linked-thread",
      viaEnvironmentId: "env-1",
      environmentId: "env-b",
      threadId: "there",
      label: "fs-17",
    };
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "linked-thread:stale-id",
          surfaces: [
            linked,
            { ...linked, id: "linked-thread:no-thread", threadId: undefined },
            { id: "hologram:1", kind: "hologram" },
            null,
            { id: "diff", kind: "diff" },
          ],
        },
      },
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA)).toEqual({
      isOpen: true,
      mainSurfaces: [],
      activeMainSurfaceId: null,
      // The saved id no longer names a surface, so the first one left is shown.
      activeSurfaceId: "linked-thread:env-1:env-b:there",
      surfaces: [
        {
          id: "linked-thread:env-1:env-b:there",
          kind: "linked-thread",
          viaEnvironmentId: "env-1",
          environmentId: "env-b",
          threadId: "there",
          label: "fs-17",
          title: null,
        },
        { id: "diff", kind: "diff" },
      ],
    });
  });

  it("opens a side chat or subagent once per thread, and never the panel's own thread", () => {
    const store = useRightPanelStore.getState();
    const child = ThreadId.make("child");
    store.openThread(refA, child);
    store.open(refA, "diff");
    store.openThread(refA, child);
    store.openThread(refA, refA.threadId);
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(panel.surfaces.map((surface) => surface.id)).toEqual(["thread:child", "diff"]);
    expect(panel.activeSurfaceId).toBe("thread:child");
  });

  // regression: #56014 a starting subagent switched an active side chat to the Subagents tab
  it("keeps an active side chat in front when subagents are offered proactively", () => {
    const store = useRightPanelStore.getState();
    store.openThread(refA, ThreadId.make("side"));
    const revisionAtTurnStart = store.getUserActionRevision(refA);
    store.openProactive(refA, { kind: "subagents", key: "c1" }, revisionAtTurnStart);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "thread:side",
    );
  });

  it("adds the subagents tab behind an active side chat, and in front of one that shows no composer", () => {
    const store = useRightPanelStore.getState();
    store.openThread(refA, ThreadId.make("side"));
    const revision = store.getUserActionRevision(refA);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, revision)).toBe(true);
    const behind = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(behind.surfaces.map((surface) => surface.id)).toEqual(["thread:side", "subagents"]);
    expect(behind.activeSurfaceId).toBe("thread:side");

    store.closeSurface(refA, "subagents");
    store.openProactive(
      refA,
      { kind: "subagents", key: "c1,c2", activeThreadYields: true },
      store.getUserActionRevision(refA),
    );
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "subagents",
    );
  });

  // regression: a Source PR in a GitHub checkout opened as a GitHub PR "not found"
  it("takes a host-less pull request's host from its URL", () => {
    const sourcePullRequest = {
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 49038,
      url: "https://source.tanstack.com/@pingdotgg/t3code/pull/49038",
    };
    const hosted = pullRequestSurface({ ...sourcePullRequest, host: "source.tanstack.com" });
    expect(withPullRequestUrlHost(sourcePullRequest)).toEqual({
      ...sourcePullRequest,
      host: "source.tanstack.com",
    });
    expect(withPullRequestUrlHost({ ...sourcePullRequest, host: "github.com" }).host).toBe(
      "github.com",
    );

    const hostless = { ...sourcePullRequest, id: pullRequestSurfaceId(sourcePullRequest) };
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: hostless.id,
          surfaces: [{ ...hostless, kind: "pull-request" }],
        },
      },
    });
    const panel = selectThreadRightPanelState(migrated.byThreadKey, refA);
    expect(panel.surfaces).toEqual([hosted]);
    expect(panel.activeSurfaceId).toBe(hosted.id);

    // Saved beside the hosted tab of the same PR, the two become one, keeping the active tab.
    const both = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: hostless.id,
          surfaces: [
            { ...hosted, detailTab: "summary" },
            { ...hostless, kind: "pull-request", detailTab: "code" },
          ],
        },
      },
    });
    const merged = selectThreadRightPanelState(both.byThreadKey, refA);
    expect(merged.surfaces).toEqual([{ ...hosted, detailTab: "code" }]);
    expect(merged.activeSurfaceId).toBe(hosted.id);
  });

  it("keeps side chat tabs saved before they became thread surfaces", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "side-chat:side",
          surfaces: [
            { id: "diff", kind: "diff" },
            { id: "side-chat:side", kind: "side-chat", threadId: "side" },
            { id: "side-chat:gone", kind: "side-chat" },
            { id: "thread:stale", kind: "thread", threadId: "sub" },
          ],
          mainSurfaces: [{ id: "side-chat:main", kind: "side-chat", threadId: "main" }],
          activeMainSurfaceId: "side-chat:main",
        },
      },
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA)).toEqual({
      isOpen: true,
      mainSurfaces: [{ id: "thread:main", kind: "thread", threadId: "main" }],
      activeMainSurfaceId: "thread:main",
      activeSurfaceId: "thread:side",
      surfaces: [
        { id: "diff", kind: "diff" },
        { id: "thread:side", kind: "thread", threadId: "side" },
        { id: "thread:sub", kind: "thread", threadId: "sub" },
      ],
    });
  });

  it("drops Slack and per-file diff tabs saved by version 15 when the store hydrates", async () => {
    const { storage, name } = useRightPanelStore.persist.getOptions();
    await storage!.setItem(name!, {
      version: 15,
      state: {
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "slack-thread:C001",
            surfaces: [
              { id: "slack-thread:C001", kind: "slack-thread", itemKey: "C001" },
              { id: "diff", kind: "diff" },
            ],
            mainSurfaces: [
              {
                id: "file-diff:src/app.ts",
                kind: "file-diff",
                relativePath: "src/app.ts",
                scope: "unstaged",
                baseRef: null,
                headRef: null,
              },
            ],
            activeMainSurfaceId: "file-diff:src/app.ts",
          },
        },
      },
    });
    await useRightPanelStore.persist.rehydrate();

    const thread = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(thread.surfaces.map((surface) => surface.id)).toEqual(["diff"]);
    expect(thread.mainSurfaces).toEqual([]);
    expect(thread.activeMainSurfaceId).toBeNull();
  });

  it("keeps Blackbird v12 workspace tabs while dropping agents and Slack tabs", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "agents",
            surfaces: [
              { id: "agents", kind: "agents" },
              { id: "slack-thread:C001", kind: "slack-thread", itemKey: "C001" },
              { id: "browser:tab-1", kind: "preview", resourceId: "tab-1", url: "https://a.test" },
            ],
            mainSurfaces: [
              { id: "linear", kind: "linear", resourceId: "tab-2", url: null },
              { id: "agents", kind: "agents" },
              { id: "diff", kind: "diff" },
            ],
            activeMainSurfaceId: "agents",
          },
          "env-1:thread-B": {
            isOpen: false,
            activeSurfaceId: null,
            surfaces: [],
            mainSurfaces: [{ id: "file:src/app.ts", kind: "file", relativePath: "src/app.ts" }],
            activeMainSurfaceId: "file:src/app.ts",
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "browser:tab-1",
          surfaces: [
            { id: "browser:tab-1", kind: "preview", resourceId: "tab-1", url: "https://a.test" },
          ],
          mainSurfaces: [
            { id: "linear", kind: "linear", resourceId: "tab-2", url: null },
            { id: "diff", kind: "diff" },
          ],
          activeMainSurfaceId: null,
        },
        "env-1:thread-B": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [],
          mainSurfaces: [
            {
              id: "file:src/app.ts",
              kind: "file",
              relativePath: "src/app.ts",
              revealLine: null,
              revealRequestId: 0,
            },
          ],
          activeMainSurfaceId: "file:src/app.ts",
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("accepts upstream v14 panel state without main-area tabs", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "diff",
            surfaces: [{ id: "diff", kind: "diff" }],
          },
        },
        threadPanelVisibilityByThreadKey: {
          "env-1:thread-A": { inlineOpen: false, popoverOpen: false },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          ...EMPTY_MAIN_TAB_STATE,
          isOpen: true,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("opens a subagent thread in the panel and reuses its tab", () => {
    const childId = ThreadId.make("child-1");
    useRightPanelStore.getState().openThread(refA, childId, "panel");
    useRightPanelStore.getState().openThread(refA, childId, "panel");

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.isOpen).toBe(true);
    expect(state.mainSurfaces).toEqual([]);
    expect(state.surfaces).toEqual([{ id: "thread:child-1", kind: "thread", threadId: childId }]);
    expect(state.activeSurfaceId).toBe("thread:child-1");
  });

  it("opens workspace-root links as a file surface like other folder links", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "README.md");
    store.openFile(refA, ".");
    store.openFile(refA, ".");
    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.activeSurfaceId).toBe("file:.");
    expect(state.surfaces.map((surface) => surface.id)).toEqual(["file:README.md", "file:."]);
  });

  it("walks a folder browser up and back down in one tab", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openFile(refA, "README.md");
    store.openFile(refA, "apps/web/src");

    store.navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps");
    expect(state().surfaces).toEqual([
      expect.objectContaining({ id: "file:README.md" }),
      expect.objectContaining({
        id: "file:apps",
        relativePath: "apps",
        folderTrail: "apps/web/src",
      }),
    ]);

    store.navigateFolder(refA, "file:apps", "", "apps/web/src");
    expect(state().surfaces.map((surface) => surface.id)).toEqual(["file:README.md", "files"]);
    expect(state().surfaces[1]).toEqual({
      id: "files",
      kind: "files",
      folderTrail: "apps/web/src",
    });

    store.navigateFolder(refA, "files", "apps/web/src", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps/web/src");
    expect(state().surfaces[1]).toEqual({
      id: "file:apps/web/src",
      kind: "file",
      relativePath: "apps/web/src",
      revealLine: null,
      revealRequestId: 1,
    });
  });

  it("replaces the standalone explorer with peer file surfaces", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "README.md");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: true,
      activeSurfaceId: "file:README.md",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
        {
          id: "file:README.md",
          kind: "file",
          relativePath: "README.md",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
      ],
    });
  });

  it("reopens a closed panel when opening a file surface", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().close(refA);

    useRightPanelStore.getState().openFile(refA, "README.md");
    useRightPanelStore.getState().show(refA);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "file:README.md",
    });
  });

  it("reuses a file preview while preserving files opened permanently", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.open(refA, "files");
    store.openFile(refA, "src/index.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual(["file:README.md"]);

    store.openFile(refA, "README.md");
    store.openFile(refA, "src/app.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    store.openFile(refA, "package.json", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "file:package.json",
    ]);
    expect(state().activeSurfaceId).toBe("file:package.json");
    store.keepFile(refA, "package.json");
    expect(
      state().surfaces.find((surface) => surface.id === "file:package.json"),
    ).not.toHaveProperty("tabMode");
    store.openFile(refA, "src/other.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "file:package.json",
      "file:src/other.ts",
    ]);
    expect(useClosedViewStore.getState().entries).toEqual([]);
  });

  it("keeps hosted and trailing-slash file previews consistently with openFile", () => {
    const store = useRightPanelStore.getState();
    const unhost = hostRightPanel(refB, refA);
    try {
      store.openFile(refB, "src/hosted.ts/", undefined, "preview");
      const preview = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      expect(preview).toBeDefined();
      expect(isPreviewFileSurface(preview!)).toBe(true);

      store.keepFile(refB, "src/hosted.ts/");
      const kept = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA);
      expect(kept).toBeDefined();
      expect(kept).not.toHaveProperty("tabMode");
      expect(isPreviewFileSurface(kept!)).toBe(false);
    } finally {
      unhost();
    }
  });

  it("validates persisted file tabMode values and caps preview tabs to one per thread", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:src/second.ts",
          surfaces: [
            {
              id: "attachment:att-1",
              kind: "file",
              relativePath: "README.md",
              revealLine: null,
              revealRequestId: 0,
              tabMode: "preview",
              attachment: {
                type: "file",
                id: "att-1",
                name: "README.md",
                mimeType: "text/markdown",
                sizeBytes: 12,
              },
            },
            {
              id: 123,
              kind: "file",
              relativePath: "src/malformed.ts",
              revealLine: null,
              revealRequestId: 0,
              tabMode: "preview",
            },
            {
              id: "file:src/kept.ts",
              kind: "file",
              relativePath: "src/kept.ts",
              revealLine: null,
              revealRequestId: 1,
              tabMode: "kept",
            },
            {
              id: "file:src/invalid.ts",
              kind: "file",
              relativePath: "src/invalid.ts",
              revealLine: null,
              revealRequestId: 2,
              tabMode: "bogus",
            },
            {
              id: "file:src/first.ts",
              kind: "file",
              relativePath: "src/first.ts",
              revealLine: null,
              revealRequestId: 3,
              tabMode: "preview",
            },
            {
              id: "file:src/second.ts",
              kind: "file",
              relativePath: "src/second.ts",
              revealLine: null,
              revealRequestId: 4,
              tabMode: "preview",
            },
          ],
        },
      },
    });
    const surfaces = migrated.byThreadKey["env-1:thread-A"]?.surfaces ?? [];
    expect(surfaces.filter(isPreviewFileSurface).map((surface) => surface.id)).toEqual([
      "file:src/second.ts",
    ]);
    for (const surface of surfaces) {
      if (surface.id === "file:src/second.ts") {
        expect(surface).toMatchObject({ tabMode: "preview" });
      } else {
        expect(surface).not.toHaveProperty("tabMode");
      }
    }
  });

  it("keeps a workspace file preview when an attachment shares its name", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openAttachment(refA, {
      type: "file",
      id: "att-readme",
      name: "README.md",
      mimeType: "text/markdown",
      sizeBytes: 12,
    });
    store.openFile(refA, "README.md", undefined, "preview");
    store.keepFile(refA, "README.md");
    store.openFile(refA, "src/other.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "attachment:att-readme",
      "file:README.md",
      "file:src/other.ts",
    ]);
  });

  it("updates line reveal requests when reopening a file surface", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 42);
    const requestId = () => {
      const surface = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      if (surface?.kind !== "file") return expect.unreachable();
      return surface.revealRequestId;
    };
    const first = requestId();
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 87);
    expect(requestId()).toBeGreaterThan(first);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: 87,
          revealRequestId: expect.any(Number),
        },
      ],
    });

    useRightPanelStore.getState().openFile(refA, "src/index.ts");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
      ],
    });
  });

  it("removeThread clears persisted state", () => {
    useRightPanelStore.getState().open(refA, "device");
    useRightPanelStore.getState().setThreadPanelOpen(refA, "inline", false);
    useRightPanelStore.getState().removeThread(refA);
    expect(useRightPanelStore.getState().threadPanelVisibilityByThreadKey).toEqual({});
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();
  });

  it("keeps preview URLs and tab order while replacing restored runtime sessions", () => {
    useRightPanelStore.getState().openBrowser(refA, "old-browser", "https://example.com/docs");
    useRightPanelStore
      .getState()
      .openLinear(refA, "old-linear", "https://linear.app/example/issue/EX-1");

    useRightPanelStore
      .getState()
      .replacePreviewSurfaceResource(refA, "browser:old-browser", "new-browser");
    useRightPanelStore.getState().replacePreviewSurfaceResource(refA, "linear", "new-linear");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: true,
      activeSurfaceId: "linear",
      surfaces: [
        {
          id: "browser:new-browser",
          kind: "preview",
          resourceId: "new-browser",
          url: "https://example.com/docs",
        },
        {
          id: "linear",
          kind: "linear",
          resourceId: "new-linear",
          url: "https://linear.app/example/issue/EX-1",
        },
      ],
    });
  });

  it("updates persisted browser URLs from live preview snapshots", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a", "https://example.com/old");
    useRightPanelStore.getState().syncPreviewSurfaceUrls(refA, {
      "tab-a": {
        threadId: "thread-A",
        tabId: "tab-a",
        navStatus: {
          _tag: "Success",
          url: "https://example.com/new",
          title: "New",
        },
        canGoBack: true,
        canGoForward: false,
        updatedAt: "2026-08-03T12:00:00.000Z",
      },
    });

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces[0],
    ).toMatchObject({ url: "https://example.com/new" });
  });

  it("persists Home instead of restoring the previous URL after restart", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-home", "https://example.com/old");
    useRightPanelStore.getState().syncPreviewSurfaceUrls(refA, {
      "tab-home": {
        threadId: "thread-A",
        tabId: "tab-home",
        navStatus: { _tag: "Idle" },
        canGoBack: true,
        canGoForward: false,
        updatedAt: "2026-08-03T12:00:00.000Z",
      },
    });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces[0],
    ).toMatchObject({ url: null });
  });

  it("tracks Linear as a singleton backed by a browser session", () => {
    useRightPanelStore.getState().openBrowser(refA, "linear-tab");
    useRightPanelStore.getState().openLinear(refA, "linear-tab");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: true,
      activeSurfaceId: "linear",
      surfaces: [{ id: "linear", kind: "linear", resourceId: "linear-tab" }],
    });
  });

  it("tracks a GitHub PR as a singleton backed by a browser session", () => {
    useRightPanelStore.getState().openBrowser(refA, "github-pr-tab");
    useRightPanelStore.getState().openGitHubPullRequest(refA, "github-pr-tab");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: true,
      activeSurfaceId: "github-pr",
      surfaces: [{ id: "github-pr", kind: "github-pr", resourceId: "github-pr-tab" }],
    });
  });

  it("tracks one surface per pull request", () => {
    const first = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4909 };
    const second = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4910 };
    useRightPanelStore.getState().openPullRequest(refA, first);
    useRightPanelStore.getState().openPullRequest(refA, second);
    const url = "https://gitlab.example.com/pingdotgg/t3code/-/merge_requests/4909";
    useRightPanelStore.getState().openPullRequest(refA, { ...first, url });
    useRightPanelStore.getState().openPullRequest(refA, first);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      pullRequestSurfaceId(first),
      pullRequestSurfaceId(second),
    ]);
    expect(state.activeSurfaceId).toBe(pullRequestSurfaceId(first));
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ url });
    expect(state.surfaces[1]).not.toHaveProperty("url");
    expect(state.surfaces[0]).not.toHaveProperty("revealUrl");
  });

  it("tracks split panes and the active pane within a terminal surface", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().splitTerminal(refA, "terminal:term-1", "term-2");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
    });

    useRightPanelStore.getState().activateTerminal(refA, "terminal:term-1", "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-2"],
      activeTerminalId: "term-2",
    });
  });

  it("closing the final terminal pane removes its surface and closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing the active surface activates a neighboring surface", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "browser:tab-a",
    );
  });

  it("hides the panel when browser reconciliation removes its last session tab", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    store.reconcileBrowserSurfaces(refA, []);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });

    store.openBrowser(refA, "tab-b");
    store.open(refA, "diff");
    store.reconcileBrowserSurfaces(refA, []);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
  });

  it("adds agent-created browser sessions to the main area in the background", () => {
    const originalIsWide = workspaceLayoutProbe.isWide;
    try {
      workspaceLayoutProbe.isWide = () => true;
      useRightPanelStore.getState().reconcileBrowserSurfaces(refA, ["agent-tab"]);

      const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      expect(state).toMatchObject({
        isOpen: false,
        surfaces: [],
        activeMainSurfaceId: null,
      });
      expect(state.mainSurfaces).toEqual([
        { id: "browser:agent-tab", kind: "preview", resourceId: "agent-tab" },
      ]);
    } finally {
      workspaceLayoutProbe.isWide = originalIsWide;
    }
  });

  it("adds agent-created browser sessions to an open panel without selecting them", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().reconcileBrowserSurfaces(refA, ["agent-tab"]);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state).toMatchObject({
      isOpen: true,
      activeSurfaceId: "terminal:term-1",
      mainSurfaces: [],
    });
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "terminal:term-1",
      "browser:agent-tab",
    ]);
  });

  it("does not duplicate a Linear browser session as a Browser surface", () => {
    useRightPanelStore.getState().openLinear(refA, "linear-tab");
    useRightPanelStore.getState().reconcileBrowserSurfaces(refA, ["linear-tab", "browser-tab"]);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([
      { id: "linear", kind: "linear", resourceId: "linear-tab" },
      { id: "browser:browser-tab", kind: "preview", resourceId: "browser-tab" },
    ]);
  });

  it("does not duplicate a GitHub PR browser session as a Browser surface", () => {
    useRightPanelStore.getState().openGitHubPullRequest(refA, "github-pr-tab");
    useRightPanelStore.getState().reconcileBrowserSurfaces(refA, ["github-pr-tab", "browser-tab"]);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([
      { id: "github-pr", kind: "github-pr", resourceId: "github-pr-tab" },
      { id: "browser:browser-tab", kind: "preview", resourceId: "browser-tab" },
    ]);
  });

  it("skips the store write when browser reconciliation changes nothing", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    let writes = 0;
    const unsubscribe = useRightPanelStore.subscribe(() => {
      writes += 1;
    });
    store.reconcileBrowserSurfaces(refA, ["tab-a"]);
    store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-hidden"], new Set(["tab-hidden"]));
    store.reconcileBrowserSurfaces(refB, []);
    unsubscribe();
    expect(writes).toBe(0);
  });

  it("skips the store write when file reconciliation changes nothing", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openFile(refA, "src/app.ts");
    let writes = 0;
    const unsubscribe = useRightPanelStore.subscribe(() => {
      writes += 1;
    });
    store.reconcileFileSurfaces(refA, true);
    store.reconcileFileSurfaces(refA, false);
    store.reconcileFileSurfaces(refA, false);
    store.reconcileFileSurfaces(refB, false);
    unsubscribe();
    expect(writes).toBe(1);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      ...EMPTY_MAIN_TAB_STATE,
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff", kind: "diff" }],
    });
  });

  it("drops panel terminals the server stopped listing, even behind another tab", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.splitTerminal(refA, "terminal:term-1", "term-2");
    store.openTerminal(refA, "term-3");
    store.openTerminal(refA, "term-4");
    store.open(refA, "diff");
    store.openTerminal(refB, "term-1");
    const revision = store.getUserActionRevision(refA);
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    const surfaceIds = () => state().surfaces.map((surface) => surface.id);

    // The first listing is a baseline; term-4 is not listed yet, as right after this client opens it.
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-2", "term-3"], "manager-1");
    expect(surfaceIds()).toEqual(["terminal:term-1", "terminal:term-3", "terminal:term-4", "diff"]);

    // An unchanged listing, such as a summary update, writes nothing.
    const unchanged = useRightPanelStore.getState();
    store.reconcileTerminalSurfaces(refA, ["term-3", "term-2", "term-1", "other"], "manager-1");
    expect(useRightPanelStore.getState()).toBe(unchanged);

    // Another thread's listing, as while the user is away from this one, leaves it alone.
    store.reconcileTerminalSurfaces(refB, [], "manager-1");
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-4"], "manager-1");
    expect(state()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [
        { id: "terminal:term-1", terminalIds: ["term-1"], activeTerminalId: "term-1" },
        { id: "terminal:term-4" },
        { id: "diff" },
      ],
    });

    // A different manager can list nothing before old sessions reattach.
    store.reconcileTerminalSurfaces(refA, [], "manager-2");
    expect(surfaceIds()).toEqual(["terminal:term-1", "terminal:term-4", "diff"]);
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-4"], "manager-2");
    store.reconcileTerminalSurfaces(refA, [], "manager-2");
    expect(state()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff" }],
    });
    expect(store.getUserActionRevision(refA)).toBe(revision);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toMatchObject([{ id: "terminal:term-1" }]);
  });
});

describe("workspace tab containers", () => {
  const threadState = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
  it("moves a surface to a new index and keeps it there through browser reconciliation", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.openBrowser(refA, "tab-a");
    store.open(refA, "diff");
    const surfaceIds = () => threadState().surfaces.map((surface) => surface.id);

    store.moveSurface(refA, "browser:tab-a", { container: "panel", index: 0 });
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff"]);
    store.moveSurface(refA, "browser:tab-a", { container: "panel", index: 2 });
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "browser:tab-a"]);
    store.moveSurface(refA, "browser:tab-a", { container: "panel", index: 0 });

    store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-b"]);
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff", "browser:tab-b"]);
    const revision = store.getUserActionRevision(refA);
    store.moveSurfaces(refA, ["terminal:term-1", "diff"], "browser:tab-b");
    expect(surfaceIds()).toEqual(["browser:tab-a", "browser:tab-b", "terminal:term-1", "diff"]);
    store.moveSurfaces(refA, ["terminal:term-1", "diff"], "browser:tab-a");
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "browser:tab-a", "browser:tab-b"]);
    expect(store.getUserActionRevision(refA)).toBe(revision);
  });

  it("reorders tabs within the panel", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().moveSurface(refA, "terminal:term-1", {
      container: "panel",
      index: 0,
    });

    expect(threadState().surfaces.map((surface) => surface.id)).toEqual([
      "terminal:term-1",
      "browser:tab-a",
      "diff",
    ]);
    expect(threadState().activeSurfaceId).toBe("terminal:term-1");
    expect(threadState().isOpen).toBe(true);
  });

  it("reorders tabs within the main area", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().open(refA, "device");
    useRightPanelStore.getState().moveSurface(refA, "diff", { container: "main", index: 0 });
    useRightPanelStore.getState().moveSurface(refA, "device", { container: "main", index: 1 });

    useRightPanelStore.getState().moveSurface(refA, "device", { container: "main", index: 0 });

    expect(threadState().mainSurfaces.map((surface) => surface.id)).toEqual(["device", "diff"]);
  });

  it("moves a tab from the panel to the main area and activates it there", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().moveSurface(refA, "browser:tab-a", {
      container: "main",
      index: 0,
    });

    expect(threadState()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "terminal:term-1",
      activeMainSurfaceId: "browser:tab-a",
    });
    expect(threadState().surfaces.map((surface) => surface.id)).toEqual(["terminal:term-1"]);
    expect(threadState().mainSurfaces.map((surface) => surface.id)).toEqual(["browser:tab-a"]);
  });

  it("closes the panel when its final tab moves to the main area", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().moveSurface(refA, "terminal:term-1", {
      container: "main",
      index: 0,
    });

    expect(threadState()).toMatchObject({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
      activeMainSurfaceId: "terminal:term-1",
    });
  });

  it("opens the panel when a main tab is dropped into it", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().moveSurface(refA, "terminal:term-1", {
      container: "main",
      index: 0,
    });
    expect(threadState().isOpen).toBe(false);

    useRightPanelStore.getState().moveSurface(refA, "terminal:term-1", {
      container: "panel",
      index: 0,
    });

    expect(threadState()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "terminal:term-1",
      mainSurfaces: [],
      activeMainSurfaceId: null,
    });
  });

  it("ignores moves for unknown surfaces", () => {
    useRightPanelStore.getState().open(refA, "diff");
    const before = threadState();
    useRightPanelStore.getState().moveSurface(refA, "device", { container: "main", index: 0 });
    expect(threadState()).toEqual(before);
  });

  it("activates surfaces in whichever container owns them", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().open(refA, "device");
    useRightPanelStore.getState().moveSurface(refA, "diff", { container: "main", index: 0 });
    useRightPanelStore.getState().activateMainChat(refA);
    expect(threadState().activeMainSurfaceId).toBeNull();

    useRightPanelStore.getState().activateSurface(refA, "diff");

    expect(threadState()).toMatchObject({
      activeSurfaceId: "device",
      activeMainSurfaceId: "diff",
    });
  });

  it("closing a main tab falls back to its neighbor, then to the chat tab", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().open(refA, "device");
    useRightPanelStore.getState().moveSurface(refA, "diff", { container: "main", index: 0 });
    useRightPanelStore.getState().moveSurface(refA, "device", { container: "main", index: 1 });
    useRightPanelStore.getState().activateSurface(refA, "diff");

    useRightPanelStore.getState().closeSurface(refA, "diff");
    expect(threadState().activeMainSurfaceId).toBe("device");

    useRightPanelStore.getState().closeSurface(refA, "device");
    expect(threadState().mainSurfaces).toEqual([]);
    expect(threadState().activeMainSurfaceId).toBeNull();
  });

  it("re-opening a surface that lives in the main area activates it there without duplicating", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().moveSurface(refA, "diff", { container: "main", index: 0 });
    useRightPanelStore.getState().activateMainChat(refA);

    useRightPanelStore.getState().open(refA, "diff");

    expect(threadState().surfaces).toEqual([]);
    expect(threadState().mainSurfaces.map((surface) => surface.id)).toEqual(["diff"]);
    expect(threadState().activeMainSurfaceId).toBe("diff");
  });

  it("scopes close-others and close-to-right to the container owning the tab", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().open(refA, "device");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().moveSurface(refA, "diff", { container: "main", index: 0 });
    useRightPanelStore.getState().moveSurface(refA, "device", { container: "main", index: 1 });

    useRightPanelStore.getState().closeOtherSurfaces(refA, "device");

    expect(threadState().mainSurfaces.map((surface) => surface.id)).toEqual(["device"]);
    expect(threadState().surfaces.map((surface) => surface.id)).toEqual(["terminal:term-1"]);
  });

  it("closes all main tabs without touching the panel", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().moveSurface(refA, "diff", { container: "main", index: 0 });

    useRightPanelStore.getState().closeAllSurfaces(refA, "main");

    expect(threadState()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "terminal:term-1",
      mainSurfaces: [],
      activeMainSurfaceId: null,
    });
  });

  it("migration defaults main-area fields for older persisted state and preserves them for new state", () => {
    const legacy = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
    });
    expect(legacy.byThreadKey["env-1:thread-A"]).toMatchObject({
      mainSurfaces: [],
      activeMainSurfaceId: null,
    });

    const current = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
          mainSurfaces: [{ id: "terminal:term-1", kind: "terminal", resourceId: "term-1" }],
          activeMainSurfaceId: "terminal:term-1",
        },
      },
    });
    expect(current.byThreadKey["env-1:thread-A"]).toMatchObject({
      mainSurfaces: [
        {
          id: "terminal:term-1",
          kind: "terminal",
          resourceId: "term-1",
          terminalIds: ["term-1"],
          activeTerminalId: "term-1",
        },
      ],
      activeMainSurfaceId: "terminal:term-1",
    });
  });

  describe("automatic placement of new tabs", () => {
    const originalIsWide = workspaceLayoutProbe.isWide;
    afterEach(() => {
      workspaceLayoutProbe.isWide = originalIsWide;
    });

    it("opens new tabs in the main area when the panel is closed on a small window", () => {
      workspaceLayoutProbe.isWide = () => false;
      useRightPanelStore.getState().open(refA, "diff");

      expect(threadState()).toMatchObject({
        isOpen: false,
        surfaces: [],
        activeMainSurfaceId: "diff",
      });
      expect(threadState().mainSurfaces.map((surface) => surface.id)).toEqual(["diff"]);
    });

    it("always opens new tabs in the panel while it is open", () => {
      workspaceLayoutProbe.isWide = () => false;
      useRightPanelStore.getState().toggleVisibility(refA);
      useRightPanelStore.getState().open(refA, "device");

      expect(threadState()).toMatchObject({ isOpen: true, activeSurfaceId: "device" });
      expect(threadState().mainSurfaces).toEqual([]);
    });

    it("opens new tabs in the panel on a very wide window even while it is closed", () => {
      workspaceLayoutProbe.isWide = () => true;
      useRightPanelStore.getState().open(refA, "diff");

      expect(threadState()).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
      expect(threadState().mainSurfaces).toEqual([]);
    });

    it("reactivates existing panel tabs in the panel regardless of window size", () => {
      workspaceLayoutProbe.isWide = () => true;
      useRightPanelStore.getState().open(refA, "diff");
      useRightPanelStore.getState().close(refA);

      workspaceLayoutProbe.isWide = () => false;
      useRightPanelStore.getState().open(refA, "diff");

      expect(threadState()).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
      expect(threadState().mainSurfaces).toEqual([]);
    });

    it("places new file tabs by layout as well", () => {
      workspaceLayoutProbe.isWide = () => false;
      useRightPanelStore.getState().openFile(refA, "src/index.ts", 12);

      expect(threadState()).toMatchObject({
        isOpen: false,
        surfaces: [],
        activeMainSurfaceId: "file:src/index.ts",
      });
      expect(threadState().mainSurfaces[0]).toMatchObject({
        relativePath: "src/index.ts",
        revealLine: 12,
      });
    });

    it("places new side chat tabs by layout as well", () => {
      workspaceLayoutProbe.isWide = () => false;
      useRightPanelStore.getState().openThread(refA, ThreadId.make("side-1"));

      expect(threadState()).toMatchObject({
        isOpen: false,
        surfaces: [],
        activeMainSurfaceId: "thread:side-1",
      });
    });
  });

  it("terminal splits and closes work for terminals living in the main area", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().moveSurface(refA, "terminal:term-1", {
      container: "main",
      index: 0,
    });

    useRightPanelStore.getState().splitTerminal(refA, "terminal:term-1", "term-2");
    expect(threadState().mainSurfaces[0]).toMatchObject({
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
    });
    expect(threadState().isOpen).toBe(false);

    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-2");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");
    expect(threadState().mainSurfaces).toEqual([]);
    expect(threadState().activeMainSurfaceId).toBeNull();
  });

  it("walks a folder browser up in place when its tab lives in the main area", () => {
    useRightPanelStore.getState().openFile(refA, "apps/web/src");
    useRightPanelStore.getState().moveSurface(refA, "file:apps/web/src", {
      container: "main",
      index: 0,
    });

    useRightPanelStore.getState().navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");

    expect(threadState()).toMatchObject({
      isOpen: false,
      surfaces: [],
      activeMainSurfaceId: "file:apps",
    });
    expect(threadState().mainSurfaces).toEqual([
      expect.objectContaining({ id: "file:apps", folderTrail: "apps/web/src" }),
    ]);
  });

  it("pins a non-closable swarm surface that resists all close paths yet moves between containers", async () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openFile(refA, "src/a.ts");
    const swarmId = "swarm-1" as import("@t3tools/contracts").SwarmId;
    store.ensureSwarmSurface(refA, swarmId, refA.threadId);

    const swarmSurfaceId = `swarm:${swarmId}`;
    let state = threadState();
    const swarmContainer = state.mainSurfaces.some((s) => s.id === swarmSurfaceId)
      ? "main"
      : "panel";
    expect(
      (swarmContainer === "main" ? state.mainSurfaces : state.surfaces).some(
        (s) => s.id === swarmSurfaceId,
      ),
    ).toBe(true);

    // Move to main if in panel, add file tab after it, verify bulk closes keep swarm intact
    if (swarmContainer === "panel") {
      store.moveSurface(refA, swarmSurfaceId, { container: "main", index: 0 });
    }
    store.moveSurface(refA, "file:src/a.ts", { container: "main", index: 1 });

    store.closeSurface(refA, swarmSurfaceId);
    store.closeOtherSurfaces(refA, "file:src/a.ts");
    store.closeSurfacesToRight(refA, "file:src/a.ts");
    store.closeAllSurfaces(refA);

    state = threadState();
    expect(state.mainSurfaces.some((s) => s.id === swarmSurfaceId)).toBe(true);
    expect(state.surfaces).toEqual([]);

    // Can move between main and panel containers
    store.moveSurface(refA, swarmSurfaceId, { container: "panel", index: 0 });
    expect(threadState().mainSurfaces.some((s) => s.id === swarmSurfaceId)).toBe(false);
    expect(threadState().surfaces.some((s) => s.id === swarmSurfaceId)).toBe(true);
    expect(threadState().isOpen).toBe(true);

    // Persists across storage reload / migration
    await reloadRightPanelStore();
    expect(threadState().surfaces.some((s) => s.id === swarmSurfaceId)).toBe(true);
  });

  it("promotes a moved preview file tab without altering unmoved previews", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.open(refA, "diff");
    store.openFile(refA, "README.md");
    store.openFile(refA, "src/preview.ts", undefined, "preview");

    store.moveSurfaces(refA, ["diff"], "file:README.md");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "diff",
      "file:src/preview.ts",
    ]);
    const stillPreview = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(stillPreview).toBeDefined();
    expect(isPreviewFileSurface(stillPreview!)).toBe(true);

    store.moveSurfaces(refA, ["file:src/preview.ts"], "file:src/preview.ts");
    const afterNoop = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(afterNoop).toBeDefined();
    expect(isPreviewFileSurface(afterNoop!)).toBe(true);

    store.moveSurfaces(refA, ["file:src/preview.ts"], "file:README.md");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:src/preview.ts",
      "file:README.md",
      "diff",
    ]);
    const promoted = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(promoted).toBeDefined();
    expect(promoted).not.toHaveProperty("tabMode");
    expect(isPreviewFileSurface(promoted!)).toBe(false);

    store.openFile(refA, "src/next.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:src/preview.ts",
      "file:README.md",
      "diff",
      "file:src/next.ts",
    ]);
  });
});
