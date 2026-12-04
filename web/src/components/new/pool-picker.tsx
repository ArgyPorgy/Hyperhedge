"use client";

import { shortHex } from "@hyperhedge/shared";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Pill } from "@/components/ui/pill";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Banner, Empty, ErrorState } from "@/components/ui/states";
import { uniFactoryAbi } from "@/lib/abis";
import { cn } from "@/lib/cn";
import { CFG } from "@/lib/env";
import {
  FEE_LABEL,
  fetchBaseUniV3Pools,
  fetchOnchainWethUsdc,
  fmtCompactUsd,
  isHedgeable,
  type PoolInfo,
  tokenLogo,
  UNI_FACTORY,
} from "@/lib/pools";
import { LivePrice } from "./live-price";
import { usePoolPrice } from "@/lib/use-pool-price";

type SortKey = "tvl" | "volume";

export function PoolPicker({
  selected,
  onSelect,
}: {
  selected: Address | null;
  onSelect: (pool: PoolInfo) => void;
}) {
  const client = usePublicClient({ chainId: CFG.originChainId });
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("tvl");
  const [onlyHedgeable, setOnlyHedgeable] = useState(false);

  const pools = useQuery({
    queryKey: ["base-uni-v3-pools", CFG.originChainId],
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () =>
      fetchBaseUniV3Pools({
        onchain: async () => {
          if (!client) return [];
          return fetchOnchainWethUsdc(async (fee) =>
            client.readContract({
              address: UNI_FACTORY,
              abi: uniFactoryAbi,
              functionName: "getPool",
              args: [CFG.hedgeToken, CFG.quoteToken, fee],
            }),
          );
        },
      }),
  });

  const filtered = useMemo(() => {
    let list = pools.data ?? [];
    if (onlyHedgeable) list = list.filter(isHedgeable);
    const needle = q.trim().toLowerCase();
    if (needle) {
      list = list.filter(
        (p) =>
          p.symbol0.toLowerCase().includes(needle) ||
          p.symbol1.toLowerCase().includes(needle) ||
          p.address.toLowerCase().includes(needle) ||
          `${p.symbol0}/${p.symbol1}`.toLowerCase().includes(needle),
      );
    }
    const key = sort === "tvl" ? "tvlUsd" : "volume24h";
    return [...list].sort((a, b) => (b[key] ?? 0) - (a[key] ?? 0));
  }, [pools.data, q, sort, onlyHedgeable]);

  const selectedPool = (pools.data ?? []).find((p) => p.address.toLowerCase() === selected?.toLowerCase());
  const live = usePoolPrice(selected ?? undefined);

  return (
    <div className="flex flex-col gap-4">
      <Banner tone="accent">
        ETH (WETH/USDC) is live. BTC (cbBTC/USDC) and SOL/USDC are launching — vault addresses drop into config when
        deployed. Reactive subscribes per pool on register.
      </Banner>

      {selected ? (
        <div className="rounded-control border border-accent/40 bg-accent/5 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-sm text-text-2">Selected</span>
              <span className="text-base font-medium text-text">
                {selectedPool ? `${selectedPool.symbol0} / ${selectedPool.symbol1}` : "Pool"}{" "}
                <span className="text-text-3">
                  {selectedPool?.fee ? FEE_LABEL[selectedPool.fee] ?? selectedPool.fee : ""}
                </span>
              </span>
              <span className="num text-xs text-text-3">{shortHex(selected, 8, 6)}</span>
            </div>
            <LivePrice
              data={live.data}
              isLoading={live.isPending}
              isError={live.isError}
              onRetry={() => live.refetch()}
              size="lg"
            />
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Input
          aria-label="Search pools"
          placeholder="Search pair, symbol, or address"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="sm:max-w-xs"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Sort"
            value={sort}
            onChange={setSort}
            options={[
              { value: "tvl", label: "TVL" },
              { value: "volume", label: "Volume" },
            ]}
          />
          <Button
            size="sm"
            variant={onlyHedgeable ? "primary" : "secondary"}
            onClick={() => setOnlyHedgeable((v) => !v)}
          >
            Hedgeable now
          </Button>
        </div>
      </div>

      {pools.isPending ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : pools.isError ? (
        <ErrorState error={pools.error} onRetry={() => pools.refetch()} />
      ) : filtered.length === 0 ? (
        <Empty title="No pools match." className="py-10" />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-control border border-border">
          {filtered.map((p) => {
            const active = selected?.toLowerCase() === p.address.toLowerCase();
            const ok = isHedgeable(p);
            return (
              <li key={p.address}>
                <button
                  type="button"
                  disabled={!ok}
                  onClick={() => ok && onSelect(p)}
                  className={cn(
                    "flex w-full flex-col gap-2 px-4 py-3 text-left transition-ui sm:flex-row sm:items-center sm:justify-between",
                    ok ? "hover:bg-surface-2/70" : "cursor-not-allowed opacity-60",
                    active && "bg-accent/10",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="relative flex size-9 shrink-0">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={tokenLogo(p.token0, p.logo0)}
                        alt=""
                        className="size-6 rounded-full border border-border bg-surface-2"
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.visibility = "hidden";
                        }}
                      />
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={tokenLogo(p.token1, p.logo1)}
                        alt=""
                        className="absolute bottom-0 right-0 size-6 rounded-full border border-border bg-surface-2"
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.visibility = "hidden";
                        }}
                      />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-text">
                          {p.symbol0} / {p.symbol1}
                        </span>
                        <span className="num text-xs text-text-3">{p.fee ? FEE_LABEL[p.fee] ?? String(p.fee) : "—"}</span>
                        {ok ? (
                          <Pill tone="positive">Hedgeable now</Pill>
                        ) : p.hedge.kind === "launching" ? (
                          <Pill tone="accent" title={p.hedge.detail} pulse>
                            Launching
                          </Pill>
                        ) : p.hedge.kind === "needs_vault" ? (
                          <Pill tone="warning" title={p.hedge.detail}>
                            {p.hedge.reason}
                          </Pill>
                        ) : p.hedge.kind === "no_perp" ? (
                          <Pill tone="neutral">{p.hedge.reason}</Pill>
                        ) : null}
                      </div>
                      {p.hedge.kind === "launching" || p.hedge.kind === "needs_vault" ? (
                        <p className="mt-0.5 text-xs text-text-3">{p.hedge.detail}</p>
                      ) : null}
                      <p className="num mt-0.5 text-xs text-text-3">{shortHex(p.address, 8, 6)}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-4 text-right sm:flex-col sm:items-end sm:gap-0.5">
                    <span className="num text-sm text-text">TVL {fmtCompactUsd(p.tvlUsd)}</span>
                    <span className="num text-xs text-text-3">24h {fmtCompactUsd(p.volume24h)}</span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
