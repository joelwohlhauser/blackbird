import type { IsoDateTime } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { LayoutDashboardIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";

const DASHBOARD_CSP_META =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;\">";

function buildDashboardSrcDoc(rawHtml: string): string {
  if (/<head[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${DASHBOARD_CSP_META}`);
  }
  if (/<html[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<html([^>]*)>/i, `<html$1><head>${DASHBOARD_CSP_META}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${DASHBOARD_CSP_META}</head><body>${rawHtml}</body></html>`;
}

export function SwarmDashboardPanel({
  html,
  updatedAt,
  updateCount,
  updating,
  onRefresh,
}: {
  readonly html: string | null;
  readonly updatedAt: IsoDateTime | null;
  readonly updateCount: number;
  readonly updating: boolean;
  readonly onRefresh?: (() => Promise<void> | void) | undefined;
}) {
  const gt = useGT();
  const [requestPending, setRequestPending] = useState(false);
  const busy = updating || requestPending;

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

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground">{gt("Swarm Dashboard")}</h3>
          <p className="text-xs text-muted-foreground">
            {updatedAt
              ? gt("Updated {time} · {count} updates", {
                  time: new Date(updatedAt).toLocaleString([], {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  }),
                  count: updateCount,
                })
              : gt(
                  "Live domain dashboard generated automatically from board progress, #general updates, and notes/.",
                )}
          </p>
        </div>
        <Button
          size="xs"
          variant="outline"
          disabled={busy || !onRefresh}
          aria-busy={busy}
          onClick={triggerRefresh}
        >
          <RefreshCwIcon className={busy ? "size-3 animate-spin" : "size-3"} />
          {busy ? gt("Updating…") : html ? gt("Refresh") : gt("Generate")}
        </Button>
      </div>

      {html ? (
        <iframe
          title={gt("Swarm dashboard")}
          sandbox="allow-scripts"
          srcDoc={buildDashboardSrcDoc(html)}
          className="min-h-[420px] w-full flex-1 rounded-lg border border-border/70 bg-background"
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border/60 bg-card/30 p-8 text-center">
          <LayoutDashboardIcon className="size-7 text-muted-foreground/70" />
          <div className="max-w-md space-y-1">
            <div className="text-xs font-medium text-foreground">
              {busy ? gt("Generating initial dashboard…") : gt("No dashboard generated yet.")}
            </div>
            <p className="text-2xs text-muted-foreground">
              {gt(
                "A hidden reporter agent synthesizes charts, metrics, and status tailored to this swarm whenever tasks finish or you click Generate.",
              )}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !onRefresh}
            onClick={triggerRefresh}
          >
            <RefreshCwIcon className={busy ? "size-3.5 animate-spin" : "size-3.5"} />
            {busy ? gt("Generating…") : gt("Generate dashboard")}
          </Button>
        </div>
      )}
    </div>
  );
}
