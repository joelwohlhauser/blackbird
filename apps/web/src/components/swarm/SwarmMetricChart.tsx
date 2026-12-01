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

export function SwarmMetricChart({
  title,
  subtitle,
  timestamps,
  series,
  thresholds = [],
  emptyLabel,
  height = 176,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly timestamps: ReadonlyArray<string>;
  readonly series: ReadonlyArray<SwarmChartSeries>;
  readonly thresholds?: ReadonlyArray<SwarmChartThreshold> | undefined;
  readonly emptyLabel: string;
  readonly height?: number | undefined;
}) {
  const width = 640;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 24;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const hasPoints = series.some((s) => s.values.some((v) => v !== null));

  const paths = (() => {
    const count = Math.max(2, timestamps.length);
    return series.map((entry) => {
      const segments: Array<string> = [];
      let active = false;
      entry.values.forEach((value, idx) => {
        if (value === null || !Number.isFinite(value)) {
          active = false;
          return;
        }
        const x =
          timestamps.length <= 1
            ? padLeft + plotWidth / 2
            : padLeft + (idx / (count - 1)) * plotWidth;
        const clamped = Math.max(0, Math.min(100, value));
        const y = padTop + plotHeight - (clamped / 100) * plotHeight;
        segments.push(`${active ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)}`);
        active = true;
      });
      return {
        ...entry,
        d: segments.join(" "),
      };
    });
  })();

  const firstTime = timestamps[0]
    ? new Date(timestamps[0]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "";
  const lastTime =
    timestamps.length > 0
      ? new Date(timestamps.at(-1)!).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border/70 bg-card/50 p-3.5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-medium text-foreground">{title}</h4>
          {subtitle ? <p className="text-2xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {series.map((s) => (
            <span
              key={s.id}
              className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground"
            >
              <span className="size-2 rounded-full" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      </div>

      {!hasPoints ? (
        <div
          className="flex items-center justify-center rounded border border-dashed border-border/60 text-xs text-muted-foreground"
          style={{ height }}
        >
          {emptyLabel}
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full overflow-visible select-none"
          style={{ height }}
          role="img"
          aria-label={title}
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

          {paths.map((entry) =>
            entry.d ? (
              <path
                key={entry.id}
                d={entry.d}
                fill="none"
                stroke={entry.color}
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null,
          )}

          {firstTime ? (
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
          {lastTime ? (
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
      )}
    </div>
  );
}
