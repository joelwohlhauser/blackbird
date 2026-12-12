import {
  extractSwarmIdFromTags,
  hasSwarmAdvisorTag,
  hasSwarmDashboardTag,
  resolveSwarmContext,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { BoardStore } from "./BoardStore.ts";

export const makeSwarmContextReader = Effect.gen(function* () {
  const board = Option.getOrUndefined(yield* Effect.serviceOption(BoardStore));
  return Effect.fn("SwarmThreadContext.read")(function* (
    thread: Pick<OrchestrationV2AppThread, "id" | "tags">,
  ) {
    if (!board) return undefined;
    const id = extractSwarmIdFromTags(thread.tags);
    const swarm = Option.getOrUndefined(
      yield* id ? board.getSwarm(id) : board.getSwarmByRootThread(thread.id),
    );
    if (!swarm?.context) return undefined;
    const role =
      swarm.rootThreadId === thread.id
        ? "orchestrator"
        : hasSwarmDashboardTag(thread.tags)
          ? "dashboard"
          : hasSwarmAdvisorTag(thread.tags)
            ? "advisor"
            : "worker";
    return resolveSwarmContext(swarm.context, role);
  });
});
