import { Tabs } from "@base-ui/react/tabs";
import {
  DEFAULT_SWARM_CONTEXT,
  type AgentToolsListInput,
  type EnvironmentId,
  type SwarmContext,
  type SwarmContextSettings,
  type SwarmRecord,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, PlusIcon, XIcon } from "lucide-react";
import { type Ref, useRef, useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useSwarmLeaveGuard } from "./useSwarmLeaveGuard";
import { SwarmPageHeader } from "./SwarmPageHeader";

function ToolSelection({
  label,
  options,
  selection,
  shared,
  onChange,
}: {
  readonly label: string;
  readonly options: readonly string[];
  readonly selection: readonly string[] | undefined;
  readonly shared: readonly string[] | undefined;
  readonly onChange: (names: readonly string[] | undefined) => void;
}) {
  const gt = useGT();
  const none = gt({ context: "No skills or servers selected" })`None`;
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = selection ?? shared ?? [];
  const available = Array.from(new Set([...options, ...selected]));
  return (
    <div className="min-w-0 space-y-2 py-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="mr-auto font-medium">{label}</span>
        {shared && (
          <ToggleGroup
            aria-label={label}
            value={[selection === undefined ? "shared" : "custom"]}
            onValueChange={([mode]) => {
              if (mode) onChange(mode === "shared" ? undefined : []);
            }}
          >
            <Toggle value="shared">{gt`Shared`}</Toggle>
            <Toggle value="custom">{gt`Custom`}</Toggle>
          </ToggleGroup>
        )}
        {selection !== undefined && available.length > 0 && (
          <Combobox
            multiple
            items={available}
            value={[...selection]}
            onValueChange={onChange}
            autoHighlight
          >
            <ComboboxTrigger
              ref={trigger}
              aria-label={label}
              render={<Button variant="outline" size="xs" />}
            >
              <PlusIcon />
              {gt`Add`}
            </ComboboxTrigger>
            <ComboboxPopup anchor={trigger} align="end" className="w-80">
              <ComboboxSearchInput aria-label={label} placeholder={gt`Search...`} />
              <ComboboxEmpty>{gt`No results found.`}</ComboboxEmpty>
              <ComboboxList scrollAreaClassName="max-h-60">
                {(name: string) => {
                  const split = name.lastIndexOf(":");
                  return (
                    <ComboboxItem key={name} value={name} selectedFill={false}>
                      <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          {name.slice(split + 1)}
                        </span>
                        {split > 0 && (
                          <span className="max-w-[40%] truncate text-2xs text-muted-foreground">
                            {name.slice(0, split)}
                          </span>
                        )}
                        <span className="w-4 shrink-0">
                          {selection.includes(name) && <CheckIcon aria-hidden />}
                        </span>
                      </span>
                    </ComboboxItem>
                  );
                }}
              </ComboboxList>
            </ComboboxPopup>
          </Combobox>
        )}
      </div>
      {selected.length ? (
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {selected.map((name) => (
            <Badge
              key={name}
              variant="secondary"
              size="control"
              className="max-w-full"
              render={
                selection !== undefined ? (
                  <button
                    type="button"
                    aria-label={gt`Remove ${{ name }}`}
                    onClick={() => onChange(selection.filter((value) => value !== name))}
                  />
                ) : undefined
              }
            >
              <span className="truncate">{name}</span>
              {selection !== undefined && <XIcon />}
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-muted-foreground">
          {!available.length && selection !== undefined ? gt`None available` : none}
        </p>
      )}
    </div>
  );
}

export function SwarmContextEditor({
  context,
  onChange,
  environmentId,
  scope,
  disabled = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly scope: AgentToolsListInput;
  readonly disabled?: boolean;
  readonly context: SwarmContext;
  readonly onChange: (context: SwarmContext) => void;
}) {
  const gt = useGT();
  const catalog = useEnvironmentQuery(
    serverEnvironment.toolsList({ environmentId, input: scope }),
    useMessages(),
  );
  const available = catalog.data;
  const roles = [
    ["shared", gt`Shared`],
    ["orchestrator", gt`Orchestrator`],
    ["worker", gt`Workers`],
    ["advisor", gt`Advisor`],
  ] as const;
  const sources = [
    ["projectInstructions", gt`Project instructions`],
    ["personalInstructions", gt`Personal instructions`],
    ["teamInstructions", gt`Team instructions`],
  ] as const;
  const tools = [
    ["skills", gt`Skills`],
    ["mcpServers", gt`External MCP servers`],
  ] as const;

  return (
    <Tabs.Root defaultValue="shared" className="space-y-3 text-xs">
      <Tabs.List
        aria-label={gt`Context`}
        className="flex flex-wrap gap-x-3 border-b border-border/60"
      >
        {roles.map(([role, label]) => (
          <Tabs.Tab
            key={role}
            value={role}
            className="cursor-pointer border-b-2 border-transparent py-1.5 font-medium text-muted-foreground hover:text-foreground focus-visible:outline-ring data-active:border-foreground data-active:text-foreground"
          >
            {label}
            {role !== "shared" && context[role] && (
              <span className="ml-1.5 text-2xs font-normal text-muted-foreground">{gt`Custom`}</span>
            )}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      {roles.map(([role]) => {
        const settings = context[role];
        const shared = role === "shared";
        function setField<K extends keyof SwarmContextSettings>(
          key: K,
          value: SwarmContextSettings[K] | undefined,
        ) {
          if (role === "shared") {
            if (value !== undefined)
              onChange({ ...context, shared: { ...context.shared, [key]: value } });
            return;
          }
          const next = { ...context };
          const override = { ...context[role] };
          if (value === undefined) delete override[key];
          else override[key] = value;
          if (Object.keys(override).length) next[role] = override;
          else delete next[role];
          onChange(next);
        }
        return (
          <Tabs.Panel key={role} value={role} className="space-y-3" inert={disabled}>
            <section className="min-w-0 space-y-3 rounded-lg border border-border bg-card/60 p-4">
              <h4 className="text-sm font-medium">{gt`Instructions`}</h4>
              {!shared && context.shared.instructions && (
                <details className="border-l-2 border-border pl-3 text-muted-foreground">
                  <summary className="cursor-pointer">{gt`Shared instructions`}</summary>
                  <p className="mt-2 whitespace-pre-wrap wrap-anywhere">
                    {context.shared.instructions}
                  </p>
                </details>
              )}
              <label className="block space-y-1.5">
                <span className="block font-medium">
                  {shared ? gt`Standing instructions` : gt`Additional instructions`}
                </span>
                <Textarea
                  size="sm"
                  rows={3}
                  placeholder={
                    shared
                      ? gt`How should this swarm work?`
                      : gt`Added after the shared instructions.`
                  }
                  value={settings?.instructions ?? ""}
                  onChange={(event) =>
                    setField("instructions", event.target.value || (shared ? "" : undefined))
                  }
                />
              </label>
              <div className="divide-y divide-border/40 border-t border-border/60">
                {sources.map(([key, label]) => {
                  const value = settings?.[key];
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 last:pb-0"
                    >
                      <span>{label}</span>
                      {shared ? (
                        <Switch
                          size="sm"
                          aria-label={label}
                          checked={context.shared[key]}
                          onCheckedChange={(checked) => setField(key, checked)}
                        />
                      ) : (
                        <ToggleGroup
                          aria-label={label}
                          value={[value === undefined ? "shared" : value ? "on" : "off"]}
                          onValueChange={([mode]) => {
                            if (mode) setField(key, mode === "shared" ? undefined : mode === "on");
                          }}
                        >
                          <Toggle value="shared">
                            {context.shared[key] ? gt`Shared (on)` : gt`Shared (off)`}
                          </Toggle>
                          <Toggle value="on">{gt`On`}</Toggle>
                          <Toggle value="off">{gt`Off`}</Toggle>
                        </ToggleGroup>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
            <section className="min-w-0 rounded-lg border border-border bg-card/60 p-4">
              <h4 className="mb-1.5 text-sm font-medium">{gt`Tools`}</h4>
              <div className="divide-y divide-border/50">
                {role === "advisor" ? (
                  <p className="text-muted-foreground">{gt`The Advisor never receives skills or external MCP servers.`}</p>
                ) : available === null ? (
                  <p className="text-muted-foreground">{catalog.error ?? gt`Loading…`}</p>
                ) : (
                  tools.map(([key, label]) => (
                    <ToolSelection
                      key={key}
                      label={label}
                      options={available[key]
                        .filter(
                          ({ name, settingsEnabled }) =>
                            settingsEnabled &&
                            (key !== "skills" || !name.toLowerCase().startsWith("autopilot-")),
                        )
                        .map(({ name }) => name)}
                      selection={settings?.[key]}
                      shared={shared ? undefined : context.shared[key]}
                      onChange={(names) => setField(key, names)}
                    />
                  ))
                )}
              </div>
            </section>
          </Tabs.Panel>
        );
      })}
    </Tabs.Root>
  );
}

export function SwarmContextPanel({
  confirmLeaveRef,
  threadKey,
  environmentId,
  swarm,
  onSave,
}: {
  readonly confirmLeaveRef: Ref<() => boolean>;
  readonly threadKey: string;
  readonly environmentId: EnvironmentId;
  readonly swarm: SwarmRecord;
  readonly onSave: ((context: SwarmContext) => Promise<SwarmRecord | null>) | undefined;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<SwarmContext | null>(null);
  const [saving, setSaving] = useState(false);
  const [lastSave, setLastSave] = useState<SwarmRecord | null>(null);
  const current =
    lastSave && lastSave.id === swarm.id && lastSave.updatedAt > swarm.updatedAt ? lastSave : swarm;
  const saved = current.context ?? DEFAULT_SWARM_CONTEXT;
  const dirty = draft !== null;
  useSwarmLeaveGuard(
    confirmLeaveRef,
    threadKey,
    `swarm:${swarm.id}`,
    dirty,
    gt`Discard unsaved context changes?`,
  );

  const save = async () => {
    if (!onSave || saving) return;
    setSaving(true);
    const result = await onSave(draft ?? saved).finally(() => setSaving(false));
    if (result) {
      setLastSave(result);
      setDraft(null);
    }
  };

  return (
    <div className="min-w-0 space-y-3 text-xs">
      <SwarmPageHeader
        title={gt`Context`}
        description={gt`Changes apply on the next turn after background work ends. Chat history stays intact.`}
      >
        <div className="flex flex-wrap gap-1.5">
          {dirty && (
            <Button
              size="compact"
              variant="outline"
              disabled={saving}
              onClick={() => setDraft(null)}
            >
              {gt`Discard`}
            </Button>
          )}
          <Button
            size="compact"
            variant="outline"
            disabled={!onSave || saving || (!dirty && !!current.context)}
            onClick={save}
          >
            <CheckIcon />
            {saving ? gt`Saving…` : gt`Save changes`}
          </Button>
        </div>
      </SwarmPageHeader>
      {!current.context && (
        <p className="text-warning">{gt`This swarm keeps its original context until you save these settings.`}</p>
      )}
      <SwarmContextEditor
        environmentId={environmentId}
        scope={{ threadId: swarm.rootThreadId }}
        context={draft ?? saved}
        disabled={saving || !onSave}
        onChange={(context) => setDraft(Equal.equals(context, saved) ? null : context)}
      />
    </div>
  );
}
