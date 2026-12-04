"use client";

import { fmtEth, fmtMs, fmtUsd } from "@hyperhedge/shared";
import { ArrowRight, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useAccount } from "wagmi";
import { LivePrice } from "@/components/new/live-price";
import { LoopTimeline } from "@/components/loops/loop-timeline";
import { StrategiesTable } from "@/components/overview/strategies-table";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Stat } from "@/components/ui/stat";
import { Empty, ErrorState } from "@/components/ui/states";
import { useOverview, useStrategies } from "@/lib/api";
import { CFG } from "@/lib/env";
import { usePoolPrice } from "@/lib/use-pool-price";

const signed = (v: number | null | undefined) => fmtUsd(v, { sign: true });
const tone = (v: number | null | undefined) => (v == null || v === 0 ? undefined : v > 0 ? "positive" : "negative");

export default function OverviewPage() {
  const { address } = useAccount();
  const [scope, setScope] = useState<"all" | "mine">("all");
  const owner = scope === "mine" ? address : undefined;
  const overview = useOverview();
  const strategies = useStrategies(owner);
  const live = usePoolPrice(CFG.pool);
  const o = overview.data;
  const loading = overview.isPending;
  const hedgePnl = o ? o.pnl24h.hedgeRealizedUsd + o.pnl24h.hedgeUnrealizedUsd - o.pnl24h.tradingFeesUsd : null;

  const noStrategies = !strategies.isPending && !strategies.isError && (strategies.data?.length ?? 0) === 0 && scope === "all";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-lg font-semibold">Overview</h1>
        <span className="flex items-center gap-2 text-sm text-text-2">
          ETH
          <LivePrice
            data={live.data}
            isLoading={live.isPending}
            isError={live.isError}
            onRetry={() => live.refetch()}
            size="sm"
          />
        </span>
      </div>

      {overview.isError && !o ? (
        <Card>
          <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-border bg-border sm:grid-cols-2 lg:grid-cols-5">
          <div className="min-w-0 bg-surface-1 p-4 sm:p-5">
            <Stat
              size="lg"
              label="Net delta"
              loading={loading}
              value={`${fmtEth(o?.netDeltaEth, { sign: true })} ETH`}
              sub={o?.priceUsd != null ? fmtUsd((o?.netDeltaEth ?? 0) * o.priceUsd, { sign: true }) : undefined}
            />
          </div>
          <div className="min-w-0 bg-surface-1 p-4 sm:p-5">
            <Stat
              size="lg"
              label="Equity"
              loading={loading}
              value={fmtUsd(o?.equityUsd)}
              sub={`Short ${fmtEth(o?.hedgedEth)} ETH`}
            />
          </div>
          <div className="col-span-2 min-w-0 bg-surface-1 p-4 sm:p-5 lg:col-span-1">
            <span className="label">24h PnL</span>
            <div className="mt-2 grid grid-cols-3 gap-3 lg:grid-cols-1 lg:gap-1">
              {[
                ["Fees", o?.pnl24h.feesUsd],
                ["Hedge", hedgePnl],
                ["Funding", o?.pnl24h.fundingUsd],
              ].map(([label, v]) => (
                <div key={label as string} className="flex min-w-0 items-baseline justify-between gap-2">
                  <span className="text-sm text-text-2">{label}</span>
                  <span
                    className={
                      tone(v as number) === "positive"
                        ? "num truncate text-sm text-positive"
                        : tone(v as number) === "negative"
                          ? "num truncate text-sm text-negative"
                          : "num truncate text-sm text-text"
                    }
                  >
                    {loading ? "—" : signed(v as number | null)}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div className="min-w-0 bg-surface-1 p-4 sm:p-5">
            <Stat
              size="lg"
              label="Loops 24h"
              loading={loading}
              value={o?.loops24h ?? 0}
              sub={o ? `p50 ${fmtMs(o.latency24h.p50)} · p95 ${fmtMs(o.latency24h.p95)}` : undefined}
            />
          </div>
          <div className="min-w-0 bg-surface-1 p-4 sm:p-5">
            <Stat
              size="lg"
              label="Open alerts"
              loading={loading}
              tone={o && o.openAlerts > 0 ? "warning" : undefined}
              value={o?.openAlerts ?? 0}
              sub={
                o
                  ? `${o.strategies.active} active · ${o.strategies.paused} paused · ${o.strategies.closed} closed`
                  : undefined
              }
            />
          </div>
        </div>
      )}

      <Card>
        <CardHeader
          title="Strategies"
          action={
            address ? (
              <Segmented
                label="Strategy scope"
                value={scope}
                onChange={setScope}
                options={[
                  { value: "all", label: "All" },
                  { value: "mine", label: "Mine" },
                ]}
              />
            ) : null
          }
        />
        {strategies.isPending ? (
          <SkeletonRows rows={3} />
        ) : strategies.isError ? (
          <ErrorState error={strategies.error} onRetry={() => strategies.refetch()} />
        ) : noStrategies ? (
          <Empty
            title="No strategies."
            action={
              <Button asChild variant="primary">
                <Link href="/new">
                  <Plus />
                  Create strategy
                </Link>
              </Button>
            }
          />
        ) : strategies.data.length === 0 ? (
          <Empty title="No strategies for this wallet." />
        ) : (
          <StrategiesTable strategies={strategies.data} />
        )}
      </Card>

      {noStrategies ? null : (
        <Card>
          <CardHeader
            title="Recent loops"
            action={
              <Button asChild size="sm" variant="ghost">
                <Link href="/loops">
                  All loops
                  <ArrowRight />
                </Link>
              </Button>
            }
          />
          <LoopTimeline filters={{ limit: 8 }} paginate={false} showStrategy emptyText="No loops yet." />
        </Card>
      )}
    </div>
  );
}
