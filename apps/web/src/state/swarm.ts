import { createSwarmEnvironmentAtoms } from "@t3tools/client-runtime/state/swarm";

import { connectionAtomRuntime } from "../connection/runtime";

export const swarmEnvironment = createSwarmEnvironmentAtoms(connectionAtomRuntime);
