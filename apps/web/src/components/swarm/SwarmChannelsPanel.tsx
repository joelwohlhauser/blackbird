import type {
  BoardChannel,
  BoardMessage,
  EnvironmentId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { HashIcon, SendIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SwarmMarkdown } from "./SwarmMarkdown";

export function SwarmChannelsPanel({
  channel,
  messages,
  onPostMessage,
  cwd,
  environmentId,
  threadRef,
}: {
  readonly channel: BoardChannel | null;
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly onPostMessage: (input: {
    readonly channelId: string;
    readonly body: string;
  }) => Promise<void>;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const [body, setBody] = useState("");
  const [posting, setPosting] = useState(false);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const prevChannelIdRef = useRef<string | null>(null);

  const channelId = channel?.id ?? null;
  const channelMessages = channel ? messages.filter((m) => m.channelId === channel.id) : [];
  const lastMessageId = channelMessages.at(-1)?.id ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the channel scroll container pinned to the latest message on channel switch or new arrival
  useLayoutEffect(() => {
    const channelChanged = prevChannelIdRef.current !== channelId;
    prevChannelIdRef.current = channelId;
    if (channelChanged) {
      stickToBottomRef.current = true;
    }
    const el = messagesContainerRef.current;
    if (el && stickToBottomRef.current && (channelChanged || lastMessageId !== null)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [channelId, lastMessageId]);

  if (!channel) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        {gt("Select a channel to view messages.")}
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
    } catch (error) {
      setPosting(false);
      throw error;
    }
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="min-w-0 border-b border-border/50 pb-2">
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
          <HashIcon className="size-4 shrink-0 text-muted-foreground" />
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
        }}
        className="min-h-0 min-w-0 flex-1 space-y-2.5 overflow-y-auto overflow-x-hidden pr-1"
      >
        {channelMessages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
            {channel.name === "general"
              ? gt("Post instructions here to steer the Orchestrator and swarm.")
              : gt("No messages in #{name} yet.", { name: channel.name })}
          </div>
        ) : (
          channelMessages.map((msgItem) => {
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
            const isUser = msgItem.authorThreadId === null && msgItem.authorLabel === "User";
            return (
              <div
                key={msgItem.id}
                className="min-w-0 rounded-lg border border-border/50 bg-card/40 px-3 py-2 text-xs"
              >
                <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">
                      {msgItem.authorLabel}
                    </span>
                    {isUser ? (
                      <Badge variant="outline" size="sm" className="shrink-0">
                        {gt("You")}
                      </Badge>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {new Date(msgItem.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
                <SwarmMarkdown
                  text={msgItem.body}
                  cwd={cwd}
                  environmentId={environmentId}
                  threadRef={threadRef}
                />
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
              ? gt("Message #general (wakes Orchestrator)…")
              : gt("Message #{name}…", { name: channel.name })
          }
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={!body.trim() || posting}>
          <SendIcon className="size-3.5" />
          {gt("Send")}
        </Button>
      </form>
    </div>
  );
}
