import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export function SwarmDetailSplit({
  compact = false,
  open,
  onClosed,
  detail,
  children,
}: {
  readonly compact?: boolean;
  readonly open: boolean;
  readonly onClosed: () => void;
  readonly detail: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="@container relative grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] [--swarm-detail-width:calc((100cqw_-_0.75rem)*0.47)]">
      {children}
      <div
        onTransitionEnd={(event) => {
          if (!open && event.target === event.currentTarget) onClosed();
        }}
        className={cn(
          "min-h-0 overflow-hidden duration-200 ease-out motion-reduce:transition-none",
          compact
            ? "absolute inset-0 z-10 bg-background transition-[opacity,transform] starting:translate-x-3 starting:opacity-0"
            : "transition-[width,margin-left,opacity]",
          !open && "pointer-events-none opacity-0",
          compact ? !open && "translate-x-3" : open ? "ml-3 w-(--swarm-detail-width)" : "ml-0 w-0",
        )}
      >
        <div className={cn("h-full", !compact && "w-(--swarm-detail-width)")}>{detail}</div>
      </div>
    </div>
  );
}
