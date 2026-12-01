import { type EnvironmentId, type ThreadId, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

const EMPTY_RUNNING_SWARM_IDS: ReadonlySet<ThreadId> = new Set();

export function createSwarmEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const mutationScheduler = createAtomCommandScheduler();
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:swarm:list",
    tag: WS_METHODS.swarmList,
    staleTimeMs: 5_000,
    refreshIntervalMs: 15_000,
  });
  const refreshList = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
    Effect.sync(() => {
      registry.refresh(list({ environmentId, input: { includeEnded: false } }));
    });
  const runningRootThreadIds = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlySet<ThreadId> = EMPTY_RUNNING_SWARM_IDS;
    return Atom.make((get): ReadonlySet<ThreadId> => {
      const result = get(list({ environmentId, input: { includeEnded: false } }));
      const value = Option.getOrNull(AsyncResult.value(result));
      if (value === null) {
        previous = EMPTY_RUNNING_SWARM_IDS;
        return previous;
      }
      const next = new Set<ThreadId>();
      for (const swarm of value.swarms) {
        if (swarm.status === "running") next.add(swarm.rootThreadId);
      }
      if (next.size === 0) {
        previous = EMPTY_RUNNING_SWARM_IDS;
        return previous;
      }
      if (next.size === previous.size && [...next].every((id) => previous.has(id))) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-data:swarm:running-root-thread-ids:${environmentId}`));
  });
  return {
    byRootThread: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:swarm:by-root-thread",
      tag: WS_METHODS.swarmSubscribe,
      transform: (stream) => stream.pipe(Stream.rechunk(1)),
    }),
    list,
    runningRootThreadIds,
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:create",
      tag: WS_METHODS.swarmCreate,
      scheduler: mutationScheduler,
      onSuccess: ({ environmentId }, registry) => refreshList(registry, environmentId),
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
    }),
    updateBrief: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:update-brief",
      tag: WS_METHODS.swarmUpdateBrief,
      scheduler: mutationScheduler,
    }),
    control: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarm:control",
      tag: WS_METHODS.swarmControl,
      scheduler: mutationScheduler,
      onSuccess: ({ environmentId }, registry) => refreshList(registry, environmentId),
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
