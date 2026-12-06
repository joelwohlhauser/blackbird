import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";

/**
 * Compact markdown renderer for agent-authored swarm content (channel messages,
 * task descriptions, task comments, and the shared brief). Shifts markdown
 * headings down and caps visual scale via `.swarm-markdown` so agent prose
 * stays clearly subordinate to the surrounding Swarm UI chrome.
 */
export function SwarmMarkdown({
  text,
  cwd,
  environmentId,
  threadRef,
  className,
}: {
  readonly text: string;
  readonly cwd?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <ChatMarkdown
      text={text}
      cwd={cwd}
      environmentId={environmentId}
      threadRef={threadRef}
      headingLevelOffset={3}
      lineBreaks
      parseRawHtml={false}
      className={cn("swarm-markdown text-xs leading-relaxed text-foreground/90", className)}
    />
  );
}
