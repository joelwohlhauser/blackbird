import { describe, expect, it } from "vite-plus/test";

import {
  SWARM_ROOT_TAG,
  SWARM_RUNNING_TAG,
  SwarmId,
  extractSwarmIdFromTags,
  hasRunningSwarmTag,
  isSwarmThreadTag,
  swarmTagForId,
} from "./swarm.ts";

describe("swarm thread tags", () => {
  it("extracts swarm ids while ignoring swarm:root and swarm:running", () => {
    const swarmId = SwarmId.make("swarm-123");
    expect(
      extractSwarmIdFromTags([SWARM_ROOT_TAG, SWARM_RUNNING_TAG, swarmTagForId(swarmId)]),
    ).toBe(swarmId);
    expect(extractSwarmIdFromTags([SWARM_ROOT_TAG, SWARM_RUNNING_TAG])).toBeNull();
    expect(extractSwarmIdFromTags([SWARM_RUNNING_TAG])).toBeNull();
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
});
