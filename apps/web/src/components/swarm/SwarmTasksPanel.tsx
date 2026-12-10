import {
  compareBoardTaskPriority,
  type BoardResourceLock,
  type BoardTask,
  type BoardTaskComment,
  type BoardTaskPriority,
  type BoardTaskStatus,
  type EnvironmentId,
  type ScopedThreadRef,
  type SwarmChatSummary,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon, GitBranchIcon, LockIcon, PlusIcon, SendIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SwarmMarkdown } from "./SwarmMarkdown";

const TASK_STATUSES: ReadonlyArray<BoardTaskStatus> = [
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
    case "open":
      return gt({ context: "task status" })`Open`;
    case "in_progress":
      return gt`In progress`;
    case "blocked":
      return gt`Blocked`;
    case "done":
      return gt`Done`;
    case "cancelled":
      return gt`Cancelled`;
  }
}

function priorityLabel(priority: BoardTaskPriority, gt: ReturnType<typeof useGT>): string {
  switch (priority) {
    case "urgent":
      return gt`Urgent`;
    case "high":
      return gt`High`;
    case "medium":
      return gt`Medium`;
    case "low":
      return gt`Low`;
  }
}

function TaskPriorityIcon({ priority }: { readonly priority: BoardTaskPriority }) {
  if (priority === "urgent") {
    return (
      <svg viewBox="0 0 14 14" className="size-3.5 shrink-0 text-destructive" aria-hidden="true">
        <rect x="1" y="1" width="12" height="12" rx="2.5" fill="currentColor" />
        <rect x="6.25" y="3.2" width="1.5" height="4.8" rx="0.75" fill="var(--background)" />
        <circle cx="7" cy="10.1" r="0.9" fill="var(--background)" />
      </svg>
    );
  }
  const activeBars = priority === "high" ? 3 : priority === "medium" ? 2 : 1;
  const colorClass =
    priority === "high"
      ? "text-warning"
      : priority === "medium"
        ? "text-foreground/80"
        : "text-muted-foreground";
  return (
    <svg viewBox="0 0 14 14" className={`size-3.5 shrink-0 ${colorClass}`} aria-hidden="true">
      <rect x="1.5" y="8" width="2.4" height="4.5" rx="0.8" fill="currentColor" />
      <rect
        x="5.8"
        y="5"
        width="2.4"
        height="7.5"
        rx="0.8"
        fill="currentColor"
        opacity={activeBars >= 2 ? 1 : 0.25}
      />
      <rect
        x="10.1"
        y="2"
        width="2.4"
        height="10.5"
        rx="0.8"
        fill="currentColor"
        opacity={activeBars >= 3 ? 1 : 0.25}
      />
    </svg>
  );
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function SwarmTasksPanel({
  tasks,
  comments,
  chats,
  locks = [],
  filter: controlledFilter,
  onFilterChange,
  selectedTaskId: controlledSelectedTaskId,
  onSelectTaskId,
  isCompact = false,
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
  readonly filter?: BoardTaskStatus | "all" | undefined;
  readonly onFilterChange?: ((next: BoardTaskStatus | "all") => void) | undefined;
  readonly selectedTaskId?: string | null | undefined;
  readonly onSelectTaskId?: ((taskId: string | null) => void) | undefined;
  readonly isCompact?: boolean | undefined;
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
  const [uncontrolledFilter, setUncontrolledFilter] = useState<BoardTaskStatus | "all">(
    "in_progress",
  );
  const [uncontrolledSelectedTaskId, setUncontrolledSelectedTaskId] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newPriority, setNewPriority] = useState<BoardTaskPriority>("medium");
  const [commentBody, setCommentBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [exitingTask, setExitingTask] = useState<BoardTask | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const compactDetailsRef = useRef<HTMLDivElement | null>(null);

  const rawFilter = controlledFilter ?? uncontrolledFilter;
  const filter: BoardTaskStatus | "all" =
    rawFilter === "all" || TASK_STATUSES.includes(rawFilter) ? rawFilter : "open";
  const selectedTaskId =
    controlledSelectedTaskId !== undefined ? controlledSelectedTaskId : uncontrolledSelectedTaskId;

  const setFilter = (next: BoardTaskStatus | "all") => {
    if (onFilterChange) onFilterChange(next);
    else setUncontrolledFilter(next);
  };

  const setSelectedTaskId = (next: string | null) => {
    if (onSelectTaskId) onSelectTaskId(next);
    else setUncontrolledSelectedTaskId(next);
  };

  const chatByThreadId = new Map(chats.map((chat) => [chat.threadId, chat]));
  const doneKeys = new Set<string>();
  const countByStatus = new Map<BoardTaskStatus, number>();
  for (const status of TASK_STATUSES) {
    countByStatus.set(status, 0);
  }
  const visibleTasks: BoardTask[] = [];
  for (const task of tasks) {
    countByStatus.set(task.status, (countByStatus.get(task.status) ?? 0) + 1);
    if (task.status === "done") {
      doneKeys.add(task.key.toUpperCase());
    }
    if (filter === "all" || task.status === filter) {
      visibleTasks.push(task);
    }
  }
  if (filter === "open") {
    visibleTasks.sort((left, right) => compareBoardTaskPriority(left.priority, right.priority));
  }

  const selectedIndex = selectedTaskId
    ? visibleTasks.findIndex((t) => t.id === selectedTaskId)
    : -1;
  const selectedTask = selectedIndex >= 0 ? (visibleTasks[selectedIndex] ?? null) : null;
  const openTaskId = selectedTask?.id ?? null;
  const displayTask = selectedTask ?? exitingTask;
  const isDetailsOpen = selectedTask !== null;
  const selectedComments = displayTask ? comments.filter((c) => c.taskId === displayTask.id) : [];

  const selectTask = (nextId: string | null, restoreFocus = false) => {
    const previousTaskId = selectedTask?.id ?? null;
    if (nextId === null && selectedTask) {
      setExitingTask(selectedTask);
    } else if (nextId !== null) {
      setExitingTask(null);
    }
    setSelectedTaskId(nextId);
    if (restoreFocus) {
      const focusTarget = () => {
        const previousRow =
          previousTaskId && listRef.current
            ? listRef.current.querySelector<HTMLElement>(
                `[data-swarm-task-id="${CSS.escape(previousTaskId)}"]`,
              )
            : null;
        if (previousRow && !previousRow.closest("[inert]")) {
          previousRow.focus({ preventScroll: true });
        } else {
          panelRef.current?.focus({ preventScroll: true });
        }
      };
      focusTarget();
      if (isCompact) {
        window.requestAnimationFrame(focusTarget);
      }
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into the compact full-screen task details overlay only when it opens or the selected task ID changes
  useEffect(() => {
    if (!isCompact || !openTaskId) return;
    compactDetailsRef.current?.focus({ preventScroll: true });
  }, [isCompact, openTaskId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the outgoing task details card if CSS transitionend does not fire (e.g. reduced motion)
  useEffect(() => {
    if (!exitingTask || selectedTask !== null) return;
    const timer = window.setTimeout(() => setExitingTask(null), 220);
    return () => window.clearTimeout(timer);
  }, [exitingTask, selectedTask]);

  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (isEditableEventTarget(event.target)) {
      return;
    }
    if (event.key === "Escape") {
      if (composerOpen) {
        event.preventDefault();
        event.stopPropagation();
        setComposerOpen(false);
        return;
      }
      if (selectedTask) {
        event.preventDefault();
        event.stopPropagation();
        selectTask(null, true);
      }
      return;
    }
    if (visibleTasks.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      const nextIndex =
        selectedIndex < 0 ? 0 : Math.min(visibleTasks.length - 1, selectedIndex + 1);
      const nextTask = visibleTasks[nextIndex];
      if (nextTask) {
        selectTask(nextTask.id);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const nextIndex =
        selectedIndex < 0 ? visibleTasks.length - 1 : Math.max(0, selectedIndex - 1);
      const nextTask = visibleTasks[nextIndex];
      if (nextTask) {
        selectTask(nextTask.id);
      }
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the keyboard-selected task row into view inside the list container
  useEffect(() => {
    if (!openTaskId) return;
    const listEl = listRef.current;
    if (!listEl) return;
    const row = listEl.querySelector<HTMLElement>(
      `[data-swarm-task-id="${CSS.escape(openTaskId)}"]`,
    );
    row?.scrollIntoView({ block: "nearest" });
  }, [listRef, openTaskId]);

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

  const renderDetailsCard = (task: BoardTask, open: boolean) => (
    <div
      data-swarm-task-details={open ? "" : undefined}
      data-swarm-task-details-exiting={!open ? "" : undefined}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-card/40 p-3 transition-[opacity,transform] duration-200 ease-out starting:translate-x-2 starting:opacity-0"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2.5">
        <div className="flex items-center gap-2">
          {isCompact ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => selectTask(null, true)}>
              <ArrowLeftIcon className="size-3.5" />
              {gt`Back`}
            </Button>
          ) : null}
          <span className="font-mono text-xs text-muted-foreground">{task.key}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Select
            value={task.status}
            onValueChange={(value) => {
              if (value) {
                void onUpdateTask({
                  taskId: task.id,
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
            value={task.priority}
            onValueChange={(value) => {
              if (value) {
                void onUpdateTask({
                  taskId: task.id,
                  priority: value as BoardTaskPriority,
                });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {TASK_PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  <span className="inline-flex items-center gap-1.5">
                    <TaskPriorityIcon priority={p} />
                    {priorityLabel(p, gt)}
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {!isCompact ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Close task details`}
              onClick={() => selectTask(null, true)}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden py-2.5">
        <div className="space-y-2 border-b border-border/50 pb-3">
          <h3 className="text-sm font-medium wrap-anywhere text-foreground">{task.title}</h3>
          {task.description ? (
            <SwarmMarkdown
              text={task.description}
              cwd={cwd}
              environmentId={environmentId}
              threadRef={threadRef}
              className="text-muted-foreground"
            />
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-2xs text-muted-foreground">
            {task.assigneeThreadId ? (
              <Button
                size="xs"
                variant="outline"
                className="min-w-0 max-w-full"
                onClick={() => onOpenChat(task.assigneeThreadId!)}
              >
                <span className="truncate">
                  {chatByThreadId.get(task.assigneeThreadId)?.title ?? task.assigneeThreadId}
                </span>
              </Button>
            ) : (
              <span>{gt`Unassigned`}</span>
            )}
            {task.branchName ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono">
                <GitBranchIcon className="size-3 shrink-0" />
                <span className="truncate">{task.branchName}</span>
              </span>
            ) : null}
            {task.leaseExpiresAt ? (
              <span>
                {gt`Lease until ${{
                  time: new Date(task.leaseExpiresAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  }),
                }}`}
              </span>
            ) : null}
            {task.blockedBy?.map((dep) => {
              const resolved = doneKeys.has(dep.toUpperCase());
              return (
                <Badge key={dep} variant={resolved ? "outline" : "warning"} size="sm">
                  <span className={resolved ? "line-through opacity-65" : undefined}>
                    {gt`after ${{ key: dep }}`}
                  </span>
                </Badge>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          {selectedComments.length === 0 ? (
            <p className="text-xs text-muted-foreground">{gt`No comments yet.`}</p>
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
          placeholder={gt`Comment on task (wakes assignee)…`}
          value={commentBody}
          onChange={(e) => setCommentBody(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          aria-label={gt`Add comment`}
          disabled={!commentBody.trim() || submitting}
        >
          <SendIcon className="size-3.5" />
        </Button>
      </form>
    </div>
  );

  const renderTaskList = () => (
    <div ref={listRef} className="min-w-0 space-y-1 overflow-y-auto overflow-x-hidden pr-0.5">
      {visibleTasks.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          {gt`No tasks match this filter.`}
        </div>
      ) : (
        visibleTasks.map((task) => {
          const isSelected = selectedTask?.id === task.id;
          return (
            <button
              key={task.id}
              type="button"
              data-swarm-task-id={task.id}
              data-selected={isSelected ? "true" : undefined}
              onClick={() => selectTask(isSelected ? null : task.id)}
              className={`flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                isSelected
                  ? "border-primary/60 bg-accent/60"
                  : "border-border/60 bg-card/40 hover:border-border hover:bg-accent/40"
              }`}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      className="inline-flex shrink-0 items-center"
                      data-swarm-task-priority={task.priority}
                    />
                  }
                >
                  <TaskPriorityIcon priority={task.priority} />
                </TooltipTrigger>
                <TooltipPopup>{priorityLabel(task.priority, gt)}</TooltipPopup>
              </Tooltip>
              <span className="shrink-0 font-mono text-2xs text-muted-foreground">{task.key}</span>
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                {task.title}
              </span>
              {!isCompact && task.blockedBy && task.blockedBy.length > 0 ? (
                <span className="inline-flex shrink-0 items-center gap-1">
                  {task.blockedBy.slice(0, 2).map((dep) => {
                    const resolved = doneKeys.has(dep.toUpperCase());
                    return (
                      <Badge key={dep} variant={resolved ? "outline" : "warning"} size="sm">
                        <span className={resolved ? "line-through opacity-65" : undefined}>
                          {gt`after ${{ key: dep }}`}
                        </span>
                      </Badge>
                    );
                  })}
                  {task.blockedBy.length > 2 ? (
                    <span className="font-mono text-3xs text-muted-foreground">
                      +{task.blockedBy.length - 2}
                    </span>
                  ) : null}
                </span>
              ) : null}
              {!isCompact && task.branchName ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="inline-flex shrink-0 items-center text-muted-foreground" />
                    }
                  >
                    <GitBranchIcon className="size-3" />
                  </TooltipTrigger>
                  <TooltipPopup variant="code">{task.branchName}</TooltipPopup>
                </Tooltip>
              ) : null}
              <Badge variant={statusVariant(task.status)} size="sm" className="shrink-0">
                {statusLabel(task.status, gt)}
              </Badge>
            </button>
          );
        })
      )}
    </div>
  );

  const compactOverlayActive = isCompact && isDetailsOpen;

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
      data-swarm-tasks-panel
      className="relative flex h-full min-h-0 min-w-0 flex-col focus:outline-none"
    >
      <div
        aria-hidden={compactOverlayActive || undefined}
        inert={compactOverlayActive || undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-foreground">{gt`Tasks`}</h3>
            <p className="text-xs text-muted-foreground">
              {gt`Track swarm tasks, priorities, and dependencies.`}
            </p>
          </div>
          <Button size="xs" variant="outline" onClick={() => setComposerOpen((v) => !v)}>
            <PlusIcon className="size-3.5" />
            {gt`New task`}
          </Button>
        </div>

        <ToggleGroup
          variant="segmented"
          value={[filter]}
          onValueChange={(next) => {
            const value = next[0];
            if (value) {
              setFilter(value as BoardTaskStatus | "all");
              selectTask(null);
            }
          }}
          className="max-w-full flex-wrap"
          data-swarm-task-tabs
        >
          {([...TASK_STATUSES, "all"] as const).map((status) => {
            const count = status === "all" ? tasks.length : (countByStatus.get(status) ?? 0);
            const label = status === "all" ? gt`All` : statusLabel(status, gt);
            return (
              <Toggle key={status} value={status}>
                <span className="inline-flex items-center gap-1.5">
                  <span>{label}</span>
                  <span className="font-mono text-3xs tabular-nums opacity-70">{count}</span>
                </span>
              </Toggle>
            );
          })}
        </ToggleGroup>

        {composerOpen ? (
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="space-y-2 rounded-lg border border-border/70 bg-card/50 p-3"
          >
            <div className="flex flex-wrap gap-2">
              <Input
                size="sm"
                className="flex-1"
                placeholder={gt`Task title`}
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
                      <span className="inline-flex items-center gap-1.5">
                        <TaskPriorityIcon priority={priority} />
                        {priorityLabel(priority, gt)}
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <Textarea
              rows={2}
              placeholder={gt`Optional description & acceptance criteria`}
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setComposerOpen(false)}
              >
                {gt`Cancel`}
              </Button>
              <Button type="submit" size="xs" disabled={!newTitle.trim() || submitting}>
                {gt`Create task`}
              </Button>
            </div>
          </form>
        ) : null}

        {locks.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-2xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-medium text-foreground">
              <LockIcon className="size-3 shrink-0" />
              {gt`Locks`}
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
                    {gt`+${{ count: lock.waiters.length }} waiting`}
                  </span>
                ) : null}
              </span>
            ))}
          </div>
        ) : null}

        {isCompact ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{renderTaskList()}</div>
        ) : (
          <div
            className={`grid min-h-0 min-w-0 flex-1 transition-[grid-template-columns,gap] duration-200 ease-out ${
              isDetailsOpen
                ? "grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] gap-3"
                : "grid-cols-[minmax(0,1fr)_minmax(0,0fr)] gap-0"
            }`}
          >
            {renderTaskList()}
            <div
              onTransitionEnd={(event) => {
                if (!isDetailsOpen && event.target === event.currentTarget) {
                  setExitingTask(null);
                }
              }}
              className={`min-h-0 min-w-0 overflow-hidden transition-[opacity,transform] duration-200 ease-out ${
                isDetailsOpen
                  ? "translate-x-0 opacity-100"
                  : "pointer-events-none translate-x-2 opacity-0"
              }`}
            >
              {displayTask ? renderDetailsCard(displayTask, isDetailsOpen) : null}
            </div>
          </div>
        )}
      </div>

      {isCompact && displayTask ? (
        <div
          ref={compactDetailsRef}
          tabIndex={-1}
          onTransitionEnd={(event) => {
            if (!isDetailsOpen && event.target === event.currentTarget) {
              setExitingTask(null);
            }
          }}
          className={`absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col bg-background transition-[opacity,transform] duration-200 ease-out focus:outline-none starting:translate-x-3 starting:opacity-0 ${
            isDetailsOpen
              ? "translate-x-0 opacity-100"
              : "pointer-events-none translate-x-3 opacity-0"
          }`}
        >
          {renderDetailsCard(displayTask, isDetailsOpen)}
        </div>
      ) : null}
    </div>
  );
}
