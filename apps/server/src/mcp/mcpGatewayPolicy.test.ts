import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SWARM_CONTEXT,
  McpServerName,
  SWARM_ADVISOR_TAG,
  SWARM_DASHBOARD_TAG,
} from "@t3tools/contracts";

import { gatewayStillAllows, gatewayCandidate } from "./mcpGatewayPolicy.ts";

const settingsWith = (url: string, authorization: string) => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpGatewayEnabled: true,
  mcpServers: {
    [McpServerName.make("notes")]: {
      enabled: true,
      transport: {
        type: "http" as const,
        url,
        headers: [{ name: "Authorization", value: authorization, sensitive: true }],
      },
    },
  },
});

const routed = {
  name: McpServerName.make("notes"),
  transport: {
    type: "http" as const,
    url: "https://notes.example/mcp",
    headers: [{ name: "Authorization", value: "Bearer abc123", sensitive: true }],
  },
};

it("allows a route whose config is the configured one with its references expanded", () => {
  const thread = { projectId: null };
  // Sessions route the expanded config; settings keep the references.
  assert.isTrue(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Bearer ${TOKEN}"), thread, routed),
  );
  assert.isTrue(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer abc123"), thread, routed),
  );
  // A changed literal ends the route, as before.
  assert.isFalse(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer other"), thread, routed),
  );
  assert.isFalse(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Token ${TOKEN}"), thread, routed),
  );
});

it("requires both project and role access for swarm routes and sign-ins", () => {
  const settings = settingsWith(routed.transport.url, routed.transport.headers[0]!.value);
  const thread = {
    projectId: null,
    swarmContext: { ...DEFAULT_SWARM_CONTEXT.shared, role: "worker" as const },
  };
  assert.isFalse(gatewayStillAllows(settings, thread, routed));
  assert.isUndefined(gatewayCandidate(settings, thread, "notes"));
  const selected = { ...thread, swarmContext: { ...thread.swarmContext, mcpServers: ["notes"] } };
  assert.isTrue(gatewayStillAllows(settings, selected, routed));
  assert.isFalse(gatewayStillAllows({ ...settings, mcpServers: {} }, selected, routed));
});

it("denies external gateway routes for Swarm Advisor and Dashboard threads", () => {
  const settings = settingsWith("https://notes.example/mcp", "Bearer abc123");
  assert.isFalse(
    gatewayStillAllows(settings, { projectId: null, tags: [SWARM_ADVISOR_TAG] }, routed),
  );
  assert.isFalse(
    gatewayStillAllows(settings, { projectId: null, tags: [SWARM_DASHBOARD_TAG] }, routed),
  );
});
