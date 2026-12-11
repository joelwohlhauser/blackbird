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

export function formatAxisTime(ms: number, includeDate: boolean): string {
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

export function visibleSampleIndices(
  parsedTimestamps: ReadonlyArray<number>,
  latestSampleMs: number,
  timeRange: SwarmChartTimeRange | undefined,
): Array<number> {
  const visibleIndices: Array<number> = [];
  if (!timeRange || timeRange.preset === "all") {
    for (let i = 0; i < parsedTimestamps.length; i++) {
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
    for (let i = 0; i < parsedTimestamps.length; i++) {
      const ms = parsedTimestamps[i]!;
      if (Number.isFinite(ms) && ms >= minBound && ms <= maxBound) {
        visibleIndices.push(i);
      }
    }
  } else if (Number.isFinite(latestSampleMs)) {
    const cutoff = latestSampleMs - PRESET_MS[timeRange.preset];
    for (let i = 0; i < parsedTimestamps.length; i++) {
      const ms = parsedTimestamps[i]!;
      if (Number.isFinite(ms) && ms >= cutoff) {
        visibleIndices.push(i);
      }
    }
  }
  return visibleIndices;
}

export function latestTimestampMs(parsedTimestamps: ReadonlyArray<number>): number {
  return parsedTimestamps.reduce(
    (max, ms) => (Number.isFinite(ms) && ms > max ? ms : max),
    Number.NEGATIVE_INFINITY,
  );
}

export function SwarmChartRangeToggle({
  timeRange,
  latestSampleMs,
  onTimeRangeChange,
}: {
  readonly timeRange: SwarmChartTimeRange;
  readonly latestSampleMs: number;
  readonly onTimeRangeChange: (next: SwarmChartTimeRange) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      variant="segmented"
      value={[timeRange.preset]}
      onValueChange={(nextValues) => {
        const nextPreset = nextValues[0] as SwarmChartRangePreset | undefined;
        if (!nextPreset) return;
        onTimeRangeChange(
          nextPreset === "custom"
            ? buildDefaultCustomTimeRange(latestSampleMs, timeRange)
            : { ...timeRange, preset: nextPreset },
        );
      }}
      aria-label={gt`Chart time range`}
    >
      {(["1h", "6h", "24h", "7d", "all", "custom"] as const).map((preset) => (
        <Toggle key={preset} value={preset}>
          {preset === "all" ? gt`All` : preset === "custom" ? gt`Custom` : preset}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

export function SwarmChartCustomRange({
  timeRange,
  onTimeRangeChange,
}: {
  readonly timeRange: SwarmChartTimeRange;
  readonly onTimeRangeChange: (next: SwarmChartTimeRange) => void;
}) {
  const gt = useGT();
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
      <label className="inline-flex items-center gap-1.5">
        <span>{gt`From`}</span>
        <Input
          type="datetime-local"
          size="sm"
          className="w-44"
          value={timeRange.customFrom ?? ""}
          onChange={(event) =>
            onTimeRangeChange({ ...timeRange, preset: "custom", customFrom: event.target.value })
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
            onTimeRangeChange({ ...timeRange, preset: "custom", customTo: event.target.value })
          }
        />
      </label>
    </div>
  );
}

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 100;
const Y_TICK_STEPS = [5, 10, 20, 25] as const;
const MAX_Y_INTERVALS = 5;
const THRESHOLD_LABEL_HEIGHT = 12;

interface PercentScale {
  readonly lo: number;
  readonly hi: number;
  readonly ticks: ReadonlyArray<number>;
}

function fitPercentScale(values: ReadonlyArray<number>): PercentScale {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    const clamped = Math.max(0, Math.min(100, value));
    if (clamped < min) min = clamped;
    if (clamped > max) max = clamped;
  }
  if (min > max) return { lo: 0, hi: 100, ticks: [0, 25, 50, 75, 100] };
  const pad = Math.max(2, (max - min) * 0.08);
  for (const step of Y_TICK_STEPS) {
    const lo = Math.max(0, Math.floor((min - pad) / step) * step);
    const hi = Math.min(100, Math.ceil((max + pad) / step) * step);
    if ((hi - lo) / step <= MAX_Y_INTERVALS) {
      return {
        lo,
        hi,
        ticks: Array.from({ length: (hi - lo) / step + 1 }, (_, index) => lo + index * step),
      };
    }
  }
  return { lo: 0, hi: 100, ticks: [0, 25, 50, 75, 100] };
}

function isFiniteValue(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value);
}

export function SwarmMetricChart({
  title,
  subtitle,
  timestamps,
  series,
  thresholds = [],
  emptyLabel,
  height = 168,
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

  const parsedTimestamps = timestamps.map((ts) => Date.parse(ts));
  const latestSampleMs = latestTimestampMs(parsedTimestamps);

  const visibleIndices = visibleSampleIndices(parsedTimestamps, latestSampleMs, timeRange);

  const visibleMs = visibleIndices.map((idx) => parsedTimestamps[idx]!);
  const firstVisibleMs = visibleMs[0];
  const lastVisibleMs = visibleMs.at(-1);
  const minMs =
    firstVisibleMs !== undefined && Number.isFinite(firstVisibleMs) ? firstVisibleMs : 0;
  const maxMs =
    lastVisibleMs !== undefined && Number.isFinite(lastVisibleMs) ? lastVisibleMs : minMs;
  const timeSpanMs = maxMs - minMs;
  const includeDateOnAxis = timeSpanMs > 20 * 60 * 60 * 1000;

  const xFraction = (visiblePos: number): number => {
    if (visibleIndices.length <= 1) return 0.5;
    if (timeSpanMs > 0) {
      const ms = visibleMs[visiblePos]!;
      if (Number.isFinite(ms)) return (ms - minMs) / timeSpanMs;
    }
    return visiblePos / (visibleIndices.length - 1);
  };

  const visibleValues: Array<number> = [];
  for (const entry of series) {
    for (const idx of visibleIndices) {
      const value = entry.values[idx];
      if (isFiniteValue(value)) visibleValues.push(value);
    }
  }
  const hasPoints = visibleValues.length > 0;
  const scale = fitPercentScale([...visibleValues, ...thresholds.map((t) => t.value)]);
  const yFraction = (value: number): number =>
    1 - (Math.max(scale.lo, Math.min(scale.hi, value)) - scale.lo) / (scale.hi - scale.lo);
  const percentStyle = (fraction: number) => `${(fraction * 100).toFixed(3)}%`;

  const paths = series.map((entry) => {
    const segments: Array<string> = [];
    const isolatedPoints: Array<{ readonly x: number; readonly y: number; readonly pos: number }> =
      [];
    let active = false;
    for (let pos = 0; pos < visibleIndices.length; pos++) {
      const value = entry.values[visibleIndices[pos]!];
      if (!isFiniteValue(value)) {
        active = false;
        continue;
      }
      const x = xFraction(pos);
      const y = yFraction(value);
      const nextVal =
        pos + 1 < visibleIndices.length ? entry.values[visibleIndices[pos + 1]!] : null;
      if (!active && !isFiniteValue(nextVal)) {
        isolatedPoints.push({ x, y, pos });
      }
      segments.push(
        `${active ? "L" : "M"} ${(x * VIEW_WIDTH).toFixed(2)} ${(y * VIEW_HEIGHT).toFixed(2)}`,
      );
      active = true;
    }
    return {
      ...entry,
      d: segments.join(" "),
      isolatedPoints,
    };
  });

  const endLabelTops: Array<number> = [];
  const startLabelTops: Array<number> = [];
  const collides = (tops: ReadonlyArray<number>, top: number) =>
    tops.some((other) => Math.abs(other - top) < THRESHOLD_LABEL_HEIGHT);
  const thresholdMarks = thresholds.map((t) => {
    const lineTop = yFraction(t.value) * height;
    const above = lineTop - THRESHOLD_LABEL_HEIGHT;
    const preferredTop = above >= 0 ? above : lineTop + 1;
    let align: "start" | "end" = "end";
    let labelTop = preferredTop;
    if (!collides(endLabelTops, preferredTop)) {
      endLabelTops.push(preferredTop);
    } else if (!collides(startLabelTops, preferredTop)) {
      align = "start";
      startLabelTops.push(preferredTop);
    } else {
      labelTop = Math.min(height - THRESHOLD_LABEL_HEIGHT, lineTop + 1);
      endLabelTops.push(labelTop);
    }
    return { ...t, lineTop, labelTop, align };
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
    lastVisibleMs !== undefined && Number.isFinite(lastVisibleMs) && visibleIndices.length > 1
      ? formatAxisTime(lastVisibleMs, includeDateOnAxis)
      : "";

  const activeHoverPos =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < visibleIndices.length
      ? hoveredIdx
      : null;
  const activeHoverOriginalIdx = activeHoverPos !== null ? visibleIndices[activeHoverPos]! : null;
  const activeHoverX = activeHoverPos !== null ? xFraction(activeHoverPos) : null;
  const activeHoverMs = activeHoverPos !== null ? visibleMs[activeHoverPos]! : null;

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

  const handlePlotMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (visibleIndices.length === 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const pointerFraction = (event.clientX - bounds.left) / bounds.width;
    let bestPos = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let pos = 0; pos < visibleIndices.length; pos++) {
      const dist = Math.abs(xFraction(pos) - pointerFraction);
      if (dist < bestDist) {
        bestDist = dist;
        bestPos = pos;
      }
    }
    setHoveredIdx(bestPos);
  };

  return (
    <div className="@container/swarm-chart min-w-0 overflow-hidden rounded-lg border border-border/70 bg-card/50 p-3.5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-xs font-medium text-foreground">{title}</h4>
          {subtitle ? <p className="text-2xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {timeRange && onTimeRangeChange ? (
          <SwarmChartRangeToggle
            timeRange={timeRange}
            latestSampleMs={latestSampleMs}
            onTimeRangeChange={onTimeRangeChange}
          />
        ) : null}
      </div>

      {timeRange?.preset === "custom" && onTimeRangeChange ? (
        <SwarmChartCustomRange timeRange={timeRange} onTimeRangeChange={onTimeRangeChange} />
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
        <div className="flex flex-col gap-3 @2xl/swarm-chart:flex-row @2xl/swarm-chart:gap-5">
          <div className="min-w-0 flex-1 pt-1.5">
            <div className="flex gap-2">
              <div aria-hidden className="relative w-8 shrink-0" style={{ height }}>
                {scale.ticks.map((tick) => (
                  <span
                    key={tick}
                    className="absolute right-0 -translate-y-1/2 text-3xs text-muted-foreground tabular-nums"
                    style={{ top: percentStyle(yFraction(tick)) }}
                  >
                    {tick}%
                  </span>
                ))}
              </div>
              <div
                className="relative min-w-0 flex-1 select-none"
                style={{ height }}
                onMouseMove={handlePlotMove}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {scale.ticks.map((tick) => (
                  <div
                    key={tick}
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 border-t border-border/60"
                    style={{ top: percentStyle(yFraction(tick)) }}
                  />
                ))}

                {thresholdMarks.map((mark) => (
                  <div key={mark.label} aria-hidden className="pointer-events-none">
                    <div
                      className="absolute inset-x-0 border-t border-dashed opacity-70"
                      style={{ top: mark.lineTop, borderColor: mark.color }}
                    />
                    <span
                      className={`absolute text-3xs leading-3 ${mark.align === "end" ? "right-0" : "left-1"}`}
                      style={{ top: mark.labelTop, color: mark.color }}
                    >
                      {mark.label}
                    </span>
                  </div>
                ))}

                <svg
                  viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
                  preserveAspectRatio="none"
                  className="absolute inset-0 h-full w-full overflow-visible"
                  role="img"
                  aria-label={title}
                >
                  {paths.map((entry) =>
                    entry.d ? (
                      <path
                        key={entry.id}
                        d={entry.d}
                        fill="none"
                        stroke={entry.color}
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    ) : null,
                  )}
                </svg>

                {paths.flatMap((entry) =>
                  entry.isolatedPoints.map((point) => (
                    <span
                      key={`${entry.id}-${point.pos}`}
                      aria-hidden
                      className="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{
                        left: percentStyle(point.x),
                        top: percentStyle(point.y),
                        backgroundColor: entry.color,
                      }}
                      data-swarm-chart-point={entry.id}
                    />
                  )),
                )}

                {activeHoverX !== null && activeHoverOriginalIdx !== null ? (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0"
                    style={{ left: percentStyle(activeHoverX) }}
                  >
                    <div className="absolute inset-y-0 border-l border-dashed border-foreground/30" />
                    {series.map((s) => {
                      const value = s.values[activeHoverOriginalIdx];
                      if (!isFiniteValue(value)) return null;
                      return (
                        <span
                          key={s.id}
                          className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-background"
                          style={{ top: percentStyle(yFraction(value)), backgroundColor: s.color }}
                        />
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>

            <div
              aria-hidden
              className="relative mt-1.5 ml-10 h-3.5 text-3xs whitespace-nowrap text-muted-foreground tabular-nums"
            >
              {hoverTimeLabel !== null && activeHoverX !== null ? (
                <span
                  className="absolute -translate-x-1/2 text-foreground"
                  style={{ left: `clamp(3rem, ${percentStyle(activeHoverX)}, 100% - 3rem)` }}
                >
                  {hoverTimeLabel}
                </span>
              ) : (
                <>
                  {firstTime ? (
                    <span
                      className={
                        lastTime ? "absolute left-0" : "absolute left-1/2 -translate-x-1/2"
                      }
                    >
                      {firstTime}
                    </span>
                  ) : null}
                  {midTime ? (
                    <span className="absolute left-1/2 -translate-x-1/2">{midTime}</span>
                  ) : null}
                  {lastTime ? <span className="absolute right-0">{lastTime}</span> : null}
                </>
              )}
            </div>
          </div>

          <ul className="ml-10 flex flex-wrap gap-x-4 gap-y-1 @2xl/swarm-chart:ml-0 @2xl/swarm-chart:w-52 @2xl/swarm-chart:shrink-0 @2xl/swarm-chart:flex-col @2xl/swarm-chart:flex-nowrap @2xl/swarm-chart:gap-y-2 @2xl/swarm-chart:border-l @2xl/swarm-chart:border-border/60 @2xl/swarm-chart:pl-4">
            {series.map((s) => {
              const value = legendValue(s);
              return (
                <li key={s.id} className="flex min-w-0 items-center gap-1.5 text-2xs">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="truncate text-muted-foreground">{s.label}</span>
                  <span className="ml-auto min-w-[5ch] pl-1 text-right tabular-nums text-foreground">
                    {value !== null ? `${value.toFixed(1)}%` : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
