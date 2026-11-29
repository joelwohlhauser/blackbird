import {
  DEFAULT_SWARM_DEFAULTS,
  SWARM_ROOT_TAG,
  type EnvironmentId,
  type ScopedThreadRef,
  type SwarmControlAction,
  type SwarmLimits,
  type SwarmProviderQuotaPolicy,
  defaultSwarmLimitsFromDefaults,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { NetworkIcon, PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell } from "~/state/entities";
import { swarmEnvironment } from "~/state/swarm";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { ComposerControl, ComposerControlIcon } from "../chat/ComposerControl";

function clampPercent(raw: number, fallback: number, min = 0): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(100, Math.round(raw)));
}

function SwarmLimitsEditor({
  limits,
  providerInstanceEntries,
  defaultSoft,
  defaultHard,
  onChange,
}: {
  readonly limits: SwarmLimits;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly defaultSoft: number;
  readonly defaultHard: number;
  readonly onChange: (next: SwarmLimits) => void;
}) {
  const gt = useGT();

  const updateProviderPolicy = (instanceId: string, patch: Partial<SwarmProviderQuotaPolicy>) => {
    const existing = limits.providerQuotas[instanceId] ?? {
      enabled: true,
      softLimitPercent: defaultSoft,
      hardLimitPercent: defaultHard,
    };
    const soft = patch.softLimitPercent ?? existing.softLimitPercent;
    const hard = Math.max(soft, patch.hardLimitPercent ?? existing.hardLimitPercent);
    onChange({
      ...limits,
      providerQuotas: {
        ...limits.providerQuotas,
        [instanceId]: {
          enabled: patch.enabled ?? existing.enabled,
          softLimitPercent: soft,
          hardLimitPercent: hard,
        },
      },
    });
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="space-y-1.5">
        <div className="text-2xs font-medium text-muted-foreground">
          {gt("Host Compute Limits")}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-2xs text-muted-foreground">
            <span>{gt("Max CPU (%)")}</span>
            <DraftInput
              type="number"
              size="sm"
              min={5}
              max={100}
              value={String(limits.compute.maxCpuPercent)}
              onCommit={(raw) =>
                onChange({
                  ...limits,
                  compute: {
                    ...limits.compute,
                    maxCpuPercent: clampPercent(
                      raw.trim() === "" ? Number.NaN : Number(raw),
                      limits.compute.maxCpuPercent,
                      5,
                    ),
                  },
                })
              }
            />
          </label>
          <label className="space-y-1 text-2xs text-muted-foreground">
            <span>{gt("Max RAM (%)")}</span>
            <DraftInput
              type="number"
              size="sm"
              min={5}
              max={100}
              value={String(limits.compute.maxMemoryPercent)}
              onCommit={(raw) =>
                onChange({
                  ...limits,
                  compute: {
                    ...limits.compute,
                    maxMemoryPercent: clampPercent(
                      raw.trim() === "" ? Number.NaN : Number(raw),
                      limits.compute.maxMemoryPercent,
                      5,
                    ),
                  },
                })
              }
            />
          </label>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-2xs font-medium text-muted-foreground">
          {gt("Provider Weekly Limits")}
        </div>
        <div className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
          {providerInstanceEntries
            .filter((entry) => entry.enabled)
            .map((entry) => {
              const policy = limits.providerQuotas[entry.instanceId] ?? {
                enabled: true,
                softLimitPercent: defaultSoft,
                hardLimitPercent: defaultHard,
              };
              return (
                <div
                  key={entry.instanceId}
                  className="space-y-1.5 rounded-md border border-border/60 bg-background/40 p-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">
                      {entry.displayName}
                    </span>
                    <Switch
                      checked={policy.enabled}
                      onCheckedChange={(checked) =>
                        updateProviderPolicy(entry.instanceId, { enabled: Boolean(checked) })
                      }
                      aria-label={gt("Allow {provider} in swarm", {
                        provider: entry.displayName,
                      })}
                    />
                  </div>
                  {policy.enabled ? (
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="flex items-center justify-between gap-1 text-2xs text-muted-foreground">
                        <span>{gt("Soft %")}</span>
                        <DraftInput
                          type="number"
                          size="sm"
                          className="w-16"
                          min={1}
                          max={100}
                          value={String(policy.softLimitPercent)}
                          onCommit={(raw) =>
                            updateProviderPolicy(entry.instanceId, {
                              softLimitPercent: clampPercent(
                                raw.trim() === "" ? Number.NaN : Number(raw),
                                policy.softLimitPercent,
                                1,
                              ),
                            })
                          }
                        />
                      </label>
                      <label className="flex items-center justify-between gap-1 text-2xs text-muted-foreground">
                        <span>{gt("Hard %")}</span>
                        <DraftInput
                          type="number"
                          size="sm"
                          className="w-16"
                          min={1}
                          max={100}
                          value={String(policy.hardLimitPercent)}
                          onCommit={(raw) =>
                            updateProviderPolicy(entry.instanceId, {
                              hardLimitPercent: clampPercent(
                                raw.trim() === "" ? Number.NaN : Number(raw),
                                policy.hardLimitPercent,
                                1,
                              ),
                            })
                          }
                        />
                      </label>
                    </div>
                  ) : (
                    <div className="text-2xs text-muted-foreground">{gt("Blocked")}</div>
                  )}
                </div>
              );
            })}
        </div>
      </div>

      <label className="flex items-center justify-between gap-2 border-t border-border/50 pt-2">
        <span className="text-2xs text-muted-foreground">{gt("Auto-resume on weekly reset")}</span>
        <Switch
          checked={limits.autoResumeOnReset}
          onCheckedChange={(checked) =>
            onChange({ ...limits, autoResumeOnReset: Boolean(checked) })
          }
        />
      </label>
    </div>
  );
}

function DraftSwarmOptionsPicker({
  environmentId,
  draftKey,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly size?: "sm" | "xs" | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const swarmDefaults = useEnvironmentSettings(
    environmentId,
    (s) => s.swarmDefaults ?? DEFAULT_SWARM_DEFAULTS,
  );
  const swarmDraft = useComposerDraftStore((state) => state.swarmDraftsById[draftKey] ?? null);
  const setSwarmDraft = useComposerDraftStore((state) => state.setSwarmDraft);

  const enabled = swarmDraft?.enabled === true;
  const activeLimits = swarmDraft?.limits ?? defaultSwarmLimitsFromDefaults(swarmDefaults);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            type="button"
            size={size}
            data-swarm-picker-trigger="draft"
            className={cn(
              "data-popup-open:bg-accent data-popup-open:text-foreground",
              enabled && "text-foreground",
            )}
          />
        }
      >
        <ComposerControlIcon icon={NetworkIcon} className={enabled ? "text-warning" : undefined} />
        <span data-composer-control-label="">{gt("Swarm")}</span>
        {enabled ? <span className="size-1.5 rounded-full bg-warning" /> : null}
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-80">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
            <div>
              <div className="text-xs font-medium text-foreground">{gt("Agent Swarm")}</div>
              <div className="text-2xs text-muted-foreground">
                {gt("Start this thread as a swarm orchestrator with a native board.")}
              </div>
            </div>
            <Switch
              checked={enabled}
              onCheckedChange={(checked) =>
                setSwarmDraft(draftKey, {
                  enabled: Boolean(checked),
                  limits: activeLimits,
                })
              }
              aria-label={gt("Enable Agent Swarm")}
            />
          </div>

          {enabled ? (
            <SwarmLimitsEditor
              limits={activeLimits}
              providerInstanceEntries={providerInstanceEntries}
              defaultSoft={swarmDefaults.defaultSoftQuotaPercent}
              defaultHard={swarmDefaults.defaultHardQuotaPercent}
              onChange={(nextLimits) =>
                setSwarmDraft(draftKey, { enabled: true, limits: nextLimits })
              }
            />
          ) : (
            <p className="text-2xs text-muted-foreground">
              {gt("Turn on to configure compute & per-provider weekly limits before starting.")}
            </p>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function LiveSwarmOptionsPickerSubscribed({
  environmentId,
  routeThreadRef,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly size?: "sm" | "xs" | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const swarmDefaults = useEnvironmentSettings(
    environmentId,
    (s) => s.swarmDefaults ?? DEFAULT_SWARM_DEFAULTS,
  );
  const snapshotResult = useAtomValue(
    swarmEnvironment.byRootThread({
      environmentId,
      input: { rootThreadId: routeThreadRef.threadId },
    }),
  );
  const updateLimits = useAtomCommand(swarmEnvironment.updateLimits);
  const controlSwarm = useAtomCommand(swarmEnvironment.control);

  const snapshot = snapshotResult._tag === "Success" ? snapshotResult.value : null;
  if (!snapshot) return null;

  const { swarm } = snapshot;
  const runControl = (action: SwarmControlAction) => {
    void controlSwarm({ environmentId, input: { swarmId: swarm.id, action } });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            type="button"
            size={size}
            data-swarm-picker-trigger="live"
            className="text-foreground data-popup-open:bg-accent"
          />
        }
      >
        <ComposerControlIcon icon={NetworkIcon} className="text-warning" />
        <span data-composer-control-label="">{gt("Swarm")}</span>
        <span
          className={cn(
            "size-1.5 rounded-full",
            swarm.status === "running"
              ? "bg-success"
              : swarm.status === "draining"
                ? "bg-warning"
                : swarm.status === "paused_budget"
                  ? "bg-error"
                  : "bg-muted-foreground",
          )}
        />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-80">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-foreground">{gt("Swarm Limits")}</span>
              <Badge variant="outline" size="sm">
                {swarm.status}
              </Badge>
            </div>
            <div className="flex items-center gap-1">
              {swarm.status === "running" ? (
                <Button size="xs" variant="outline" onClick={() => runControl("pause")}>
                  <PauseIcon className="size-3" />
                </Button>
              ) : swarm.status === "paused_user" ||
                swarm.status === "paused_budget" ||
                swarm.status === "draining" ? (
                <Button size="xs" variant="outline" onClick={() => runControl("resume")}>
                  <PlayIcon className="size-3" />
                </Button>
              ) : null}
              {swarm.status !== "stopped" && swarm.status !== "completed" ? (
                <Button size="xs" variant="ghost" onClick={() => runControl("stop")}>
                  <SquareIcon className="size-3" />
                </Button>
              ) : null}
            </div>
          </div>

          <SwarmLimitsEditor
            limits={swarm.limits}
            providerInstanceEntries={providerInstanceEntries}
            defaultSoft={swarmDefaults.defaultSoftQuotaPercent}
            defaultHard={swarmDefaults.defaultHardQuotaPercent}
            onChange={(nextLimits) => {
              void updateLimits({
                environmentId,
                input: { swarmId: swarm.id, limits: nextLimits },
              });
            }}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function LiveSwarmOptionsPicker({
  environmentId,
  routeThreadRef,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly size?: "sm" | "xs" | undefined;
}) {
  const threadShell = useQuietThreadShell(routeThreadRef);
  const isSwarmRoot = threadShell?.tags?.includes(SWARM_ROOT_TAG) === true;
  const hasSwarmSurface = useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, routeThreadRef);
    return (
      panel.mainSurfaces.some((surface) => surface.kind === "swarm") ||
      panel.surfaces.some((surface) => surface.kind === "swarm")
    );
  });

  if (!isSwarmRoot && !hasSwarmSurface) {
    return null;
  }

  return (
    <LiveSwarmOptionsPickerSubscribed
      environmentId={environmentId}
      routeThreadRef={routeThreadRef}
      providerInstanceEntries={providerInstanceEntries}
      size={size}
    />
  );
}

export function SwarmOptionsPicker({
  environmentId,
  routeKind,
  routeThreadRef,
  draftId,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly routeKind: "draft" | "server";
  readonly routeThreadRef: ScopedThreadRef;
  readonly draftId: string | null;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly size?: "sm" | "xs" | undefined;
}) {
  if (routeKind === "draft" && draftId !== null) {
    return (
      <DraftSwarmOptionsPicker
        environmentId={environmentId}
        draftKey={draftId}
        providerInstanceEntries={providerInstanceEntries}
        size={size}
      />
    );
  }
  return (
    <LiveSwarmOptionsPicker
      environmentId={environmentId}
      routeThreadRef={routeThreadRef}
      providerInstanceEntries={providerInstanceEntries}
      size={size}
    />
  );
}
