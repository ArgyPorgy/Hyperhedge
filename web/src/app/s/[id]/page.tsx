"use client";

import { fmtEth, fmtUsd, shortHex } from "@hyperhedge/shared";
import { use, useMemo, useState } from "react";
import type { Address } from "viem";
import { PriceChart } from "@/components/charts/price";
import { LivePrice } from "@/components/new/live-price";
import { LoopTimeline } from "@/components/loops/loop-timeline";
import { DeltaGauge } from "@/components/strategy/delta-gauge";
import { HedgePanel } from "@/components/strategy/hedge-panel";
import { StrategyControls } from "@/components/strategy/controls";
import { strategyBadge } from "@/components/overview/strategies-table";
import { Card, CardHeader } from "@/components/ui/card";
import { Pill } from "@/components/ui/pill";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";
import { Row, Stat } from "@/components/ui/stat";
import { Empty, ErrorState } from "@/components/ui/states";
import { CopyText, HashChip } from "@/components/ui/hash-chip";
import { useLoops, useSeries, useStrategy } from "@/lib/api";
import { ApiError } from "@/lib/api";
import { usePoolPrice } from "@/lib/use-pool-price";

const WINDOWS = [
  { value: "1h", label: "1h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
] as const;

export default function StrategyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [window, setWindow] = useState<(typeof WINDOWS)[number]["value"]>("24h");
  const strategy = useStrategy(id);
  const series = useSeries(id, window);
  const loopsQ = useLoops({ strategy: id, limit: 40 });
  const loops = useMemo(() => loopsQ.data?.pages.flatMap((p) => p.items) ?? [], [loopsQ.data]);
  const live = usePoolPrice((strategy.data?.pool as Address | undefined) ?? undefined);

  if (strategy.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-8 w-64" />
        <Card>
          <SkeletonRows rows={6} />
        </Card>
      </div>
    );
  }

  if (strategy.isError || !strategy.data) {
    const missing = strategy.error instanceof ApiError && strategy.error.status === 404;
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-lg font-semibold">Strategy</h1>
        <Card>
          {missing ? (
            <Empty title="Strategy not found." />
          ) : (
            <ErrorState error={strategy.error} onRetry={() => strategy.refetch()} />
          )}
        </Card>
      </div>
    );
  }

  const s = strategy.data;
  const badge = strategyBadge(s);
  const fees0 = Number(s.fees.amount0) / 1e18;
  const fees1 = Number(s.fees.amount1) / 1e6;
  const livePx = live.data?.priceUsd ?? s.delta.priceUsd;
  const feeUsd = livePx != null ? fees0 * livePx + fees1 : null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="num max-w-full truncate text-lg font-semibold">
              <span className="sm:hidden">{shortHex(s.id, 6, 4)}</span>
              <span className="hidden sm:inline">{shortHex(s.id, 10, 8)}</span>
            </h1>
            <CopyText value={s.id} display="Copy id" className="text-xs sm:min-h-0" />
            <Pill tone={badge.tone}>{badge.label}</Pill>
            {s.guardianLocked ? <Pill tone="warning">Guardian</Pill> : null}
          </div>
          <p className="text-sm text-text-2">
            WETH/USDC · #{s.tokenId} · Owner{" "}
            <CopyText value={s.owner} display={shortHex(s.owner, 6, 4)} className="inline text-sm" />
          </p>
          <LivePrice
            data={live.data}
            isLoading={live.isPending}
            isError={live.isError}
            onRetry={() => live.refetch()}
            size="sm"
          />
        </div>
        <Segmented label="Window" value={window} onChange={setWindow} options={[...WINDOWS]} />
      </div>

      <div className="grid gap-px overflow-hidden rounded-card border border-border bg-border md:grid-cols-4">
        <div className="bg-surface-1 p-5 md:col-span-2">
          <DeltaGauge
            netEth={s.delta.netEth}
            bandEth={s.delta.bandEth}
            targetEth={s.delta.targetEth}
            hedgeEth={s.delta.hedgeEth}
          />
        </div>
        <div className="bg-surface-1 p-5">
          <Stat
            label="LP"
            value={`${fmtEth(s.delta.lpEth)} ETH`}
            sub={fmtUsd(s.delta.lpUsd)}
            tone={s.delta.inRange === false ? "warning" : undefined}
          />
        </div>
        <div className="bg-surface-1 p-5">
          <Stat
            label="Last loop"
            value={s.lastLoop ? `#${s.lastLoop.seq}` : "—"}
            sub={s.lastLoop ? s.lastLoop.status : "Waiting for first loop"}
          />
        </div>
      </div>

      <Card>
        <CardHeader
          title="Price"
          meta={
            <LivePrice
              data={live.data}
              isLoading={live.isPending}
              isError={live.isError}
              onRetry={() => live.refetch()}
              size="sm"
            />
          }
        />
        <div className="min-w-0 px-4 pb-4 sm:px-5 sm:pb-5">
          {series.isPending ? (
            <Skeleton className="h-[220px] w-full sm:h-[280px]" />
          ) : series.isError || !series.data ? (
            <ErrorState error={series.error} onRetry={() => series.refetch()} />
          ) : series.data.price.length === 0 ? (
            <Empty title="No price samples." className="py-16" />
          ) : (
            <PriceChart
              series={series.data}
              loops={loops}
              rangeLow={s.delta.rangeLowUsd}
              rangeHigh={s.delta.rangeHighUsd}
            />
          )}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Hedge" />
          <HedgePanel strategy={s} />
        </Card>
        <Card>
          <CardHeader title="Fees · params" />
          <div className="px-5 py-2">
            <Row label="Fees (WETH)" value={fmtEth(fees0)} />
            <Row label="Fees (USDC)" value={fmtUsd(fees1)} />
            <Row label="Fees USD" value={fmtUsd(feeUsd)} />
            <Row label="Protocol cut" value={`${fmtUsd(Number(s.fees.protocol1) / 1e6)} USDC`} />
            <Row label="Cooldown" value={`${s.params.cooldown}s`} />
            <Row label="Max slip" value={`${s.params.maxSlipBps} bps`} />
            <Row label="Max lev" value={`${(s.params.maxLevX100 / 100).toFixed(2)}×`} />
            <Row label="Created" value={<HashChip chainId={s.originChainId} hash={s.createdTx} />} />
            <Row
              label="Loops 24h"
              value={`${s.loops24h}${s.lastLoop?.ts ? ` · p50 pending` : ""}`}
            />
            <Row label="Open alerts" value={s.openAlerts} />
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Controls" />
        <StrategyControls strategy={s} />
      </Card>

      <Card>
        <CardHeader title="Loops" meta={loops.length ? `${loops.length}` : undefined} />
        <LoopTimeline
          filters={{ strategy: id, limit: 30 }}
          emptyText="Waiting for first loop."
        />
      </Card>
    </div>
  );
}
