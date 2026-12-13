import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export function SwarmDetailSplit({
  open,
  onClosed,
  detail,
  children,
}: {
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
          "min-h-0 overflow-hidden transition-[width,margin-left,opacity] duration-200 ease-out motion-reduce:transition-none",
          open ? "ml-3 w-(--swarm-detail-width)" : "pointer-events-none ml-0 w-0 opacity-0",
        )}
      >
        <div className="h-full w-(--swarm-detail-width)">{detail}</div>
      </div>
    </div>
  );
}
