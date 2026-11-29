import {
  DEFAULT_SWARM_DEFAULTS,
  type SwarmDefaults,
  type SwarmProviderQuotaPolicy,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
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
  const swarmDefaults: SwarmDefaults = settings.swarmDefaults ?? DEFAULT_SWARM_DEFAULTS;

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

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt("Swarm Defaults")}>
        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt("Default Orchestrator heartbeat")}
          description={gt(
            "How often each swarm Orchestrator checks for open tasks, stalled claims, or new messages (in seconds, 30–3600).",
          )}
          resetAction={
            swarmDefaults.defaultHeartbeatSec !== DEFAULT_SWARM_DEFAULTS.defaultHeartbeatSec ? (
              <SettingResetButton
                ariaLabel={gt("Reset default heartbeat interval")}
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
              <span className="text-xs text-muted-foreground">{gt("sec")}</span>
            </div>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["swarmDefaults"]}
          title={gt("Default max host CPU (%)")}
          description={gt("Default host CPU limit applied to new swarms on this environment.")}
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
          title={gt("Default max host RAM (%)")}
          description={gt("Default host memory limit applied to new swarms on this environment.")}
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
          title={gt("Default weekly soft limit (%)")}
          description={gt(
            "Stops new swarm chat spawns on a provider once weekly usage reaches this percentage.",
          )}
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
          title={gt("Default weekly hard limit (%)")}
          description={gt(
            "Pauses active swarm chats on a provider and releases task leases when reached.",
          )}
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
          title={gt("Auto-resume on weekly reset")}
          description={gt(
            "Automatically resume quota-paused swarms once a provider's weekly quota resets.",
          )}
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

      <SettingsSection title={gt("Per-Provider Default Quotas")}>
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
                    ? gt("Soft {soft}% · Hard {hard}%", {
                        soft: policy.softLimitPercent,
                        hard: policy.hardLimitPercent,
                      })
                    : gt(
                        "Disabled by default (selected orchestrator provider is always enabled automatically)",
                      )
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
                          aria-label={gt("{provider} soft cap percent", {
                            provider: entry.displayName,
                          })}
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
                          aria-label={gt("{provider} hard cap percent", {
                            provider: entry.displayName,
                          })}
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
                      aria-label={gt("Allow {provider} in new swarms", {
                        provider: entry.displayName,
                      })}
                    />
                  </div>
                }
              />
            );
          })}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
