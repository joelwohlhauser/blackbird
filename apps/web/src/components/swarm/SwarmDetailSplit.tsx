import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export const swarmSplitWidth = "mx-auto max-w-[114rem] px-4 [--swarm-gutter:0px]";

export function SwarmDetailSplit({
  split,
  children,
}: {
  readonly split: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-1",
        split && "grid-cols-[minmax(0,1fr)_min(47%,40rem)] gap-x-3",
      )}
    >
      {children}
    </div>
  );
}
