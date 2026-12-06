import {
  type EnvironmentId,
  type ScopedThreadRef,
  SWARM_BRIEF_MAX_CHARS,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FileTextIcon, PencilIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { SwarmMarkdown } from "./SwarmMarkdown";

export function SwarmBriefPanel({
  brief,
  onUpdateBrief,
  cwd,
  environmentId,
  threadRef,
}: {
  readonly brief: string;
  readonly onUpdateBrief: (brief: string) => Promise<void>;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(brief);
  const [saving, setSaving] = useState(false);

  const openEditor = () => {
    setDraft(brief);
    setEditing(true);
  };

  const cancelEditor = () => {
    setDraft(brief);
    setEditing(false);
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onUpdateBrief(draft);
      setSaving(false);
      setEditing(false);
    } catch (error) {
      setSaving(false);
      throw error;
    }
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="flex items-start justify-between gap-3 border-b border-border/50 pb-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <FileTextIcon className="size-4 text-muted-foreground" />
            <span>{gt("Brief")}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {gt(
              "High-level goal and direction shared with every swarm agent. Keep it concise and avoid routine status updates or stats.",
            )}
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
            {brief.trim() ? gt("Edit") : gt("Add brief")}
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
          className="flex flex-col gap-2"
        >
          <Textarea
            rows={8}
            maxLength={SWARM_BRIEF_MAX_CHARS}
            autoFocus
            placeholder={gt("Describe the high-level goal and key direction for this swarm…")}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-2xs tabular-nums text-muted-foreground">
              {draft.length} / {SWARM_BRIEF_MAX_CHARS}
            </span>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="ghost" onClick={cancelEditor}>
                {gt("Cancel")}
              </Button>
              <Button type="submit" size="xs" disabled={saving}>
                {gt("Save")}
              </Button>
            </div>
          </div>
        </form>
      ) : brief.trim() ? (
        <div className="min-w-0 overflow-y-auto rounded-lg border border-border/50 bg-card/40 p-3">
          <SwarmMarkdown
            text={brief}
            cwd={cwd}
            environmentId={environmentId}
            threadRef={threadRef}
          />
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          {gt(
            "No swarm brief set yet. Add one to keep every agent aligned on the high-level goal.",
          )}
        </div>
      )}
    </div>
  );
}
