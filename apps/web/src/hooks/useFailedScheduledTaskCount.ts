import { useAtomValue } from "@effect/atom-react";
import { countFailedScheduledTasks } from "@t3tools/client-runtime/scheduled-task-failures";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";

type ScheduledTaskEnvironmentEntry = {
  readonly environmentId: EnvironmentId;
  readonly connection: { readonly phase: string };
  readonly serverConfig: unknown | null;
};

const failedScheduledTasksListAtom = environmentAtomList(
  "web-failed-scheduled-tasks",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

export function useFailedScheduledTaskCount(
  environmentsOverride?: ReadonlyArray<ScheduledTaskEnvironmentEntry>,
): number {
  const { environments: allEnvironments } = useEnvironments();
  const environments = environmentsOverride ?? allEnvironments;
  const connectedIds = environments.flatMap((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig !== null
      ? [environment.environmentId]
      : [],
  );
  const queries = useAtomValue(failedScheduledTasksListAtom(environmentIdsKey(connectedIds)));
  let total = 0;
  for (const query of queries) {
    const data = AsyncResult.getOrElse(query, () => null);
    if (data !== null) total += countFailedScheduledTasks(data.tasks);
  }
  return total;
}
