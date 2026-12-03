import {
  DEFAULT_SWARM_DEFAULTS,
  type EnvironmentId,
  type ProviderInstanceId,
  SWARM_ROOT_TAG,
  type ScopedThreadRef,
  type SwarmControlAction,
  type SwarmId,
  type SwarmLimits,
  type SwarmModelBucketEntry,
  type SwarmProviderLiveQuota,
  type SwarmProviderQuotaPolicy,
  type SwarmRecord,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { NetworkIcon, PauseIcon, PlayIcon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { resolveDraftSwarmLimits, useComposerDraftStore } from "~/composerDraftStore";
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
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { ComposerControl, ComposerControlIcon } from "../chat/ComposerControl";
import { summarizeProviderModelBuckets } from "./swarmModelPolicyHints";

function clampPercent(raw: number, fallback: number, min = 0): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(100, Math.round(raw)));
}

function OtherRunningSwarmsNotice({
  environmentId,
  excludeSwarmId,
  providerInstanceEntries,
}: {
  readonly environmentId: EnvironmentId;
  readonly excludeSwarmId?: SwarmId | undefined;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const gt = useGT();
  const listResult = useAtomValue(
    swarmEnvironment.list({
      environmentId,
      input: { includeEnded: false },
    }),
  );
  if (listResult._tag !== "Success") return null;
  const active: ReadonlyArray<SwarmRecord> = listResult.value.swarms.filter(
    (swarm) =>
      (swarm.status === "running" || swarm.status === "draining") && swarm.id !== excludeSwarmId,
  );
  if (active.length === 0) return null;

  const strictestCpu = Math.min(...active.map((s) => s.limits.compute.maxCpuPercent));
  const strictestRam = Math.min(...active.map((s) => s.limits.compute.maxMemoryPercent));
  const usedProviders = new Set<string>();
  for (const swarm of active) {
    for (const [instanceId, policy] of Object.entries(swarm.limits.providerQuotas)) {
      if (policy.enabled) {
        const displayName =
          providerInstanceEntries.find((entry) => entry.instanceId === instanceId)?.displayName ??
          instanceId;
        usedProviders.add(displayName);
      }
    }
  }
  const titles = active
    .slice(0, 3)
    .map((s) => s.title)
    .join(", ");

  return (
    <div className="space-y-0.5 rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 text-2xs text-muted-foreground">
      <div className="font-medium text-foreground">
        {active.length === 1
          ? gt("1 other active swarm on this environment: {titles}", { titles })
          : gt("{count} other active swarms on this environment: {titles}", {
              count: active.length,
              titles: active.length > 3 ? `${titles}…` : titles,
            })}
      </div>
      <div>
        {gt("Strictest cap: {cpu}% CPU · {ram}% RAM (shared Linux cgroup when active)", {
          cpu: strictestCpu,
          ram: strictestRam,
        })}
      </div>
      {usedProviders.size > 0 ? (
        <div className="truncate">
          {gt("Enabled providers: {providers}", {
            providers: Array.from(usedProviders).join(", "),
          })}
        </div>
      ) : null}
    </div>
  );
}

export function SwarmLimitsEditor({
  limits,
  providerInstanceEntries,
  orchestratorInstanceId,
  liveQuotas,
  modelBuckets,
  defaultSoft,
  defaultHard,
  onChange,
}: {
  readonly limits: SwarmLimits;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly orchestratorInstanceId?: ProviderInstanceId | null | undefined;
  readonly liveQuotas?: ReadonlyArray<SwarmProviderLiveQuota> | undefined;
  readonly modelBuckets?: ReadonlyArray<SwarmModelBucketEntry> | undefined;
  readonly defaultSoft: number;
  readonly defaultHard: number;
  readonly onChange: (next: SwarmLimits, meta: { readonly providersChanged: boolean }) => void;
}) {
  const gt = useGT();
  const [addingProvider, setAddingProvider] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const tierLabels = {
    primary: gt("Primary"),
    rare: gt("Rare"),
    specialized: gt("Specialized"),
  };

  const configuredProviders = providerInstanceEntries.filter((entry) => entry.enabled);
  const activeProviders = configuredProviders
    .filter((entry) => limits.providerQuotas[entry.instanceId]?.enabled === true)
    .toSorted((a, b) => {
      if (a.instanceId === orchestratorInstanceId) return -1;
      if (b.instanceId === orchestratorInstanceId) return 1;
      return 0;
    });
  const availableProviders = configuredProviders.filter(
    (entry) => limits.providerQuotas[entry.instanceId]?.enabled !== true,
  );
  const filteredAvailableProviders = availableProviders.filter((entry) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.displayName.toLowerCase().includes(q) || entry.instanceId.toLowerCase().includes(q)
    );
  });

  const liveQuotaById = new Map((liveQuotas ?? []).map((q) => [q.providerInstanceId, q]));

  const updateProviderPolicy = (instanceId: string, patch: Partial<SwarmProviderQuotaPolicy>) => {
    const existing = limits.providerQuotas[instanceId] ?? {
      enabled: false,
      softLimitPercent: defaultSoft,
      hardLimitPercent: defaultHard,
    };
    const soft = patch.softLimitPercent ?? existing.softLimitPercent;
    const hard = Math.max(soft, patch.hardLimitPercent ?? existing.hardLimitPercent);
    onChange(
      {
        ...limits,
        providerQuotas: {
          ...limits.providerQuotas,
          [instanceId]: {
            enabled: patch.enabled ?? existing.enabled,
            softLimitPercent: soft,
            hardLimitPercent: hard,
          },
        },
      },
      { providersChanged: true },
    );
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
                onChange(
                  {
                    ...limits,
                    compute: {
                      ...limits.compute,
                      maxCpuPercent: clampPercent(
                        raw.trim() === "" ? Number.NaN : Number(raw),
                        limits.compute.maxCpuPercent,
                        5,
                      ),
                    },
                  },
                  { providersChanged: false },
                )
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
                onChange(
                  {
                    ...limits,
                    compute: {
                      ...limits.compute,
                      maxMemoryPercent: clampPercent(
                        raw.trim() === "" ? Number.NaN : Number(raw),
                        limits.compute.maxMemoryPercent,
                        5,
                      ),
                    },
                  },
                  { providersChanged: false },
                )
              }
            />
          </label>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span className="font-medium">
            {gt("Allowed Providers ({count})", { count: activeProviders.length })}
          </span>
          <span>{gt("Soft / Hard weekly %")}</span>
        </div>

        {activeProviders.length === 0 ? (
          <div className="rounded-md border border-dashed border-border/60 px-2.5 py-2 text-2xs text-muted-foreground">
            {gt("No providers enabled. Add at least one provider below.")}
          </div>
        ) : (
          <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
            {activeProviders.map((entry) => {
              const policy = limits.providerQuotas[entry.instanceId] ?? {
                enabled: true,
                softLimitPercent: defaultSoft,
                hardLimitPercent: defaultHard,
              };
              const isOrchestrator = entry.instanceId === orchestratorInstanceId;
              const bucketHint = summarizeProviderModelBuckets(
                modelBuckets,
                entry.instanceId,
                tierLabels,
              );
              return (
                <div
                  key={entry.instanceId}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background/40 px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">
                        {entry.displayName}
                      </span>
                      {isOrchestrator ? (
                        <Badge variant="warning" size="sm">
                          {gt("Orchestrator")}
                        </Badge>
                      ) : null}
                    </div>
                    {bucketHint.summary ? (
                      <div className="line-clamp-2 text-3xs text-muted-foreground">
                        {bucketHint.summary}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <DraftInput
                      type="number"
                      size="sm"
                      className="w-13 text-center"
                      min={1}
                      max={100}
                      aria-label={gt("{provider} soft cap percent", {
                        provider: entry.displayName,
                      })}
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
                    <span className="text-2xs text-muted-foreground">/</span>
                    <DraftInput
                      type="number"
                      size="sm"
                      className="w-13 text-center"
                      min={1}
                      max={100}
                      aria-label={gt("{provider} hard cap percent", {
                        provider: entry.displayName,
                      })}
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
                    <button
                      type="button"
                      onClick={() => updateProviderPolicy(entry.instanceId, { enabled: false })}
                      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={gt("Remove {provider}", { provider: entry.displayName })}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {availableProviders.length > 0 ? (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => {
                setAddingProvider((open) => {
                  if (open) setSearchQuery("");
                  return !open;
                });
              }}
              className="flex h-7.5 w-full cursor-pointer items-center justify-center rounded-md border border-dashed border-border/70 text-2xs font-medium text-muted-foreground transition-colors hover:border-border hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {addingProvider
                ? gt("Hide provider list")
                : gt("+ Add provider ({count} more)", { count: availableProviders.length })}
            </button>

            {addingProvider ? (
              <div className="space-y-1.5 rounded-md border border-border/70 bg-background/70 p-1.5">
                <Input
                  size="sm"
                  autoFocus
                  placeholder={gt("Search configured providers…")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <div className="max-h-36 space-y-0.5 overflow-y-auto">
                  {filteredAvailableProviders.length === 0 ? (
                    <div className="px-2 py-1.5 text-2xs text-muted-foreground">
                      {gt("No matching providers.")}
                    </div>
                  ) : (
                    filteredAvailableProviders.map((entry) => {
                      const liveQuota = liveQuotaById.get(entry.instanceId);
                      return (
                        <button
                          key={entry.instanceId}
                          type="button"
                          onClick={() => {
                            updateProviderPolicy(entry.instanceId, { enabled: true });
                            setSearchQuery("");
                            setAddingProvider(false);
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <span className="truncate font-medium">{entry.displayName}</span>
                          {liveQuota && liveQuota.weeklyUsedPercent !== null ? (
                            <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                              {gt("{pct}% weekly", {
                                pct: liveQuota.weeklyUsedPercent.toFixed(0),
                              })}
                            </span>
                          ) : (
                            <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <label
        data-slot="label"
        className="-mx-1.5 flex cursor-pointer select-none items-center justify-between gap-2 rounded-md border-t border-border/50 px-1.5 pt-2 pb-0.5 transition-colors hover:bg-accent/50"
      >
        <span className="text-2xs text-muted-foreground">{gt("Auto-resume on weekly reset")}</span>
        <Switch
          checked={limits.autoResumeOnReset}
          onCheckedChange={(checked) =>
            onChange(
              { ...limits, autoResumeOnReset: Boolean(checked) },
              { providersChanged: false },
            )
          }
        />
      </label>
    </div>
  );
}

function DraftSwarmOptionsPicker({
  environmentId,
  draftKey,
  selectedInstanceId,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly selectedInstanceId: ProviderInstanceId;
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
  const activeLimits = resolveDraftSwarmLimits(swarmDraft, swarmDefaults, selectedInstanceId);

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
      <PopoverPopup side="top" align="start" className="w-96">
        <div className="space-y-3">
          {open ? (
            <OtherRunningSwarmsNotice
              environmentId={environmentId}
              providerInstanceEntries={providerInstanceEntries}
            />
          ) : null}
          <div className="border-b border-border/50 pb-2">
            <label
              data-slot="label"
              className="-mx-1.5 -mt-1 flex cursor-pointer select-none items-start justify-between gap-2 rounded-md px-1.5 py-1.5 transition-colors hover:bg-accent/50"
            >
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
                    customizedProviders: swarmDraft?.customizedProviders ?? false,
                    baseDefaultSoft: swarmDefaults.defaultSoftQuotaPercent,
                    baseDefaultHard: swarmDefaults.defaultHardQuotaPercent,
                    baseProviderQuotas: swarmDefaults.providerQuotas,
                  })
                }
                aria-label={gt("Enable Agent Swarm")}
              />
            </label>
          </div>

          {enabled ? (
            <SwarmLimitsEditor
              limits={activeLimits}
              providerInstanceEntries={providerInstanceEntries}
              orchestratorInstanceId={selectedInstanceId}
              modelBuckets={swarmDefaults.modelBuckets}
              defaultSoft={swarmDefaults.defaultSoftQuotaPercent}
              defaultHard={swarmDefaults.defaultHardQuotaPercent}
              onChange={(nextLimits, { providersChanged }) =>
                setSwarmDraft(draftKey, {
                  enabled: true,
                  limits: nextLimits,
                  customizedProviders: providersChanged
                    ? true
                    : (swarmDraft?.customizedProviders ?? false),
                  baseDefaultSoft: swarmDefaults.defaultSoftQuotaPercent,
                  baseDefaultHard: swarmDefaults.defaultHardQuotaPercent,
                  baseProviderQuotas: swarmDefaults.providerQuotas,
                })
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
  selectedInstanceId,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly selectedInstanceId: ProviderInstanceId;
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
      <PopoverPopup side="top" align="start" className="w-96">
        <div className="space-y-3">
          {open ? (
            <OtherRunningSwarmsNotice
              environmentId={environmentId}
              excludeSwarmId={swarm.id}
              providerInstanceEntries={providerInstanceEntries}
            />
          ) : null}
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-foreground">{gt("Swarm Limits")}</span>
              <Badge variant="outline" size="sm">
                {swarm.status}
              </Badge>
            </div>
            <div className="flex items-center gap-1">
              {swarm.status === "running" ? (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={gt("Pause swarm")}
                  onClick={() => runControl("pause")}
                >
                  <PauseIcon className="size-3" />
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={gt("Resume swarm")}
                  onClick={() => runControl("resume")}
                >
                  <PlayIcon className="size-3" />
                </Button>
              )}
              {swarm.status !== "stopped" && swarm.status !== "completed" ? (
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt("Stop swarm")}
                  onClick={() => runControl("stop")}
                >
                  <SquareIcon className="size-3" />
                </Button>
              ) : null}
            </div>
          </div>

          <SwarmLimitsEditor
            limits={swarm.limits}
            providerInstanceEntries={providerInstanceEntries}
            orchestratorInstanceId={selectedInstanceId}
            liveQuotas={snapshot.quotas}
            modelBuckets={swarmDefaults.modelBuckets}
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
  selectedInstanceId,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly selectedInstanceId: ProviderInstanceId;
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
      selectedInstanceId={selectedInstanceId}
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
  selectedInstanceId,
  providerInstanceEntries,
  size = "sm",
}: {
  readonly environmentId: EnvironmentId;
  readonly routeKind: "draft" | "server";
  readonly routeThreadRef: ScopedThreadRef;
  readonly draftId: string | null;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly size?: "sm" | "xs" | undefined;
}) {
  if (routeKind === "draft" && draftId !== null) {
    return (
      <DraftSwarmOptionsPicker
        environmentId={environmentId}
        draftKey={draftId}
        selectedInstanceId={selectedInstanceId}
        providerInstanceEntries={providerInstanceEntries}
        size={size}
      />
    );
  }
  return (
    <LiveSwarmOptionsPicker
      environmentId={environmentId}
      routeThreadRef={routeThreadRef}
      selectedInstanceId={selectedInstanceId}
      providerInstanceEntries={providerInstanceEntries}
      size={size}
    />
  );
}
