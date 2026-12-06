import type { SwarmComputeLiveState, SwarmLimits, SwarmMetricSample } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CpuIcon, MemoryStickIcon, ServerIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { DraftInput } from "../ui/draft-input";
import { SwarmMetricChart } from "./SwarmMetricChart";

function formatGiB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

function clampCap(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(5, Math.min(100, Math.round(raw)));
}

export function SwarmComputePanel({
  compute,
  limits,
  samples,
  disabled = false,
  onUpdateLimits,
}: {
  readonly compute: SwarmComputeLiveState;
  readonly limits: SwarmLimits;
  readonly samples: ReadonlyArray<SwarmMetricSample>;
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
  const hostCpuColor = showSwarmCpu ? "var(--chart-4, #c084fc)" : "var(--info, #38bdf8)";

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-foreground">{gt("Host Compute Resources")}</h3>
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {compute.linuxCgroupActive && compute.sliceName
              ? gt("Enforced by Linux systemd user slice ({slice}) and spawn admission gates.", {
                  slice: compute.sliceName,
                })
              : gt("Enforced via host resource spawn admission gates on this environment.")}
          </p>
        </div>
        <Badge
          variant={compute.linuxCgroupActive ? "success" : "outline"}
          size="sm"
          className="shrink-0"
        >
          <ServerIcon className="mr-1 size-3" />
          {compute.linuxCgroupActive ? gt("cgroup slice active") : gt("Admission gated")}
        </Badge>
      </div>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
        <div className="min-w-0 space-y-3 rounded-lg border border-border/70 bg-card/50 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
              <CpuIcon className="size-4 text-info" />
              {gt("CPU Utilization")}
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              {showSwarmCpu
                ? gt("Swarm {swarmPct} / {cap}% · Host {hostPct} ({cores} cores)", {
                    swarmPct:
                      swarmCpuPercent === null ? gt("n/a") : `${swarmCpuPercent.toFixed(1)}%`,
                    cap: effectiveCpuCap,
                    hostPct:
                      compute.cpuPercent === null ? gt("n/a") : `${compute.cpuPercent.toFixed(1)}%`,
                    cores: compute.cpuCount,
                  })
                : gt("{pct} / {cap}% ({cores} cores)", {
                    pct:
                      compute.cpuPercent === null ? gt("n/a") : `${compute.cpuPercent.toFixed(1)}%`,
                    cap: effectiveCpuCap,
                    cores: compute.cpuCount,
                  })}
            </span>
          </div>
          <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-muted/60">
            {showSwarmCpu && compute.cpuPercent !== null ? (
              <div
                className="absolute inset-y-0 left-0 rounded-full transition-[width]"
                style={{
                  width: `${Math.min(100, compute.cpuPercent)}%`,
                  backgroundColor: "color-mix(in srgb, var(--chart-4, #c084fc) 45%, transparent)",
                }}
              />
            ) : null}
            {(showSwarmCpu ? swarmCpuPercent : compute.cpuPercent) !== null ? (
              <div
                className="relative h-full rounded-full bg-info transition-[width]"
                style={{
                  width: `${Math.min(100, (showSwarmCpu ? swarmCpuPercent : compute.cpuPercent) ?? 0)}%`,
                }}
              />
            ) : null}
            <div
              className="absolute inset-y-0 w-0.5 bg-info/60"
              style={{ left: `${effectiveCpuCap}%` }}
            />
          </div>
          <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              {compute.linuxCgroupActive ? gt("Max swarm CPU (%)") : gt("Max host CPU (%)")}
            </span>
            <DraftInput
              type="number"
              size="sm"
              className="w-24"
              min={5}
              max={100}
              disabled={disabled}
              value={String(limits.compute.maxCpuPercent)}
              onCommit={(raw) =>
                onUpdateLimits({
                  ...limits,
                  compute: {
                    ...limits.compute,
                    maxCpuPercent: clampCap(
                      raw.trim() === "" ? Number.NaN : Number(raw),
                      limits.compute.maxCpuPercent,
                    ),
                  },
                })
              }
            />
          </label>
        </div>

        <div className="min-w-0 space-y-3 rounded-lg border border-border/70 bg-card/50 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
              <MemoryStickIcon className="size-4 text-success" />
              {gt("Memory Utilization")}
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              {gt("{pct}% / {cap}% ({used} / {total} GiB)", {
                pct: compute.memoryPercent.toFixed(1),
                cap: compute.maxMemoryPercent,
                used: formatGiB(usedMemBytes),
                total: formatGiB(compute.totalMemoryBytes),
              })}
            </span>
          </div>
          <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-muted/60">
            <div
              className="h-full rounded-full bg-success transition-[width]"
              style={{ width: `${Math.min(100, compute.memoryPercent)}%` }}
            />
            <div
              className="absolute inset-y-0 w-0.5 bg-success/60"
              style={{ left: `${compute.maxMemoryPercent}%` }}
            />
          </div>
          <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>{gt("Max host RAM (%)")}</span>
            <DraftInput
              type="number"
              size="sm"
              className="w-24"
              min={5}
              max={100}
              disabled={disabled}
              value={String(limits.compute.maxMemoryPercent)}
              onCommit={(raw) =>
                onUpdateLimits({
                  ...limits,
                  compute: {
                    ...limits.compute,
                    maxMemoryPercent: clampCap(
                      raw.trim() === "" ? Number.NaN : Number(raw),
                      limits.compute.maxMemoryPercent,
                    ),
                  },
                })
              }
            />
          </label>
        </div>
      </div>

      <SwarmMetricChart
        title={gt("Compute Utilization History")}
        subtitle={gt("Rolling 24h CPU & RAM percentage")}
        timestamps={samples.map((s) => s.sampledAt)}
        series={[
          ...(showSwarmCpu
            ? [
                {
                  id: "swarm-cpu",
                  label: gt("Shared swarm CPU %"),
                  color: "var(--info, #38bdf8)",
                  values: samples.map((s) => s.swarmCpuPercent ?? null),
                },
              ]
            : []),
          {
            id: "cpu",
            label: gt("Host CPU %"),
            color: hostCpuColor,
            values: samples.map((s) => s.cpuPercent),
          },
          {
            id: "mem",
            label: gt("Host Memory %"),
            color: "var(--success, #34d399)",
            values: samples.map((s) => s.memoryPercent),
          },
        ]}
        thresholds={[
          {
            label: compute.linuxCgroupActive
              ? gt("Swarm CPU cap {pct}%", { pct: effectiveCpuCap })
              : gt("CPU cap {pct}%", { pct: effectiveCpuCap }),
            value: effectiveCpuCap,
            color: "var(--info, #38bdf8)",
          },
          {
            label: gt("RAM cap {pct}%", { pct: limits.compute.maxMemoryPercent }),
            value: limits.compute.maxMemoryPercent,
            color: "var(--success, #34d399)",
          },
        ]}
        emptyLabel={gt("Waiting for first compute telemetry sample…")}
      />
    </div>
  );
}
