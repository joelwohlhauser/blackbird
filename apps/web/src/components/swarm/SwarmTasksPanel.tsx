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
import {
  ArrowDownWideNarrowIcon,
  ArrowLeftIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  LockIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isEditableFocused } from "~/lib/editableFocus";
import { toastManager } from "../ui/toast";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SwarmDetailSplit } from "./SwarmDetailSplit";
import { SwarmFilterTabs } from "./SwarmFilterTabs";
import { SwarmMarkdown } from "./SwarmMarkdown";
import { SwarmMessageTime } from "./SwarmMessageTime";
import { SwarmPageHeader } from "./SwarmPageHeader";

const TASK_STATUSES: ReadonlyArray<BoardTaskStatus> = [
  "open",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
];

const TASK_PRIORITIES: ReadonlyArray<BoardTaskPriority> = ["low", "medium", "high", "urgent"];

const TASK_SORTS = ["board", "newest", "priority"] as const;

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
      <svg
        viewBox="0 0 14 14"
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden="true"
      >
        <rect x="1" y="1" width="12" height="12" rx="2.5" fill="currentColor" />
        <rect x="6.25" y="3.2" width="1.5" height="4.8" rx="0.75" fill="var(--background)" />
        <circle cx="7" cy="10.1" r="0.9" fill="var(--background)" />
      </svg>
    );
  }
  const activeBars = priority === "high" ? 3 : priority === "medium" ? 2 : 1;
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true">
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

function findTaskRow(list: HTMLDivElement | null, taskId: string) {
  return list?.querySelector<HTMLElement>(`[data-swarm-task-id="${CSS.escape(taskId)}"]`);
}

export function SwarmTasksPanel({
  tasks,
  comments,
  chats,
  locks = [],
  filter: rawFilter,
  onFilterChange,
  selectedTaskId,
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
  readonly filter: BoardTaskStatus | "all";
  readonly onFilterChange: (next: BoardTaskStatus | "all") => void;
  readonly selectedTaskId: string | null;
  readonly onSelectTaskId: (taskId: string | null) => void;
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
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<(typeof TASK_SORTS)[number]>("board");
  const searchRef = useRef<HTMLInputElement>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newPriority, setNewPriority] = useState<BoardTaskPriority>("medium");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [exitingTask, setExitingTask] = useState<BoardTask | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const compactDetailsRef = useRef<HTMLDivElement | null>(null);

  const filter: BoardTaskStatus | "all" =
    rawFilter === "all" || TASK_STATUSES.includes(rawFilter) ? rawFilter : "open";
  const chatByThreadId = new Map(chats.map((chat) => [chat.threadId, chat]));
  const sortLabels = {
    board: gt`Board order`,
    newest: gt`Newest first`,
    priority: gt`Priority`,
  };
  const matchesSearch = (task: BoardTask, query: string) => {
    if (!query) return true;
    const worker = task.assigneeThreadId ? chatByThreadId.get(task.assigneeThreadId) : undefined;
    return [task.key, task.title, worker?.workerKey, worker?.title].some((field) =>
      field?.toLowerCase().includes(query),
    );
  };
  const query = search.trim().toLowerCase();
  const doneKeys = new Set<string>();
  const countByStatus: Record<BoardTaskStatus | "all", number> = {
    open: 0,
    in_progress: 0,
    blocked: 0,
    done: 0,
    cancelled: 0,
    all: 0,
  };
  const visibleTasks: BoardTask[] = [];
  for (const task of tasks) {
    if (task.status === "done") {
      doneKeys.add(task.key.toUpperCase());
    }
    if (!matchesSearch(task, query)) continue;
    countByStatus.all += 1;
    countByStatus[task.status] += 1;
    if (filter === "all" || task.status === filter) {
      visibleTasks.push(task);
    }
  }
  if (sort === "priority" || (sort === "board" && filter === "open")) {
    visibleTasks.sort((left, right) => compareBoardTaskPriority(left.priority, right.priority));
  } else if (sort === "newest") {
    visibleTasks.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
  }

  const selectedIndex = selectedTaskId
    ? visibleTasks.findIndex((t) => t.id === selectedTaskId)
    : -1;
  const selectedTask = selectedIndex >= 0 ? (visibleTasks[selectedIndex] ?? null) : null;
  const openTaskId = selectedTask?.id ?? null;
  const displayTask = selectedTask ?? exitingTask;
  const isDetailsOpen = selectedTask !== null;
  const commentBody = displayTask ? (drafts[displayTask.id] ?? "") : "";
  const selectedComments = displayTask ? comments.filter((c) => c.taskId === displayTask.id) : [];

  const selectTask = (nextId: string | null, restoreFocus = false) => {
    const previousTaskId = selectedTask?.id ?? null;
    if (nextId === null && selectedTask) {
      setExitingTask(selectedTask);
    } else if (nextId !== null) {
      setExitingTask(null);
    }
    onSelectTaskId(nextId);
    if (restoreFocus) {
      const focusTarget = () => {
        const previousRow = previousTaskId ? findTaskRow(listRef.current, previousTaskId) : null;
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

  const changeSearch = (next: string) => {
    setSearch(next);
    if (
      selectedTaskId &&
      (!selectedTask || !matchesSearch(selectedTask, next.trim().toLowerCase()))
    ) {
      selectTask(null);
    }
  };

  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (!(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target))
      return;
    const searching = event.target === searchRef.current;
    if (isEditableFocused(event.target) && !searching) return;
    if (searching && event.key === "Escape" && search) {
      event.preventDefault();
      event.stopPropagation();
      changeSearch("");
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
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.target.closest("[aria-haspopup]")) return;
    const lastIndex = visibleTasks.length - 1;
    const nextIndex =
      event.key === "ArrowDown"
        ? Math.min(lastIndex, selectedIndex + 1)
        : selectedIndex < 0
          ? lastIndex
          : Math.max(0, selectedIndex - 1);
    const nextTask = visibleTasks[nextIndex];
    if (!nextTask) return;
    event.preventDefault();
    event.stopPropagation();
    selectTask(nextTask.id);
    if (!isCompact) findTaskRow(listRef.current, nextTask.id)?.focus();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the keyboard-selected task row into view inside the list container
  useEffect(() => {
    if (!openTaskId) return;
    findTaskRow(listRef.current, openTaskId)?.scrollIntoView({ block: "nearest" });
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
    } catch (error) {
      toastManager.add({
        type: "error",
        title: error instanceof Error ? error.message : gt`Something went wrong.`,
      });
    }
    setSubmitting(false);
  };

  const handleComment = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = commentBody.trim();
    if (!selectedTask || !trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onAddComment(selectedTask.id, trimmed);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[selectedTask.id];
        return next;
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: error instanceof Error ? error.message : gt`Something went wrong.`,
      });
    }
    setSubmitting(false);
  };

  const renderAssignee = (assigneeId: ThreadId | null) => {
    if (!assigneeId) return <span className="text-xs text-muted-foreground">{gt`Unassigned`}</span>;
    const assignee = chatByThreadId.get(assigneeId);
    return (
      <button
        type="button"
        data-swarm-task-assignee={assigneeId}
        className="group flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-border bg-background/60 p-2.5 text-left text-xs transition-colors hover:border-foreground/25 hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => onOpenChat(assigneeId)}
      >
        <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-1.5">
            {assignee?.workerKey && (
              <Badge size="sm" variant="info">
                <span className="font-mono">{assignee.workerKey}</span>
              </Badge>
            )}
            <span className="font-medium text-foreground group-hover:underline">{gt`Open chat`}</span>
          </span>
          <span className="block truncate text-muted-foreground">
            {assignee?.title ?? assigneeId}
          </span>
        </span>
        <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
      </button>
    );
  };

  const openLockedTask = (task: BoardTask) => {
    if (!matchesSearch(task, query)) setSearch("");
    if (filter !== "all" && filter !== task.status) onFilterChange(task.status);
    selectTask(task.id);
  };

  const renderDetails = (task: BoardTask, open: boolean) => (
    <div
      data-swarm-task-details={open ? "" : undefined}
      data-swarm-task-details-exiting={!open ? "" : undefined}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card/70 p-3 transition-[opacity,transform] duration-200 ease-out starting:translate-x-2 starting:opacity-0"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
        <div className="flex items-center gap-2">
          {isCompact ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => selectTask(null, true)}>
              <ArrowLeftIcon className="size-3.5" />
              {gt`Back`}
            </Button>
          ) : null}
          <span className="font-mono text-xs text-muted-foreground">{task.key}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Select<BoardTaskStatus>
            value={task.status}
            onValueChange={(value) => {
              if (value) {
                void onUpdateTask({
                  taskId: task.id,
                  status: value,
                });
              }
            }}
          >
            <SelectTrigger size="compact" variant="ghost" aria-label={gt`Task status`}>
              <SelectValue>{statusLabel(task.status, gt)}</SelectValue>
            </SelectTrigger>
            <SelectPopup matchTriggerWidth={false}>
              {TASK_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {statusLabel(s, gt)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Select<BoardTaskPriority>
            value={task.priority}
            onValueChange={(value) => {
              if (value) {
                void onUpdateTask({
                  taskId: task.id,
                  priority: value,
                });
              }
            }}
          >
            <SelectTrigger size="compact" variant="ghost" aria-label={gt`Priority`}>
              <TaskPriorityIcon priority={task.priority} />
              <SelectValue>{priorityLabel(task.priority, gt)}</SelectValue>
            </SelectTrigger>
            <SelectPopup matchTriggerWidth={false}>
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
          {renderAssignee(task.assigneeThreadId)}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground empty:hidden">
            {task.branchName ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono">
                <GitBranchIcon className="size-3 shrink-0" />
                <span className="wrap-anywhere">{task.branchName}</span>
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
          {task.description ? (
            <SwarmMarkdown
              text={task.description}
              cwd={cwd}
              environmentId={environmentId}
              threadRef={threadRef}
              className="text-muted-foreground"
            />
          ) : null}
        </div>

        <div className="space-y-3">
          {selectedComments.length === 0 ? (
            <p className="text-xs text-muted-foreground">{gt`No comments yet.`}</p>
          ) : (
            selectedComments.map((comment) => (
              <div key={comment.id} className="min-w-0 text-xs">
                <div className="mb-1 flex min-w-0 flex-wrap items-center justify-between gap-x-2 text-2xs text-muted-foreground">
                  <span className="truncate font-medium text-foreground">
                    {comment.authorLabel}
                  </span>
                  <SwarmMessageTime createdAt={comment.createdAt} />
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
          aria-label={gt`Add comment`}
          placeholder={gt`Add comment`}
          value={commentBody}
          readOnly={submitting}
          onChange={(e) => {
            const body = e.target.value;
            setDrafts((prev) => ({ ...prev, [task.id]: body }));
          }}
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
    <div ref={listRef} data-swarm-task-list className="min-w-0 overflow-y-auto overflow-x-hidden">
      {visibleTasks.length === 0 ? (
        <p role="status" className="p-6 text-center text-xs text-muted-foreground">
          {tasks.length === 0 ? gt`No tasks yet.` : gt`No tasks match this filter.`}
        </p>
      ) : (
        <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] gap-x-2 gap-y-1.5">
          {visibleTasks.map((task) => {
            const isSelected = selectedTask?.id === task.id;
            const assignee = task.assigneeThreadId
              ? chatByThreadId.get(task.assigneeThreadId)
              : undefined;
            return (
              <button
                key={task.id}
                type="button"
                data-swarm-task-id={task.id}
                data-selected={isSelected ? "true" : undefined}
                onClick={() => selectTask(isSelected ? null : task.id)}
                aria-expanded={isSelected}
                className="col-span-full grid min-h-10 cursor-pointer grid-cols-subgrid items-center rounded-lg border border-border/75 bg-card/60 px-2.5 py-2 text-left transition-colors hover:border-foreground/20 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-selected:border-info/55 data-selected:bg-info/10"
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
                    <span className="sr-only">{priorityLabel(task.priority, gt)}</span>
                  </TooltipTrigger>
                  <TooltipPopup>{priorityLabel(task.priority, gt)}</TooltipPopup>
                </Tooltip>
                <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                  {task.key}
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 flex-1 basis-32 truncate text-xs font-medium text-foreground">
                    {task.title}
                  </span>
                  {!isCompact && task.blockedBy && task.blockedBy.length > 0 ? (
                    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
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
                </span>
                {filter === "all" ? (
                  <Badge
                    variant={statusVariant(task.status)}
                    size="sm"
                    className="justify-self-end"
                  >
                    {statusLabel(task.status, gt)}
                  </Badge>
                ) : (
                  <span className="max-w-24 truncate text-right text-2xs text-muted-foreground">
                    {assignee?.workerKey ? (
                      <Badge size="sm" variant="info">
                        <span className="font-mono">{assignee.workerKey}</span>
                      </Badge>
                    ) : (
                      (assignee?.title ?? task.assigneeThreadId ?? gt`Unassigned`)
                    )}
                  </span>
                )}
              </button>
            );
          })}
        </div>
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
      className="@container relative flex h-full min-h-0 min-w-0 flex-col focus:outline-none"
    >
      <div
        aria-hidden={compactOverlayActive || undefined}
        inert={compactOverlayActive || undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3"
      >
        <SwarmPageHeader title={gt`Tasks`} description={gt`Search by task ID, title or agent.`}>
          <div className="order-last mt-2 w-full @lg:order-none @lg:mt-0 @lg:w-52">
            <InputGroup>
              <InputGroupAddon>
                <SearchIcon className="size-3.5 text-muted-foreground" />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchRef}
                type="search"
                size="compact"
                aria-label={gt`Search tasks`}
                placeholder={gt`Search tasks`}
                value={search}
                onChange={(event) => changeSearch(event.target.value)}
              />
              {search ? (
                <InputGroupAddon align="inline-end" inset="pill">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Clear search`}
                    onClick={() => {
                      changeSearch("");
                      searchRef.current?.focus();
                    }}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Menu>
              <MenuTrigger
                render={<Button size="compact" variant="ghost-muted" />}
                aria-label={gt`Sort tasks`}
              >
                <ArrowDownWideNarrowIcon />
                {sort === "board"
                  ? gt({ context: "verb, button that sorts a list" })`Sort`
                  : sortLabels[sort]}
              </MenuTrigger>
              <MenuPopup align="end" width="content">
                <MenuRadioGroup value={sort} onValueChange={setSort}>
                  {TASK_SORTS.map((value) => (
                    <MenuRadioItem key={value} value={value}>
                      {sortLabels[value]}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
            <Button
              size="compact"
              variant="outline"
              aria-expanded={composerOpen}
              onClick={() => setComposerOpen((v) => !v)}
            >
              <PlusIcon />
              {gt`New task`}
            </Button>
          </div>
        </SwarmPageHeader>
        <SwarmFilterTabs
          data-swarm-task-tabs
          label={gt`Task status`}
          value={filter}
          onChange={(next) => {
            onFilterChange(next);
            selectTask(null);
          }}
          options={([...TASK_STATUSES, "all"] as const).map((status) => ({
            value: status,
            label: status === "all" ? gt`All` : statusLabel(status, gt),
            count: countByStatus[status],
          }))}
        />

        {composerOpen ? (
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="space-y-2 rounded-lg border border-border bg-card/70 p-3"
          >
            <div className="flex flex-wrap gap-2">
              <Input
                size="sm"
                className="flex-1"
                placeholder={gt`Task title`}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <Select<BoardTaskPriority>
                value={newPriority}
                onValueChange={(value) => {
                  if (value) setNewPriority(value);
                }}
              >
                <SelectTrigger size="sm" className="w-32" aria-label={gt`Priority`}>
                  <SelectValue>{priorityLabel(newPriority, gt)}</SelectValue>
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

        {locks.length > 0 && (
          <section className="max-h-36 shrink-0 overflow-y-auto rounded-lg border border-border bg-card/60 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-1">
              <h4 className="inline-flex items-center gap-1.5 font-medium">
                <LockIcon className="size-3.5" />
                {gt`Resource locks`}
              </h4>
              <span className="text-2xs text-muted-foreground">{gt`Other agents wait until the holder releases the resource.`}</span>
            </div>
            <div className="divide-y divide-border/50">
              {locks.map((lock) => {
                const holder = chatByThreadId.get(lock.holderThreadId);
                const assigned = tasks.filter(
                  (task) =>
                    task.assigneeThreadId === lock.holderThreadId &&
                    task.status !== "done" &&
                    task.status !== "cancelled",
                );
                return (
                  <div
                    key={lock.resource}
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1 last:pb-0"
                  >
                    <span className="min-w-0 font-mono wrap-anywhere">{lock.resource}</span>
                    <span className="text-muted-foreground">{gt`Held by`}</span>
                    <Button
                      variant="link"
                      size="xs"
                      className="min-w-0 max-w-full"
                      onClick={() => onOpenChat(lock.holderThreadId)}
                    >
                      <MessageSquareIcon />
                      <span className="truncate">{holder?.workerKey ?? lock.holderLabel}</span>
                    </Button>
                    {assigned.map((task) => (
                      <Tooltip key={task.id}>
                        <TooltipTrigger
                          render={
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => openLockedTask(task)}
                            />
                          }
                        >
                          {task.key}
                        </TooltipTrigger>
                        <TooltipPopup>{task.title}</TooltipPopup>
                      </Tooltip>
                    ))}
                    {lock.waiters.length > 0 && (
                      <Menu>
                        <MenuTrigger
                          render={<Button size="xs" variant="ghost-muted" className="ml-auto" />}
                        >
                          {gt`+${{ count: lock.waiters.length }} waiting`}
                        </MenuTrigger>
                        <MenuPopup align="end">
                          {lock.waiters.map((waiter) => (
                            <MenuItem
                              key={waiter.threadId}
                              onClick={() => onOpenChat(waiter.threadId)}
                            >
                              <MessageSquareIcon />
                              <span className="truncate">{waiter.label}</span>
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {isCompact ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{renderTaskList()}</div>
        ) : (
          <SwarmDetailSplit
            open={isDetailsOpen}
            onClosed={() => setExitingTask(null)}
            detail={displayTask ? renderDetails(displayTask, isDetailsOpen) : null}
          >
            {renderTaskList()}
          </SwarmDetailSplit>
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
          {renderDetails(displayTask, isDetailsOpen)}
        </div>
      ) : null}
    </div>
  );
}
