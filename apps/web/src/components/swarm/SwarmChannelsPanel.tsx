import type {
  BoardChannel,
  BoardGetThreadResult,
  BoardMessage,
  BoardThreadCursor,
  EnvironmentId,
  IsoDateTime,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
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
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SwarmDetailSplit } from "./SwarmDetailSplit";
import { SwarmMarkdown } from "./SwarmMarkdown";

function formatRelativeReplyTime(
  iso: IsoDateTime,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string {
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs)) return "";
  const diffMs = Math.max(0, nowMs - targetMs);
  if (diffMs < 60_000) return gt`just now`;
  return gt`${{ duration: formatDuration(diffMs, m) }} ago`;
}

const CHANNEL_PAGE_SIZE = 50;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function SwarmChannelsPanel({
  channel,
  messages,
  onPostMessage,
  onLoadThread,
  openThreadMessageId = null,
  onOpenThreadMessageIdChange,
  isCompact = false,
  cwd,
  environmentId,
  threadRef,
}: {
  readonly channel: BoardChannel | null;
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
  readonly openThreadMessageId?: string | null | undefined;
  readonly onOpenThreadMessageIdChange?: ((messageId: string | null) => void) | undefined;
  readonly isCompact?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [body, setBody] = useState("");
  const [posting, setPosting] = useState(false);
  const [replyDraftsByParentId, setReplyDraftsByParentId] = useState<
    Readonly<Record<string, string>>
  >({});
  const [postingReply, setPostingReply] = useState(false);
  const [localThreadId, setLocalThreadId] = useState<string | null>(null);
  const [exitingParent, setExitingParent] = useState<BoardMessage | null>(null);
  const [loadedThreads, setLoadedThreads] = useState<
    Readonly<Record<string, BoardGetThreadResult>>
  >({});
  const [loadingMoreThreadId, setLoadingMoreThreadId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const threadMessagesRef = useRef<HTMLDivElement | null>(null);
  const compactThreadRef = useRef<HTMLDivElement | null>(null);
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

  const effectiveThreadId = onOpenThreadMessageIdChange ? openThreadMessageId : localThreadId;
  const setThreadId = (nextId: string | null) => {
    if (nextId === null && selectedParent) {
      setExitingParent(selectedParent);
    } else if (nextId !== null) {
      setExitingParent(null);
    }
    if (onOpenThreadMessageIdChange) {
      onOpenThreadMessageIdChange(nextId);
    } else {
      setLocalThreadId(nextId);
    }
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

  const snapshotSelectedParent = effectiveThreadId
    ? (topLevelMessages.find((msg) => msg.id === effectiveThreadId) ?? null)
    : null;
  const loadedThread = effectiveThreadId ? (loadedThreads[effectiveThreadId] ?? null) : null;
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
    effectiveThreadId !== null &&
    (snapshotSelectedParent === null ||
      (repliesByParentId.get(effectiveThreadId)?.length ?? 0) <
        (snapshotSelectedParent.replyCount ?? 0));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads an older or truncated thread by ID when opened from history outside the 500-message snapshot window
  useEffect(() => {
    if (!needsThreadFetch || !onLoadThread || !effectiveThreadId) return;
    let cancelled = false;
    void onLoadThread(effectiveThreadId)
      .then((result) => {
        if (cancelled || result === null) return;
        setLoadedThreads((prev) => ({ ...prev, [effectiveThreadId]: result }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveThreadId, needsThreadFetch, onLoadThread]);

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus into the compact thread overlay only when it opens or switches threads
  useEffect(() => {
    if (!isCompact || !activeParentId) return;
    compactThreadRef.current?.focus({ preventScroll: true });
  }, [isCompact, activeParentId]);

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

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || posting) return;
    setPosting(true);
    try {
      await onPostMessage({ channelId: channel.id, body: trimmed });
      stickToBottomRef.current = true;
      setBody("");
      setPosting(false);
    } catch {
      setPosting(false);
    }
  };

  const handleReplySubmit = async (event: React.FormEvent, targetParentId: string) => {
    event.preventDefault();
    const submittedText = replyDraftsByParentId[targetParentId] ?? "";
    const trimmed = submittedText.trim();
    if (!trimmed || postingReply) return;
    setPostingReply(true);
    try {
      await onPostMessage({
        channelId: channel.id,
        body: trimmed,
        parentMessageId: targetParentId,
      });
      // Only clear if the user hasn't edited the draft while the request was in flight.
      setReplyDraftsByParentId((prev) => {
        if (prev[targetParentId] !== submittedText) return prev;
        const next = { ...prev };
        delete next[targetParentId];
        return next;
      });
      setPostingReply(false);
    } catch {
      setPostingReply(false);
    }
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

  const renderAuthorBadges = (msgItem: BoardMessage) => {
    const isUser = msgItem.authorThreadId === null && msgItem.authorLabel === "User";
    const isAdvisor = msgItem.authorLabel === "Advisor";
    return (
      <>
        {isUser ? (
          <Badge variant="outline" size="sm" className="shrink-0">
            {gt`You`}
          </Badge>
        ) : null}
        {isAdvisor ? (
          <Badge variant="info" size="sm" className="shrink-0">
            {gt`Advisor`}
          </Badge>
        ) : null}
      </>
    );
  };

  const renderThreadDrawer = (parent: BoardMessage) => {
    const replies = getMergedReplies(parent.id);
    const replyDraft = replyDraftsByParentId[parent.id] ?? "";
    return (
      <div
        data-swarm-thread-drawer
        onKeyDown={(event) => {
          if (event.key === "Escape" && !isEditableTarget(event.target)) {
            event.preventDefault();
            event.stopPropagation();
            setThreadId(null);
          }
        }}
        className="flex h-full min-h-0 min-w-0 flex-col rounded-lg border border-border/60 bg-card/30"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {isCompact ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Back to channel`}
                onClick={() => setThreadId(null)}
              >
                <ArrowLeftIcon className="size-3.5" />
              </Button>
            ) : null}
            <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate text-xs font-medium text-foreground">{gt`Thread`}</span>
            <span className="truncate text-2xs text-muted-foreground">#{channel.name}</span>
          </div>
          {!isCompact ? (
            <Button
              type="button"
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
          className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overflow-x-hidden p-3"
        >
          <div className="rounded-lg border border-border/60 bg-background/60 px-3 py-2 text-xs">
            <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-medium text-foreground">{parent.authorLabel}</span>
                {renderAuthorBadges(parent)}
              </div>
              <span className="shrink-0 text-2xs text-muted-foreground">
                {new Date(parent.createdAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </div>
            <SwarmMarkdown
              text={parent.body}
              cwd={cwd}
              environmentId={environmentId}
              threadRef={threadRef}
            />
          </div>

          <div className="flex items-center gap-2 text-2xs text-muted-foreground">
            <span className="shrink-0">
              {replies.length === 1 ? gt`1 reply` : gt`${{ count: replies.length }} replies`}
            </span>
            <div className="h-px flex-1 bg-border/50" />
          </div>

          {replies.length === 0 ? (
            <p className="py-2 text-center text-2xs text-muted-foreground">
              {gt`No replies yet. Replies notify only participants in this thread and @mentioned agents.`}
            </p>
          ) : (
            <>
              {replies.map((reply) => (
                <div
                  key={reply.id}
                  data-swarm-thread-reply-id={reply.id}
                  className="rounded-lg border border-border/45 bg-card/40 px-3 py-2 text-xs"
                >
                  <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">
                        {reply.authorLabel}
                      </span>
                      {renderAuthorBadges(reply)}
                    </div>
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {new Date(reply.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <SwarmMarkdown
                    text={reply.body}
                    cwd={cwd}
                    environmentId={environmentId}
                    threadRef={threadRef}
                  />
                </div>
              ))}
              {(() => {
                const loaded = loadedThreads[parent.id];
                const fallbackLast = loaded?.replies.at(-1);
                const cursor =
                  loaded?.nextCursor !== undefined
                    ? loaded.nextCursor
                    : loaded?.hasMore && fallbackLast
                      ? { afterIso: fallbackLast.createdAt, afterMessageId: fallbackLast.id }
                      : null;
                return loaded?.hasMore && cursor && onLoadThread ? (
                  <div className="flex justify-center pt-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={loadingMoreThreadId === parent.id}
                      onClick={() => void handleLoadMoreReplies(parent.id, cursor)}
                    >
                      {loadingMoreThreadId === parent.id ? gt`Loading…` : gt`Load more replies`}
                    </Button>
                  </div>
                ) : null;
              })()}
            </>
          )}
        </div>

        <form
          onSubmit={(e) => void handleReplySubmit(e, parent.id)}
          className="flex shrink-0 gap-2 border-t border-border/50 p-2.5"
        >
          <Input
            size="sm"
            className="flex-1"
            placeholder={gt`Reply in thread…`}
            value={replyDraft}
            onChange={(e) => {
              const value = e.target.value;
              setReplyDraftsByParentId((prev) => ({ ...prev, [parent.id]: value }));
            }}
          />
          <Button type="submit" size="sm" disabled={!replyDraft.trim() || postingReply}>
            <SendIcon className="size-3.5" />
            {gt`Reply`}
          </Button>
        </form>
      </div>
    );
  };

  const renderChannelFeed = () => (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="min-w-0 border-b border-border/50 pb-2">
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
          {channel.name === "advisor" ? (
            <CompassIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <HashIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 truncate">{channel.name}</span>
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
        className="min-h-0 min-w-0 flex-1 space-y-2.5 overflow-y-auto overflow-x-hidden pr-1"
      >
        {hiddenOlderCount > 0 ? (
          <div className="flex justify-center">
            <Button type="button" size="xs" variant="ghost" onClick={showOlderMessages}>
              {gt`Show older messages`}
            </Button>
          </div>
        ) : null}
        {topLevelMessages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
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
                  className="flex min-w-0 items-start justify-between gap-2 rounded-md border border-border/40 bg-muted/25 px-3 py-1.5 text-2xs text-muted-foreground"
                >
                  <SwarmMarkdown
                    text={msgItem.body}
                    cwd={cwd}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    className="flex-1 text-2xs text-muted-foreground"
                  />
                  <span className="shrink-0">
                    {new Date(msgItem.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
              );
            }

            const threadReplies = repliesByParentId.get(msgItem.id) ?? [];
            const replyCount = Math.max(threadReplies.length, msgItem.replyCount ?? 0);
            const lastReplyAt = threadReplies.at(-1)?.createdAt ?? msgItem.lastReplyAt ?? null;
            const participantLabels =
              threadReplies.length > 0
                ? Array.from(new Set(threadReplies.map((r) => r.authorLabel)))
                : (msgItem.replyParticipantLabels ?? []);
            const isSelected = activeParentId === msgItem.id;

            return (
              <div
                key={msgItem.id}
                data-swarm-message-id={msgItem.id}
                className={`group min-w-0 rounded-lg border px-3 py-2 text-xs transition-colors ${
                  isSelected ? "border-primary/45 bg-accent/30" : "border-border/50 bg-card/40"
                }`}
              >
                <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">
                      {msgItem.authorLabel}
                    </span>
                    {renderAuthorBadges(msgItem)}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setThreadId(msgItem.id)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-hover:opacity-100"
                    >
                      <MessageSquareIcon className="size-3" />
                      {gt`Reply in thread`}
                    </button>
                    <span className="text-2xs text-muted-foreground">
                      {new Date(msgItem.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                </div>
                <SwarmMarkdown
                  text={msgItem.body}
                  cwd={cwd}
                  environmentId={environmentId}
                  threadRef={threadRef}
                />
                {replyCount > 0 ? (
                  <button
                    type="button"
                    data-swarm-thread-summary={msgItem.id}
                    onClick={() => setThreadId(msgItem.id)}
                    className="mt-2 flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border/50 bg-background/50 px-2.5 py-1.5 text-left text-2xs transition-colors hover:border-border hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground">
                        <MessageSquareIcon className="size-3 text-muted-foreground" />
                        {replyCount === 1 ? gt`1 reply` : gt`${{ count: replyCount }} replies`}
                      </span>
                      {participantLabels.length > 0 ? (
                        <span className="truncate text-muted-foreground">
                          {participantLabels.slice(0, 3).join(", ")}
                        </span>
                      ) : null}
                      {lastReplyAt ? (
                        <span className="shrink-0 text-muted-foreground">
                          {gt`Last reply ${{ time: formatRelativeReplyTime(lastReplyAt, nowMs, gt, m) }}`}
                        </span>
                      ) : null}
                    </span>
                    <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
                  </button>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-2">
        <Input
          size="sm"
          className="flex-1"
          placeholder={
            channel.name === "general"
              ? gt`Message #general (wakes Orchestrator)…`
              : channel.name === "advisor"
                ? gt`Message #advisor (wakes Orchestrator, not Advisor)…`
                : gt`Message #${{ name: channel.name }}…`
          }
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={!body.trim() || posting}>
          <SendIcon className="size-3.5" />
          {gt`Send`}
        </Button>
      </form>
    </div>
  );

  const compactOverlayActive = isCompact && isThreadOpen;

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-col">
      <div
        aria-hidden={compactOverlayActive || undefined}
        inert={compactOverlayActive || undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {isCompact ? (
          renderChannelFeed()
        ) : (
          <SwarmDetailSplit
            open={isThreadOpen}
            onClosed={() => setExitingParent(null)}
            detail={displayParent ? renderThreadDrawer(displayParent) : null}
          >
            {renderChannelFeed()}
          </SwarmDetailSplit>
        )}
      </div>

      {isCompact && displayParent ? (
        <div
          ref={compactThreadRef}
          tabIndex={-1}
          onTransitionEnd={(event) => {
            if (!isThreadOpen && event.target === event.currentTarget) {
              setExitingParent(null);
            }
          }}
          className={`absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col bg-background transition-[opacity,transform] duration-200 ease-out focus:outline-none starting:translate-x-3 starting:opacity-0 ${
            isThreadOpen
              ? "translate-x-0 opacity-100"
              : "pointer-events-none translate-x-3 opacity-0"
          }`}
        >
          {renderThreadDrawer(displayParent)}
        </div>
      ) : null}
    </div>
  );
}
