import { cn } from "~/lib/utils";

import { buildDiffOverviewMarkers, type DiffOverviewFile } from "./diffOverviewRuler";

interface DiffOverviewRulerProps {
  files: ReadonlyArray<DiffOverviewFile>;
}

export function DiffOverviewRuler({ files }: DiffOverviewRulerProps) {
  const markers = buildDiffOverviewMarkers(files);

  return (
    <div aria-hidden="true" className="diff-overview-ruler">
      {markers.map((marker) => (
        <span
          key={`${marker.kind}:${marker.topPercent}:${marker.heightPercent}`}
          className={cn(
            "diff-overview-marker",
            marker.kind === "addition"
              ? "diff-overview-marker-addition"
              : "diff-overview-marker-deletion",
          )}
          style={{
            top: `${marker.topPercent}%`,
            height: `max(3px, ${marker.heightPercent}%)`,
          }}
        />
      ))}
    </div>
  );
}
