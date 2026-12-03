import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId, ScheduledTask } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { SettingsSidebarNav } from "../settings/SettingsSidebarNav";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";

const ENV_ID = "env:scheduled-badge-test" as EnvironmentId;
const tasksAtom = Atom.make<
  AsyncResult.AsyncResult<{
    readonly tasks: ReadonlyArray<Pick<ScheduledTask, "enabled" | "lastRunStatus">>;
  }>
>(AsyncResult.success({ tasks: [] }));

const mocks = vi.hoisted(() => ({
  connected: true,
}));

vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  useEnvironments: () => ({
    environments: [
      {
        environmentId: ENV_ID,
        connection: { phase: mocks.connected ? "connected" : "disconnected" },
        serverConfig: mocks.connected
          ? {
              environment: { capabilities: { peerLinks: false } },
              settings: {},
            }
          : null,
      },
    ],
  }),
}));

vi.mock("../../state/server", async (original) => {
  const actual = await original<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      scheduledTasksLive: (() => tasksAtom) as never,
    },
  };
});

vi.mock("../settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
  useHasSecretProvidersEnvironment: () => false,
}));

vi.mock("./SidebarHostPressureWarning", () => ({ SidebarHostPressureWarning: () => null }));
vi.mock("./SidebarProviderUpdatePill", () => ({ SidebarProviderUpdatePill: () => null }));
vi.mock("./SidebarUpdatePill", () => ({
  SidebarUpdateArchitectureWarning: () => null,
  SidebarUpdatePill: () => null,
}));
vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => null }));

describe("scheduled task failure badges", () => {
  it("shows failed enabled task counts on the Settings utility button and Scheduled tasks nav item", async () => {
    await page.viewport(1280, 800);
    const registry = AtomRegistry.make();
    await using _screen = await render(
      <RegistryContext value={registry}>
        <SidebarProvider defaultOpen>
          <SidebarChromeFooter showsSpaces={false} spacesSlotRef={null} />
          <SettingsSidebarNav pathname="/settings/general" />
        </SidebarProvider>
      </RegistryContext>,
      { router: "/" },
    );

    await act(() => {
      registry.set(
        tasksAtom,
        AsyncResult.success({
          tasks: [
            { enabled: true, lastRunStatus: "failed" },
            { enabled: false, lastRunStatus: "failed" },
            { enabled: true, lastRunStatus: "succeeded" },
            { enabled: true, lastRunStatus: "failed" },
          ],
        }),
      );
    });

    const settingsButton = page.getByRole("button", {
      name: "Settings (2 failed scheduled tasks)",
    });
    await expect.element(settingsButton).toBeVisible();
    expect(document.querySelectorAll('[data-failed-scheduled-tasks-badge="2"]')).toHaveLength(2);

    // Pausing or succeeding clears both badges.
    await act(() => {
      registry.set(
        tasksAtom,
        AsyncResult.success({
          tasks: [
            { enabled: false, lastRunStatus: "failed" },
            { enabled: true, lastRunStatus: "succeeded" },
          ],
        }),
      );
    });

    await expect.element(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
    expect(document.querySelectorAll("[data-failed-scheduled-tasks-badge]")).toHaveLength(0);
  });
});
