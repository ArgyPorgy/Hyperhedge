import type { ApiLoop } from "@hyperhedge/shared";
import { fmtMs } from "@hyperhedge/shared";
import { cn } from "@/lib/cn";

const SEGMENTS = [
  { key: "originToReactive", label: "Origin → Reactive", className: "bg-accent-3" },
  { key: "reactiveToCallback", label: "Reactive → callback", className: "bg-accent-2" },
  { key: "callbackToFill", label: "Callback → fill", className: "bg-accent" },
] as const;

/** Three legs in accent shades, widths proportional to ms on a scale shared by the visible rows. */
export function LegBar({ loop, scaleMs, className }: { loop: ApiLoop; scaleMs: number; className?: string }) {
  const settledOrder = loop.orderSz != null;
  return (
    <div className={cn("flex h-1.5 w-full items-center gap-px overflow-hidden rounded-full bg-surface-2", className)}>
      {SEGMENTS.map((s, i) => {
        const ms = loop.legs[s.key];
        // The fill leg only exists for loops that sent an order.
        if (s.key === "callbackToFill" && !settledOrder) return null;
        if (ms == null) {
          const prevDone = i === 0 || loop.legs[SEGMENTS[i - 1]?.key ?? "originToReactive"] != null;
          return loop.status === "pending" && prevDone ? (
            <span key={s.key} className="h-full w-6 animate-pulse-dot rounded-full bg-accent/40" title={`${s.label}: waiting`} />
          ) : null;
        }
        return (
          <span
            key={s.key}
            className={cn("h-full min-w-0.5 transition-[width] duration-150 ease-out", s.className)}
            style={{ width: `${Math.min(100, (ms / scaleMs) * 100)}%` }}
            title={`${s.label}: ${fmtMs(ms)}`}
          />
        );
      })}
    </div>
  );
}

export function LegLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-3">
      {SEGMENTS.map((s) => (
        <span key={s.key} className="flex items-center gap-1.5">
          <span className={cn("h-1.5 w-3 shrink-0 rounded-full", s.className)} />
          <span className="truncate">{s.label}</span>
        </span>
      ))}
    </div>
  );
}
