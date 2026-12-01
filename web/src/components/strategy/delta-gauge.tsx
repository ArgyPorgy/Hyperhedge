"use client";

import { fmtEth } from "@hyperhedge/shared";
import { cn } from "@/lib/cn";

/** Horizontal gauge: net delta centered in ±band. */
export function DeltaGauge({
  netEth,
  bandEth,
  targetEth,
  hedgeEth,
  className,
}: {
  netEth: number | null;
  bandEth: number | null;
  targetEth?: number | null;
  hedgeEth?: number | null;
  className?: string;
}) {
  const band = Math.max(bandEth ?? 0, 1e-9);
  const net = netEth ?? 0;
  const clamped = Math.max(-1.5, Math.min(1.5, net / band));
  const pct = ((clamped + 1.5) / 3) * 100;
  const inBand = netEth != null && bandEth != null && Math.abs(net) <= band;

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="label">Net delta</span>
        <span className={cn("num text-lg font-medium", inBand ? "text-text" : "text-warning")}>
          {fmtEth(netEth, { sign: true })} ETH
        </span>
      </div>
      <div className="relative h-2 rounded-full bg-surface-2">
        <div
          className="absolute inset-y-0 left-1/4 right-1/4 rounded-full bg-accent/15"
          title="Band"
        />
        <div className="absolute inset-y-0 left-1/2 w-px bg-border-strong" />
        <div
          className={cn(
            "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg",
            inBand ? "bg-accent" : "bg-warning",
          )}
          style={{ left: `${pct}%` }}
        />
      </div>
      <div className="flex flex-col gap-1 text-xs text-text-3 sm:flex-row sm:justify-between">
        <span className="num">−{fmtEth(bandEth)} band</span>
        <span className="num truncate">
          Short {fmtEth(hedgeEth)} · Target {fmtEth(targetEth)}
        </span>
        <span className="num">+{fmtEth(bandEth)} band</span>
      </div>
    </div>
  );
}
