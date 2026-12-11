import { useGT } from "gt-react";
import { useState } from "react";

import type { SwarmChartRangePreset, SwarmChartTimeRange } from "~/swarmTabStore";
import { Input } from "../ui/input";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export interface SwarmChartSeries {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly values: ReadonlyArray<number | null>;
}

export interface SwarmChartThreshold {
  readonly label: string;
  readonly value: number;
  readonly color: string;
  readonly dashed?: boolean | undefined;
}

const PRESET_MS: Record<Exclude<SwarmChartRangePreset, "all" | "custom">, number> = {
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

function formatLocalDateTimeInput(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatAxisTime(ms: number, includeDate: boolean): string {
  const date = new Date(ms);
  return includeDate
    ? date.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function parseCustomEndBoundMs(raw: string): number {
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return Number.POSITIVE_INFINITY;
  // datetime-local values omit seconds ("YYYY-MM-DDTHH:MM"); include the full selected minute.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw.trim())) {
    return parsed + 59_999;
  }
  return parsed;
}

function buildDefaultCustomTimeRange(
  latestSampleMs: number,
  current?: SwarmChartTimeRange,
): SwarmChartTimeRange {
  const endMs = Number.isFinite(latestSampleMs) ? latestSampleMs : Date.now();
  const startMs = endMs - PRESET_MS["6h"];
  return {
    preset: "custom",
    customFrom: current?.customFrom ?? formatLocalDateTimeInput(startMs),
    customTo: current?.customTo ?? formatLocalDateTimeInput(endMs),
  };
}

export function SwarmMetricChart({
  title,
  subtitle,
  timestamps,
  series,
  thresholds = [],
  emptyLabel,
  height = 176,
  timeRange,
  onTimeRangeChange,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly timestamps: ReadonlyArray<string>;
  readonly series: ReadonlyArray<SwarmChartSeries>;
  readonly thresholds?: ReadonlyArray<SwarmChartThreshold> | undefined;
  readonly emptyLabel: string;
  readonly height?: number | undefined;
  readonly timeRange?: SwarmChartTimeRange | undefined;
  readonly onTimeRangeChange?: ((next: SwarmChartTimeRange) => void) | undefined;
}) {
  const gt = useGT();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const width = 640;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 24;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const parsedTimestamps = timestamps.map((ts) => Date.parse(ts));
  const latestSampleMs = parsedTimestamps.reduce(
    (max, ms) => (Number.isFinite(ms) && ms > max ? ms : max),
    Number.NEGATIVE_INFINITY,
  );

  const visibleIndices: Array<number> = [];
  if (!timeRange || timeRange.preset === "all") {
    for (let i = 0; i < timestamps.length; i++) {
      visibleIndices.push(i);
    }
  } else if (timeRange.preset === "custom") {
    const fromMs = timeRange.customFrom
      ? Date.parse(timeRange.customFrom)
      : Number.NEGATIVE_INFINITY;
    const toMs = timeRange.customTo
      ? parseCustomEndBoundMs(timeRange.customTo)
      : Number.POSITIVE_INFINITY;
    const minBound = Number.isFinite(fromMs) ? fromMs : Number.NEGATIVE_INFINITY;
    const maxBound = Number.isFinite(toMs) ? toMs : Number.POSITIVE_INFINITY;
    for (let i = 0; i < timestamps.length; i++) {
      const ms = parsedTimestamps[i]!;
      if (Number.isFinite(ms) && ms >= minBound && ms <= maxBound) {
        visibleIndices.push(i);
      }
    }
  } else if (Number.isFinite(latestSampleMs)) {
    const cutoff = latestSampleMs - PRESET_MS[timeRange.preset];
    for (let i = 0; i < timestamps.length; i++) {
      const ms = parsedTimestamps[i]!;
      if (Number.isFinite(ms) && ms >= cutoff) {
        visibleIndices.push(i);
      }
    }
  }

  const visibleMs = visibleIndices.map((idx) => parsedTimestamps[idx]!);
  const firstVisibleMs = visibleMs[0];
  const lastVisibleMs = visibleMs.at(-1);
  const minMs =
    firstVisibleMs !== undefined && Number.isFinite(firstVisibleMs) ? firstVisibleMs : 0;
  const maxMs =
    lastVisibleMs !== undefined && Number.isFinite(lastVisibleMs) ? lastVisibleMs : minMs;
  const timeSpanMs = maxMs - minMs;
  const includeDateOnAxis = timeSpanMs > 20 * 60 * 60 * 1000;

  const xForVisibleIndex = (visiblePos: number): number => {
    if (visibleIndices.length <= 1) {
      return padLeft + plotWidth / 2;
    }
    if (timeSpanMs > 0) {
      const ms = visibleMs[visiblePos]!;
      if (Number.isFinite(ms)) {
        return padLeft + ((ms - minMs) / timeSpanMs) * plotWidth;
      }
    }
    return padLeft + (visiblePos / (visibleIndices.length - 1)) * plotWidth;
  };

  const hasPoints =
    visibleIndices.length > 0 &&
    series.some((s) =>
      visibleIndices.some((idx) => s.values[idx] !== null && s.values[idx] !== undefined),
    );

  const paths = series.map((entry) => {
    const segments: Array<string> = [];
    const isolatedPoints: Array<{ readonly x: number; readonly y: number; readonly pos: number }> =
      [];
    let active = false;
    for (let pos = 0; pos < visibleIndices.length; pos++) {
      const value = entry.values[visibleIndices[pos]!];
      if (value === null || value === undefined || !Number.isFinite(value)) {
        active = false;
        continue;
      }
      const x = xForVisibleIndex(pos);
      const clamped = Math.max(0, Math.min(100, value));
      const y = padTop + plotHeight - (clamped / 100) * plotHeight;
      const nextVal =
        pos + 1 < visibleIndices.length ? entry.values[visibleIndices[pos + 1]!] : null;
      const hasNext = nextVal !== null && nextVal !== undefined && Number.isFinite(nextVal);
      if (!active && !hasNext) {
        isolatedPoints.push({ x, y, pos });
      }
      segments.push(`${active ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)}`);
      active = true;
    }
    return {
      ...entry,
      d: segments.join(" "),
      isolatedPoints,
    };
  });

  const firstTime =
    firstVisibleMs !== undefined && Number.isFinite(firstVisibleMs)
      ? formatAxisTime(firstVisibleMs, includeDateOnAxis)
      : "";
  const midTime =
    visibleIndices.length >= 3 && timeSpanMs > 0
      ? formatAxisTime(minMs + timeSpanMs / 2, includeDateOnAxis)
      : "";
  const lastTime =
    lastVisibleMs !== undefined && Number.isFinite(lastVisibleMs)
      ? formatAxisTime(lastVisibleMs, includeDateOnAxis)
      : "";

  const activeHoverPos =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < visibleIndices.length
      ? hoveredIdx
      : null;
  const activeHoverOriginalIdx = activeHoverPos !== null ? visibleIndices[activeHoverPos]! : null;
  const activeHoverX = activeHoverPos !== null ? xForVisibleIndex(activeHoverPos) : null;
  const activeHoverMs = activeHoverPos !== null ? visibleMs[activeHoverPos]! : null;

  const isFiniteValue = (value: number | null | undefined): value is number =>
    value !== null && value !== undefined && Number.isFinite(value);

  const legendValue = (entry: SwarmChartSeries): number | null => {
    if (activeHoverOriginalIdx !== null) {
      const value = entry.values[activeHoverOriginalIdx];
      return isFiniteValue(value) ? value : null;
    }
    for (let pos = visibleIndices.length - 1; pos >= 0; pos--) {
      const value = entry.values[visibleIndices[pos]!];
      if (isFiniteValue(value)) return value;
    }
    return null;
  };

  const hoverTimeLabel =
    activeHoverX !== null && activeHoverMs !== null && Number.isFinite(activeHoverMs)
      ? formatAxisTime(activeHoverMs, includeDateOnAxis)
      : null;
  const hoverTimeLabelX =
    activeHoverX !== null
      ? Math.max(padLeft + 48, Math.min(width - padRight - 48, activeHoverX))
      : 0;

  const handlePresetChange = (nextValues: ReadonlyArray<string>) => {
    if (!onTimeRangeChange) return;
    const nextPreset = nextValues[0] as SwarmChartRangePreset | undefined;
    if (!nextPreset) return;
    if (nextPreset === "custom") {
      onTimeRangeChange(buildDefaultCustomTimeRange(latestSampleMs, timeRange));
      return;
    }
    onTimeRangeChange({
      ...timeRange,
      preset: nextPreset,
    });
  };

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border/70 bg-card/50 p-3.5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-xs font-medium text-foreground">{title}</h4>
          {subtitle ? <p className="text-2xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {timeRange && onTimeRangeChange ? (
            <ToggleGroup
              variant="segmented"
              value={[timeRange.preset]}
              onValueChange={handlePresetChange}
              aria-label={gt`Chart time range`}
            >
              {(["1h", "6h", "24h", "7d", "all", "custom"] as const).map((preset) => (
                <Toggle key={preset} value={preset}>
                  {preset === "all" ? gt`All` : preset === "custom" ? gt`Custom` : preset}
                </Toggle>
              ))}
            </ToggleGroup>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            {series.map((s) => {
              const value = legendValue(s);
              return (
                <span
                  key={s.id}
                  className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground"
                >
                  <span className="size-2 rounded-full" style={{ backgroundColor: s.color }} />
                  <span>{s.label}</span>
                  {value !== null ? (
                    <span className="min-w-[6ch] tabular-nums text-foreground">
                      {value.toFixed(1)}%
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>
        </div>
      </div>

      {timeRange?.preset === "custom" && onTimeRangeChange ? (
        <div className="mb-2.5 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
          <label className="inline-flex items-center gap-1.5">
            <span>{gt`From`}</span>
            <Input
              type="datetime-local"
              size="sm"
              className="w-44"
              value={timeRange.customFrom ?? ""}
              onChange={(event) =>
                onTimeRangeChange({
                  ...timeRange,
                  preset: "custom",
                  customFrom: event.target.value,
                })
              }
            />
          </label>
          <label className="inline-flex items-center gap-1.5">
            <span>{gt`To`}</span>
            <Input
              type="datetime-local"
              size="sm"
              className="w-44"
              value={timeRange.customTo ?? ""}
              onChange={(event) =>
                onTimeRangeChange({
                  ...timeRange,
                  preset: "custom",
                  customTo: event.target.value,
                })
              }
            />
          </label>
        </div>
      ) : null}

      {!hasPoints ? (
        <div
          className="flex items-center justify-center rounded border border-dashed border-border/60 text-xs text-muted-foreground"
          style={{ height }}
        >
          {timestamps.length > 0 && timeRange && timeRange.preset !== "all"
            ? gt`No telemetry samples in the selected time range.`
            : emptyLabel}
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full overflow-visible select-none"
            style={{ height }}
            role="img"
            aria-label={title}
            onMouseMove={(event) => {
              if (visibleIndices.length === 0) return;
              const svg = event.currentTarget;
              const ctm = svg.getScreenCTM();
              let svgX: number;
              if (ctm) {
                const point = svg.createSVGPoint();
                point.x = event.clientX;
                point.y = event.clientY;
                svgX = point.matrixTransform(ctm.inverse()).x;
              } else {
                const rect = svg.getBoundingClientRect();
                if (rect.width <= 0) return;
                svgX = ((event.clientX - rect.left) / rect.width) * width;
              }
              let bestPos = 0;
              let bestDist = Number.POSITIVE_INFINITY;
              for (let pos = 0; pos < visibleIndices.length; pos++) {
                const dist = Math.abs(xForVisibleIndex(pos) - svgX);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestPos = pos;
                }
              }
              setHoveredIdx(bestPos);
            }}
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {[0, 25, 50, 75, 100].map((tick) => {
              const y = padTop + plotHeight - (tick / 100) * plotHeight;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="currentColor"
                    strokeOpacity={0.08}
                    strokeWidth={1}
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="currentColor"
                    fillOpacity={0.45}
                    fontSize={10}
                  >
                    {tick}%
                  </text>
                </g>
              );
            })}

            {(() => {
              const endYs: Array<number> = [];
              const startYs: Array<number> = [];
              const collides = (ys: ReadonlyArray<number>, targetY: number) =>
                ys.some((other) => Math.abs(other - targetY) < 12);
              return thresholds.map((t) => {
                const clamped = Math.max(0, Math.min(100, t.value));
                const y = padTop + plotHeight - (clamped / 100) * plotHeight;
                const preferredY = Math.max(padTop + 9, y - 3);
                let textAnchor: "start" | "end" = "end";
                let textY = preferredY;
                if (!collides(endYs, preferredY)) {
                  endYs.push(preferredY);
                } else if (!collides(startYs, preferredY)) {
                  textAnchor = "start";
                  startYs.push(preferredY);
                } else {
                  textY = Math.min(padTop + plotHeight - 3, preferredY + 12);
                  endYs.push(textY);
                }
                return (
                  <g key={t.label}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={width - padRight}
                      y2={y}
                      stroke={t.color}
                      strokeOpacity={0.6}
                      strokeDasharray={t.dashed !== false ? "4 3" : undefined}
                      strokeWidth={1}
                    />
                    <text
                      x={textAnchor === "end" ? width - padRight : padLeft + 4}
                      y={textY}
                      textAnchor={textAnchor}
                      fill={t.color}
                      fillOpacity={0.85}
                      fontSize={9}
                    >
                      {t.label}
                    </text>
                  </g>
                );
              });
            })()}

            {paths.map((entry) => (
              <g key={entry.id}>
                {entry.d ? (
                  <path
                    d={entry.d}
                    fill="none"
                    stroke={entry.color}
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : null}
                {entry.isolatedPoints.map((point) => (
                  <circle
                    key={`${entry.id}-${point.pos}`}
                    cx={point.x}
                    cy={point.y}
                    r={3}
                    fill={entry.color}
                    data-swarm-chart-point={entry.id}
                  />
                ))}
              </g>
            ))}

            {activeHoverX !== null && activeHoverOriginalIdx !== null ? (
              <g>
                <line
                  x1={activeHoverX}
                  y1={padTop}
                  x2={activeHoverX}
                  y2={padTop + plotHeight}
                  stroke="currentColor"
                  strokeOpacity={0.25}
                  strokeDasharray="2 2"
                  strokeWidth={1}
                />
                {series.map((s) => {
                  const value = s.values[activeHoverOriginalIdx];
                  if (value === null || value === undefined || !Number.isFinite(value)) return null;
                  const clamped = Math.max(0, Math.min(100, value));
                  const cy = padTop + plotHeight - (clamped / 100) * plotHeight;
                  return (
                    <circle
                      key={s.id}
                      cx={activeHoverX}
                      cy={cy}
                      r={3}
                      fill={s.color}
                      stroke="var(--background, #111111)"
                      strokeWidth={1.25}
                    />
                  );
                })}
              </g>
            ) : null}

            {hoverTimeLabel ? (
              <text
                x={hoverTimeLabelX}
                y={height - 5}
                textAnchor="middle"
                fill="currentColor"
                fillOpacity={0.85}
                fontSize={10}
              >
                {hoverTimeLabel}
              </text>
            ) : null}
            {firstTime && !hoverTimeLabel ? (
              <text
                x={padLeft}
                y={height - 5}
                textAnchor="start"
                fill="currentColor"
                fillOpacity={0.45}
                fontSize={10}
              >
                {firstTime}
              </text>
            ) : null}
            {midTime && !hoverTimeLabel ? (
              <text
                x={padLeft + plotWidth / 2}
                y={height - 5}
                textAnchor="middle"
                fill="currentColor"
                fillOpacity={0.35}
                fontSize={10}
              >
                {midTime}
              </text>
            ) : null}
            {lastTime && !hoverTimeLabel ? (
              <text
                x={width - padRight}
                y={height - 5}
                textAnchor="end"
                fill="currentColor"
                fillOpacity={0.45}
                fontSize={10}
              >
                {lastTime}
              </text>
            ) : null}
          </svg>
        </div>
      )}
    </div>
  );
}
