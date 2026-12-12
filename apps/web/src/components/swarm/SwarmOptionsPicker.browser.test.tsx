import "~/index.css";
import {
  DEFAULT_SWARM_CONTEXT,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { resolveDraftSwarmLimits, useComposerDraftStore } from "~/composerDraftStore";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";
import { render } from "../../../test/render";
import { SwarmLimitsEditor, SwarmOptionsPicker } from "./SwarmOptionsPicker";
import { summarizeProviderModelBuckets } from "./swarmModelPolicyHints";

function makeEntry(input: {
  readonly id: string;
  readonly driver: string;
  readonly name: string;
  readonly enabled?: boolean;
}): ProviderInstanceEntry {
  const instanceId = ProviderInstanceId.make(input.id);
  const driverKind = ProviderDriverKind.make(input.driver);
  const snapshot: ServerProvider = {
    instanceId,
    driver: driverKind,
    displayName: input.name,
    status: input.enabled === false ? "disabled" : "ready",
    enabled: input.enabled ?? true,
    installed: true,
    availability: input.enabled === false ? "unavailable" : "available",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-29T18:00:00.000Z",
    version: "1.0.0",
    models: [],
    slashCommands: [],
    skills: [],
  };
  return {
    instanceId,
    driverKind,
    displayName: input.name,
    enabled: input.enabled ?? true,
    installed: true,
    status: snapshot.status,
    isDefault: false,
    isAvailable: input.enabled !== false,
    snapshot,
    models: [],
  };
}

it("toggles swarm by clicking label, defaults only orchestrator provider enabled, and supports + Add / remove", async () => {
  useComposerDraftStore.setState({ swarmDraftsById: {} });
  using _resetDrafts = {
    [Symbol.dispose]: () => useComposerDraftStore.setState({ swarmDraftsById: {} }),
  };
  const envId = EnvironmentId.make("env-test");
  const draftId = "draft-swarm-picker-test";
  const threadRef = scopeThreadRef(envId, ThreadId.make("thread-test-1"));
  const entries: ReadonlyArray<ProviderInstanceEntry> = [
    makeEntry({ id: "antigravity", driver: "antigravity", name: "Antigravity" }),
    makeEntry({ id: "codex", driver: "codex", name: "Codex" }),
    makeEntry({ id: "claude", driver: "claudeAgent", name: "Claude" }),
    makeEntry({ id: "pi", driver: "pi", name: "Pi", enabled: false }),
  ];

  using _tools = vi.spyOn(serverEnvironment, "toolsList").mockReturnValue(
    Atom.make(
      AsyncResult.success({
        skills: ["review", "autopilot-build", "disabled"].map((name) => ({
          name,
          providers: [ProviderInstanceId.make("codex")],
          settingsEnabled: name !== "disabled",
          enabled: name !== "disabled",
        })),
        mcpServers: [
          {
            name: "docs",
            definedBy: "project" as const,
            enabled: true,
            settingsEnabled: true,
            summary: "",
          },
        ],
      }),
    ),
  );
  await using _screen = await render(
    <SwarmOptionsPicker
      environmentId={envId}
      projectId={ProjectId.make("proj-1")}
      routeKind="draft"
      routeThreadRef={threadRef}
      draftId={draftId}
      selectedInstanceId={ProviderInstanceId.make("antigravity")}
      providerInstanceEntries={entries}
    />,
  );

  await page.getByRole("button", { name: "Swarm" }).click();

  // Clicking the Agent Swarm title text toggles the switch ON without double-toggling.
  await page.getByText("Agent Swarm", { exact: true }).click();

  await expect.element(page.getByText("Allowed Providers (1)")).toBeVisible();
  await expect.element(page.getByText("Orchestrator", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "+ Add provider (2 more)" })).toBeVisible();

  await page.getByRole("button", { name: "Context" }).click();
  await expect.element(page.getByRole("switch", { name: "Project instructions" })).toBeChecked();
  await page
    .getByRole("textbox", { name: "Standing instructions" })
    .fill("Keep changes small.\nRun tests.");
  await page.getByRole("switch", { name: "Team instructions" }).click();
  await page.getByRole("combobox", { name: "Skills" }).click();
  await expect
    .element(page.getByRole("option", { name: "autopilot-build" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("option", { name: "disabled" })).not.toBeInTheDocument();
  await page.getByRole("option", { name: "review" }).click();
  await userEvent.keyboard("{Escape}");
  await page.getByRole("combobox", { name: "External MCP servers" }).click();
  await page.getByRole("option", { name: "docs" }).click();
  await userEvent.keyboard("{Escape}");
  await page.getByRole("tab", { name: "Workers" }).click();
  await page.getByRole("textbox", { name: "Additional instructions" }).fill("Report failures.");
  await page
    .getByRole("group", { name: "Team instructions" })
    .getByRole("button", { name: "Off", exact: true })
    .click();
  await page.getByRole("group", { name: "Skills" }).getByRole("button", { name: "Custom" }).click();
  const servers = page.getByRole("group", { name: "External MCP servers" });
  await servers.getByRole("button", { name: "Custom" }).click();
  await servers.getByRole("button", { name: "Shared" }).click();
  await page.getByRole("tab", { name: "Advisor" }).click();
  await expect.element(page.getByRole("group", { name: "Skills" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("group", { name: "External MCP servers" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Limits" }).click();

  // Disabled provider Pi never appears, even inside + Add provider list
  await page.getByRole("button", { name: "+ Add provider (2 more)" }).click();
  await page.getByPlaceholder("Search configured providers…").fill("cod");
  await expect.element(page.getByText("Pi")).not.toBeInTheDocument();
  await page.getByRole("button", { name: /Codex/ }).click();

  await expect.element(page.getByText("Allowed Providers (2)")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "+ Add provider (1 more)" })).toBeVisible();

  // Remove Codex again via × button
  await page.getByRole("button", { name: "Remove Codex" }).click();
  await expect.element(page.getByText("Allowed Providers (1)")).toBeVisible();

  // Clicking label again turns Agent Swarm OFF cleanly
  await page.getByText("Agent Swarm", { exact: true }).click();
  await expect.element(page.getByText("Allowed Providers (1)")).not.toBeInTheDocument();
  const draft = useComposerDraftStore.getState().getSwarmDraft(draftId);
  expect(draft?.enabled).toBe(false);
  expect(draft?.context).toStrictEqual({
    shared: {
      ...DEFAULT_SWARM_CONTEXT.shared,
      instructions: "Keep changes small.\nRun tests.",
      teamInstructions: true,
      skills: ["review"],
      mcpServers: ["docs"],
    },
    worker: { instructions: "Report failures.", teamInstructions: false, skills: [] },
  });
});

it("tracks orchestrator model selection changes until providers are manually customized", () => {
  const entries = resolveDraftSwarmLimits(
    {
      enabled: true,
      limits: {
        compute: { maxCpuPercent: 40, maxMemoryPercent: 60 },
        providerQuotas: {
          antigravity: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
        },
      },
      customizedProviders: false,
    },
    ProviderInstanceId.make("codex"),
  );
  expect(entries.compute).toEqual({ maxCpuPercent: 40, maxMemoryPercent: 60 });
  expect(Object.keys(entries.providerQuotas)).toEqual(["codex"]);
  expect(entries.providerQuotas["codex"]?.enabled).toBe(true);

  const customized = resolveDraftSwarmLimits(
    {
      enabled: true,
      limits: {
        compute: { maxCpuPercent: 40, maxMemoryPercent: 60 },
        providerQuotas: {
          antigravity: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 70,
            autoResumeOnReset: true,
          },
          claude: {
            enabled: true,
            softLimitPercent: 50,
            hardLimitPercent: 60,
            autoResumeOnReset: true,
          },
        },
      },
      customizedProviders: true,
    },
    ProviderInstanceId.make("codex"),
  );
  expect(Object.keys(customized.providerQuotas).toSorted()).toEqual(["antigravity", "claude"]);
});

it("summarizes model policy buckets per provider and displays bucket hints inside SwarmLimitsEditor", async () => {
  const hint = summarizeProviderModelBuckets(
    [
      {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4-mini",
        tier: "primary",
        note: "Fast",
      },
      {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        tier: "rare",
        note: "Deep review",
      },
    ],
    ProviderInstanceId.make("codex"),
  );
  expect(hint.configured).toBe(true);
  expect(hint.summary).toBe("Primary: gpt-5.4-mini · Rare: gpt-5.4");
  expect(summarizeProviderModelBuckets([], ProviderInstanceId.make("claude")).configured).toBe(
    false,
  );

  const entries: ReadonlyArray<ProviderInstanceEntry> = [
    makeEntry({ id: "codex", driver: "codex", name: "Codex" }),
    makeEntry({ id: "claude", driver: "claudeAgent", name: "Claude" }),
  ];

  await using _screen = await render(
    <SwarmLimitsEditor
      limits={{
        compute: { maxCpuPercent: 50, maxMemoryPercent: 60 },
        providerQuotas: {
          codex: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 75,
            autoResumeOnReset: true,
          },
          claude: {
            enabled: true,
            softLimitPercent: 65,
            hardLimitPercent: 75,
            autoResumeOnReset: true,
          },
        },
      }}
      providerInstanceEntries={entries}
      orchestratorInstanceId={ProviderInstanceId.make("codex")}
      modelBuckets={[
        {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          tier: "primary",
          note: "Default",
        },
      ]}
      onChange={() => {}}
    />,
  );

  await expect.element(page.getByText("Primary: gpt-5.4-mini")).toBeVisible();
});
