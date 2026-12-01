"use client";

import {
  DEFAULT_HEDGE_PARAMS,
  DEFAULT_HEDGER_PARAMS,
  PARAM_BOUNDS,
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
import { useMemo, useState } from "react";
import { type Address, type Hex, maxUint256, parseUnits } from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { PriceChart } from "@/components/charts/price";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Input, Slider, Toggle } from "@/components/ui/field";
import { CopyText, HashChip } from "@/components/ui/hash-chip";
import { Row } from "@/components/ui/stat";
import { Banner, Empty } from "@/components/ui/states";
import { useMarket } from "@/lib/api";
import { cn } from "@/lib/cn";
import { CFG, NETWORK } from "@/lib/env";

const STEPS = ["Pool", "Position", "Hedge", "Margin", "Review"] as const;

type TxStep = {
  id: string;
  chainId: number;
  chain: string;
  label: string;
  run: () => Promise<Hex>;
};

export default function NewStrategyPage() {
  const router = useRouter();
  const { address, isConnected, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const write = useWriteContract();
  const originClient = usePublicClient({ chainId: CFG.originChainId });

  const [step, setStep] = useState(0);
  const [tokenId, setTokenId] = useState("");
  const [hedgeBps, setHedgeBps] = useState(DEFAULT_HEDGE_PARAMS.hedgeBps);
  const [bandEth, setBandEth] = useState("0.0075");
  const [cooldown, setCooldown] = useState(DEFAULT_HEDGE_PARAMS.cooldown);
  const [maxSlipBps, setMaxSlipBps] = useState(DEFAULT_HEDGE_PARAMS.maxSlipBps);
  const [maxLevX100, setMaxLevX100] = useState(DEFAULT_HEDGE_PARAMS.maxLevX100);
  const [closeOnPause, setCloseOnPause] = useState(DEFAULT_HEDGE_PARAMS.closeOnPause);
  const [marginUsdc, setMarginUsdc] = useState("25");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [txError, setTxError] = useState<string | null>(null);
  const [txBusy, setTxBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Partial<Record<string, Hex>>>({});

  const market = useMarket();
  const marketSeries = useMemo(
    () => ({
      price: (market.data?.series ?? []).map((p) => ({ t: p.t, px: p.px })),
      hedge: [] as { t: number; szi: number }[],
      target: [] as { t: number; eth: number }[],
      equity: [] as { t: number; usd: number }[],
      loops: [] as { t: number; seq: number; status: "pending"; kind: null }[],
    }),
    [market.data],
  );

  const tokenIdBn = useMemo(() => {
    try {
      return tokenId.trim() ? BigInt(tokenId.trim()) : null;
    } catch {
      return null;
    }
  }, [tokenId]);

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

  const id = useMemo(() => {
    if (!address || tokenIdBn == null || !isDeployed(CFG.vault)) return null;
    return strategyId(CFG.originChainId, CFG.vault, tokenIdBn, address);
  }, [address, tokenIdBn]);

  const hedger = useMemo(() => {
    if (!id || !isDeployed(CFG.hedgerFactory)) return null;
    try {
      return predictHedger(CFG.hedgerFactory, id, CFG.hedgerInitCodeHash);
    } catch {
      return null;
    }
  }, [id]);

  const bandSz = useMemo(() => {
    try {
      const eth = Number(bandEth);
      if (!Number.isFinite(eth) || eth <= 0) return null;
      return BigInt(Math.round(eth * 1e8));
    } catch {
      return null;
    }
  }, [bandEth]);

  const marginRaw = useMemo(() => {
    try {
      const n = Number(marginUsdc);
      if (!Number.isFinite(n) || n <= 0) return null;
      if (n > 50) return null;
      return parseUnits(marginUsdc, 6);
    } catch {
      return null;
    }
  }, [marginUsdc]);

  const originLabel = chainName(CFG.originChainId);
  const destLabel = chainName(CFG.destChainId);
  const vaultOk = isDeployed(CFG.vault);
  const factoryOk = isDeployed(CFG.hedgerFactory);
  const usdc = CFG.usdc;

  function validate(at: number): boolean {
    const e: Record<string, string> = {};
    if (at >= 1) {
      if (tokenIdBn == null) e.tokenId = "Enter a Uniswap v3 token id.";
      else if (position.isError) e.tokenId = "Position not found on this network.";
      else if (position.data && address && position.data.owner.toLowerCase() !== address.toLowerCase()) {
        e.tokenId = "Wallet is not the NFT owner.";
      } else if (position.data) {
        const [, , token0, token1, fee] = position.data.pos as readonly unknown[];
        const t0 = (token0 as string).toLowerCase();
        const t1 = (token1 as string).toLowerCase();
        const h = CFG.hedgeToken.toLowerCase();
        const q = CFG.quoteToken.toLowerCase();
        if (!((t0 === h && t1 === q) || (t0 === q && t1 === h))) {
          e.tokenId = "Position must be WETH/USDC.";
        } else if (Number(fee) !== 500) {
          e.tokenId = "Fee tier must be 0.05%.";
        }
      }
    }
    if (at >= 2) {
      if (hedgeBps < PARAM_BOUNDS.hedgeBps[0] || hedgeBps > PARAM_BOUNDS.hedgeBps[1]) {
        e.hedgeBps = `Ratio ${PARAM_BOUNDS.hedgeBps[0]}–${PARAM_BOUNDS.hedgeBps[1]} bps.`;
      }
      if (bandSz == null) e.bandEth = "Band must be a positive ETH amount.";
      if (cooldown < PARAM_BOUNDS.cooldown[0] || cooldown > PARAM_BOUNDS.cooldown[1]) {
        e.cooldown = `Cooldown ${PARAM_BOUNDS.cooldown[0]}–${PARAM_BOUNDS.cooldown[1]}s.`;
      }
      if (maxSlipBps < PARAM_BOUNDS.maxSlipBps[0] || maxSlipBps > PARAM_BOUNDS.maxSlipBps[1]) {
        e.maxSlipBps = `Slip ${PARAM_BOUNDS.maxSlipBps[0]}–${PARAM_BOUNDS.maxSlipBps[1]} bps.`;
      }
      if (maxLevX100 < PARAM_BOUNDS.maxLevX100[0] || maxLevX100 > PARAM_BOUNDS.maxLevX100[1]) {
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
      hedgeBps,
      bandSz,
      cooldown,
      maxSlipBps,
      maxLevX100,
      closeOnPause,
    };
    const hedgerParams = { ...DEFAULT_HEDGER_PARAMS, maxLevX100, maxSlipBps };
    const steps: TxStep[] = [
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
            args: [CFG.vault, tokenIdBn],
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
            address: CFG.vault,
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
            args: [CFG.hedgerFactory, maxUint256],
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
            address: CFG.hedgerFactory,
            abi: hedgerFactoryAbi,
            functionName: "create",
            args: [
              {
                originChainId: BigInt(CFG.originChainId),
                vault: CFG.vault,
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
    return steps;
  }, [
    address,
    tokenIdBn,
    bandSz,
    marginRaw,
    usdc,
    hedgeBps,
    cooldown,
    maxSlipBps,
    maxLevX100,
    closeOnPause,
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
      if (s.id === "create-hedger" && id) {
        router.push(`/s/${id}`);
      }
    } catch (e) {
      setTxError(e instanceof Error ? e.message : "Transaction failed.");
    } finally {
      setTxBusy(null);
    }
  }

  const posMeta = position.data?.pos as
    | readonly [
        bigint,
        Address,
        Address,
        Address,
        number,
        number,
        number,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ]
    | undefined;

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
              if (i < step && validate(i)) setStep(i);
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
          <CardHeader title="Pool" meta={NETWORK === "mainnet" ? "Base" : "Base Sepolia"} />
          <div className="flex flex-col gap-4 px-5 py-5">
            <Row label="Pair" value="WETH / USDC" />
            <Row label="Fee" value="0.05%" />
            <Row
              label="Pool"
              value={<CopyText value={CFG.pool} display={shortHex(CFG.pool, 6, 4)} className="text-sm" />}
            />
            <Row
              label="NPM"
              value={<CopyText value={CFG.npm} display={shortHex(CFG.npm, 6, 4)} className="text-sm" />}
            />
            <Row
              label="Price"
              value={market.data?.priceUsd != null ? `$${market.data.priceUsd.toFixed(2)}` : "—"}
            />
            <p className="text-sm text-text-3">v1 supports one pool. Next steps bind your Uniswap NFT to it.</p>
          </div>
        </Card>
      ) : null}

      {step === 1 ? (
        <Card>
          <CardHeader title="Position" />
          <div className="flex flex-col gap-4 px-5 py-5">
            {!isConnected ? (
              <Empty title="Connect a wallet that holds the NFT." className="py-8" />
            ) : (
              <>
                <Field label="Token id" error={errors.tokenId} htmlFor="tokenId">
                  <Input
                    id="tokenId"
                    inputMode="numeric"
                    placeholder="412771"
                    value={tokenId}
                    invalid={!!errors.tokenId}
                    onChange={(e) => setTokenId(e.target.value)}
                  />
                </Field>
                {position.isFetching ? (
                  <p className="text-sm text-text-3">Reading position…</p>
                ) : posMeta ? (
                  <div className="rounded-control border border-border bg-surface-2 px-4 py-3">
                    <Row label="Tick lower" value={String(posMeta[5])} />
                    <Row label="Tick upper" value={String(posMeta[6])} />
                    <Row label="Liquidity" value={posMeta[7].toString()} />
                    <Row
                      label="Owner"
                      value={
                        position.data?.owner ? (
                          <CopyText
                            value={position.data.owner}
                            display={shortHex(position.data.owner, 6, 4)}
                            className="text-sm"
                          />
                        ) : (
                          "—"
                        )
                      }
                    />
                  </div>
                ) : null}
                <div className="h-[200px] min-w-0 overflow-hidden rounded-control border border-border sm:h-[220px]">
                  {marketSeries.price.length ? (
                    <PriceChart series={marketSeries} rangeLow={null} rangeHigh={null} />
                  ) : (
                    <Empty title="No price samples." className="py-16" />
                  )}
                </div>
              </>
            )}
          </div>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <CardHeader title="Hedge" />
          <div className="flex flex-col gap-5 px-5 py-5">
            <Field label="Ratio" hint={`${(hedgeBps / 100).toFixed(0)}%`} error={errors.hedgeBps}>
              <Slider
                label="Hedge ratio"
                value={hedgeBps}
                min={0}
                max={10_000}
                step={100}
                onChange={setHedgeBps}
              />
            </Field>
            <Field label="Band" hint="ETH" error={errors.bandEth} htmlFor="band">
              <Input
                id="band"
                value={bandEth}
                invalid={!!errors.bandEth}
                onChange={(e) => setBandEth(e.target.value)}
                suffix="ETH"
              />
            </Field>
            <Field label="Cooldown" hint="s" error={errors.cooldown} htmlFor="cd">
              <Input
                id="cd"
                inputMode="numeric"
                value={String(cooldown)}
                invalid={!!errors.cooldown}
                onChange={(e) => setCooldown(Number(e.target.value) || 0)}
                suffix="s"
              />
            </Field>
            <Field label="Max slip" hint="bps" error={errors.maxSlipBps} htmlFor="slip">
              <Input
                id="slip"
                inputMode="numeric"
                value={String(maxSlipBps)}
                invalid={!!errors.maxSlipBps}
                onChange={(e) => setMaxSlipBps(Number(e.target.value) || 0)}
                suffix="bps"
              />
            </Field>
            <Field label="Max lev" hint={`${(maxLevX100 / 100).toFixed(2)}×`} error={errors.maxLevX100}>
              <Slider
                label="Max leverage"
                value={maxLevX100}
                min={100}
                max={500}
                step={25}
                onChange={setMaxLevX100}
              />
            </Field>
            <Toggle
              label="Close on pause"
              description="Flatten the short when the strategy is paused."
              checked={closeOnPause}
              onChange={setCloseOnPause}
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
                value={marginUsdc}
                invalid={!!errors.marginUsdc}
                onChange={(e) => setMarginUsdc(e.target.value)}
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
              <Row label="Token id" value={tokenId || "—"} />
              <Row label="Ratio" value={`${(hedgeBps / 100).toFixed(0)}%`} />
              <Row label="Band" value={`${bandEth} ETH`} />
              <Row label="Margin" value={`${marginUsdc} USDC`} />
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
                    <li key={s.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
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
          onClick={() => setStep((s) => Math.max(0, s - 1))}
        >
          Back
        </Button>
        {step < STEPS.length - 1 ? (
          <Button
            variant="primary"
            onClick={() => {
              if (validate(step)) setStep((s) => s + 1);
            }}
          >
            Continue
          </Button>
        ) : null}
      </div>
    </div>
  );
}
