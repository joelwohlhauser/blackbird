import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export type AgentStopKind = "approval" | "input" | "failed" | "completed";

export const AGENT_STOP_LABELS: Record<AgentStopKind, string> = {
  approval: "Needs approval",
  input: "Awaiting input",
  failed: "Failed",
  completed: "Finished",
};

type AgentStopShell = Pick<
  EnvironmentThreadShell,
  "hasPendingApprovals" | "hasPendingUserInput" | "runtime" | "latestRun" | "pendingBackgroundTasks"
>;

// Remember held completions without announcing them. Only the follow-up run should notify.
export function resolveAgentStop(
  shell: AgentStopShell,
): { readonly kind: AgentStopKind | null; readonly key: string } | null {
  if (shell.hasPendingApprovals) return { kind: "approval", key: "approval" };
  if (shell.hasPendingUserInput) return { kind: "input", key: "input" };
  const runtime = shell.runtime;
  if (threadRuntimeIsActive(runtime)) return null;
  if (runtime?.status === "failed")
    return { kind: "failed", key: `runtime-failed:${runtime.updatedAt}` };
  const run = shell.latestRun;
  if (run === null) return null;
  if (run.status === "completed")
    return {
      kind: backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks) ? null : "completed",
      key: `completed:${run.completedAt}`,
    };
  if (run.status === "failed") return { kind: "failed", key: `run-failed:${run.runId}` };
  return null;
}

export interface AgentStopEvent {
  readonly shell: EnvironmentThreadShell;
  readonly kind: AgentStopKind;
}

/**
 * Compares the current thread shells against the previously observed stop
 * keys. Threads seen for the first time (including the whole first snapshot)
 * only set a baseline, so connecting never replays old completions.
 */
export function diffAgentStops(
  previous: ReadonlyMap<string, string | null> | null,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): {
  readonly next: ReadonlyMap<string, string | null>;
  readonly stops: ReadonlyArray<AgentStopEvent>;
} {
  const next = new Map<string, string | null>();
  const stops: AgentStopEvent[] = [];
  for (const shell of shells) {
    const threadKey = scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));
    const stop = resolveAgentStop(shell);
    next.set(threadKey, stop?.key ?? null);
    if (stop === null || stop.kind === null || previous === null || !previous.has(threadKey)) {
      continue;
    }
    if (previous.get(threadKey) !== stop.key) stops.push({ shell, kind: stop.kind });
  }
  return { next, stops };
}
