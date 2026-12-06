import type { IsoDateTime } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { LayoutDashboardIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useTheme } from "~/hooks/useTheme";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const DASHBOARD_CSP_META =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;\">";

function buildDashboardThemeStyle(resolvedTheme: "light" | "dark"): string {
  const tokens =
    resolvedTheme === "dark"
      ? [
          "color-scheme: dark;",
          "--bb-bg: #111111;",
          "--bb-card: #18181b;",
          "--bb-border: #27272a;",
          "--bb-text: #f4f4f5;",
          "--bb-muted: #a1a1aa;",
          "--bb-accent: #38bdf8;",
          "--bb-success: #34d399;",
          "--bb-warning: #f59e0b;",
          "--bb-danger: #f87171;",
        ].join(" ")
      : [
          "color-scheme: light;",
          "--bb-bg: #ffffff;",
          "--bb-card: #f4f4f5;",
          "--bb-border: #e4e4e7;",
          "--bb-text: #18181b;",
          "--bb-muted: #52525b;",
          "--bb-accent: #0284c7;",
          "--bb-success: #059669;",
          "--bb-warning: #d97706;",
          "--bb-danger: #dc2626;",
        ].join(" ");
  // oxlint-disable-next-line t3code/no-untranslated-copy -- inline CSS tokens injected into sandboxed dashboard iframe
  return `<style data-blackbird-theme>:root { ${tokens} } html, body { margin: 0; background: transparent; color: var(--bb-text); font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif; }</style>`;
}

function buildDashboardSrcDoc(rawHtml: string, resolvedTheme: "light" | "dark"): string {
  const headPrefix = `${DASHBOARD_CSP_META}${buildDashboardThemeStyle(resolvedTheme)}`;
  let html = rawHtml;
  if (/<html([^>]*)>/i.test(html)) {
    html = html.replace(/<html([^>]*)>/i, (_match, attrs: string) =>
      /\bdata-theme\s*=/i.test(attrs)
        ? `<html${attrs.replace(/\bdata-theme\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `data-theme="${resolvedTheme}"`)}>`
        : `<html${attrs} data-theme="${resolvedTheme}">`,
    );
  }
  if (/<head[\s>]/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>${headPrefix}`);
  }
  if (/<html[\s>]/i.test(html)) {
    return html.replace(/<html([^>]*)>/i, `<html$1><head>${headPrefix}</head>`);
  }
  return `<!doctype html><html data-theme="${resolvedTheme}"><head><meta charset="utf-8">${headPrefix}</head><body>${html}</body></html>`;
}

function formatGenerationDuration(
  durationMs: number,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string {
  if (durationMs < 1_000) {
    return gt`took ${{ ms: Math.max(1, Math.round(durationMs)) }}ms`;
  }
  if (durationMs < 60_000) {
    const seconds =
      durationMs < 10_000 ? (durationMs / 1_000).toFixed(1) : Math.round(durationMs / 1_000);
    return gt`took ${{ seconds }}s`;
  }
  return gt`took ${{ duration: formatDuration(durationMs, m) }}`;
}

function formatUpdatedAgo(
  updatedAt: IsoDateTime,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string | null {
  const targetMs = Date.parse(updatedAt);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = Math.max(0, nowMs - targetMs);
  if (diffMs < 60_000) return gt`Updated just now`;
  return gt`Updated ${{ duration: formatDuration(diffMs, m) }} ago`;
}

export function SwarmDashboardPanel({
  html,
  updatedAt,
  lastDurationMs = null,
  updating,
  onRefresh,
}: {
  readonly html: string | null;
  readonly updatedAt: IsoDateTime | null;
  readonly lastDurationMs?: number | null | undefined;
  readonly updating: boolean;
  readonly onRefresh?: (() => Promise<void> | void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { resolvedTheme } = useTheme();
  const [requestPending, setRequestPending] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const busy = updating || requestPending;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes relative dashboard age once every 30 seconds while mounted
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const triggerRefresh = () => {
    if (!onRefresh || busy) return;
    setRequestPending(true);
    void Promise.resolve()
      .then(() => onRefresh())
      .catch(() => undefined)
      .finally(() => {
        setRequestPending(false);
      });
  };

  const updatedAgoLabel = updatedAt ? formatUpdatedAgo(updatedAt, nowMs, gt, m) : null;
  const absoluteUpdatedAt = updatedAt
    ? new Date(updatedAt).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  const durationLabel =
    lastDurationMs != null && Number.isFinite(lastDurationMs)
      ? formatGenerationDuration(lastDurationMs, gt, m)
      : null;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground">{gt`Swarm Dashboard`}</h3>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {updatedAgoLabel && absoluteUpdatedAt ? (
              <Tooltip>
                <TooltipTrigger render={<span className="cursor-default" />}>
                  {updatedAgoLabel}
                </TooltipTrigger>
                <TooltipPopup>{absoluteUpdatedAt}</TooltipPopup>
              </Tooltip>
            ) : (
              <span>{gt`High-level overview of swarm progress.`}</span>
            )}
            {durationLabel ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-2xs tabular-nums">{durationLabel}</span>
              </>
            ) : null}
          </div>
        </div>
        <Button
          size="xs"
          variant="outline"
          disabled={busy || !onRefresh}
          aria-busy={busy}
          onClick={triggerRefresh}
        >
          <RefreshCwIcon className={busy ? "size-3 animate-spin" : "size-3"} />
          {busy ? gt`Updating…` : html ? gt`Refresh` : gt`Generate`}
        </Button>
      </div>

      {html ? (
        <iframe
          title={gt`Swarm dashboard`}
          sandbox="allow-scripts"
          srcDoc={buildDashboardSrcDoc(html, resolvedTheme)}
          className="min-h-[420px] w-full flex-1 border-0 bg-transparent"
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border/60 bg-card/30 p-8 text-center">
          <LayoutDashboardIcon className="size-7 text-muted-foreground/70" />
          <div className="max-w-md space-y-1">
            <div className="text-xs font-medium text-foreground">
              {busy ? gt`Generating initial dashboard…` : gt`No dashboard generated yet.`}
            </div>
            <p className="text-2xs text-muted-foreground">
              {gt`A hidden reporter agent synthesizes a quick high-level overview whenever tasks finish or you click Generate.`}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !onRefresh}
            onClick={triggerRefresh}
          >
            <RefreshCwIcon className={busy ? "size-3.5 animate-spin" : "size-3.5"} />
            {busy ? gt`Generating…` : gt`Generate dashboard`}
          </Button>
        </div>
      )}
    </div>
  );
}
