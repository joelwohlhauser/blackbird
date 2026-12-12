import { WS_METHODS } from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createSwarmEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const mutationScheduler = createAtomCommandScheduler();
  return {
    byRootThread: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:swarm:by-root-thread",
      tag: WS_METHODS.swarmSubscribe,
      transform: (stream) => stream.pipe(Stream.rechunk(1)),
    }),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:swarm:list",
      tag: WS_METHODS.swarmList,
      staleTimeMs: 5_000,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:create",
      tag: WS_METHODS.swarmCreate,
      scheduler: mutationScheduler,
    }),
    get: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:get",
      tag: WS_METHODS.swarmGet,
    }),
    getByRootThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:get-by-root-thread",
      tag: WS_METHODS.swarmGetByRootThread,
    }),
    updateLimits: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:update-limits",
      tag: WS_METHODS.swarmUpdateLimits,
      scheduler: mutationScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.swarmId}`,
      },
    }),
    updateBrief: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:update-brief",
      tag: WS_METHODS.swarmUpdateBrief,
      scheduler: mutationScheduler,
    }),
    updateContext: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:update-context",
      tag: WS_METHODS.swarmUpdateContext,
      scheduler: mutationScheduler,
    }),
    refreshDashboard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:refresh-dashboard",
      tag: WS_METHODS.swarmRefreshDashboard,
      scheduler: mutationScheduler,
    }),
    refreshQuotas: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:refresh-quotas",
      tag: WS_METHODS.swarmRefreshQuotas,
      scheduler: mutationScheduler,
    }),
    runAdvisor: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:run-advisor",
      tag: WS_METHODS.swarmRunAdvisor,
      scheduler: mutationScheduler,
    }),
    setAdvisorInterval: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:set-advisor-interval",
      tag: WS_METHODS.swarmSetAdvisorInterval,
      scheduler: mutationScheduler,
    }),
    control: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:control",
      tag: WS_METHODS.swarmControl,
      scheduler: mutationScheduler,
    }),
    listDirtyWorktrees: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:list-dirty-worktrees",
      tag: WS_METHODS.swarmListDirtyWorktrees,
    }),
    removeWorktrees: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:remove-worktrees",
      tag: WS_METHODS.swarmRemoveWorktrees,
      scheduler: mutationScheduler,
    }),
    createChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:create-channel",
      tag: WS_METHODS.boardCreateChannel,
      scheduler: mutationScheduler,
    }),
    postMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:post-message",
      tag: WS_METHODS.boardPostMessage,
      scheduler: mutationScheduler,
    }),
    getThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:get-thread",
      tag: WS_METHODS.boardGetThread,
    }),
    createTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:create-task",
      tag: WS_METHODS.boardCreateTask,
      scheduler: mutationScheduler,
    }),
    updateTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:update-task",
      tag: WS_METHODS.boardUpdateTask,
      scheduler: mutationScheduler,
    }),
    addTaskComment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:add-task-comment",
      tag: WS_METHODS.boardAddTaskComment,
      scheduler: mutationScheduler,
    }),
  };
}
