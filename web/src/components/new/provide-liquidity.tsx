"use client";

import { fmtEth, fmtUsd, priceForTick, shortHex } from "@hyperhedge/shared";
import { erc20Abi, positionManagerAbi } from "@hyperhedge/shared/abis";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  type Address,
  type Hex,
  encodeFunctionData,
  formatUnits,
  maxUint256,
  parseEventLogs,
  parseUnits,
  zeroAddress,
} from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { Button } from "@/components/ui/button";
import { Field, Input, Slider } from "@/components/ui/field";
import { HashChip } from "@/components/ui/hash-chip";
import { Segmented } from "@/components/ui/segmented";
import { Row } from "@/components/ui/stat";
import { Banner } from "@/components/ui/states";
import { npmExtraAbi, wethAbi } from "@/lib/abis";
import { CFG } from "@/lib/env";
import { balanceAmounts, minAmounts, rangeFromPreset, ticksFromPrices } from "@/lib/liquidity";
import { FEE_LABEL } from "@/lib/pools";
import { usePoolPrice } from "@/lib/use-pool-price";
import { LivePrice } from "./live-price";

const PRESETS = [
  { value: "5", label: "±5%" },
  { value: "10", label: "±10%" },
  { value: "20", label: "±20%" },
  { value: "full", label: "Full" },
  { value: "custom", label: "Custom" },
] as const;

export function ProvideLiquidity({
  pool,
  fee,
  amount0,
  amount1,
  useEth,
  rangePreset,
  priceLow,
  priceHigh,
  slipBps,
  onChange,
  onMinted,
}: {
  pool: Address;
  fee: number;
  amount0: string;
  amount1: string;
  useEth: boolean;
  rangePreset: string;
  priceLow: string;
  priceHigh: string;
  slipBps: number;
  onChange: (p: {
    mintAmount0?: string;
    mintAmount1?: string;
    mintUseEth?: boolean;
    rangePreset?: string;
    priceLow?: string;
    priceHigh?: string;
    slipBps?: number;
  }) => void;
  onMinted: (tokenId: string, tx: Hex) => void;
}) {
  const { address, isConnected, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const write = useWriteContract();
  const client = usePublicClient({ chainId: CFG.originChainId });
  const live = usePoolPrice(pool);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hex | null>(null);
  const [editSide, setEditSide] = useState<"0" | "1">("0");

  const balances = useQuery({
    queryKey: ["balances", address, CFG.hedgeToken, CFG.quoteToken],
    enabled: !!address && !!client,
    refetchInterval: 12_000,
    queryFn: async () => {
      if (!client || !address) return null;
      const [eth, weth, usdc] = await Promise.all([
        client.getBalance({ address }),
        client.readContract({ address: CFG.hedgeToken, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
        client.readContract({ address: CFG.quoteToken, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
      ]);
      return { eth, weth, usdc };
    },
  });

  const priceUsd = live.data?.priceUsd ?? 0;
  const ticks = useMemo(() => {
    if (rangePreset === "custom") {
      const lo = Number(priceLow);
      const hi = Number(priceHigh);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || hi <= lo) return null;
      return ticksFromPrices(lo, hi, fee);
    }
    if (!priceUsd) return null;
    const pct = rangePreset === "full" ? ("full" as const) : Number(rangePreset) / 100;
    return rangeFromPreset(priceUsd, pct, fee);
  }, [rangePreset, priceLow, priceHigh, priceUsd, fee]);

  const desired = useMemo(() => {
    if (!ticks || !live.data) return null;
    let a0: bigint | undefined;
    let a1: bigint | undefined;
    try {
      if (amount0.trim()) a0 = parseUnits(amount0.trim(), 18);
      if (amount1.trim()) a1 = parseUnits(amount1.trim(), 6);
    } catch {
      return null;
    }
    if (editSide === "0" && a0 != null) {
      return balanceAmounts({
        tickLower: ticks.tickLower,
        tickUpper: ticks.tickUpper,
        sqrtPriceX96: live.data.sqrtPriceX96,
        amount0Desired: a0,
      });
    }
    if (editSide === "1" && a1 != null) {
      return balanceAmounts({
        tickLower: ticks.tickLower,
        tickUpper: ticks.tickUpper,
        sqrtPriceX96: live.data.sqrtPriceX96,
        amount1Desired: a1,
      });
    }
    if (a0 != null || a1 != null) {
      return balanceAmounts({
        tickLower: ticks.tickLower,
        tickUpper: ticks.tickUpper,
        sqrtPriceX96: live.data.sqrtPriceX96,
        amount0Desired: a0,
        amount1Desired: a1,
      });
    }
    return null;
  }, [ticks, live.data, amount0, amount1, editSide]);

  // Keep the other field in sync when the edited side changes.
  const display0 = desired ? formatUnits(desired.amount0, 18) : amount0;
  const display1 = desired ? formatUnits(desired.amount1, 6) : amount1;

  async function ensureBase() {
    if (chainId !== CFG.originChainId) await switchChainAsync({ chainId: CFG.originChainId });
  }

  async function mint() {
    setError(null);
    if (!address || !client || !ticks || !desired || desired.liquidity === 0n) {
      setError("Enter an amount and a valid range.");
      return;
    }
    const { amount0Min, amount1Min } = minAmounts(desired.amount0, desired.amount1, slipBps);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
    setBusy("prepare");
    try {
      await ensureBase();

      const bal = balances.data;
      if (useEth) {
        const needEth = desired.amount0;
        const have = (bal?.eth ?? 0n) + (bal?.weth ?? 0n);
        if (have < needEth) throw new Error("Insufficient ETH/WETH.");
      } else if ((bal?.weth ?? 0n) < desired.amount0) {
        throw new Error("Insufficient WETH.");
      }
      if ((bal?.usdc ?? 0n) < desired.amount1) throw new Error("Insufficient USDC.");

      // Approvals
      if (!useEth && desired.amount0 > 0n) {
        const allow0 = await client.readContract({
          address: CFG.hedgeToken,
          abi: erc20Abi,
          functionName: "allowance",
          args: [address, CFG.npm],
        });
        if (allow0 < desired.amount0) {
          setBusy("approve-weth");
          await write.writeContractAsync({
            address: CFG.hedgeToken,
            abi: erc20Abi,
            functionName: "approve",
            args: [CFG.npm, maxUint256],
            chainId: CFG.originChainId,
          });
        }
      }
      if (desired.amount1 > 0n) {
        const allow1 = await client.readContract({
          address: CFG.quoteToken,
          abi: erc20Abi,
          functionName: "allowance",
          args: [address, CFG.npm],
        });
        if (allow1 < desired.amount1) {
          setBusy("approve-usdc");
          await write.writeContractAsync({
            address: CFG.quoteToken,
            abi: erc20Abi,
            functionName: "approve",
            args: [CFG.npm, maxUint256],
            chainId: CFG.originChainId,
          });
        }
      }

      // If using ETH but need more WETH than wallet WETH, wrap the gap first (simpler than mint payable path edge cases).
      let value = 0n;
      if (useEth && desired.amount0 > 0n) {
        const wethBal = bal?.weth ?? 0n;
        if (wethBal < desired.amount0) {
          const gap = desired.amount0 - wethBal;
          setBusy("wrap");
          await write.writeContractAsync({
            address: CFG.hedgeToken,
            abi: wethAbi,
            functionName: "deposit",
            value: gap,
            chainId: CFG.originChainId,
          });
          // approve after wrap
          const allow0 = await client.readContract({
            address: CFG.hedgeToken,
            abi: erc20Abi,
            functionName: "allowance",
            args: [address, CFG.npm],
          });
          if (allow0 < desired.amount0) {
            setBusy("approve-weth");
            await write.writeContractAsync({
              address: CFG.hedgeToken,
              abi: erc20Abi,
              functionName: "approve",
              args: [CFG.npm, maxUint256],
              chainId: CFG.originChainId,
            });
          }
        }
      }

      const mintParams = {
        token0: CFG.hedgeToken,
        token1: CFG.quoteToken,
        fee,
        tickLower: ticks.tickLower,
        tickUpper: ticks.tickUpper,
        amount0Desired: desired.amount0,
        amount1Desired: desired.amount1,
        amount0Min,
        amount1Min,
        recipient: address,
        deadline,
      };

      setBusy("mint");
      // Prefer multicall(mint, refundETH) when sending native value; otherwise plain mint.
      let hash: Hex;
      if (value > 0n) {
        const data = [
          encodeFunctionData({
            abi: positionManagerAbi,
            functionName: "mint",
            args: [mintParams],
          }),
          encodeFunctionData({ abi: npmExtraAbi, functionName: "refundETH" }),
        ];
        hash = await write.writeContractAsync({
          address: CFG.npm,
          abi: npmExtraAbi,
          functionName: "multicall",
          args: [data],
          value,
          chainId: CFG.originChainId,
        });
      } else {
        hash = await write.writeContractAsync({
          address: CFG.npm,
          abi: positionManagerAbi,
          functionName: "mint",
          args: [mintParams],
          chainId: CFG.originChainId,
        });
      }

      setTxHash(hash);
      setBusy("confirm");
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Mint transaction reverted.");

      const transfers = parseEventLogs({
        abi: npmExtraAbi,
        logs: receipt.logs,
        eventName: "Transfer",
      });
      const minted = transfers.find((e) => e.args.from === zeroAddress && e.args.to?.toLowerCase() === address.toLowerCase());
      const tokenId = minted?.args.tokenId;
      if (tokenId == null) {
        // Fallback: IncreaseLiquidity from shared ABI
        const inc = parseEventLogs({
          abi: positionManagerAbi,
          logs: receipt.logs,
          eventName: "IncreaseLiquidity",
        });
        const tid = inc[0]?.args.tokenId;
        if (tid == null) throw new Error("Mint succeeded but token id was not found in the receipt.");
        onMinted(tid.toString(), hash);
      } else {
        onMinted(tokenId.toString(), hash);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Mint failed.";
      if (/user rejected|denied|rejected the request/i.test(msg)) setError("Transaction rejected in wallet.");
      else setError(msg);
    } finally {
      setBusy(null);
    }
  }

  const wrongChain = chainId != null && chainId !== CFG.originChainId;
  const rangeLow = ticks ? priceForTick(ticks.tickLower) : null;
  const rangeHigh = ticks ? priceForTick(ticks.tickUpper) : null;

  return (
    <div className="flex flex-col gap-5">
      {!isConnected ? (
        <Banner tone="neutral">Connect a wallet on Base to mint. You can still set the range and amounts.</Banner>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-text-2">
            WETH / USDC · {FEE_LABEL[fee] ?? fee} · {shortHex(pool, 6, 4)}
          </p>
          <LivePrice
            data={live.data}
            isLoading={live.isPending}
            isError={live.isError}
            onRetry={() => live.refetch()}
            className="mt-1"
          />
        </div>
        {wrongChain ? (
          <Button size="sm" variant="primary" onClick={() => switchChainAsync({ chainId: CFG.originChainId })}>
            Switch to Base
          </Button>
        ) : null}
      </div>

      <Field label="Range">
        <Segmented
          label="Range preset"
          value={rangePreset as (typeof PRESETS)[number]["value"]}
          onChange={(v) => {
            onChange({ rangePreset: v });
            if (v !== "custom" && priceUsd) {
              const pct = v === "full" ? ("full" as const) : Number(v) / 100;
              const r = rangeFromPreset(priceUsd, pct, fee);
              onChange({ priceLow: String(r.priceLow.toFixed(2)), priceHigh: String(r.priceHigh.toFixed(2)) });
            }
          }}
          options={[...PRESETS]}
        />
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Min price" hint="USDC per WETH" htmlFor="plo">
          <Input
            id="plo"
            value={rangePreset === "custom" ? priceLow : rangeLow != null ? rangeLow.toFixed(2) : priceLow}
            disabled={rangePreset !== "custom"}
            onChange={(e) => onChange({ priceLow: e.target.value, rangePreset: "custom" })}
          />
        </Field>
        <Field label="Max price" hint="USDC per WETH" htmlFor="phi">
          <Input
            id="phi"
            value={rangePreset === "custom" ? priceHigh : rangeHigh != null ? rangeHigh.toFixed(2) : priceHigh}
            disabled={rangePreset !== "custom"}
            onChange={(e) => onChange({ priceHigh: e.target.value, rangePreset: "custom" })}
          />
        </Field>
      </div>

      {ticks ? (
        <div className="rounded-control border border-border bg-surface-2 px-4 py-3">
          <Row label="Tick lower" value={String(ticks.tickLower)} />
          <Row label="Tick upper" value={String(ticks.tickUpper)} />
          {live.data ? (
            <Row
              label="In range"
              value={
                live.data.tick >= ticks.tickLower && live.data.tick < ticks.tickUpper ? "Yes" : "Out of range"
              }
            />
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={useEth ? "ETH" : "WETH"}
          hint={
            balances.data
              ? `bal ${fmtEth(Number(formatUnits(useEth ? balances.data.eth + balances.data.weth : balances.data.weth, 18)))}`
              : undefined
          }
          htmlFor="a0"
        >
          <Input
            id="a0"
            value={editSide === "0" ? amount0 : display0}
            onChange={(e) => {
              setEditSide("0");
              onChange({ mintAmount0: e.target.value });
            }}
            onFocus={() => setEditSide("0")}
            suffix={useEth ? "ETH" : "WETH"}
          />
        </Field>
        <Field
          label="USDC"
          hint={balances.data ? `bal ${fmtUsd(Number(formatUnits(balances.data.usdc, 6)))}` : undefined}
          htmlFor="a1"
        >
          <Input
            id="a1"
            value={editSide === "1" ? amount1 : display1}
            onChange={(e) => {
              setEditSide("1");
              onChange({ mintAmount1: e.target.value });
            }}
            onFocus={() => setEditSide("1")}
            suffix="USDC"
          />
        </Field>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button size="sm" variant={useEth ? "primary" : "secondary"} onClick={() => onChange({ mintUseEth: !useEth })}>
          {useEth ? "Using ETH (wrap as needed)" : "Using WETH"}
        </Button>
        <Field label="Slippage" hint={`${(slipBps / 100).toFixed(2)}%`} className="min-w-[180px] flex-1 sm:flex-none">
          <Slider label="Slippage" value={slipBps} min={1} max={300} step={1} onChange={(v) => onChange({ slipBps: v })} />
        </Field>
      </div>

      {error ? <Banner tone="negative">{error}</Banner> : null}
      {txHash ? (
        <div className="flex items-center gap-2 text-sm text-text-2">
          Mint tx <HashChip chainId={CFG.originChainId} hash={txHash} />
        </div>
      ) : null}

      <Button
        variant="primary"
        disabled={!isConnected || !!busy || !desired || desired.liquidity === 0n || wrongChain}
        onClick={() => mint()}
      >
        {busy === "approve-weth"
          ? "Approve WETH…"
          : busy === "approve-usdc"
            ? "Approve USDC…"
            : busy === "wrap"
              ? "Wrap ETH…"
              : busy === "mint" || busy === "confirm"
                ? "Minting…"
                : busy
                  ? "Working…"
                  : "Mint position"}
      </Button>
    </div>
  );
}
