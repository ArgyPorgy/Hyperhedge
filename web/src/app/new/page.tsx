"use client";

import {
  DEFAULT_HEDGER_PARAMS,
  PARAM_BOUNDS,
  assetLive,
  chainName,
  isDeployed,
  predictHedger,
  shortHex,
  strategyId,
} from "@hyperhedge/shared";
import {
  erc20Abi,
  hedgerFactoryAbi,
  positionManagerAbi,
  strategyVaultAbi,
} from "@hyperhedge/shared/abis";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { type Address, type Hex, maxUint256, parseUnits } from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { LivePrice } from "@/components/new/live-price";
import { PoolPicker } from "@/components/new/pool-picker";
import { PositionStep } from "@/components/new/position-picker";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Input, Slider, Toggle } from "@/components/ui/field";
import { CopyText, HashChip } from "@/components/ui/hash-chip";
import { Skeleton } from "@/components/ui/skeleton";
import { Row } from "@/components/ui/stat";
import { Banner, Empty } from "@/components/ui/states";
import { cn } from "@/lib/cn";
import { ASSETS, CFG } from "@/lib/env";
import { assetById, classifyHedge } from "@/lib/pools";
import { usePoolPrice } from "@/lib/use-pool-price";
import { useWizardState } from "@/lib/use-wizard-state";

const STEPS = ["Pool", "Position", "Hedge", "Margin", "Review"] as const;

type TxStep = {
  id: string;
  chainId: number;
  chain: string;
  label: string;
  run: () => Promise<Hex>;
};

export default function NewStrategyPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <NewStrategyWizard />
    </Suspense>
  );
}

function NewStrategyWizard() {
  const router = useRouter();
  const { address, isConnected, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const write = useWriteContract();
  const originClient = usePublicClient({ chainId: CFG.originChainId });
  const { state, patch, tokenIdBn } = useWizardState();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [txError, setTxError] = useState<string | null>(null);
  const [txBusy, setTxBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Partial<Record<string, Hex>>>({});

  const step = state.step;
  const live = usePoolPrice(state.pool ?? undefined);

  const position = useQuery({
    queryKey: ["npm-position", CFG.npm, tokenIdBn?.toString()],
    enabled: tokenIdBn != null && !!originClient,
    queryFn: async () => {
      if (!originClient || tokenIdBn == null) return null;
      const [owner, pos] = await Promise.all([
        originClient.readContract({
          address: CFG.npm,
          abi: positionManagerAbi,
          functionName: "ownerOf",
          args: [tokenIdBn],
        }),
        originClient.readContract({
          address: CFG.npm,
          abi: positionManagerAbi,
          functionName: "positions",
          args: [tokenIdBn],
        }),
      ]);
      return { owner: owner as Address, pos };
    },
    retry: false,
  });

  const asset = useMemo(() => assetById(state.assetId, ASSETS) ?? ASSETS[0]!, [state.assetId]);

  const id = useMemo(() => {
    if (!address || tokenIdBn == null || !isDeployed(asset.vault)) return null;
    return strategyId(CFG.originChainId, asset.vault, tokenIdBn, address);
  }, [address, tokenIdBn, asset.vault]);

  const hedger = useMemo(() => {
    if (!id || !isDeployed(asset.hedgerFactory)) return null;
    try {
      return predictHedger(asset.hedgerFactory, id, asset.hedgerInitCodeHash);
    } catch {
      return null;
    }
  }, [id, asset.hedgerFactory, asset.hedgerInitCodeHash]);

  const bandSz = useMemo(() => {
    try {
      const eth = Number(state.bandEth);
      if (!Number.isFinite(eth) || eth <= 0) return null;
      return BigInt(Math.round(eth * 1e8));
    } catch {
      return null;
    }
  }, [state.bandEth]);

  const marginRaw = useMemo(() => {
    try {
      const n = Number(state.marginUsdc);
      if (!Number.isFinite(n) || n <= 0 || n > 50) return null;
      return parseUnits(state.marginUsdc, 6);
    } catch {
      return null;
    }
  }, [state.marginUsdc]);

  const originLabel = chainName(CFG.originChainId);
  const destLabel = chainName(CFG.destChainId);
  const vaultOk = assetLive(asset);
  const factoryOk = isDeployed(asset.hedgerFactory);
  const usdc = CFG.usdc;

  function validate(at: number): boolean {
    const e: Record<string, string> = {};
    if (at >= 0) {
      if (!state.pool) e.pool = "Select a hedgeable pool.";
    }
    if (at >= 1) {
      if (state.positionMode === "mint") {
        e.tokenId = "Mint a position, or switch to pick an existing one.";
      } else if (tokenIdBn == null) {
        e.tokenId = "Select or enter a Uniswap v3 token id.";
      } else if (position.isError) {
        e.tokenId = "Position not found on this network.";
      } else if (position.data && address && position.data.owner.toLowerCase() !== address.toLowerCase()) {
        e.tokenId = "Wallet is not the NFT owner.";
      } else if (position.data) {
        const token0 = position.data.pos[2] as Address;
        const token1 = position.data.pos[3] as Address;
        const fee = Number(position.data.pos[4]);
        const hedge = classifyHedge(token0, token1);
        if (hedge.kind === "launching") {
          e.tokenId = `${hedge.assetId} is launching — vault address not set yet.`;
        } else if (hedge.kind !== "hedgeable") {
          e.tokenId =
            hedge.kind === "no_perp"
              ? "No Hyperliquid perp for this pair."
              : hedge.reason;
        } else {
          if (hedge.assetId !== state.assetId) patch({ assetId: hedge.assetId });
          if (state.pool && fee !== state.fee) patch({ fee });
        }
        if ((position.data.pos[7] as bigint) === 0n) e.tokenId = "Position has zero liquidity.";
      }
    }
    if (at >= 2) {
      if (state.hedgeBps < PARAM_BOUNDS.hedgeBps[0] || state.hedgeBps > PARAM_BOUNDS.hedgeBps[1]) {
        e.hedgeBps = `Ratio ${PARAM_BOUNDS.hedgeBps[0]}–${PARAM_BOUNDS.hedgeBps[1]} bps.`;
      }
      if (bandSz == null) e.bandEth = "Band must be a positive ETH amount.";
      if (state.cooldown < PARAM_BOUNDS.cooldown[0] || state.cooldown > PARAM_BOUNDS.cooldown[1]) {
        e.cooldown = `Cooldown ${PARAM_BOUNDS.cooldown[0]}–${PARAM_BOUNDS.cooldown[1]}s.`;
      }
      if (state.maxSlipBps < PARAM_BOUNDS.maxSlipBps[0] || state.maxSlipBps > PARAM_BOUNDS.maxSlipBps[1]) {
        e.maxSlipBps = `Slip ${PARAM_BOUNDS.maxSlipBps[0]}–${PARAM_BOUNDS.maxSlipBps[1]} bps.`;
      }
      if (state.maxLevX100 < PARAM_BOUNDS.maxLevX100[0] || state.maxLevX100 > PARAM_BOUNDS.maxLevX100[1]) {
        e.maxLevX100 = `Leverage ${PARAM_BOUNDS.maxLevX100[0]}–${PARAM_BOUNDS.maxLevX100[1]}.`;
      }
    }
    if (at >= 3) {
      if (marginRaw == null) e.marginUsdc = "Margin 0–50 USDC.";
      if (!usdc) e.marginUsdc = "USDC address unavailable on this network.";
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function ensureChain(target: number) {
    if (chainId !== target) await switchChainAsync({ chainId: target });
  }

  const txSteps: TxStep[] = useMemo(() => {
    if (!address || tokenIdBn == null || bandSz == null || marginRaw == null || !usdc) return [];
    const hedgeParams = {
      hedgeBps: state.hedgeBps,
      bandSz,
      cooldown: state.cooldown,
      maxSlipBps: state.maxSlipBps,
      maxLevX100: state.maxLevX100,
      closeOnPause: state.closeOnPause,
    };
    const hedgerParams = {
      ...DEFAULT_HEDGER_PARAMS,
      maxLevX100: state.maxLevX100,
      maxSlipBps: state.maxSlipBps,
    };
    return [
      {
        id: "approve-nft",
        chainId: CFG.originChainId,
        chain: originLabel,
        label: "Approve position NFT",
        run: async () => {
          await ensureChain(CFG.originChainId);
          return write.writeContractAsync({
            address: CFG.npm,
            abi: positionManagerAbi,
            functionName: "approve",
            args: [asset.vault, tokenIdBn],
            chainId: CFG.originChainId,
          });
        },
      },
      {
        id: "register",
        chainId: CFG.originChainId,
        chain: originLabel,
        label: "Register strategy",
        run: async () => {
          await ensureChain(CFG.originChainId);
          return write.writeContractAsync({
            address: asset.vault,
            abi: strategyVaultAbi,
            functionName: "register",
            args: [tokenIdBn, hedgeParams],
            chainId: CFG.originChainId,
          });
        },
      },
      {
        id: "approve-usdc",
        chainId: CFG.destChainId,
        chain: destLabel,
        label: "Approve USDC",
        run: async () => {
          await ensureChain(CFG.destChainId);
          return write.writeContractAsync({
            address: usdc,
            abi: erc20Abi,
            functionName: "approve",
            args: [asset.hedgerFactory, maxUint256],
            chainId: CFG.destChainId,
          });
        },
      },
      {
        id: "create-hedger",
        chainId: CFG.destChainId,
        chain: destLabel,
        label: "Create Hedger + margin",
        run: async () => {
          await ensureChain(CFG.destChainId);
          return write.writeContractAsync({
            address: asset.hedgerFactory,
            abi: hedgerFactoryAbi,
            functionName: "create",
            args: [
              {
                originChainId: BigInt(CFG.originChainId),
                vault: asset.vault,
                tokenId: tokenIdBn,
                owner: address,
              },
              marginRaw,
              hedgerParams,
            ],
            chainId: CFG.destChainId,
          });
        },
      },
    ];
  }, [
    address,
    tokenIdBn,
    bandSz,
    marginRaw,
    usdc,
    asset.vault,
    asset.hedgerFactory,
    state.hedgeBps,
    state.cooldown,
    state.maxSlipBps,
    state.maxLevX100,
    state.closeOnPause,
    originLabel,
    destLabel,
  ]);

  async function runStep(s: TxStep) {
    setTxError(null);
    setTxBusy(s.id);
    try {
      if (!vaultOk || !factoryOk) {
        throw new Error("Contracts not deployed. Owner must deploy vault and HedgerFactory first.");
      }
      const hash = await s.run();
      setDone((d) => ({ ...d, [s.id]: hash }));
      if (s.id === "create-hedger" && id) router.push(`/s/${id}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Transaction failed.";
      setTxError(/user rejected|denied/i.test(msg) ? "Transaction rejected in wallet." : msg);
    } finally {
      setTxBusy(null);
    }
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div className="flex items-end justify-between gap-4">
        <h1 className="text-lg font-semibold">New strategy</h1>
        <span className="text-sm text-text-3">
          {step + 1} / {STEPS.length}
        </span>
      </div>

      <div className="flex gap-1">
        {STEPS.map((label, i) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              if (i < step && validate(i)) patch({ step: i });
            }}
            className={cn(
              "flex min-h-11 flex-1 items-center justify-center rounded-control px-1 text-xs transition-ui sm:min-h-9 sm:text-sm",
              i === step
                ? "bg-accent/15 text-accent"
                : i < step
                  ? "bg-surface-2 text-text-2 hover:text-text"
                  : "bg-surface-1 text-text-3",
            )}
          >
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {!vaultOk || !factoryOk ? (
        <Banner tone="warning">
          Deployment incomplete: {[!vaultOk && "vault", !factoryOk && "hedgerFactory"].filter(Boolean).join(", ")}{" "}
          missing. Review lists the txs; they will fail until the owner deploys.
        </Banner>
      ) : null}

      {step === 0 ? (
        <Card>
          <CardHeader title="Pool" meta="Base · Uniswap v3" />
          <div className="flex flex-col gap-4 px-4 py-5 sm:px-5">
            <PoolPicker
              selected={state.pool}
              onSelect={(p) =>
                patch({
                  pool: p.address,
                  fee: p.fee || state.fee,
                  assetId: p.assetId ?? (p.hedge.kind === "hedgeable" ? p.hedge.assetId : state.assetId),
                })
              }
            />
            {errors.pool ? <Banner tone="negative">{errors.pool}</Banner> : null}
          </div>
        </Card>
      ) : null}

      {step === 1 ? (
        <Card>
          <CardHeader title="Position" />
          <div className="flex flex-col gap-4 px-4 py-5 sm:px-5">
            <PositionStep
              pool={state.pool}
              fee={state.fee}
              tokenId={state.tokenId}
              mode={state.positionMode}
              bandEth={state.bandEth}
              mint={{
                mintAmount0: state.mintAmount0,
                mintAmount1: state.mintAmount1,
                mintUseEth: state.mintUseEth,
                rangePreset: state.rangePreset,
                priceLow: state.priceLow,
                priceHigh: state.priceHigh,
                slipBps: state.slipBps,
              }}
              onMode={(positionMode) => patch({ positionMode })}
              onSelectTokenId={(tokenId) => patch({ tokenId, positionMode: state.positionMode === "mint" ? "pick" : state.positionMode })}
              onMintChange={(p) => patch(p)}
              onMinted={(tokenId) => patch({ tokenId, positionMode: "pick" })}
              error={errors.tokenId}
            />
          </div>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <CardHeader
            title="Hedge"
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
          <div className="flex flex-col gap-5 px-5 py-5">
            <Field label="Ratio" hint={`${(state.hedgeBps / 100).toFixed(0)}%`} error={errors.hedgeBps}>
              <Slider
                label="Hedge ratio"
                value={state.hedgeBps}
                min={0}
                max={10_000}
                step={100}
                onChange={(hedgeBps) => patch({ hedgeBps })}
              />
            </Field>
            <Field label="Band" hint="ETH" error={errors.bandEth} htmlFor="band">
              <Input
                id="band"
                value={state.bandEth}
                invalid={!!errors.bandEth}
                onChange={(e) => patch({ bandEth: e.target.value })}
                suffix="ETH"
              />
            </Field>
            <Field label="Cooldown" hint="s" error={errors.cooldown} htmlFor="cd">
              <Input
                id="cd"
                inputMode="numeric"
                value={String(state.cooldown)}
                invalid={!!errors.cooldown}
                onChange={(e) => patch({ cooldown: Number(e.target.value) || 0 })}
                suffix="s"
              />
            </Field>
            <Field label="Max slip" hint="bps" error={errors.maxSlipBps} htmlFor="slip">
              <Input
                id="slip"
                inputMode="numeric"
                value={String(state.maxSlipBps)}
                invalid={!!errors.maxSlipBps}
                onChange={(e) => patch({ maxSlipBps: Number(e.target.value) || 0 })}
                suffix="bps"
              />
            </Field>
            <Field label="Max lev" hint={`${(state.maxLevX100 / 100).toFixed(2)}×`} error={errors.maxLevX100}>
              <Slider
                label="Max leverage"
                value={state.maxLevX100}
                min={100}
                max={500}
                step={25}
                onChange={(maxLevX100) => patch({ maxLevX100 })}
              />
            </Field>
            <Toggle
              label="Close on pause"
              description="Flatten the short when the strategy is paused."
              checked={state.closeOnPause}
              onChange={(closeOnPause) => patch({ closeOnPause })}
            />
          </div>
        </Card>
      ) : null}

      {step === 3 ? (
        <Card>
          <CardHeader title="Margin" meta={destLabel} />
          <div className="flex flex-col gap-4 px-5 py-5">
            <Field label="USDC" hint="cap $50" error={errors.marginUsdc} htmlFor="margin">
              <Input
                id="margin"
                value={state.marginUsdc}
                invalid={!!errors.marginUsdc}
                onChange={(e) => patch({ marginUsdc: e.target.value })}
                suffix="USDC"
              />
            </Field>
            <Row
              label="Predicted Hedger"
              value={
                hedger ? <CopyText value={hedger} display={shortHex(hedger, 6, 4)} className="text-sm" /> : "—"
              }
            />
            <Row
              label="Strategy id"
              value={id ? <CopyText value={id} display={shortHex(id, 6, 4)} className="text-sm" /> : "—"}
            />
            <p className="text-sm text-text-3">
              Margin is deposited on {destLabel} into the Hedger via the factory. Cap is $50 for the hackathon.
            </p>
          </div>
        </Card>
      ) : null}

      {step === 4 ? (
        <Card>
          <CardHeader title="Review" />
          <div className="flex flex-col gap-4 px-5 py-5">
            <div className="rounded-control border border-border bg-surface-2 px-4 py-3">
              <Row label="Pool" value={state.pool ? shortHex(state.pool, 6, 4) : "—"} />
              <Row
                label="Live price"
                value={
                  <LivePrice
                    data={live.data}
                    isLoading={live.isPending}
                    isError={live.isError}
                    onRetry={() => live.refetch()}
                    size="sm"
                  />
                }
              />
              <Row label="Token id" value={state.tokenId || "—"} />
              <Row label="Ratio" value={`${(state.hedgeBps / 100).toFixed(0)}%`} />
              <Row label="Band" value={`${state.bandEth} ETH`} />
              <Row label="Margin" value={`${state.marginUsdc} USDC`} />
              <Row
                label="Strategy id"
                value={id ? <CopyText value={id} display={shortHex(id, 6, 4)} className="text-xs" /> : "—"}
              />
            </div>
            {txError ? <Banner tone="negative">{txError}</Banner> : null}
            {!isConnected ? (
              <Empty title="Connect a wallet to submit." className="py-8" />
            ) : (
              <ul className="divide-y divide-border rounded-control border border-border">
                {txSteps.map((s) => {
                  const hash = done[s.id];
                  return (
                    <li
                      key={s.id}
                      className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-sm text-text">{s.label}</span>
                        {hash ? <HashChip chainId={s.chainId} hash={hash} /> : null}
                      </div>
                      <Button
                        size="sm"
                        variant={hash ? "ghost" : "primary"}
                        chain={s.chain}
                        className="w-full sm:w-auto"
                        disabled={!!txBusy || !!hash || !vaultOk || !factoryOk}
                        onClick={() => runStep(s)}
                      >
                        {txBusy === s.id ? "Submitting" : hash ? "Done" : "Send"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
            {id && done["create-hedger"] ? (
              <Button asChild variant="primary">
                <Link href={`/s/${id}`}>Open strategy</Link>
              </Button>
            ) : null}
          </div>
        </Card>
      ) : null}

      <div className="flex justify-between gap-3">
        <Button
          variant="ghost"
          disabled={step === 0}
          onClick={() => patch({ step: Math.max(0, step - 1) })}
        >
          Back
        </Button>
        {step < STEPS.length - 1 ? (
          <Button
            variant="primary"
            onClick={() => {
              if (validate(step)) patch({ step: step + 1 });
            }}
          >
            Continue
          </Button>
        ) : null}
      </div>
    </div>
  );
}
