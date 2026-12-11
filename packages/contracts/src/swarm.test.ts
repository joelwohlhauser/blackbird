import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { IsoDateTime, ProjectId, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  DEFAULT_SWARM_ADVISOR_INTERVAL_SEC,
  DEFAULT_SWARM_DEFAULTS,
  DEFAULT_SWARM_HEARTBEAT_INTERVAL_SEC,
  SWARM_ADVISOR_TAG,
  SWARM_COORDINATOR_TAG,
  SWARM_DASHBOARD_TAG,
  SWARM_ROOT_TAG,
  SWARM_RUNNING_TAG,
  SwarmDefaults,
  SwarmId,
  SwarmRecord,
  defaultSwarmLimits,
  extractSwarmDepthFromTags,
  extractSwarmIdFromTags,
  extractSwarmWorkerKeyFromTags,
  hasRunningSwarmTag,
  hasSwarmAdvisorTag,
  hasSwarmCoordinatorTag,
  hasSwarmDashboardTag,
  isSwarmThreadTag,
  stripSwarmFastModeOptions,
  swarmDepthTag,
  swarmTagForId,
  swarmWorkerKeyTag,
} from "./swarm.ts";

const decodeSwarmRecord = Schema.decodeUnknownSync(SwarmRecord);
const decodeSwarmDefaults = Schema.decodeUnknownSync(SwarmDefaults);

describe("swarm thread tags", () => {
  it("extracts swarm ids while ignoring swarm:root, swarm:running, coordinator, dashboard, worker, and depth tags", () => {
    const swarmId = SwarmId.make("swarm-123");
    expect(
      extractSwarmIdFromTags([
        SWARM_ROOT_TAG,
        SWARM_RUNNING_TAG,
        SWARM_COORDINATOR_TAG,
        SWARM_DASHBOARD_TAG,
        SWARM_ADVISOR_TAG,
        swarmWorkerKeyTag("w-2"),
        swarmDepthTag(1),
        swarmTagForId(swarmId),
      ]),
    ).toBe(swarmId);
    expect(extractSwarmIdFromTags([SWARM_ROOT_TAG, SWARM_RUNNING_TAG])).toBeNull();
    expect(extractSwarmIdFromTags([SWARM_COORDINATOR_TAG, swarmDepthTag(1)])).toBeNull();
    expect(extractSwarmIdFromTags([SWARM_DASHBOARD_TAG, swarmWorkerKeyTag("W-1")])).toBeNull();
    expect(extractSwarmIdFromTags([SWARM_ADVISOR_TAG])).toBeNull();
    expect(extractSwarmIdFromTags([SWARM_RUNNING_TAG])).toBeNull();
  });

  it("extracts worker keys and dashboard/advisor tag helpers cleanly", () => {
    expect(hasSwarmDashboardTag(undefined)).toBe(false);
    expect(hasSwarmDashboardTag([SWARM_DASHBOARD_TAG, swarmTagForId("swarm-123")])).toBe(true);
    expect(hasSwarmAdvisorTag(undefined)).toBe(false);
    expect(hasSwarmAdvisorTag([SWARM_ADVISOR_TAG, swarmTagForId("swarm-123")])).toBe(true);
    expect(extractSwarmWorkerKeyFromTags(undefined)).toBeNull();
    expect(extractSwarmWorkerKeyFromTags([swarmWorkerKeyTag("w-7")])).toBe("W-7");
    expect(isSwarmThreadTag(SWARM_DASHBOARD_TAG)).toBe(true);
    expect(isSwarmThreadTag(SWARM_ADVISOR_TAG)).toBe(true);
    expect(isSwarmThreadTag(swarmWorkerKeyTag("W-1"))).toBe(true);
  });

  it("strips fastMode, serviceTier=fast, and fast=true options while preserving reasoning options", () => {
    const cleaned = stripSwarmFastModeOptions({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-astra",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "serviceTier", value: "fast" },
        { id: "fastMode", value: true },
        { id: "fast", value: "true" },
      ],
    });
    expect(cleaned.options).toEqual([{ id: "reasoningEffort", value: "high" }]);

    const emptied = stripSwarmFastModeOptions({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
      options: [{ id: "fastMode", value: true }],
    });
    expect(emptied.options).toBeUndefined();
  });

  it("extracts coordinator role and spawn depth from tags", () => {
    expect(hasSwarmCoordinatorTag(undefined)).toBe(false);
    expect(hasSwarmCoordinatorTag([SWARM_COORDINATOR_TAG, swarmDepthTag(1)])).toBe(true);
    expect(extractSwarmDepthFromTags([SWARM_ROOT_TAG])).toBe(0);
    expect(extractSwarmDepthFromTags([swarmDepthTag(2), swarmTagForId("swarm-123")])).toBe(2);
    expect(extractSwarmDepthFromTags([swarmTagForId("swarm-123")])).toBe(1);
  });

  it("recognizes swarm tags and detects active running swarm tags", () => {
    expect(isSwarmThreadTag(SWARM_ROOT_TAG)).toBe(true);
    expect(isSwarmThreadTag(SWARM_RUNNING_TAG)).toBe(true);
    expect(isSwarmThreadTag(swarmTagForId("swarm-123"))).toBe(true);
    expect(isSwarmThreadTag("space:work")).toBe(false);

    expect(hasRunningSwarmTag(undefined)).toBe(false);
    expect(hasRunningSwarmTag([SWARM_ROOT_TAG, swarmTagForId("swarm-123")])).toBe(false);
    expect(
      hasRunningSwarmTag([SWARM_ROOT_TAG, SWARM_RUNNING_TAG, swarmTagForId("swarm-123")]),
    ).toBe(true);
  });

  it("defaults omitted SwarmRecord fields for older remote servers and SwarmDefaults extensions", () => {
    const baseRecord = {
      id: SwarmId.make("swarm-123"),
      rootThreadId: ThreadId.make("thread-123"),
      projectId: ProjectId.make("project-123"),
      title: "Remote swarm",
      status: "running" as const,
      limits: {
        compute: { maxCpuPercent: 50, maxMemoryPercent: 50 },
        providerQuotas: { codex: { enabled: true, softLimitPercent: 65, hardLimitPercent: 70 } },
        autoResumeOnReset: false,
      },
      heartbeatIntervalSec: 180,
      nextHeartbeatAt: null,
      pausedProviders: {},
      completionSummary: null,
      createdAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
    };

    const decodedLegacy = decodeSwarmRecord(baseRecord);
    expect(decodedLegacy.brief).toBe("");
    expect(decodedLegacy.dashboardHtml).toBeNull();
    expect(decodedLegacy.dashboardUpdatedAt).toBeNull();
    expect(decodedLegacy.dashboardUpdateCount).toBe(0);
    expect(decodedLegacy.limits).toEqual(defaultSwarmLimits("codex"));

    const decodedModern = decodeSwarmRecord({
      ...baseRecord,
      brief: "Keep the ship floating.",
      dashboardHtml: "<h1>Hi</h1>",
      dashboardUpdatedAt: "2026-01-01T00:05:00.000Z",
      dashboardUpdateCount: 3,
    });
    expect(decodedModern.brief).toBe("Keep the ship floating.");
    expect(decodedModern.dashboardHtml).toBe("<h1>Hi</h1>");
    expect(decodedModern.dashboardUpdateCount).toBe(3);

    const decodedDefaults = decodeSwarmDefaults({
      maxCpuPercent: 80,
      defaultHeartbeatSec: 90,
      defaultAdvisorIntervalSec: 0,
      providerQuotas: { codex: { enabled: true, softLimitPercent: 50, hardLimitPercent: 60 } },
    });
    expect(decodedDefaults).toEqual(DEFAULT_SWARM_DEFAULTS);
    expect(decodedDefaults.modelBuckets).toEqual([]);
    expect(decodedDefaults.modelPolicyNote).toBe("");
    expect(decodedDefaults.dashboardModel).toBeNull();
    expect(DEFAULT_SWARM_HEARTBEAT_INTERVAL_SEC).toBe(180);
    expect(DEFAULT_SWARM_ADVISOR_INTERVAL_SEC).toBe(7200);
    expect(defaultSwarmLimits("codex")).toEqual({
      compute: { maxCpuPercent: 50, maxMemoryPercent: 50 },
      providerQuotas: {
        codex: {
          enabled: true,
          softLimitPercent: 65,
          hardLimitPercent: 70,
          autoResumeOnReset: true,
        },
      },
    });
  });
});
