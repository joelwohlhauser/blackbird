import {
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_SWARM_DEFAULTS,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  type ProviderInstanceId,
  type SwarmDefaults,
  type SwarmModelBucketEntry,
  type SwarmModelTier,
  type SwarmProviderQuotaPolicy,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function clampInt(raw: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

const SWARM_MODEL_TIERS: ReadonlyArray<SwarmModelTier> = ["primary", "rare", "specialized"];

function tierLabel(tier: SwarmModelTier, gt: ReturnType<typeof useGT>): string {
  switch (tier) {
    case "primary":
      return gt`Primary`;
    case "rare":
      return gt`Rare`;
    case "specialized":
      return gt`Specialized`;
  }
}

export function SwarmsSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const providersByEnvironment = useEnvironmentProviders();
  const environmentProviders =
    (environment ? providersByEnvironment.get(environment.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  const providers = providerInstanceEntriesFor(environmentProviders, settings, null);
  const enabledProviders = providers.filter((entry) => entry.enabled);
  const swarmDefaults: SwarmDefaults = settings.swarmDefaults ?? DEFAULT_SWARM_DEFAULTS;

  const firstEnabled = enabledProviders[0];
  const fallbackInstanceId = firstEnabled?.instanceId ?? ("" as ProviderInstanceId);
  const fallbackModel = firstEnabled
    ? (firstEnabled.models[0]?.slug ?? DEFAULT_MODEL_BY_PROVIDER[firstEnabled.driverKind] ?? "")
    : "";

  const [addInstanceId, setAddInstanceId] = useState<ProviderInstanceId>(fallbackInstanceId);
  const [addModel, setAddModel] = useState<string>(fallbackModel);
  const [addTier, setAddTier] = useState<SwarmModelTier>("primary");
  const [addNote, setAddNote] = useState<string>("");

  const effectiveAddInstanceId = enabledProviders.some((p) => p.instanceId === addInstanceId)
    ? addInstanceId
    : fallbackInstanceId;
  const effectiveAddEntry = enabledProviders.find((p) => p.instanceId === effectiveAddInstanceId);
  const effectiveAddModel =
    addModel.trim().length > 0
      ? addModel
      : effectiveAddEntry
        ? (effectiveAddEntry.models[0]?.slug ??
          DEFAULT_MODEL_BY_PROVIDER[effectiveAddEntry.driverKind] ??
          "")
        : "";

  const addModelOptions = getCustomModelOptionsByInstance(
    settings,
    environmentProviders,
    effectiveAddInstanceId || undefined,
    effectiveAddModel || undefined,
  );

  const dashboardConfigured = swarmDefaults.dashboardModel;
  const dashboardDefaultProvider =
    enabledProviders.find((p) =>
      Boolean(DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[p.driverKind]),
    ) ?? firstEnabled;
  const dashboardPreviewInstanceId: ProviderInstanceId =
    (dashboardConfigured?.instanceId as ProviderInstanceId | undefined) ??
    dashboardDefaultProvider?.instanceId ??
    ("" as ProviderInstanceId);
  const dashboardPreviewModel =
    dashboardConfigured?.model ??
    (dashboardDefaultProvider
      ? (DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[dashboardDefaultProvider.driverKind] ??
        dashboardDefaultProvider.models[0]?.slug ??
        DEFAULT_MODEL_BY_PROVIDER[dashboardDefaultProvider.driverKind] ??
        "")
      : "");
  const dashboardModelOptions = getCustomModelOptionsByInstance(
    settings,
    environmentProviders,
    dashboardPreviewInstanceId.length > 0 ? dashboardPreviewInstanceId : undefined,
    dashboardPreviewModel || undefined,
  );

  const unrestrictedEnabledProviders = enabledProviders.filter(
    (entry) =>
      swarmDefaults.providerQuotas[entry.instanceId]?.enabled === true &&
      !swarmDefaults.modelBuckets.some((b) => b.instanceId === entry.instanceId),
  );

  const patchDefaults = (patch: Partial<SwarmDefaults>) => {
    void updateSettings({ swarmDefaults: patch });
  };

  const patchProviderDefault = (instanceId: string, patch: Partial<SwarmProviderQuotaPolicy>) => {
    const existing = swarmDefaults.providerQuotas[instanceId] ?? {
      enabled: false,
      softLimitPercent: swarmDefaults.defaultSoftQuotaPercent,
      hardLimitPercent: swarmDefaults.defaultHardQuotaPercent,
    };
    const soft = patch.softLimitPercent ?? existing.softLimitPercent;
    const hard = Math.max(soft, patch.hardLimitPercent ?? existing.hardLimitPercent);
    patchDefaults({
      providerQuotas: {
        ...swarmDefaults.providerQuotas,
        [instanceId]: {
          enabled: patch.enabled ?? existing.enabled,
          softLimitPercent: soft,
          hardLimitPercent: hard,
        },
      },
    });
  };

  const defaultAdvisorIntervalSec =
    swarmDefaults.defaultAdvisorIntervalSec ?? DEFAULT_SWARM_DEFAULTS.defaultAdvisorIntervalSec;
  const defaultAdvisorEnabled = defaultAdvisorIntervalSec > 0;

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt`Swarm Defaults`}>
        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Default Orchestrator heartbeat`}
          description={gt`How often each swarm Orchestrator checks for open tasks, stalled claims, or new messages (in seconds, 30–3600).`}
          resetAction={
            swarmDefaults.defaultHeartbeatSec !== DEFAULT_SWARM_DEFAULTS.defaultHeartbeatSec ? (
              <SettingResetButton
                ariaLabel={gt`Reset default heartbeat interval`}
                onClick={() =>
                  patchDefaults({ defaultHeartbeatSec: DEFAULT_SWARM_DEFAULTS.defaultHeartbeatSec })
                }
              />
            ) : null
          }
          control={
            <div className="flex items-center gap-2">
              <Input
                type="number"
                size="sm"
                className="w-24"
                min={30}
                max={3600}
                value={swarmDefaults.defaultHeartbeatSec}
                onChange={(e) =>
                  patchDefaults({
                    defaultHeartbeatSec: clampInt(
                      Number(e.target.value),
                      swarmDefaults.defaultHeartbeatSec,
                      30,
                      3600,
                    ),
                  })
                }
              />
              <span className="text-xs text-muted-foreground">{gt`sec`}</span>
            </div>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Default Swarm Advisor`}
          description={gt`Run a periodic read-only retrospective audit on new swarms (15–1440 minutes; default 120). Turn off to disable by default.`}
          resetAction={
            defaultAdvisorIntervalSec !== DEFAULT_SWARM_DEFAULTS.defaultAdvisorIntervalSec ? (
              <SettingResetButton
                ariaLabel={gt`Reset default advisor interval`}
                onClick={() =>
                  patchDefaults({
                    defaultAdvisorIntervalSec: DEFAULT_SWARM_DEFAULTS.defaultAdvisorIntervalSec,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex items-center gap-3">
              <Switch
                aria-label={gt`Enable Swarm Advisor by default`}
                checked={defaultAdvisorEnabled}
                onCheckedChange={(checked) =>
                  patchDefaults({
                    defaultAdvisorIntervalSec: checked
                      ? DEFAULT_SWARM_DEFAULTS.defaultAdvisorIntervalSec
                      : 0,
                  })
                }
              />
              {defaultAdvisorEnabled ? (
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    size="sm"
                    className="w-24"
                    min={15}
                    max={1440}
                    value={Math.round(defaultAdvisorIntervalSec / 60)}
                    onChange={(e) => {
                      const minutes = clampInt(
                        Number(e.target.value),
                        Math.round(defaultAdvisorIntervalSec / 60),
                        15,
                        1440,
                      );
                      patchDefaults({ defaultAdvisorIntervalSec: minutes * 60 });
                    }}
                  />
                  <span className="text-xs text-muted-foreground">{gt`min`}</span>
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">{gt`Disabled`}</span>
              )}
            </div>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Default max host CPU (%)`}
          description={gt`Default host CPU limit applied to new swarms on this environment.`}
          control={
            <Input
              type="number"
              size="sm"
              className="w-24"
              min={5}
              max={100}
              value={swarmDefaults.maxCpuPercent}
              onChange={(e) =>
                patchDefaults({
                  maxCpuPercent: clampInt(
                    Number(e.target.value),
                    swarmDefaults.maxCpuPercent,
                    5,
                    100,
                  ),
                })
              }
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Default max host RAM (%)`}
          description={gt`Default host memory limit applied to new swarms on this environment.`}
          control={
            <Input
              type="number"
              size="sm"
              className="w-24"
              min={5}
              max={100}
              value={swarmDefaults.maxMemoryPercent}
              onChange={(e) =>
                patchDefaults({
                  maxMemoryPercent: clampInt(
                    Number(e.target.value),
                    swarmDefaults.maxMemoryPercent,
                    5,
                    100,
                  ),
                })
              }
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Default weekly soft limit (%)`}
          description={gt`Stops new swarm chat spawns on a provider once weekly usage reaches this percentage.`}
          control={
            <Input
              type="number"
              size="sm"
              className="w-24"
              min={1}
              max={100}
              value={swarmDefaults.defaultSoftQuotaPercent}
              onChange={(e) => {
                const soft = clampInt(
                  Number(e.target.value),
                  swarmDefaults.defaultSoftQuotaPercent,
                  1,
                  100,
                );
                patchDefaults({
                  defaultSoftQuotaPercent: soft,
                  defaultHardQuotaPercent: Math.max(soft, swarmDefaults.defaultHardQuotaPercent),
                });
              }}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Default weekly hard limit (%)`}
          description={gt`Pauses active swarm chats on a provider and releases task leases when reached.`}
          control={
            <Input
              type="number"
              size="sm"
              className="w-24"
              min={1}
              max={100}
              value={swarmDefaults.defaultHardQuotaPercent}
              onChange={(e) =>
                patchDefaults({
                  defaultHardQuotaPercent: clampInt(
                    Number(e.target.value),
                    swarmDefaults.defaultHardQuotaPercent,
                    swarmDefaults.defaultSoftQuotaPercent,
                    100,
                  ),
                })
              }
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Auto-resume on weekly reset`}
          description={gt`Automatically resume quota-paused swarms once a provider's weekly quota resets.`}
          control={
            <Switch
              checked={swarmDefaults.defaultAutoResumeOnReset}
              onCheckedChange={(checked) =>
                patchDefaults({ defaultAutoResumeOnReset: Boolean(checked) })
              }
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Per-Provider Default Quotas`}>
        {providers
          .filter((entry) => entry.enabled)
          .map((entry) => {
            const policy = swarmDefaults.providerQuotas[entry.instanceId] ?? {
              enabled: false,
              softLimitPercent: swarmDefaults.defaultSoftQuotaPercent,
              hardLimitPercent: swarmDefaults.defaultHardQuotaPercent,
            };
            return (
              <SettingsRow
                key={entry.instanceId}
                serverScoped
                settingKeys={["swarmDefaults"]}
                title={entry.displayName}
                description={
                  policy.enabled
                    ? gt`Soft ${{ soft: policy.softLimitPercent }}% · Hard ${{ hard: policy.hardLimitPercent }}%`
                    : gt`Disabled by default (selected orchestrator provider is always enabled automatically)`
                }
                control={
                  <div className="flex items-center gap-2">
                    {policy.enabled ? (
                      <>
                        <Input
                          type="number"
                          size="sm"
                          className="w-16"
                          min={1}
                          max={100}
                          value={policy.softLimitPercent}
                          aria-label={gt`${{ provider: entry.displayName }} soft cap percent`}
                          onChange={(e) =>
                            patchProviderDefault(entry.instanceId, {
                              softLimitPercent: clampInt(
                                Number(e.target.value),
                                policy.softLimitPercent,
                                1,
                                100,
                              ),
                            })
                          }
                        />
                        <Input
                          type="number"
                          size="sm"
                          className="w-16"
                          min={1}
                          max={100}
                          value={policy.hardLimitPercent}
                          aria-label={gt`${{ provider: entry.displayName }} hard cap percent`}
                          onChange={(e) =>
                            patchProviderDefault(entry.instanceId, {
                              hardLimitPercent: clampInt(
                                Number(e.target.value),
                                policy.hardLimitPercent,
                                1,
                                100,
                              ),
                            })
                          }
                        />
                      </>
                    ) : null}
                    <Switch
                      checked={policy.enabled}
                      onCheckedChange={(checked) =>
                        patchProviderDefault(entry.instanceId, { enabled: Boolean(checked) })
                      }
                      aria-label={gt`Allow ${{ provider: entry.displayName }} in new swarms`}
                    />
                  </div>
                }
              />
            );
          })}
      </SettingsSection>

      <SettingsSection title={gt`Model Policy`}>
        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Model buckets`}
          description={gt`Group allowed swarm models into Primary, Rare, and Specialized tiers. Providers with at least one model here reject unlisted models; providers with zero entries stay unrestricted.`}
        >
          <div className="mt-3 space-y-2 pb-3">
            {swarmDefaults.modelBuckets.length === 0 ? (
              <div className="rounded-md border border-dashed border-border/60 px-3 py-2 text-xs text-muted-foreground">
                {gt`No bucket entries yet. All enabled providers allow any model.`}
              </div>
            ) : (
              <div className="space-y-1.5">
                {swarmDefaults.modelBuckets.map((entry) => {
                  const providerLabel =
                    providers.find((p) => p.instanceId === entry.instanceId)?.displayName ??
                    entry.instanceId;
                  const updateBucket = (patch: Partial<SwarmModelBucketEntry>) => {
                    patchDefaults({
                      modelBuckets: swarmDefaults.modelBuckets.map((item) =>
                        item.instanceId === entry.instanceId && item.model === entry.model
                          ? { ...item, ...patch }
                          : item,
                      ),
                    });
                  };
                  return (
                    <div
                      key={`${entry.instanceId}:${entry.model}`}
                      className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-card/40 px-2.5 py-2"
                    >
                      <Badge variant="outline" size="sm" className="shrink-0">
                        {providerLabel}
                      </Badge>
                      <span className="min-w-0 truncate font-mono text-xs text-foreground">
                        {entry.model}
                      </span>
                      <div className="ms-auto flex flex-wrap items-center gap-1.5">
                        <Select
                          value={entry.tier}
                          onValueChange={(value) => {
                            if (value) updateBucket({ tier: value as SwarmModelTier });
                          }}
                        >
                          <SelectTrigger
                            size="xs"
                            className="w-28"
                            aria-label={gt`Model tier for ${{ model: entry.model }}`}
                          >
                            <SelectValue>{tierLabel(entry.tier, gt)}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="end">
                            {SWARM_MODEL_TIERS.map((tier) => (
                              <SelectItem key={tier} value={tier}>
                                {tierLabel(tier, gt)}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        <DraftInput
                          size="sm"
                          className="w-44"
                          value={entry.note ?? ""}
                          placeholder={gt`Role note (optional)`}
                          aria-label={gt`Note for ${{ model: entry.model }}`}
                          onCommit={(note) => updateBucket({ note: note.trim() })}
                        />
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={gt`Remove ${{ model: entry.model }} from model buckets`}
                          onClick={() =>
                            patchDefaults({
                              modelBuckets: swarmDefaults.modelBuckets.filter(
                                (item) =>
                                  !(
                                    item.instanceId === entry.instanceId &&
                                    item.model === entry.model
                                  ),
                              ),
                            })
                          }
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {unrestrictedEnabledProviders.length > 0 && swarmDefaults.modelBuckets.length > 0 ? (
              <p className="text-2xs text-muted-foreground">
                {gt`Unrestricted (0 bucket models): ${{ providers: unrestrictedEnabledProviders.map((p) => p.displayName).join(", ") }}`}
              </p>
            ) : null}

            {enabledProviders.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-border/70 bg-background/40 p-2">
                <ProviderModelPicker
                  environmentId={environment?.environmentId ?? null}
                  activeInstanceId={effectiveAddInstanceId}
                  model={effectiveAddModel}
                  lockedProvider={null}
                  instanceEntries={enabledProviders}
                  modelOptionsByInstance={addModelOptions}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onInstanceModelChange={(instanceId, model) => {
                    setAddInstanceId(instanceId);
                    setAddModel(model);
                  }}
                />
                <Select
                  value={addTier}
                  onValueChange={(value) => {
                    if (value) setAddTier(value as SwarmModelTier);
                  }}
                >
                  <SelectTrigger size="xs" className="w-28" aria-label={gt`New model tier`}>
                    <SelectValue>{tierLabel(addTier, gt)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start">
                    {SWARM_MODEL_TIERS.map((tier) => (
                      <SelectItem key={tier} value={tier}>
                        {tierLabel(tier, gt)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Input
                  size="sm"
                  className="min-w-40 flex-1"
                  placeholder={gt`Usage note (e.g. Fast tests, Deep architecture)`}
                  value={addNote}
                  onChange={(e) => setAddNote(e.target.value)}
                />
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!effectiveAddInstanceId || !effectiveAddModel}
                  onClick={() => {
                    if (!effectiveAddInstanceId || !effectiveAddModel) return;
                    const nextEntry: SwarmModelBucketEntry = {
                      instanceId: effectiveAddInstanceId,
                      model: effectiveAddModel,
                      tier: addTier,
                      note: addNote.trim(),
                    };
                    const filtered = swarmDefaults.modelBuckets.filter(
                      (item) =>
                        !(
                          item.instanceId === nextEntry.instanceId && item.model === nextEntry.model
                        ),
                    );
                    patchDefaults({ modelBuckets: [...filtered, nextEntry] });
                    setAddNote("");
                  }}
                >
                  <PlusIcon className="size-3.5" />
                  {gt`Add model`}
                </Button>
              </div>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Model policy guidance note`}
          description={gt`Shared guidance injected into swarm orchestrators alongside model tiers and quota reset countdowns.`}
          resetAction={
            swarmDefaults.modelPolicyNote.trim().length > 0 ? (
              <SettingResetButton
                ariaLabel={gt`Clear model policy note`}
                onClick={() => patchDefaults({ modelPolicyNote: "" })}
              />
            ) : null
          }
        >
          <div className="mt-2 pb-3">
            <Textarea
              key={`${environment?.environmentId ?? "local"}:${swarmDefaults.modelPolicyNote}`}
              rows={3}
              aria-label={gt`Model policy guidance note`}
              defaultValue={swarmDefaults.modelPolicyNote}
              placeholder={gt`e.g. Use Primary models for implementation, reserve Rare for reviews & architecture, and deploy providers close to reset for extra ideation.`}
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (next !== swarmDefaults.modelPolicyNote) {
                  patchDefaults({ modelPolicyNote: next });
                }
              }}
            />
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={gt`Dashboard`}>
        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt`Dashboard reporter model`}
          description={gt`Model used by the hidden read-only reporter to synthesize live swarm HTML dashboards. Runs on any enabled provider independently of a swarm's worker limits.`}
          resetAction={
            swarmDefaults.dashboardModel !== null ? (
              <SettingResetButton
                ariaLabel={gt`Reset dashboard reporter model to automatic`}
                onClick={() => patchDefaults({ dashboardModel: null })}
              />
            ) : null
          }
          control={
            enabledProviders.length > 0 ? (
              <ProviderModelPicker
                environmentId={environment?.environmentId ?? null}
                activeInstanceId={dashboardPreviewInstanceId}
                model={dashboardPreviewModel}
                lockedProvider={null}
                instanceEntries={enabledProviders}
                modelOptionsByInstance={dashboardModelOptions}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                {...(swarmDefaults.dashboardModel === null ? { triggerLabel: gt`Automatic` } : {})}
                onInstanceModelChange={(instanceId, model) =>
                  patchDefaults({ dashboardModel: { instanceId, model } })
                }
              />
            ) : (
              <span className="text-xs text-muted-foreground">{gt`No enabled providers`}</span>
            )
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
