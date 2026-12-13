import {
  type EnvironmentId,
  type ScopedThreadRef,
  SWARM_BRIEF_MAX_CHARS,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { type Ref, useState } from "react";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { useSwarmLeaveGuard } from "./useSwarmLeaveGuard";
import { SwarmMarkdown } from "./SwarmMarkdown";

export function SwarmBriefPanel({
  confirmLeaveRef,
  threadKey,
  surfaceId,
  brief,
  onUpdateBrief,
  cwd,
  environmentId,
  threadRef,
}: {
  readonly confirmLeaveRef: Ref<() => boolean>;
  readonly threadKey: string;
  readonly surfaceId: string;
  readonly brief: string;
  readonly onUpdateBrief: (brief: string) => Promise<void>;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editing = draft !== null;
  const dirty = editing && draft !== brief;
  useSwarmLeaveGuard(
    confirmLeaveRef,
    threadKey,
    surfaceId,
    dirty,
    gt`Discard unsaved brief changes?`,
  );
  const [saving, setSaving] = useState(false);

  const openEditor = () => {
    setDraft(brief);
    setError(null);
  };

  const cancelEditor = () => {
    if (!saving) setDraft(null);
  };

  const handleSave = async () => {
    if (saving || !dirty) return;
    setError(null);
    setSaving(true);
    try {
      await onUpdateBrief(draft);
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not save brief`);
    }
    setSaving(false);
  };

  return (
    <div className="mx-auto flex h-full min-h-0 min-w-0 max-w-2xl flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h3 className="text-sm font-medium text-foreground">{gt`Brief`}</h3>
          <p className="text-xs text-muted-foreground">
            {gt`The goal and direction shared with every agent.`}
          </p>
        </div>
        {!editing ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="shrink-0"
            onClick={openEditor}
          >
            <PencilIcon className="size-3" />
            {brief.trim() ? gt`Edit` : gt`Add brief`}
          </Button>
        ) : null}
      </div>

      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              cancelEditor();
            } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void handleSave();
            }
          }}
          className="flex min-h-0 flex-1 flex-col gap-2"
        >
          <Textarea
            rows={12}
            aria-label={gt`Brief`}
            readOnly={saving}
            maxLength={SWARM_BRIEF_MAX_CHARS}
            autoFocus
            placeholder={gt`Describe the high-level goal and key direction for this swarm…`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {error && (
            <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-2xs tabular-nums text-muted-foreground">
              {draft.length} / {SWARM_BRIEF_MAX_CHARS}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={cancelEditor}
              >
                {gt`Cancel`}
              </Button>
              <Button type="submit" size="xs" disabled={saving || !dirty}>
                {saving ? gt`Saving…` : gt`Save`}
              </Button>
            </div>
          </div>
        </form>
      ) : brief.trim() ? (
        <div className="min-w-0 overflow-y-auto rounded-lg border border-border bg-card/60 p-4 leading-relaxed">
          <SwarmMarkdown
            text={brief}
            cwd={cwd}
            environmentId={environmentId}
            threadRef={threadRef}
          />
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">
          {gt`No swarm brief set yet. Add one to keep every agent aligned on the high-level goal.`}
        </div>
      )}
    </div>
  );
}
