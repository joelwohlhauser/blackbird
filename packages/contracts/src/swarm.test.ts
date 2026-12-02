import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { IsoDateTime, ProjectId, ThreadId } from "./baseSchemas.ts";
import {
  SWARM_COORDINATOR_TAG,
  SWARM_ROOT_TAG,
  SWARM_RUNNING_TAG,
  SwarmId,
  SwarmRecord,
  defaultSwarmLimitsFromDefaults,
  extractSwarmDepthFromTags,
  extractSwarmIdFromTags,
  hasRunningSwarmTag,
  hasSwarmCoordinatorTag,
  isSwarmThreadTag,
  swarmDepthTag,
  swarmTagForId,
} from "./swarm.ts";

const decodeSwarmRecord = Schema.decodeUnknownSync(SwarmRecord);

describe("swarm thread tags", () => {
  it("extracts swarm ids while ignoring swarm:root, swarm:running, coordinator, and depth tags", () => {
    const swarmId = SwarmId.make("swarm-123");
    expect(
      extractSwarmIdFromTags([
        SWARM_ROOT_TAG,
        SWARM_RUNNING_TAG,
        SWARM_COORDINATOR_TAG,
        swarmDepthTag(1),
        swarmTagForId(swarmId),
      ]),
    ).toBe(swarmId);
    expect(extractSwarmIdFromTags([SWARM_ROOT_TAG, SWARM_RUNNING_TAG])).toBeNull();
    expect(extractSwarmIdFromTags([SWARM_COORDINATOR_TAG, swarmDepthTag(1)])).toBeNull();
    expect(extractSwarmIdFromTags([SWARM_RUNNING_TAG])).toBeNull();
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

  it("defaults omitted SwarmRecord.brief for older remote servers and preserves present brief", () => {
    const baseRecord = {
      id: SwarmId.make("swarm-123"),
      rootThreadId: ThreadId.make("thread-123"),
      projectId: ProjectId.make("project-123"),
      title: "Remote swarm",
      status: "running" as const,
      limits: defaultSwarmLimitsFromDefaults(),
      heartbeatIntervalSec: 180,
      nextHeartbeatAt: null,
      pausedProviders: {},
      completionSummary: null,
      createdAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
    };

    const decodedLegacy = decodeSwarmRecord(baseRecord);
    expect(decodedLegacy.brief).toBe("");

    const decodedModern = decodeSwarmRecord({
      ...baseRecord,
      brief: "Keep the ship floating.",
    });
    expect(decodedModern.brief).toBe("Keep the ship floating.");
  });
});
