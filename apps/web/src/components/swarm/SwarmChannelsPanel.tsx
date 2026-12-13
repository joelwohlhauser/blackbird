import type {
  BoardChannel,
  BoardGetThreadResult,
  BoardMessage,
  BoardThreadCursor,
  EnvironmentId,
  IsoDateTime,
  ScopedThreadRef,
  SwarmStatus,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CompassIcon,
  HashIcon,
  MessageSquareIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { isEditableFocused } from "~/lib/editableFocus";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp, formatRelativeTimeLabel } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SwarmDetailSplit } from "./SwarmDetailSplit";
import { SwarmMarkdown } from "./SwarmMarkdown";

interface MessageDraft {
  readonly body: string;
  readonly status: "idle" | "posting" | "failed";
}

const CHANNEL_PAGE_SIZE = 50;

export function SwarmChannelsPanel({
  channel,
  swarmStatus,
  messages,
  onPostMessage,
  onLoadThread,
  openThreadMessageId,
  onOpenThreadMessageIdChange,
  isCompact = false,
  cwd,
  environmentId,
  threadRef,
}: {
  readonly channel: BoardChannel | null;
  readonly swarmStatus: SwarmStatus;
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly onPostMessage: (input: {
    readonly channelId: string;
    readonly body: string;
    readonly parentMessageId?: string | null | undefined;
  }) => Promise<void>;
  readonly onLoadThread?:
    | ((
        parentMessageId: string,
        options?: {
          readonly afterIso?: IsoDateTime | undefined;
          readonly afterMessageId?: string | undefined;
          readonly afterSeq?: number | undefined;
        },
      ) => Promise<BoardGetThreadResult | null>)
    | undefined;
  readonly openThreadMessageId: string | null;
  readonly onOpenThreadMessageIdChange: (messageId: string | null) => void;
  readonly isCompact?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const composerId = useId();
  const [drafts, setDrafts] = useState<Readonly<Record<string, MessageDraft>>>({});
  const [exitingParent, setExitingParent] = useState<BoardMessage | null>(null);
  const [loadedThreads, setLoadedThreads] = useState<
    Readonly<Record<string, BoardGetThreadResult>>
  >({});
  const [loadingMoreThreadId, setLoadingMoreThreadId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const threadMessagesRef = useRef<HTMLDivElement | null>(null);
  const threadDrawerRef = useRef<HTMLDivElement | null>(null);
  const threadTriggerRef = useRef<HTMLButtonElement | null>(null);
  const stickToBottomRef = useRef(true);
  const prevChannelIdRef = useRef<string | null>(null);
  const [feedWindow, setFeedWindow] = useState<{
    readonly channelId: string | null;
    readonly oldestCreatedAt: string | null;
  }>({ channelId: null, oldestCreatedAt: null });
  const olderLoadAnchorRef = useRef<{ readonly scrollTop: number; readonly scrollHeight: number }>(
    null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps relative "Last reply" timestamps fresh
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const setThreadId = (nextId: string | null) => {
    if (nextId === null && selectedParent) {
      setExitingParent(selectedParent);
    } else if (nextId !== null) {
      setExitingParent(null);
    }
    onOpenThreadMessageIdChange(nextId);
  };

  const channelId = channel?.id ?? null;
  const channelMessages = channel ? messages.filter((msg) => msg.channelId === channel.id) : [];

  const topLevelMessages: Array<BoardMessage> = [];
  const repliesByParentId = new Map<string, Array<BoardMessage>>();
  for (const msg of channelMessages) {
    if (msg.parentMessageId === null) {
      topLevelMessages.push(msg);
    } else {
      const existing = repliesByParentId.get(msg.parentMessageId);
      if (existing) existing.push(msg);
      else repliesByParentId.set(msg.parentMessageId, [msg]);
    }
  }

  const anchor = feedWindow.channelId === channelId ? feedWindow.oldestCreatedAt : null;
  const anchoredStart =
    anchor === null ? -1 : topLevelMessages.findIndex((msg) => msg.createdAt >= anchor);
  const feedStart =
    anchoredStart >= 0 ? anchoredStart : Math.max(0, topLevelMessages.length - CHANNEL_PAGE_SIZE);
  const visibleTopLevelMessages = topLevelMessages.slice(feedStart);
  const hiddenOlderCount = feedStart;

  const snapshotSelectedParent = openThreadMessageId
    ? (topLevelMessages.find((msg) => msg.id === openThreadMessageId) ?? null)
    : null;
  const loadedThread = openThreadMessageId ? (loadedThreads[openThreadMessageId] ?? null) : null;
  const loadedMatchesChannel =
    loadedThread !== null && channelId !== null && loadedThread.parent.channelId === channelId;
  const selectedParent =
    snapshotSelectedParent ?? (loadedMatchesChannel ? loadedThread.parent : null);
  const isThreadOpen = selectedParent !== null;
  const activeParentId = selectedParent?.id ?? null;
  const displayParent =
    selectedParent ??
    (exitingParent && exitingParent.channelId === channelId ? exitingParent : null);
  const getMergedReplies = (parentId: string): ReadonlyArray<BoardMessage> => {
    const snapshotReplies = repliesByParentId.get(parentId) ?? [];
    const fetched = loadedThreads[parentId]?.replies;
    if (!fetched || fetched.length === 0) return snapshotReplies;
    const byId = new Map<string, BoardMessage>();
    for (const r of fetched) byId.set(r.id, r);
    for (const r of snapshotReplies) byId.set(r.id, r);
    return Array.from(byId.values()).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  };
  const activeReplies = displayParent ? getMergedReplies(displayParent.id) : [];

  const needsThreadFetch =
    Boolean(onLoadThread) &&
    openThreadMessageId !== null &&
    (snapshotSelectedParent === null ||
      (repliesByParentId.get(openThreadMessageId)?.length ?? 0) <
        (snapshotSelectedParent.replyCount ?? 0));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads an older or truncated thread by ID when opened from history outside the 500-message snapshot window
  useEffect(() => {
    if (!needsThreadFetch || !onLoadThread || !openThreadMessageId) return;
    let cancelled = false;
    void onLoadThread(openThreadMessageId)
      .then((result) => {
        if (cancelled || result === null) return;
        setLoadedThreads((prev) => ({ ...prev, [openThreadMessageId]: result }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [openThreadMessageId, needsThreadFetch, onLoadThread]);

  const lastTopLevelId = topLevelMessages.at(-1)?.id ?? null;
  const lastReplyId = activeReplies.at(-1)?.id ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the channel scroll container pinned to the latest top-level message on channel switch or new arrival
  useLayoutEffect(() => {
    const channelChanged = prevChannelIdRef.current !== channelId;
    prevChannelIdRef.current = channelId;
    if (channelChanged) {
      stickToBottomRef.current = true;
    }
    const el = messagesContainerRef.current;
    if (el && stickToBottomRef.current && (channelChanged || lastTopLevelId !== null)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [channelId, lastTopLevelId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the reader's place when older messages are prepended above the viewport
  useLayoutEffect(() => {
    const anchor = olderLoadAnchorRef.current;
    const el = messagesContainerRef.current;
    if (!anchor || !el) return;
    olderLoadAnchorRef.current = null;
    el.scrollTop = anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the open thread drawer to the latest reply when opened or when a new reply arrives
  useLayoutEffect(() => {
    const el = threadMessagesRef.current;
    if (el && activeParentId && (lastReplyId !== null || el.scrollTop === 0)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeParentId, lastReplyId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- move focus after the feed becomes inert or interactive again
  useEffect(() => {
    if (activeParentId) {
      threadDrawerRef.current?.focus({ preventScroll: true });
    } else if (exitingParent) {
      threadTriggerRef.current?.focus({ preventScroll: true });
      threadTriggerRef.current = null;
    }
  }, [activeParentId, exitingParent]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the outgoing thread drawer if CSS transitionend does not fire (e.g. reduced motion)
  useEffect(() => {
    if (!exitingParent || isThreadOpen) return;
    const timer = window.setTimeout(() => setExitingParent(null), 220);
    return () => window.clearTimeout(timer);
  }, [exitingParent, isThreadOpen]);

  if (!channel) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        {gt`Select a channel to view messages.`}
      </div>
    );
  }

  const renderComposer = (parentMessageId?: string) => {
    const isReply = parentMessageId !== undefined;
    const target = isReply ? `thread:${parentMessageId}` : `channel:${channel.id}`;
    const draft = drafts[target];
    const body = draft?.body ?? "";
    const posting = draft?.status === "posting";
    const hintId = `${composerId}-${isReply ? "reply" : "post"}`;
    const placeholder = isReply ? gt`Reply in thread…` : gt`Message #${{ name: channel.name }}…`;
    const setDraft = (next: MessageDraft) => setDrafts((prev) => ({ ...prev, [target]: next }));
    const handleSubmit = async (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = body.trim();
      if (!trimmed || posting) return;
      setDraft({ body, status: "posting" });
      try {
        await onPostMessage({
          channelId: channel.id,
          body: trimmed,
          ...(isReply ? { parentMessageId } : {}),
        });
        if (!isReply && prevChannelIdRef.current === channel.id) stickToBottomRef.current = true;
        setDrafts((prev) => {
          const current = prev[target];
          const next = { ...prev };
          if (current && current.body !== body) {
            next[target] = { body: current.body, status: "idle" };
          } else {
            delete next[target];
          }
          return next;
        });
      } catch {
        setDrafts((prev) => ({
          ...prev,
          [target]: { body: prev[target]?.body ?? body, status: "failed" } satisfies MessageDraft,
        }));
      }
    };

    return (
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="shrink-0 space-y-1.5 border-t border-border/50 pt-2.5"
      >
        <div className="flex items-center gap-2">
          <Input
            size="sm"
            className="min-w-0 flex-1"
            aria-label={placeholder}
            aria-describedby={hintId}
            placeholder={placeholder}
            value={body}
            onChange={(event) =>
              setDraft({ body: event.target.value, status: posting ? "posting" : "idle" })
            }
          />
          <Button type="submit" size="sm" disabled={!body.trim() || posting}>
            <SendIcon className="size-3.5" />
            {posting ? gt`Sending…` : isReply ? gt`Reply` : gt`Send`}
          </Button>
        </div>
        <p id={hintId} className="text-2xs wrap-anywhere text-muted-foreground">
          {swarmStatus === "completed" || swarmStatus === "stopped"
            ? gt`Only the Orchestrator can be notified.`
            : swarmStatus !== "running"
              ? gt`This message won't wake any agents.`
              : isReply
                ? gt`Replies wake active workers in this thread and @mentioned agents. The Orchestrator also wakes if it joined or no worker is reached.`
                : gt`Posts wake the Orchestrator, active subscribers and @mentioned agents.`}
          {channel.name === "advisor" && swarmStatus === "running" ? (
            <> {gt`This won't wake the Advisor.`}</>
          ) : null}
        </p>
        {draft?.status === "failed" ? (
          <p
            role="alert"
            className="text-xs text-destructive-foreground"
          >{gt`Message not sent. Try again.`}</p>
        ) : null}
      </form>
    );
  };

  const handleLoadMoreReplies = async (parentId: string, cursor: BoardThreadCursor) => {
    if (!onLoadThread || loadingMoreThreadId === parentId) return;
    setLoadingMoreThreadId(parentId);
    try {
      const nextPage = await onLoadThread(parentId, {
        afterIso: cursor.afterIso,
        afterMessageId: cursor.afterMessageId,
        ...(cursor.afterSeq !== undefined ? { afterSeq: cursor.afterSeq } : {}),
      });
      if (nextPage !== null) {
        setLoadedThreads((prev) => {
          const existing = prev[parentId];
          const byId = new Map<string, BoardMessage>();
          for (const r of existing?.replies ?? []) byId.set(r.id, r);
          for (const r of nextPage.replies) byId.set(r.id, r);
          const pageLast = nextPage.replies.at(-1);
          const nextCursor =
            nextPage.nextCursor !== undefined
              ? nextPage.nextCursor
              : nextPage.hasMore && pageLast
                ? { afterIso: pageLast.createdAt, afterMessageId: pageLast.id }
                : null;
          return {
            ...prev,
            [parentId]: {
              parent: nextPage.parent,
              replies: Array.from(byId.values()).toSorted(
                (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
              ),
              hasMore: nextPage.hasMore,
              nextCursor,
            },
          };
        });
      }
      setLoadingMoreThreadId(null);
    } catch {
      setLoadingMoreThreadId(null);
    }
  };

  const showOlderMessages = () => {
    const el = messagesContainerRef.current;
    if (hiddenOlderCount === 0 || !el || olderLoadAnchorRef.current) return;
    olderLoadAnchorRef.current = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
    setFeedWindow({
      channelId,
      oldestCreatedAt:
        topLevelMessages[Math.max(0, feedStart - CHANNEL_PAGE_SIZE)]?.createdAt ?? null,
    });
  };

  const authorName = (label: string) => (label === "User" ? gt`You` : label);

  const renderTimestamp = (createdAt: IsoDateTime) => (
    <time dateTime={createdAt} className="text-2xs text-muted-foreground tabular-nums">
      {formatDayAwareTimestamp(createdAt, timestampFormat, nowMs, undefined, m)}
    </time>
  );

  const renderMessage = (message: BoardMessage) => (
    <>
      <div className="mb-1 flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 font-medium wrap-anywhere text-foreground">
          {message.authorThreadId === null ? authorName(message.authorLabel) : message.authorLabel}
        </span>
        {renderTimestamp(message.createdAt)}
      </div>
      <SwarmMarkdown
        text={message.body}
        cwd={cwd}
        environmentId={environmentId}
        threadRef={threadRef}
      />
    </>
  );

  const renderThreadDrawer = (parent: BoardMessage) => {
    const loaded = loadedThreads[parent.id];
    const fallbackLast = loaded?.replies.at(-1);
    const cursor =
      loaded?.nextCursor !== undefined
        ? loaded.nextCursor
        : loaded?.hasMore && fallbackLast
          ? { afterIso: fallbackLast.createdAt, afterMessageId: fallbackLast.id }
          : null;
    const count = Math.max(parent.replyCount ?? 0, activeReplies.length);
    return (
      <div
        ref={threadDrawerRef}
        tabIndex={-1}
        role="region"
        aria-label={gt`Thread in #${{ name: channel.name }}`}
        inert={!isThreadOpen}
        data-swarm-thread-drawer
        onKeyDown={(event) => {
          if (event.key === "Escape" && !isEditableFocused(event.target)) {
            event.preventDefault();
            event.stopPropagation();
            setThreadId(null);
          }
        }}
        className="flex h-full min-h-0 min-w-0 flex-col rounded-lg border border-border bg-card p-3 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border/50 pb-2">
          {isCompact ? (
            <Button size="xs" variant="ghost" onClick={() => setThreadId(null)}>
              <ArrowLeftIcon className="size-3.5" />
              {gt`Back to channel`}
            </Button>
          ) : (
            <span className="font-medium text-foreground">{gt`Thread`}</span>
          )}
          <span className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
            #{channel.name}
          </span>
          {!isCompact ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Close thread`}
              onClick={() => setThreadId(null)}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
        <div
          ref={threadMessagesRef}
          data-swarm-thread-replies
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pr-1"
        >
          <div className="py-3">{renderMessage(parent)}</div>
          <div className="flex items-center gap-2 text-2xs text-muted-foreground">
            <span className="shrink-0">
              {count === 0
                ? gt`No replies yet.`
                : count === 1
                  ? gt`1 reply`
                  : gt`${{ count }} replies`}
            </span>
            <div className="h-px flex-1 bg-border/60" />
          </div>
          <div className="divide-y divide-border/40">
            {activeReplies.map((reply) => (
              <div key={reply.id} data-swarm-thread-reply-id={reply.id} className="py-2.5">
                {renderMessage(reply)}
              </div>
            ))}
          </div>
          {loaded?.hasMore && cursor && onLoadThread ? (
            <div className="flex justify-center py-2">
              <Button
                size="xs"
                variant="outline"
                disabled={loadingMoreThreadId === parent.id}
                onClick={() => void handleLoadMoreReplies(parent.id, cursor)}
              >
                {loadingMoreThreadId === parent.id ? gt`Loading…` : gt`Load more replies`}
              </Button>
            </div>
          ) : null}
        </div>
        {renderComposer(parent.id)}
      </div>
    );
  };

  const renderChannelFeed = () => (
    <div
      inert={isCompact && isThreadOpen}
      className="flex h-full min-h-0 min-w-0 flex-col rounded-lg border border-border bg-card/60 p-3"
    >
      <div className="min-w-0 border-b border-border/50 pb-2">
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
          {channel.name === "advisor" ? (
            <CompassIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <HashIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 wrap-anywhere">{channel.name}</span>
        </div>
        {channel.description ? (
          <p className="mt-0.5 text-xs wrap-anywhere text-muted-foreground">
            {channel.description}
          </p>
        ) : null}
      </div>

      <div
        ref={messagesContainerRef}
        data-swarm-channel-messages
        onScroll={(event) => {
          const el = event.currentTarget;
          stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          if (!stickToBottomRef.current && anchor === null) {
            setFeedWindow({
              channelId,
              oldestCreatedAt: visibleTopLevelMessages[0]?.createdAt ?? null,
            });
          }
          if (el.scrollTop < el.clientHeight) showOlderMessages();
        }}
        className="min-h-0 min-w-0 flex-1 divide-y divide-border/50 overflow-x-hidden overflow-y-auto pr-1"
      >
        {hiddenOlderCount > 0 ? (
          <div className="flex justify-center py-1.5">
            <Button type="button" size="xs" variant="ghost" onClick={showOlderMessages}>
              {gt`Show older messages`}
            </Button>
          </div>
        ) : null}
        {topLevelMessages.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs wrap-anywhere text-muted-foreground">
            {channel.name === "general"
              ? gt`Post instructions here to steer the Orchestrator and swarm.`
              : channel.name === "advisor"
                ? gt`The Swarm Advisor posts here only when it spots systemic friction or a higher-leverage move.`
                : gt`No messages in #${{ name: channel.name }} yet.`}
          </div>
        ) : (
          visibleTopLevelMessages.map((msgItem) => {
            const isSystem = msgItem.authorThreadId === null && msgItem.authorLabel === "System";
            if (isSystem) {
              return (
                <div
                  key={msgItem.id}
                  className="flex min-w-0 flex-wrap items-baseline gap-x-2 px-2 py-2 text-2xs text-muted-foreground"
                >
                  <SwarmMarkdown
                    text={msgItem.body}
                    cwd={cwd}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    className="min-w-0 flex-auto text-2xs text-muted-foreground"
                  />
                  {renderTimestamp(msgItem.createdAt)}
                </div>
              );
            }

            const threadReplies = repliesByParentId.get(msgItem.id) ?? [];
            const count = Math.max(threadReplies.length, msgItem.replyCount ?? 0);
            const lastReplyAt = msgItem.lastReplyAt ?? threadReplies.at(-1)?.createdAt;
            const participants = Array.from(
              new Set([
                ...(msgItem.replyParticipantLabels ?? []),
                ...threadReplies.map((reply) => reply.authorLabel),
              ]),
            );
            const isSelected = activeParentId === msgItem.id;

            return (
              <div
                key={msgItem.id}
                data-swarm-message-id={msgItem.id}
                className={`min-w-0 border-l-2 py-2.5 pr-1 pl-2 text-xs ${isSelected ? "border-l-primary bg-accent/30" : "border-l-transparent"}`}
              >
                {renderMessage(msgItem)}
                <button
                  type="button"
                  data-swarm-thread-summary={count > 0 ? msgItem.id : undefined}
                  aria-expanded={isSelected}
                  onClick={(event) => {
                    threadTriggerRef.current = event.currentTarget;
                    setThreadId(isSelected ? null : msgItem.id);
                  }}
                  className="mt-1 flex min-h-6 max-w-full cursor-pointer flex-wrap items-center gap-x-2 rounded px-1 text-left text-2xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-9"
                >
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${count > 0 ? "text-foreground" : ""}`}
                  >
                    <MessageSquareIcon className="size-3 shrink-0" />
                    {count === 0
                      ? gt`Reply in thread`
                      : count === 1
                        ? gt`1 reply`
                        : gt`${{ count }} replies`}
                  </span>
                  {participants.length > 0 ? (
                    <span className="min-w-0 wrap-anywhere">
                      {participants.slice(0, 3).map(authorName).join(", ")}
                      {participants.length > 3 ? ` +${participants.length - 3}` : null}
                    </span>
                  ) : null}
                  {lastReplyAt ? (
                    <time dateTime={lastReplyAt}>
                      {gt`Last reply ${{ time: formatRelativeTimeLabel(lastReplyAt, nowMs, m) }}`}
                    </time>
                  ) : null}
                  {count > 0 ? <ChevronRightIcon className="size-3 shrink-0" /> : null}
                </button>
              </div>
            );
          })
        )}
      </div>
      {renderComposer()}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <SwarmDetailSplit
        compact={isCompact}
        open={isThreadOpen}
        onClosed={() => setExitingParent(null)}
        detail={displayParent ? renderThreadDrawer(displayParent) : null}
      >
        {renderChannelFeed()}
      </SwarmDetailSplit>
    </div>
  );
}
