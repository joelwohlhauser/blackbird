import { useGT } from "gt-react";
import { ChartAreaIcon, ChartColumnIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import type { SwarmBurnBucket, SwarmBurnChartKind, SwarmChartTimeRange } from "~/swarmTabStore";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  formatAxisTime,
  latestTimestampMs,
  type SwarmChartSeries,
  SwarmChartCustomRange,
  SwarmChartRangeToggle,
  visibleSampleIndices,
} from "./SwarmMetricChart";

const BUCKETS = ["15m", "1h", "6h", "1d"] as const;
const MAX_BARS = 240;
const Y_TICK_STEPS = [0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100] as const;
const MAX_Y_INTERVALS = 4;
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function bucketStart(ms: number, bucket: SwarmBurnBucket): number {
  if (bucket === "15m") return Math.floor(ms / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;
  const date = new Date(ms);
  date.setMinutes(0, 0, 0);
  if (bucket === "6h") date.setHours(date.getHours() - (date.getHours() % 6));
  if (bucket === "1d") date.setHours(0);
  return date.getTime();
}

function nextBucketStart(startMs: number, bucket: SwarmBurnBucket): number {
  if (bucket === "15m") return startMs + QUARTER_HOUR_MS;
  if (bucket === "1h") return startMs + HOUR_MS;
  const date = new Date(startMs);
  if (bucket === "6h") date.setHours(date.getHours() + 6);
  else date.setDate(date.getDate() + 1);
  const next = bucketStart(date.getTime(), bucket);
  return next > startMs ? next : startMs + HOUR_MS;
}

function bucketStarts(
  firstMs: number,
  lastMs: number,
  bucket: SwarmBurnBucket,
): ReadonlyArray<number> | null {
  const starts: Array<number> = [];
  for (let start = bucketStart(firstMs, bucket); start <= lastMs;) {
    starts.push(start);
    if (starts.length > MAX_BARS) return null;
    start = nextBucketStart(start, bucket);
  }
  return starts;
}

function barIndexAt(starts: ReadonlyArray<number>, ms: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (starts[mid]! <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function fitScale(max: number) {
  const step = Y_TICK_STEPS.find((candidate) => max / candidate <= MAX_Y_INTERVALS) ?? 100;
  const hi = Math.max(step, Math.ceil(max / step) * step);
  return {
    hi,
    ticks: Array.from({ length: Math.round(hi / step) + 1 }, (_, index) => index * step),
  };
}

function stackLayers<T extends { readonly values: ReadonlyArray<number> }>(
  layers: ReadonlyArray<T>,
): ReadonlyArray<
  T & { readonly lower: ReadonlyArray<number>; readonly upper: ReadonlyArray<number> }
> {
  const stacked = [];
  let base = layers[0]?.values.map(() => 0) ?? [];
  for (const layer of layers) {
    const upper = base.map((value, index) => value + (layer.values[index] ?? 0));
    stacked.push({ ...layer, lower: base, upper });
    base = upper;
  }
  return stacked;
}

function outlinePath(
  xs: ReadonlyArray<number>,
  ys: ReadonlyArray<number>,
  values: ReadonlyArray<number>,
) {
  return xs
    .slice(1)
    .flatMap((x, index) =>
      (values[index] ?? 0) > 0 || (values[index + 1] ?? 0) > 0
        ? [`M${xs[index]},${ys[index]}L${x},${ys[index + 1]}`]
        : [],
    )
    .join("");
}

function areaPath(
  xs: ReadonlyArray<number>,
  lower: ReadonlyArray<number>,
  upper: ReadonlyArray<number>,
) {
  const top = xs.map((x, index) => `${x},${upper[index]}`);
  const bottom = xs.map((x, index) => `${x},${lower[index]}`).toReversed();
  return `M${top.join("L")}L${bottom.join("L")}Z`;
}

function formatPercent(value: number): string {
  return value >= 10 || value === 0 ? value.toFixed(0) : value.toFixed(1);
}

export function SwarmBurnChart({
  title,
  subtitle,
  timestamps,
  series,
  hiddenIds,
  onHiddenIdsChange,
  bucket,
  onBucketChange,
  kind,
  onKindChange,
  emptyLabel,
  height = 168,
  timeRange,
  onTimeRangeChange,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly timestamps: ReadonlyArray<string>;
  readonly series: ReadonlyArray<SwarmChartSeries>;
  readonly hiddenIds: ReadonlyArray<string>;
  readonly onHiddenIdsChange: (next: ReadonlyArray<string>) => void;
  readonly bucket: SwarmBurnBucket;
  readonly onBucketChange: (next: SwarmBurnBucket) => void;
  readonly kind: SwarmBurnChartKind;
  readonly onKindChange: (next: SwarmBurnChartKind) => void;
  readonly emptyLabel: string;
  readonly height?: number | undefined;
  readonly timeRange?: SwarmChartTimeRange | undefined;
  readonly onTimeRangeChange?: ((next: SwarmChartTimeRange) => void) | undefined;
}) {
  const gt = useGT();
  const [hoveredBar, setHoveredBar] = useState<number | null>(null);
  const bucketLabels: Record<SwarmBurnBucket, string> = {
    "15m": gt`Per 15 min`,
    "1h": gt`Per hour`,
    "6h": gt`Per 6 hours`,
    "1d": gt`Per day`,
  };

  const parsedTimestamps = timestamps.map((ts) => Date.parse(ts));
  const latestSampleMs = latestTimestampMs(parsedTimestamps);
  const visibleIndices = visibleSampleIndices(parsedTimestamps, latestSampleMs, timeRange);
  const firstMs = parsedTimestamps[visibleIndices[0] ?? -1];
  const lastMs = parsedTimestamps[visibleIndices.at(-1) ?? -1];
  const startsFor = (candidate: SwarmBurnBucket) =>
    firstMs !== undefined && lastMs !== undefined && Number.isFinite(firstMs + lastMs)
      ? bucketStarts(firstMs, lastMs, candidate)
      : [];
  const startsByBucket = new Map(BUCKETS.map((candidate) => [candidate, startsFor(candidate)]));
  const effectiveBucket = startsByBucket.get(bucket)
    ? bucket
    : (BUCKETS.find((candidate) => startsByBucket.get(candidate)) ?? "1d");
  const barStarts = startsByBucket.get(effectiveBucket) ?? [];
  const barCount = barStarts.length;

  const hidden = new Set(hiddenIds);
  const shownSeries = series.filter((entry) => !hidden.has(entry.id));
  const burnBySeries = new Map(
    series.map((entry) => {
      const bars = Array.from({ length: barCount }, () => 0);
      for (let pos = 1; pos < visibleIndices.length; pos++) {
        const previous = entry.values[visibleIndices[pos - 1]!];
        const current = entry.values[visibleIndices[pos]!];
        const ms = parsedTimestamps[visibleIndices[pos]!]!;
        if (previous == null || current == null || current <= previous || !Number.isFinite(ms)) {
          continue;
        }
        const bar = barIndexAt(barStarts, ms);
        bars[bar] = (bars[bar] ?? 0) + (current - previous);
      }
      return [entry.id, bars] as const;
    }),
  );
  const barTotals = Array.from({ length: barCount }, (_, bar) =>
    shownSeries.reduce((sum, entry) => sum + (burnBySeries.get(entry.id)?.[bar] ?? 0), 0),
  );
  const scale = fitScale(Math.max(0, ...barTotals));
  const activeBar = hoveredBar !== null && hoveredBar < barCount ? hoveredBar : null;
  const includeDate =
    effectiveBucket === "6h" ||
    effectiveBucket === "1d" ||
    (barStarts.at(-1) ?? 0) - (barStarts[0] ?? 0) > 20 * HOUR_MS;
  const barStartLabel = (bar: number) => formatAxisTime(barStarts[bar] ?? 0, includeDate);

  const areaXs =
    barCount === 1 ? [0, 100] : barStarts.map((_, bar) => ((bar + 0.5) / barCount) * 100);
  const areaY = (value: number) => 100 - (value / scale.hi) * 100;
  const areaLayers = stackLayers(
    shownSeries.map((entry) => {
      const bars = burnBySeries.get(entry.id) ?? [];
      return { ...entry, values: areaXs.map((_, index) => bars[barCount === 1 ? 0 : index] ?? 0) };
    }),
  );

  const toggleSeries = (id: string) =>
    onHiddenIdsChange(
      hidden.has(id) ? hiddenIds.filter((hiddenId) => hiddenId !== id) : [...hiddenIds, id],
    );

  return (
    <div className="@container/swarm-chart min-w-0 overflow-hidden rounded-lg border border-border/70 bg-card/50 p-3.5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-xs font-medium text-foreground">{title}</h4>
          <p className="text-2xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            variant="segmented"
            value={[kind]}
            onValueChange={(next) => {
              if (next[0] === "bars" || next[0] === "area") onKindChange(next[0]);
            }}
            aria-label={gt`Chart type`}
          >
            <Toggle value="bars" aria-label={gt`Bar chart`}>
              <ChartColumnIcon className="size-3.5" />
            </Toggle>
            <Toggle value="area" aria-label={gt`Area chart`}>
              <ChartAreaIcon className="size-3.5" />
            </Toggle>
          </ToggleGroup>
          <Select
            value={effectiveBucket}
            onValueChange={(next) => {
              const match = BUCKETS.find((candidate) => candidate === next);
              if (match) onBucketChange(match);
            }}
          >
            <SelectTrigger size="xs" aria-label={gt`Bar size`} className="w-32 min-w-0">
              <SelectValue>{(value: SwarmBurnBucket) => bucketLabels[value]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {BUCKETS.map((candidate) => (
                <SelectItem
                  key={candidate}
                  value={candidate}
                  disabled={!startsByBucket.get(candidate)}
                >
                  {bucketLabels[candidate]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {timeRange && onTimeRangeChange ? (
            <SwarmChartRangeToggle
              timeRange={timeRange}
              latestSampleMs={latestSampleMs}
              onTimeRangeChange={onTimeRangeChange}
            />
          ) : null}
        </div>
      </div>

      {timeRange?.preset === "custom" && onTimeRangeChange ? (
        <SwarmChartCustomRange timeRange={timeRange} onTimeRangeChange={onTimeRangeChange} />
      ) : null}

      {barCount === 0 ? (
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
                    className="absolute right-0 translate-y-1/2 text-3xs text-muted-foreground tabular-nums"
                    style={{ bottom: `${(tick / scale.hi) * 100}%` }}
                  >
                    {formatPercent(tick)}%
                  </span>
                ))}
              </div>
              <div
                role="img"
                aria-label={title}
                className="relative min-w-0 flex-1 select-none"
                style={{ height }}
                onMouseLeave={() => setHoveredBar(null)}
              >
                {scale.ticks.map((tick) => (
                  <div
                    key={tick}
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 border-t border-border/60"
                    style={{ bottom: `${(tick / scale.hi) * 100}%` }}
                  />
                ))}
                {kind === "area" ? (
                  <svg
                    aria-hidden
                    className="pointer-events-none absolute inset-0 size-full overflow-visible"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                  >
                    {areaLayers.map((layer) => (
                      <g key={layer.id}>
                        <path
                          d={areaPath(areaXs, layer.lower.map(areaY), layer.upper.map(areaY))}
                          fill={layer.color}
                          fillOpacity={0.35}
                        />
                        <path
                          d={outlinePath(areaXs, layer.upper.map(areaY), layer.values)}
                          fill="none"
                          stroke={layer.color}
                          strokeWidth={1.5}
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    ))}
                  </svg>
                ) : null}
                <div className={cn("absolute inset-0 flex", barCount > 60 ? "gap-px" : "gap-0.5")}>
                  {barStarts.map((startMs, bar) => (
                    <div
                      key={startMs}
                      className={cn(
                        "flex h-full min-w-0 flex-1 flex-col-reverse rounded-t-sm",
                        activeBar === bar && "bg-foreground/5",
                      )}
                      onMouseEnter={() => setHoveredBar(bar)}
                    >
                      {kind === "bars" &&
                        shownSeries.map((entry) => {
                          const value = burnBySeries.get(entry.id)?.[bar] ?? 0;
                          return value > 0 ? (
                            <div
                              key={entry.id}
                              className="shrink-0 first:rounded-b-none last:rounded-t-sm"
                              style={{
                                height: `${(value / scale.hi) * 100}%`,
                                backgroundColor: entry.color,
                              }}
                            />
                          ) : null;
                        })}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div
              aria-hidden
              className="relative mt-1.5 ml-10 h-3.5 text-3xs whitespace-nowrap text-muted-foreground tabular-nums"
            >
              {activeBar !== null ? (
                <span
                  className="absolute -translate-x-1/2 text-foreground"
                  style={{
                    left: `clamp(3rem, ${((activeBar + 0.5) / barCount) * 100}%, 100% - 3rem)`,
                  }}
                >
                  {barStartLabel(activeBar)}
                </span>
              ) : (
                <>
                  <span className="absolute left-0">{barStartLabel(0)}</span>
                  {barCount >= 3 ? (
                    <span className="absolute left-1/2 -translate-x-1/2">
                      {barStartLabel(Math.floor(barCount / 2))}
                    </span>
                  ) : null}
                  {barCount >= 2 ? (
                    <span className="absolute right-0">{barStartLabel(barCount - 1)}</span>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <ul className="ml-10 flex flex-wrap gap-x-4 gap-y-1 @2xl/swarm-chart:ml-0 @2xl/swarm-chart:w-52 @2xl/swarm-chart:shrink-0 @2xl/swarm-chart:flex-col @2xl/swarm-chart:flex-nowrap @2xl/swarm-chart:gap-y-0.5 @2xl/swarm-chart:border-l @2xl/swarm-chart:border-border/60 @2xl/swarm-chart:pl-3">
            {series.map((entry) => {
              const isHidden = hidden.has(entry.id);
              const value = activeBar !== null ? burnBySeries.get(entry.id)?.[activeBar] : null;
              return (
                <li key={entry.id} className="min-w-0">
                  <button
                    type="button"
                    aria-pressed={!isHidden}
                    onClick={() => toggleSeries(entry.id)}
                    className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-2xs hover:bg-foreground/5"
                  >
                    <span
                      aria-hidden
                      className="size-2.5 shrink-0 rounded-xs border"
                      style={{
                        borderColor: entry.color,
                        backgroundColor: isHidden ? "transparent" : entry.color,
                      }}
                    />
                    <span
                      className={cn(
                        "truncate text-left",
                        isHidden ? "text-muted-foreground/50" : "text-muted-foreground",
                      )}
                    >
                      {entry.label}
                    </span>
                    <span className="ml-auto min-w-[5ch] pl-1 text-right text-foreground tabular-nums">
                      {value != null && !isHidden ? `+${formatPercent(value)}%` : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
