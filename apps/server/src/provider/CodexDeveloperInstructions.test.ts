import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexAgentInstructionsContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAgentInstructionsContext", () => {
  it("splits long instructions into ordered entries under the per-entry cap", () => {
    const paragraphs = Array.from(
      { length: 12 },
      (_, index) => `## Section ${index}\n\n${"Keep changes small. ".repeat(40)}`,
    );
    const longLine = "Ünïcödé ".repeat(800);
    const text = [...paragraphs, longLine].join("\n\n");

    const context = buildCodexAgentInstructionsContext(text);
    const keys = Object.keys(context);

    NodeAssert.ok(keys.length > 3);
    NodeAssert.deepEqual(keys, keys.toSorted());
    NodeAssert.equal(keys[0], "t3_code_agent_instructions_01");
    for (const [key, entry] of Object.entries(context)) {
      const bytes = Buffer.byteLength(entry.value, "utf8");
      NodeAssert.ok(bytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES, `${key}: ${bytes} bytes`);
    }
    NodeAssert.equal(
      Object.values(context)
        .map((entry) => entry.value)
        .join("")
        .replace(/\s/g, ""),
      text.replace(/\s/g, ""),
    );
    NodeAssert.match(context.t3_code_agent_instructions_01!.value, /^## Section 0\n\n/);
  });

  it("adds nothing for empty instructions", () => {
    NodeAssert.deepEqual(buildCodexAgentInstructionsContext("  "), {});
  });
});

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
