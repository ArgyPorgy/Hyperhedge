"use client";

import type { ApiLoopStats, LegStats } from "@hyperhedge/shared";
import { fmtMs } from "@hyperhedge/shared";
import { scaleBand, scaleLinear } from "@visx/scale";
import { ParentSize } from "@visx/responsive";
import { Bar } from "@visx/shape";
import { Empty } from "@/components/ui/states";
import { cn } from "@/lib/cn";

const MARGIN = { top: 8, right: 8, bottom: 28, left: 8 };

function Histogram({
  stats,
  width,
  height,
}: {
  stats: ApiLoopStats;
  width: number;
  height: number;
}) {
  const innerW = Math.max(0, width - MARGIN.left - MARGIN.right);
  const innerH = Math.max(0, height - MARGIN.top - MARGIN.bottom);
  const bins = stats.histogram;
  const max = Math.max(1, ...bins.map((b) => b.count));
  const x = scaleBand({
    domain: bins.map((_, i) => String(i)),
    range: [0, innerW],
    padding: 0.18,
  });
  const y = scaleLinear({ domain: [0, max], range: [innerH, 0] });

  const label = (b: (typeof bins)[number]) => {
    if (b.upper == null) return `≥${fmtMs(b.lower)}`;
    if (b.lower === 0) return `<${fmtMs(b.upper)}`;
    return fmtMs(b.upper);
  };

  return (
    <svg width={width} height={height} role="img" aria-label="Latency histogram" className="max-w-full overflow-visible">
      <g transform={`translate(${MARGIN.left},${MARGIN.top})`}>
        {bins.map((b, i) => {
          const bw = x.bandwidth();
          const bh = innerH - (y(b.count) ?? 0);
          return (
            <g key={i}>
              <Bar
                x={x(String(i)) ?? 0}
                y={y(b.count) ?? 0}
                width={bw}
                height={Math.max(0, bh)}
                fill="var(--color-accent)"
                fillOpacity={b.count === 0 ? 0.15 : 0.85}
                rx={2}
              />
              {width >= 360 ? (
                <text
                  x={(x(String(i)) ?? 0) + bw / 2}
                  y={innerH + 14}
                  textAnchor="middle"
                  className="fill-text-3"
                  style={{ fontSize: width < 420 ? 9 : 10, fontFamily: "var(--font-mono)" }}
                >
                  {label(b)}
                </text>
              ) : null}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

function LegRow({ name, s }: { name: string; s: LegStats }) {
  return (
    <>
      <div className="flex flex-col gap-1 border-b border-border py-2 last:border-0 sm:hidden">
        <span className="truncate text-sm text-text-2">{name}</span>
        <div className="grid grid-cols-4 gap-2 text-xs text-text-3">
          <span>
            n <span className="num text-text">{s.n}</span>
          </span>
          <span className="text-right">
            p50 <span className="num text-text">{fmtMs(s.p50)}</span>
          </span>
          <span className="text-right">
            p95 <span className="num text-text">{fmtMs(s.p95)}</span>
          </span>
          <span className="text-right">
            max <span className="num text-text-2">{fmtMs(s.max)}</span>
          </span>
        </div>
      </div>
      <div className="hidden grid-cols-[minmax(0,1.4fr)_64px_72px_72px_72px] items-center gap-3 border-b border-border py-2 last:border-0 sm:grid">
        <span className="truncate text-sm text-text-2">{name}</span>
        <span className="num text-right text-sm text-text-3">{s.n}</span>
        <span className="num text-right text-sm text-text">{fmtMs(s.p50)}</span>
        <span className="num text-right text-sm text-text">{fmtMs(s.p95)}</span>
        <span className="num text-right text-sm text-text-2">{fmtMs(s.max)}</span>
      </div>
    </>
  );
}

export function LatencyPanel({ stats, className }: { stats: ApiLoopStats; className?: string }) {
  if (stats.count === 0) {
    return <Empty title="No loops yet." className="py-10" />;
  }

  return (
    <div className={cn("flex flex-col gap-5", className)}>
      <div className="h-44 w-full min-w-0">
        <ParentSize>
          {({ width, height }: { width: number; height: number }) =>
            width > 0 && height > 0 ? <Histogram stats={stats} width={width} height={height} /> : null
          }
        </ParentSize>
      </div>
      <div className="min-w-0">
        <div className="hidden grid-cols-[minmax(0,1.4fr)_64px_72px_72px_72px] items-center gap-3 border-b border-border pb-2 text-xs text-text-3 sm:grid">
          <span>Leg</span>
          <span className="text-right">n</span>
          <span className="text-right">p50</span>
          <span className="text-right">p95</span>
          <span className="text-right">max</span>
        </div>
        <LegRow name="Origin → Reactive" s={stats.legs.originToReactive} />
        <LegRow name="Reactive → Callback" s={stats.legs.reactiveToCallback} />
        <LegRow name="Callback → Fill" s={stats.legs.callbackToFill} />
        <LegRow name="Total" s={stats.legs.total} />
        <p className="mt-2 text-xs text-text-3">
          Observed {Math.round(stats.observedShare * 100)}% · chain timestamps are lower bounds
        </p>
      </div>
    </div>
  );
}
