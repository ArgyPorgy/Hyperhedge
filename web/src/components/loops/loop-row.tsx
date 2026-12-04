"use client";

import {
  type ApiLoop,
  chainName,
  fmtEth,
  fmtInt,
  fmtMs,
  fmtUsd,
  HedgeKind,
  priceFromSqrt,
  shortHex,
} from "@hyperhedge/shared";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { HashChip } from "@/components/ui/hash-chip";
import { cn } from "@/lib/cn";
import { kindLabel } from "@/lib/copy";
import { NETWORK } from "@/lib/env";
import { freshLoops } from "@/lib/live";
import { LegBar } from "./leg-bar";
import { LoopStatus } from "./loop-status";

export const LOOP_GRID =
  "grid grid-cols-[52px_76px_92px_minmax(0,1fr)_76px_128px_20px] xl:grid-cols-[52px_76px_92px_minmax(0,1fr)_132px_76px_128px_20px] items-center gap-x-4";

export const poolPx = (l: Pick<ApiLoop, "sqrtP">) =>
  l.sqrtP && l.sqrtP !== "0" ? priceFromSqrt(BigInt(l.sqrtP)) : null;

const sz8 = (v: string | null) => (v == null ? null : Number(v) / 1e8);

function HashTrail({ loop, showStrategy, done }: { loop: ApiLoop; showStrategy?: boolean; done: boolean }) {
  const mirror = NETWORK === "mirror";
  const hasOrder = loop.orderSz != null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      {showStrategy ? (
        <Link
          href={`/s/${loop.strategyId}`}
          onClick={(e) => e.stopPropagation()}
          className="num mr-1 text-xs text-text-3 transition-ui hover:text-accent"
        >
          {shortHex(loop.strategyId, 6, 4)}
        </Link>
      ) : null}
      <HashChip chainId={loop.originChainId} hash={loop.originTx} />
      <HashChip chainId={NETWORK === "mirror" ? 5318007 : 1597} hash={loop.reactiveTx} waiting={!loop.reactiveTx} />
      <HashChip
        chainId={loop.callbackChainId ?? (mirror ? 84532 : 999)}
        hash={loop.callbackTx}
        waiting={!loop.callbackTx && !done}
      />
      {hasOrder || !done ? (
        <HashChip
          chainId={mirror ? 84532 : undefined}
          venue={mirror ? undefined : "hypercore"}
          hash={loop.fillHash}
          waiting={!loop.fillHash && (loop.status === "pending" || (!loop.callbackTx && !done))}
        />
      ) : null}
    </span>
  );
}

export function LoopRow({
  loop,
  scaleMs,
  showStrategy,
}: {
  loop: ApiLoop;
  scaleMs: number;
  showStrategy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [fresh] = useState(() => freshLoops.has(loop.id));
  useEffect(() => {
    freshLoops.delete(loop.id);
  }, [loop.id]);

  const px = poolPx(loop);
  const done = loop.status !== "pending";

  return (
    <li className={cn("border-b border-border last:border-b-0", fresh && "animate-slide-in")}>
      {/* Mobile card */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full flex-col gap-2 px-4 py-3 text-left transition-ui hover:bg-surface-2/60 md:hidden"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="num text-sm text-text-2">#{loop.seq}</span>
            <span className="truncate text-sm text-text-2">{kindLabel(loop.kind)}</span>
            <span className="num text-sm text-text">{px != null ? fmtUsd(px) : "—"}</span>
          </div>
          <span className="flex shrink-0 items-center gap-2">
            <LoopStatus loop={loop} />
            <ChevronDown className={cn("size-4 text-text-3 transition-ui", open && "rotate-180")} />
          </span>
        </div>
        <HashTrail loop={loop} showStrategy={showStrategy} done={done} />
        <div className="flex items-center justify-between gap-3">
          <span className="num text-xs text-text-3">Total {fmtMs(loop.legs.total)}</span>
          <div className="w-24">
            <LegBar loop={loop} scaleMs={scaleMs} />
          </div>
        </div>
      </button>

      {/* Desktop row */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(LOOP_GRID, "hidden min-h-10 w-full px-5 py-2 text-left transition-ui hover:bg-surface-2/60 md:grid")}
      >
        <span className="num text-sm text-text-2">#{loop.seq}</span>
        <span className="truncate text-sm text-text-2">{kindLabel(loop.kind)}</span>
        <span className="num text-sm text-text">{px != null ? fmtUsd(px) : "—"}</span>
        <HashTrail loop={loop} showStrategy={showStrategy} done={done} />
        <span className="hidden xl:block">
          <LegBar loop={loop} scaleMs={scaleMs} />
        </span>
        <span className="num text-right text-sm text-text">{fmtMs(loop.legs.total)}</span>
        <span className="flex justify-end">
          <LoopStatus loop={loop} />
        </span>
        <ChevronDown className={cn("size-4 text-text-3 transition-ui", open && "rotate-180")} />
      </button>
      {open ? <LoopDetail loop={loop} /> : null}
    </li>
  );
}

function Cell({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <span className="text-sm text-text-2">{label}</span>
      <span className="num text-right text-sm text-text">
        {value}
        {sub ? <span className="ml-1.5 text-text-3">{sub}</span> : null}
      </span>
    </div>
  );
}

function LoopDetail({ loop }: { loop: ApiLoop }) {
  const [raw, setRaw] = useState(false);
  const px = poolPx(loop);
  const order = sz8(loop.orderSz);
  const orderPx = loop.orderPx != null ? Number(loop.orderPx) / 1e8 : null;
  const divergence = px != null && loop.oraclePx != null ? ((loop.oraclePx - px) / px) * 10_000 : null;
  const heartbeat = loop.kind === HedgeKind.HEARTBEAT;
  return (
    <div className="grid gap-x-10 gap-y-4 border-t border-border bg-bg/40 px-4 py-4 sm:px-5 md:grid-cols-3">
      <div>
        <h3 className="label mb-1">Size</h3>
        <Cell label="Target short" value={fmtEth(sz8(loop.target))} sub="ETH" />
        <Cell
          label="Order"
          value={order != null ? `${loop.isBuy ? "Buy" : "Sell"} ${fmtEth(order)}` : "—"}
          sub={orderPx != null ? `@ ${fmtUsd(orderPx)}` : undefined}
        />
        <Cell
          label="Executed"
          value={loop.fillSz != null ? fmtEth(loop.fillSz) : "—"}
          sub={loop.fillPx != null ? `@ ${fmtUsd(loop.fillPx)}` : undefined}
        />
        {loop.clamped ? <Cell label="Clamped" value="Leverage cap" /> : null}
      </div>
      <div>
        <h3 className="label mb-1">Price</h3>
        <Cell label="At loop" value={px != null ? fmtUsd(px) : "—"} />
        <Cell label="Oracle" value={loop.oraclePx != null ? fmtUsd(loop.oraclePx) : "—"} />
        <Cell label="Oracle − at loop" value={divergence != null ? `${divergence.toFixed(1)} bps` : "—"} />
        <Cell label="Order status" value={loop.orderStatus ?? (loop.fillSz != null ? "filled" : "—")} />
      </div>
      <div>
        <h3 className="label mb-1">
          Legs{" "}
          <span className="font-normal text-text-3">{loop.legs.observed ? "observer ms" : "chain timestamps"}</span>
        </h3>
        <Cell label={heartbeat ? "Cron → Reactive" : "Origin → Reactive"} value={fmtMs(loop.legs.originToReactive)} />
        <Cell label="Reactive → callback" value={fmtMs(loop.legs.reactiveToCallback)} />
        <Cell label="Callback → fill" value={fmtMs(loop.legs.callbackToFill)} />
        <Cell
          label="Gas"
          value={[loop.gas.origin, loop.gas.reactive, loop.gas.callback].map((g) => (g == null ? "—" : fmtInt(g))).join(" · ")}
        />
      </div>
      <div className="md:col-span-3">
        <button
          type="button"
          onClick={() => setRaw((r) => !r)}
          className="min-h-11 text-sm text-text-3 transition-ui hover:text-text sm:min-h-0"
        >
          {raw ? "Hide raw fields" : "Raw fields"}
        </button>
        {raw ? (
          <pre className="num mt-2 max-h-72 overflow-auto rounded-control border border-border bg-bg p-3 text-xs break-hex text-text-2">
            {JSON.stringify(
              {
                ...loop,
                originChain: chainName(loop.originChainId),
                callbackChain: loop.callbackChainId ? chainName(loop.callbackChainId) : null,
              },
              null,
              2,
            )}
          </pre>
        ) : null}
      </div>
    </div>
  );
}
