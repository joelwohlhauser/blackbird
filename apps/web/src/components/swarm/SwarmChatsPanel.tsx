import type { BoardTask, SwarmChatSummary, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BotIcon, ExternalLinkIcon, GitBranchIcon } from "lucide-react";

import { Badge } from "../ui/badge";

function chatStatusColor(status: SwarmChatSummary["status"]): string {
  switch (status) {
    case "running":
      return "bg-success";
    case "waiting":
      return "bg-warning";
    case "failed":
      return "bg-error";
    default:
      return "bg-muted-foreground";
  }
}

function parseWorkerKeyNumber(workerKey: string | null | undefined): number {
  if (!workerKey) return -1;
  const match = /^W-(\d+)$/i.exec(workerKey.trim());
  return match ? Number(match[1]) : -1;
}

function compareAgentsNewestFirst(a: SwarmChatSummary, b: SwarmChatSummary): number {
  if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  }
  const keyDiff = parseWorkerKeyNumber(b.workerKey) - parseWorkerKeyNumber(a.workerKey);
  if (keyDiff !== 0) return keyDiff;
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
}

export function SwarmChatsPanel({
  chats,
  tasks,
  onOpenChat,
}: {
  readonly chats: ReadonlyArray<SwarmChatSummary>;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly onOpenChat: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const participantChats = chats
    .filter((chat) => !chat.isOrchestrator)
    .toSorted(compareAgentsNewestFirst);

  return (
    <div className="min-w-0 space-y-3">
      <div>
        <h3 className="text-sm font-medium text-foreground">{gt("Agents")}</h3>
        <p className="text-xs text-muted-foreground">
          {gt(
            "Every spawned agent is a full Blackbird thread hidden from the main sidebar. Click any agent to open it in the right side panel.",
          )}
        </p>
      </div>

      {participantChats.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          {gt("No agents yet.")}
        </div>
      ) : (
        <div className="space-y-2">
          {participantChats.map((chat) => {
            const assignedTasks = tasks.filter(
              (t) => t.assigneeThreadId === chat.threadId && t.status !== "cancelled",
            );
            return (
              <button
                key={chat.threadId}
                type="button"
                onClick={() => onOpenChat(chat.threadId)}
                className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/50 px-3.5 py-2.5 text-left transition-colors hover:border-border hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span
                      className={`size-2 shrink-0 rounded-full ${chatStatusColor(chat.status)}`}
                    />
                    <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    {chat.workerKey ? (
                      <Badge variant="outline" size="sm" className="shrink-0">
                        {chat.workerKey}
                      </Badge>
                    ) : null}
                    <span className="min-w-0 max-w-full truncate text-xs font-medium text-foreground">
                      {chat.title}
                    </span>
                    <Badge variant="outline" size="sm" className="shrink-0">
                      {chat.modelLabel}
                    </Badge>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    <span>{chat.status}</span>
                    {chat.branch ? (
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                        <GitBranchIcon className="size-3 shrink-0" />
                        <span className="truncate">{chat.branch}</span>
                      </span>
                    ) : null}
                    {assignedTasks.map((t) => (
                      <Badge key={t.id} variant="secondary" size="sm">
                        {t.key}
                      </Badge>
                    ))}
                  </div>
                </div>
                <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
