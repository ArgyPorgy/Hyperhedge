"use client";

import { type ApiStrategy, fmtAgo, fmtEth, fmtUsd, shortHex } from "@hyperhedge/shared";
import { useRouter } from "next/navigation";
import { Pill } from "@/components/ui/pill";
import { cn } from "@/lib/cn";
import { MODE_TEXT, STATUS_LABEL, STATUS_TONE, STRATEGY_TONE } from "@/lib/copy";

const GRID =
  "grid grid-cols-[minmax(0,1.3fr)_120px_minmax(0,1.3fr)_88px_88px_96px_112px_minmax(0,1fr)] items-center gap-x-4";

export function strategyBadge(s: ApiStrategy): { label: string; tone: "positive" | "warning" | "neutral" | "negative" } {
  if (s.status === "active" && s.openAlerts > 0) return { label: "Degraded", tone: "warning" };
  if (s.status === "active" && s.mode.effective != null && s.mode.effective > 0) {
    return { label: MODE_TEXT[s.mode.effective] ?? "Restricted", tone: "warning" };
  }
  const label = s.status === "withdrawn" ? "Withdrawn" : s.status[0]?.toUpperCase() + s.status.slice(1);
  return { label, tone: STRATEGY_TONE[s.status] === "positive" ? "positive" : STRATEGY_TONE[s.status] === "warning" ? "warning" : "neutral" };
}

export function StrategiesTable({ strategies }: { strategies: ApiStrategy[] }) {
  const router = useRouter();
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[960px]">
        <div className={cn(GRID, "h-9 border-b border-border px-5 text-xs text-text-3")}>
          <span>Strategy</span>
          <span>Status</span>
          <span>Range</span>
          <span className="text-right">LP</span>
          <span className="text-right">Short</span>
          <span className="text-right">Net delta</span>
          <span className="text-right">Margin</span>
          <span className="text-right">Last loop</span>
        </div>
        <ul>
          {strategies.map((s) => {
            const badge = strategyBadge(s);
            const margin = s.account?.accountValue ?? (s.snapshot.accountValue ? Number(s.snapshot.accountValue) / 1e6 : null);
            const lev = margin && s.delta.hedgeEth != null && s.delta.priceUsd ? (s.delta.hedgeEth * s.delta.priceUsd) / margin : null;
            return (
              <li key={s.id} className="border-b border-border last:border-b-0">
                <button
                  type="button"
                  onClick={() => router.push(`/s/${s.id}`)}
                  className={cn(GRID, "h-12 w-full px-5 text-left transition-ui hover:bg-surface-2/60")}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="num truncate text-sm text-text">{shortHex(s.id, 8, 6)}</span>
                    <span className="truncate text-xs text-text-3">WETH/USDC 0.05% · #{s.tokenId}</span>
                  </span>
                  <span>
                    <Pill tone={badge.tone}>{badge.label}</Pill>
                  </span>
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn("size-1.5 shrink-0 rounded-full", s.delta.inRange ? "bg-positive" : "bg-warning")}
                      title={s.delta.inRange ? "In range" : "Out of range"}
                    />
                    <span className="num truncate text-sm text-text-2">
                      {fmtUsd(s.delta.rangeLowUsd)} – {fmtUsd(s.delta.rangeHighUsd)}
                    </span>
                  </span>
                  <span className="num text-right text-sm text-text">{fmtEth(s.delta.lpEth)}</span>
                  <span className="num text-right text-sm text-text">{fmtEth(s.delta.hedgeEth)}</span>
                  <span
                    className={cn(
                      "num text-right text-sm",
                      s.delta.netEth == null
                        ? "text-text-3"
                        : Math.abs(s.delta.netEth) > (s.delta.bandEth ?? 0)
                          ? "text-warning"
                          : "text-text",
                    )}
                  >
                    {fmtEth(s.delta.netEth, { sign: true })}
                  </span>
                  <span className="num text-right text-sm text-text">
                    {fmtUsd(margin)}
                    <span className="ml-1 text-text-3">{lev != null ? `${lev.toFixed(2)}×` : ""}</span>
                  </span>
                  <span className="flex items-center justify-end gap-2">
                    {s.lastLoop ? (
                      <>
                        <span className="num text-xs text-text-3">{fmtAgo(s.lastLoop.ts ? s.lastLoop.ts * 1000 : null)}</span>
                        <Pill tone={STATUS_TONE[s.lastLoop.status]} pulse={s.lastLoop.status === "pending"}>
                          {STATUS_LABEL[s.lastLoop.status]}
                        </Pill>
                      </>
                    ) : (
                      <span className="text-xs text-text-3">Waiting</span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
