import type { BoardTask, SwarmChatSummary, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BotIcon, ExternalLinkIcon, GitBranchIcon, NetworkIcon } from "lucide-react";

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

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-medium text-foreground">{gt("Swarm Chats")}</h3>
        <p className="text-xs text-muted-foreground">
          {gt(
            "Every participant is a full Blackbird chat hidden from the main sidebar. Click any chat to inspect its transcript, diffs, or terminal.",
          )}
        </p>
      </div>

      {chats.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          {gt("No swarm chats active yet.")}
        </div>
      ) : (
        <div className="space-y-2">
          {chats.map((chat) => {
            const assignedTasks = tasks.filter(
              (t) => t.assigneeThreadId === chat.threadId && t.status !== "cancelled",
            );
            return (
              <button
                key={chat.threadId}
                type="button"
                onClick={() => onOpenChat(chat.threadId)}
                className="flex w-full items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/50 px-3.5 py-2.5 text-left transition-colors hover:bg-accent/40"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`size-2 shrink-0 rounded-full ${chatStatusColor(chat.status)}`}
                    />
                    {chat.isOrchestrator ? (
                      <NetworkIcon className="size-3.5 shrink-0 text-warning" />
                    ) : (
                      <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate text-xs font-medium text-foreground">
                      {chat.title}
                    </span>
                    {chat.isOrchestrator ? (
                      <Badge variant="warning" size="sm">
                        {gt("Orchestrator")}
                      </Badge>
                    ) : null}
                    <Badge variant="outline" size="sm">
                      {chat.modelLabel}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    <span>{chat.status}</span>
                    {chat.branch ? (
                      <span className="inline-flex items-center gap-1">
                        <GitBranchIcon className="size-3" />
                        {chat.branch}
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
