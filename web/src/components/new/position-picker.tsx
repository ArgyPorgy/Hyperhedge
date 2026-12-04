"use client";

import { fmtEth, fmtUsd, isDeployed, shortHex } from "@hyperhedge/shared";
import { positionManagerAbi, strategyVaultAbi } from "@hyperhedge/shared/abis";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { Address } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Pill } from "@/components/ui/pill";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Row } from "@/components/ui/stat";
import { Banner, Empty, ErrorState } from "@/components/ui/states";
import { npmExtraAbi } from "@/lib/abis";
import { cn } from "@/lib/cn";
import { CFG } from "@/lib/env";
import { positionEthUsd } from "@/lib/liquidity";
import { ASSETS } from "@/lib/env";
import { FEE_LABEL, assetById, classifyHedge, isHedgeable } from "@/lib/pools";
import type { PositionMode } from "@/lib/use-wizard-state";
import { usePoolPrice } from "@/lib/use-pool-price";
import { ProvideLiquidity } from "./provide-liquidity";
import { LivePrice } from "./live-price";

type PosCard = {
  tokenId: bigint;
  token0: Address;
  token1: Address;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  registered: boolean;
  hedgeable: boolean;
  hedgeReason?: string;
};

export function PositionStep({
  pool,
  fee,
  tokenId,
  mode,
  bandEth,
  mint,
  onMode,
  onSelectTokenId,
  onMintChange,
  onMinted,
  error,
}: {
  pool: Address | null;
  fee: number;
  tokenId: string;
  mode: PositionMode;
  bandEth: string;
  mint: {
    mintAmount0: string;
    mintAmount1: string;
    mintUseEth: boolean;
    rangePreset: string;
    priceLow: string;
    priceHigh: string;
    slipBps: number;
  };
  onMode: (m: PositionMode) => void;
  onSelectTokenId: (id: string) => void;
  onMintChange: (p: Partial<typeof mint>) => void;
  onMinted: (tokenId: string) => void;
  error?: string;
}) {
  const { address, isConnected } = useAccount();
  const client = usePublicClient({ chainId: CFG.originChainId });
  const live = usePoolPrice(pool ?? undefined);
  const [manualOpen, setManualOpen] = useState(false);

  const positions = useQuery({
    queryKey: ["npm-positions", CFG.npm, address],
    enabled: !!address && !!client && mode === "pick",
    retry: 2,
    queryFn: async (): Promise<PosCard[]> => {
      if (!client || !address) return [];
      const balance = await client.readContract({
        address: CFG.npm,
        abi: npmExtraAbi,
        functionName: "balanceOf",
        args: [address],
      });
      const n = Number(balance);
      if (n === 0) return [];
      const ids: bigint[] = [];
      // Cap enumeration to keep RPC load reasonable.
      const limit = Math.min(n, 40);
      for (let i = 0; i < limit; i++) {
        const id = await client.readContract({
          address: CFG.npm,
          abi: npmExtraAbi,
          functionName: "tokenOfOwnerByIndex",
          args: [address, BigInt(i)],
        });
        ids.push(id);
      }
      const cards: PosCard[] = [];
      for (const id of ids) {
        const pos = await client.readContract({
          address: CFG.npm,
          abi: positionManagerAbi,
          functionName: "positions",
          args: [id],
        });
        const token0 = pos[2] as Address;
        const token1 = pos[3] as Address;
        const feeTier = Number(pos[4]);
        const tickLower = Number(pos[5]);
        const tickUpper = Number(pos[6]);
        const liquidity = pos[7] as bigint;
        if (liquidity === 0n) continue;
        const hedge = classifyHedge(token0, token1);
        const asset =
          hedge.kind === "hedgeable" || hedge.kind === "launching"
            ? assetById(hedge.assetId, ASSETS)
            : null;
        let registered = false;
        if (asset && isDeployed(asset.vault)) {
          try {
            const sid = await client.readContract({
              address: asset.vault,
              abi: strategyVaultAbi,
              functionName: "strategyId",
              args: [id, address],
            });
            const st = await client.readContract({
              address: asset.vault,
              abi: strategyVaultAbi,
              functionName: "getStrategy",
              args: [sid],
            });
            // status: 0 None, 1 Active, 2 Paused, 3 Closed
            const status = Number(st.status);
            registered = status === 1 || status === 2;
          } catch {
            registered = false;
          }
        }
        cards.push({
          tokenId: id,
          token0,
          token1,
          fee: feeTier,
          tickLower,
          tickUpper,
          liquidity,
          registered,
          hedgeable: hedge.kind === "hedgeable",
          hedgeReason:
            hedge.kind === "hedgeable"
              ? undefined
              : hedge.kind === "launching"
                ? "Launching"
                : hedge.reason,
        });
      }
      // Prefer hedgeable + matching selected pool/fee first.
      return cards.sort((a, b) => {
        const ah = a.hedgeable && !a.registered ? 1 : 0;
        const bh = b.hedgeable && !b.registered ? 1 : 0;
        if (bh !== ah) return bh - ah;
        return Number(b.tokenId - a.tokenId);
      });
    },
  });

  const selectedBn = useMemo(() => {
    try {
      return tokenId.trim() ? BigInt(tokenId.trim()) : null;
    } catch {
      return null;
    }
  }, [tokenId]);

  const selectedMeta = useQuery({
    queryKey: ["npm-position", CFG.npm, selectedBn?.toString()],
    enabled: selectedBn != null && !!client,
    queryFn: async () => {
      if (!client || selectedBn == null) return null;
      const [owner, pos] = await Promise.all([
        client.readContract({
          address: CFG.npm,
          abi: positionManagerAbi,
          functionName: "ownerOf",
          args: [selectedBn],
        }),
        client.readContract({
          address: CFG.npm,
          abi: positionManagerAbi,
          functionName: "positions",
          args: [selectedBn],
        }),
      ]);
      return { owner: owner as Address, pos };
    },
    retry: false,
  });

  const band = Number(bandEth);
  const tinyWarn = useMemo(() => {
    if (!selectedMeta.data || !live.data || !Number.isFinite(band) || band <= 0) return null;
    const pos = selectedMeta.data.pos;
    const info = positionEthUsd({
      liquidity: pos[7] as bigint,
      tickLower: Number(pos[5]),
      tickUpper: Number(pos[6]),
      sqrtPriceX96: live.data.sqrtPriceX96,
    });
    if (info.eth > 0 && info.eth <= band * 1.25) {
      return `Position holds ~${fmtEth(info.eth)} ETH, near your ${fmtEth(band)} ETH band — rehedges may never fire. Use a smaller band.`;
    }
    return null;
  }, [selectedMeta.data, live.data, band]);

  return (
    <div className="flex flex-col gap-4">
      <Segmented
        label="Position source"
        value={mode}
        onChange={onMode}
        options={[
          { value: "pick", label: "Pick existing" },
          { value: "mint", label: "Provide liquidity" },
          { value: "manual", label: "Token id" },
        ]}
      />

      {pool ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface-2 px-4 py-3">
          <span className="text-sm text-text-2">
            Pool · {FEE_LABEL[fee] ?? fee} · {shortHex(pool, 6, 4)}
          </span>
          <LivePrice data={live.data} isLoading={live.isPending} isError={live.isError} onRetry={() => live.refetch()} size="sm" />
        </div>
      ) : (
        <Banner tone="warning">Select a hedgeable pool first.</Banner>
      )}

      {mode === "mint" && pool ? (
        <ProvideLiquidity
          pool={pool}
          fee={fee}
          amount0={mint.mintAmount0}
          amount1={mint.mintAmount1}
          useEth={mint.mintUseEth}
          rangePreset={mint.rangePreset}
          priceLow={mint.priceLow}
          priceHigh={mint.priceHigh}
          slipBps={mint.slipBps}
          onChange={onMintChange}
          onMinted={(id) => {
            onMinted(id);
            onMode("pick");
          }}
        />
      ) : null}

      {mode === "pick" ? (
        <>
          {!isConnected ? (
            <Empty title="Connect a wallet that holds a Uniswap v3 position, or mint one here." className="py-10" />
          ) : positions.isPending ? (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-24 w-full" />
              ))}
            </div>
          ) : positions.isError ? (
            <ErrorState error={positions.error} onRetry={() => positions.refetch()} />
          ) : (positions.data ?? []).length === 0 ? (
            <Empty
              title="No Uniswap v3 positions in this wallet."
              className="py-10"
            />
          ) : (
            <ul className="flex flex-col gap-2">
              {(positions.data ?? []).map((p) => {
                const metrics =
                  live.data && p.hedgeable
                    ? positionEthUsd({
                        liquidity: p.liquidity,
                        tickLower: p.tickLower,
                        tickUpper: p.tickUpper,
                        sqrtPriceX96: live.data.sqrtPriceX96,
                      })
                    : null;
                const selected = selectedBn === p.tokenId;
                const disabled = !p.hedgeable || p.registered;
                return (
                  <li key={p.tokenId.toString()}>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => !disabled && onSelectTokenId(p.tokenId.toString())}
                      className={cn(
                        "flex w-full flex-col gap-2 rounded-control border px-4 py-3 text-left transition-ui",
                        disabled ? "cursor-not-allowed border-border opacity-55" : "border-border hover:border-border-strong",
                        selected && "border-accent bg-accent/10",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-medium text-text">
                          {p.hedgeable ? "WETH / USDC" : "Position"} · {FEE_LABEL[p.fee] ?? p.fee} · #
                          {p.tokenId.toString()}
                        </span>
                        <span className="flex flex-wrap gap-1.5">
                          {p.registered ? <Pill tone="warning">Already registered</Pill> : null}
                          {!p.hedgeable ? <Pill tone="neutral">{p.hedgeReason}</Pill> : null}
                          {metrics ? (
                            <Pill tone={metrics.inRange ? "positive" : "warning"}>
                              {metrics.inRange ? "In range" : "Out of range"}
                            </Pill>
                          ) : null}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <span className="num text-xs text-text-3">
                          Ticks {p.tickLower} → {p.tickUpper}
                        </span>
                        {metrics ? (
                          <>
                            <span className="num text-xs text-text-3">{fmtEth(metrics.eth)} ETH</span>
                            <span className="num text-xs text-text-3">{fmtUsd(metrics.usd)}</span>
                          </>
                        ) : (
                          <span className="num text-xs text-text-3">liq {p.liquidity.toString()}</span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              className="text-xs text-text-3 underline-offset-2 hover:text-text-2 hover:underline"
              onClick={() => {
                setManualOpen((o) => !o);
                if (!manualOpen) onMode("manual");
              }}
            >
              Enter token ID manually
            </button>
          </div>
        </>
      ) : null}

      {mode === "manual" || manualOpen ? (
        <div className="flex flex-col gap-3">
          <Field label="Token id" error={error} htmlFor="tokenId">
            <Input
              id="tokenId"
              inputMode="numeric"
              placeholder="412771"
              value={tokenId}
              invalid={!!error}
              onChange={(e) => onSelectTokenId(e.target.value)}
            />
          </Field>
          {selectedMeta.isFetching ? (
            <p className="text-sm text-text-3">Reading position…</p>
          ) : selectedMeta.data ? (
            <div className="rounded-control border border-border bg-surface-2 px-4 py-3">
              <Row label="Tick lower" value={String(selectedMeta.data.pos[5])} />
              <Row label="Tick upper" value={String(selectedMeta.data.pos[6])} />
              <Row label="Liquidity" value={(selectedMeta.data.pos[7] as bigint).toString()} />
              <Row label="Owner" value={shortHex(selectedMeta.data.owner, 6, 4)} />
              {!isHedgeable({
                hedge: classifyHedge(selectedMeta.data.pos[2] as Address, selectedMeta.data.pos[3] as Address),
              }) ? (
                <div className="mt-2">
                  <Banner tone="warning">
                    {(() => {
                      const h = classifyHedge(
                        selectedMeta.data.pos[2] as Address,
                        selectedMeta.data.pos[3] as Address,
                      );
                      if (h.kind === "no_perp") return "No Hyperliquid perp";
                      if (h.kind === "launching") return "Launching";
                      return "Needs a vault for this pair";
                    })()}
                  </Banner>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {tinyWarn ? <Banner tone="warning">{tinyWarn}</Banner> : null}
      {error && mode !== "manual" ? <Banner tone="negative">{error}</Banner> : null}

      {mode === "pick" && (positions.data ?? []).some((p) => !p.hedgeable) ? (
        <p className="text-xs text-text-3">
          Non-WETH/USDC positions are listed when present but cannot be registered with the deployed vault.
        </p>
      ) : null}

      {mode === "pick" && (positions.data ?? []).length === 0 ? (
        <Button variant="secondary" onClick={() => onMode("mint")}>
          Provide liquidity instead
        </Button>
      ) : null}
    </div>
  );
}
