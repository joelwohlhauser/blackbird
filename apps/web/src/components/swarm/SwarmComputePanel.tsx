import { Slider } from "@base-ui/react/slider";
import type { SwarmComputeLiveState, SwarmLimits, SwarmMetricSample } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CpuIcon, MemoryStickIcon } from "lucide-react";
import { useState } from "react";

import { type SwarmChartTimeRange } from "~/swarmTabStore";
import { DraftInput } from "../ui/draft-input";
import { SwarmMetricChart } from "./SwarmMetricChart";
import { SwarmPageHeader } from "./SwarmPageHeader";

function formatGiB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

function clampCap(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(5, Math.min(100, Math.round(raw)));
}

function ComputeLimit({
  label,
  usage,
  color,
  value,
  disabled,
  onCommit,
}: {
  readonly label: string;
  readonly usage: number | null;
  readonly color: string;
  readonly value: number;
  readonly disabled: boolean;
  readonly onCommit: (value: number) => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const cap = preview ?? value;
  return (
    <>
      <Slider.Root
        min={5}
        max={100}
        disabled={disabled}
        value={cap}
        onValueChange={setPreview}
        onValueCommitted={(next) => {
          setPreview(null);
          onCommit(next);
        }}
      >
        <div className="relative flex h-6 items-center">
          <div aria-hidden className="h-2 w-full overflow-hidden rounded-full bg-foreground/10">
            {usage !== null && (
              <div
                className="h-full rounded-full"
                style={{ width: `${Math.min(100, usage)}%`, backgroundColor: color }}
              />
            )}
          </div>
          <Slider.Control className="absolute inset-y-0 right-0 left-[5%] flex touch-none items-center data-disabled:cursor-default cursor-ew-resize">
            <Slider.Track className="relative h-2 w-full">
              <Slider.Thumb
                aria-label={label}
                aria-valuetext={`${cap}%`}
                className="top-1/2 flex size-6 items-center justify-center rounded-sm has-focus-visible:outline-2 has-focus-visible:outline-ring"
              >
                <span className="h-4 w-0.5 rounded-full bg-foreground ring-1 ring-background" />
              </Slider.Thumb>
            </Slider.Track>
          </Slider.Control>
        </div>
      </Slider.Root>
      <label className="flex items-center justify-between gap-2 text-muted-foreground">
        <span>{label}</span>
        <DraftInput
          type="number"
          size="sm"
          className="w-20 shrink-0"
          min={5}
          max={100}
          disabled={disabled}
          value={String(cap)}
          onCommit={(raw) =>
            onCommit(clampCap(raw.trim() === "" ? Number.NaN : Number(raw), value))
          }
        />
      </label>
    </>
  );
}

export function SwarmComputePanel({
  compute,
  limits,
  samples,
  timeRange,
  onTimeRangeChange,
  disabled = false,
  onUpdateLimits,
}: {
  readonly compute: SwarmComputeLiveState;
  readonly limits: SwarmLimits;
  readonly samples: ReadonlyArray<SwarmMetricSample>;
  readonly timeRange?: SwarmChartTimeRange | undefined;
  readonly onTimeRangeChange?: ((next: SwarmChartTimeRange) => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly onUpdateLimits: (next: SwarmLimits) => void;
}) {
  const gt = useGT();
  const usedMemBytes = Math.max(0, compute.totalMemoryBytes - compute.availableMemoryBytes);
  const swarmCpuPercent = compute.swarmCpuPercent ?? null;
  const showSwarmCpu =
    compute.linuxCgroupActive ||
    swarmCpuPercent !== null ||
    samples.some((s) => s.swarmCpuPercent != null);
  const effectiveCpuCap = compute.linuxCgroupActive
    ? (compute.effectiveMaxCpuPercent ?? compute.maxCpuPercent)
    : compute.maxCpuPercent;
  const hostCpuColor = showSwarmCpu ? "var(--chart-4, #a78bfa)" : "var(--info)";
  const cpuColor = compute.linuxCgroupActive ? "var(--info)" : hostCpuColor;
  const cpu = compute.cpuPercent === null ? gt`n/a` : `${compute.cpuPercent.toFixed(1)}%`;
  const swarmCpu = swarmCpuPercent === null ? gt`n/a` : `${swarmCpuPercent.toFixed(1)}%`;
  const resources = [
    {
      key: "maxCpuPercent",
      icon: CpuIcon,
      label: compute.linuxCgroupActive ? gt`Shared swarm CPU` : gt`Host CPU`,
      limit: compute.linuxCgroupActive ? gt`Max swarm CPU (%)` : gt`Max host CPU (%)`,
      value: compute.linuxCgroupActive ? swarmCpuPercent : compute.cpuPercent,
      color: cpuColor,
      reading: compute.linuxCgroupActive
        ? gt`Swarm ${{ swarmPct: swarmCpu }} / ${{ cap: effectiveCpuCap }}% · Host ${{ hostPct: cpu }} (${{ cores: compute.cpuCount }} cores)`
        : gt`${{ pct: cpu }} / ${{ cap: effectiveCpuCap }}% (${{ cores: compute.cpuCount }} cores)`,
    },
    {
      key: "maxMemoryPercent",
      icon: MemoryStickIcon,
      label: gt`Host memory`,
      limit: gt`Max host RAM (%)`,
      value: compute.memoryPercent,
      color: "var(--success)",
      reading: gt`${{ pct: compute.memoryPercent.toFixed(1) }}% / ${{ cap: compute.maxMemoryPercent }}% (${{ used: formatGiB(usedMemBytes) }} / ${{ total: formatGiB(compute.totalMemoryBytes) }} GiB)`,
    },
  ] as const;

  return (
    <div className="@container/compute min-w-0 space-y-3 text-xs">
      <SwarmPageHeader
        title={gt`Compute`}
        description={
          compute.linuxCgroupActive
            ? gt`A Linux cgroup enforces the lowest CPU limit across active swarms. New chats wait when host memory exceeds its limit.`
            : gt`New chats wait when host CPU or memory exceeds its limit.`
        }
      />
      <div className="grid min-w-0 gap-3 @2xl/compute:grid-cols-2">
        {resources.map(({ key, icon: Icon, label, limit, value, color, reading }) => (
          <div
            key={key}
            className="flex min-w-0 flex-col justify-end gap-1.5 rounded-lg border border-border bg-card/60 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Icon className="size-4" style={{ color }} />
                {label}
              </span>
              <span className="text-muted-foreground tabular-nums">{reading}</span>
            </div>
            <ComputeLimit
              label={limit}
              usage={value}
              color={color}
              value={limits.compute[key]}
              disabled={disabled}
              onCommit={(next) => {
                if (next === limits.compute[key]) return;
                onUpdateLimits({
                  ...limits,
                  compute: { ...limits.compute, [key]: next },
                });
              }}
            />
          </div>
        ))}
      </div>
      <SwarmMetricChart
        title={gt`Compute Utilization History`}
        timestamps={samples.map((s) => s.sampledAt)}
        timeRange={timeRange}
        onTimeRangeChange={onTimeRangeChange}
        series={[
          ...(showSwarmCpu
            ? [
                {
                  id: "swarm-cpu",
                  label: gt`Shared swarm CPU %`,
                  color: "var(--info)",
                  values: samples.map((s) => s.swarmCpuPercent ?? null),
                },
              ]
            : []),
          {
            id: "cpu",
            label: gt`Host CPU %`,
            color: hostCpuColor,
            values: samples.map((s) => s.cpuPercent),
          },
          {
            id: "mem",
            label: gt`Host Memory %`,
            color: "var(--success)",
            values: samples.map((s) => s.memoryPercent),
          },
        ]}
        thresholds={[
          {
            label: compute.linuxCgroupActive
              ? gt`Swarm CPU cap ${{ pct: effectiveCpuCap }}%`
              : gt`CPU cap ${{ pct: effectiveCpuCap }}%`,
            value: effectiveCpuCap,
            color: cpuColor,
          },
          {
            label: gt`RAM cap ${{ pct: limits.compute.maxMemoryPercent }}%`,
            value: limits.compute.maxMemoryPercent,
            color: "var(--success)",
          },
        ]}
        emptyLabel={gt`Waiting for first compute telemetry sample…`}
      />
    </div>
  );
}
