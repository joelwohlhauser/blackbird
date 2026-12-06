import type {
  BoardResourceLock,
  BoardTask,
  BoardTaskComment,
  BoardTaskPriority,
  BoardTaskStatus,
  EnvironmentId,
  ScopedThreadRef,
  SwarmChatSummary,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { GitBranchIcon, LockIcon, PlusIcon, SendIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { SwarmMarkdown } from "./SwarmMarkdown";

const TASK_STATUSES: ReadonlyArray<BoardTaskStatus> = [
  "backlog",
  "open",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
];

const TASK_PRIORITIES: ReadonlyArray<BoardTaskPriority> = ["low", "medium", "high", "urgent"];

function statusVariant(status: BoardTaskStatus) {
  switch (status) {
    case "done":
      return "success" as const;
    case "in_progress":
      return "info" as const;
    case "blocked":
      return "error" as const;
    case "open":
      return "warning" as const;
    default:
      return "outline" as const;
  }
}

function statusLabel(status: BoardTaskStatus, gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "backlog":
      return gt("Backlog");
    case "open":
      return gt("Open", { $context: "task status" });
    case "in_progress":
      return gt("In progress");
    case "blocked":
      return gt("Blocked");
    case "done":
      return gt("Done");
    case "cancelled":
      return gt("Cancelled");
  }
}

export function SwarmTasksPanel({
  tasks,
  comments,
  chats,
  locks = [],
  onCreateTask,
  onUpdateTask,
  onAddComment,
  onOpenChat,
  cwd,
  environmentId,
  threadRef,
}: {
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly comments: ReadonlyArray<BoardTaskComment>;
  readonly chats: ReadonlyArray<SwarmChatSummary>;
  readonly locks?: ReadonlyArray<BoardResourceLock>;
  readonly onCreateTask: (input: {
    readonly title: string;
    readonly description: string;
    readonly priority: BoardTaskPriority;
  }) => Promise<void>;
  readonly onUpdateTask: (input: {
    readonly taskId: string;
    readonly status?: BoardTaskStatus | undefined;
    readonly priority?: BoardTaskPriority | undefined;
  }) => Promise<void>;
  readonly onAddComment: (taskId: string, body: string) => Promise<void>;
  readonly onOpenChat: (threadId: ThreadId) => void;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState<BoardTaskStatus | "all">("in_progress");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newPriority, setNewPriority] = useState<BoardTaskPriority>("medium");
  const [commentBody, setCommentBody] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const chatByThreadId = new Map(chats.map((chat) => [chat.threadId, chat]));
  const doneKeys = new Set(
    tasks.filter((t) => t.status === "done").map((t) => t.key.toUpperCase()),
  );
  const countByStatus = new Map<BoardTaskStatus, number>();
  for (const status of TASK_STATUSES) {
    countByStatus.set(status, 0);
  }
  for (const task of tasks) {
    countByStatus.set(task.status, (countByStatus.get(task.status) ?? 0) + 1);
  }

  const visibleTasks = filter === "all" ? tasks : tasks.filter((t) => t.status === filter);

  const selectedTask = selectedTaskId
    ? (visibleTasks.find((t) => t.id === selectedTaskId) ?? null)
    : null;
  const selectedComments = selectedTask ? comments.filter((c) => c.taskId === selectedTask.id) : [];

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onCreateTask({
        title: trimmed,
        description: newDescription.trim(),
        priority: newPriority,
      });
      setNewTitle("");
      setNewDescription("");
      setComposerOpen(false);
      setSubmitting(false);
    } catch (error) {
      setSubmitting(false);
      throw error;
    }
  };

  const handleComment = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = commentBody.trim();
    if (!selectedTask || !trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onAddComment(selectedTask.id, trimmed);
      setCommentBody("");
      setSubmitting(false);
    } catch (error) {
      setSubmitting(false);
      throw error;
    }
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1" data-swarm-task-tabs>
          {([...TASK_STATUSES, "all"] as const).map((status) => {
            const count = status === "all" ? tasks.length : (countByStatus.get(status) ?? 0);
            const label = status === "all" ? gt("All") : statusLabel(status, gt);
            return (
              <Button
                key={status}
                size="xs"
                variant={filter === status ? "secondary" : "ghost"}
                onClick={() => {
                  setFilter(status);
                  setSelectedTaskId(null);
                }}
              >
                <span>{label}</span>
                <span className="font-mono text-3xs tabular-nums opacity-70">{count}</span>
              </Button>
            );
          })}
        </div>
        <Button size="xs" variant="outline" onClick={() => setComposerOpen((v) => !v)}>
          <PlusIcon className="size-3.5" />
          {gt("New task")}
        </Button>
      </div>

      {composerOpen ? (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-2 rounded-lg border border-border/70 bg-card/50 p-3"
        >
          <div className="flex flex-wrap gap-2">
            <Input
              size="sm"
              className="flex-1"
              placeholder={gt("Task title")}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <Select
              value={newPriority}
              onValueChange={(value) => {
                if (value) setNewPriority(value as BoardTaskPriority);
              }}
            >
              <SelectTrigger size="sm" className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {TASK_PRIORITIES.map((priority) => (
                  <SelectItem key={priority} value={priority}>
                    {priority}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <Textarea
            rows={2}
            placeholder={gt("Optional description & acceptance criteria")}
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="xs" variant="ghost" onClick={() => setComposerOpen(false)}>
              {gt("Cancel")}
            </Button>
            <Button type="submit" size="xs" disabled={!newTitle.trim() || submitting}>
              {gt("Create task")}
            </Button>
          </div>
        </form>
      ) : null}

      {locks.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-2xs text-muted-foreground">
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <LockIcon className="size-3 shrink-0" />
            {gt("Locks")}
          </span>
          {locks.map((lock) => (
            <span
              key={lock.resource}
              className="inline-flex min-w-0 max-w-full items-center gap-1 rounded border border-border/60 bg-background/60 px-1.5 py-0.5"
            >
              <span className="truncate font-mono text-foreground">{lock.resource}</span>
              <span className="truncate">· {lock.holderLabel}</span>
              {lock.waiters.length > 0 ? (
                <span className="shrink-0 text-warning-foreground">
                  {gt("+{count} waiting", { count: lock.waiters.length })}
                </span>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      <div
        className={`grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3 ${
          selectedTask ? "lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]" : ""
        }`}
      >
        <div className="min-w-0 space-y-1.5 overflow-y-auto overflow-x-hidden pr-1">
          {visibleTasks.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
              {gt("No tasks match this filter.")}
            </div>
          ) : (
            visibleTasks.map((task) => {
              const isSelected = selectedTask?.id === task.id;
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() =>
                    setSelectedTaskId((current) => (current === task.id ? null : task.id))
                  }
                  className={`flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                    isSelected
                      ? "border-primary/60 bg-accent/50"
                      : "border-border/60 bg-card/40 hover:border-border hover:bg-accent/40"
                  }`}
                >
                  <div className="flex w-full min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                        {task.key}
                      </span>
                      <span className="truncate text-xs font-medium text-foreground">
                        {task.title}
                      </span>
                    </div>
                    <Badge variant={statusVariant(task.status)} size="sm" className="shrink-0">
                      {statusLabel(task.status, gt)}
                    </Badge>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    <span>{task.priority}</span>
                    {task.branchName ? (
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                        <GitBranchIcon className="size-3 shrink-0" />
                        <span className="truncate">{task.branchName}</span>
                      </span>
                    ) : null}
                    {task.blockedBy?.map((dep) => {
                      const resolved = doneKeys.has(dep.toUpperCase());
                      return (
                        <Badge key={dep} variant={resolved ? "outline" : "warning"} size="sm">
                          <span className={resolved ? "line-through opacity-65" : undefined}>
                            {gt("after {key}", { key: dep })}
                          </span>
                        </Badge>
                      );
                    })}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {selectedTask ? (
          <div
            data-swarm-task-details
            className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-card/40 p-3"
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2.5">
              <span className="font-mono text-xs text-muted-foreground">{selectedTask.key}</span>
              <div className="flex items-center gap-1.5">
                <Select
                  value={selectedTask.status}
                  onValueChange={(value) => {
                    if (value) {
                      void onUpdateTask({
                        taskId: selectedTask.id,
                        status: value as BoardTaskStatus,
                      });
                    }
                  }}
                >
                  <SelectTrigger size="sm" className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {TASK_STATUSES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {statusLabel(s, gt)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Select
                  value={selectedTask.priority}
                  onValueChange={(value) => {
                    if (value) {
                      void onUpdateTask({
                        taskId: selectedTask.id,
                        priority: value as BoardTaskPriority,
                      });
                    }
                  }}
                >
                  <SelectTrigger size="sm" className="w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {TASK_PRIORITIES.map((p) => (
                      <SelectItem key={p} value={p}>
                        {p}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt("Close task details")}
                  onClick={() => setSelectedTaskId(null)}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
            </div>

            <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden py-2.5">
              <div className="space-y-2 border-b border-border/50 pb-3">
                <h3 className="text-sm font-medium wrap-anywhere text-foreground">
                  {selectedTask.title}
                </h3>
                {selectedTask.description ? (
                  <SwarmMarkdown
                    text={selectedTask.description}
                    cwd={cwd}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    className="text-muted-foreground"
                  />
                ) : null}
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                  {selectedTask.assigneeThreadId ? (
                    <Button
                      size="xs"
                      variant="outline"
                      className="min-w-0 max-w-full"
                      onClick={() => onOpenChat(selectedTask.assigneeThreadId!)}
                    >
                      <span className="truncate">
                        {chatByThreadId.get(selectedTask.assigneeThreadId)?.title ??
                          selectedTask.assigneeThreadId}
                      </span>
                    </Button>
                  ) : (
                    <span>{gt("Unassigned")}</span>
                  )}
                  {selectedTask.leaseExpiresAt ? (
                    <span>
                      {gt("Lease until {time}", {
                        time: new Date(selectedTask.leaseExpiresAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        }),
                      })}
                    </span>
                  ) : null}
                  {selectedTask.blockedBy?.map((dep) => {
                    const resolved = doneKeys.has(dep.toUpperCase());
                    return (
                      <Badge key={dep} variant={resolved ? "outline" : "warning"} size="sm">
                        <span className={resolved ? "line-through opacity-65" : undefined}>
                          {gt("after {key}", { key: dep })}
                        </span>
                      </Badge>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                {selectedComments.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{gt("No comments yet.")}</p>
                ) : (
                  selectedComments.map((comment) => (
                    <div key={comment.id} className="min-w-0 rounded-md bg-muted/30 p-2 text-xs">
                      <div className="mb-1 flex min-w-0 items-center justify-between gap-2 text-2xs text-muted-foreground">
                        <span className="truncate font-medium text-foreground">
                          {comment.authorLabel}
                        </span>
                        <span className="shrink-0">
                          {new Date(comment.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <SwarmMarkdown
                        text={comment.body}
                        cwd={cwd}
                        environmentId={environmentId}
                        threadRef={threadRef}
                      />
                    </div>
                  ))
                )}
              </div>
            </div>

            <form
              onSubmit={(e) => void handleComment(e)}
              className="flex shrink-0 gap-2 border-t border-border/50 pt-2"
            >
              <Input
                size="sm"
                className="flex-1"
                placeholder={gt("Comment on task (wakes assignee)…")}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                aria-label={gt("Add comment")}
                disabled={!commentBody.trim() || submitting}
              >
                <SendIcon className="size-3.5" />
              </Button>
            </form>
          </div>
        ) : null}
      </div>
    </div>
  );
}
