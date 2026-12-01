"use client";

import { hyperCoreTxUrl, shortHex, txUrl } from "@hyperhedge/shared";
import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useState } from "react";
import { useConfig } from "@/lib/api";
import { cn } from "@/lib/cn";

const SHORT: Record<number, string> = {
  8453: "Base",
  84532: "Base Sepolia",
  1597: "Reactive",
  5318007: "Lasna",
  999: "HyperEVM",
  130: "Unichain",
};

export const chainShort = (chainId: number | null | undefined) =>
  chainId == null ? "—" : (SHORT[chainId] ?? `Chain ${chainId}`);

/** A transaction on one leg of a loop: chain label, short hash, link to that chain's explorer. */
export function HashChip({
  chainId,
  hash,
  venue,
  waiting,
  className,
}: {
  chainId?: number | null;
  hash: string | null | undefined;
  /** "hypercore" links to Hyperliquid's L1 explorer instead of an EVM explorer. */
  venue?: "hypercore";
  waiting?: boolean;
  className?: string;
}) {
  const { data: config } = useConfig();
  const label = venue === "hypercore" ? "HyperCore" : chainShort(chainId);
  const base = cn(
    "inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-border px-2 text-xs transition-ui",
    className,
  );
  if (!hash) {
    return (
      <span className={cn(base, "text-text-3")}>
        <span className="text-text-3">{label}</span>
        {waiting ? (
          <>
            <span className="size-1.5 animate-pulse-dot rounded-full bg-accent" />
            <span className="text-text-2">Waiting</span>
          </>
        ) : (
          <span>—</span>
        )}
      </span>
    );
  }
  const href = config?.demo
    ? undefined
    : venue === "hypercore"
      ? hyperCoreTxUrl(hash)
      : chainId != null
        ? txUrl(chainId, hash)
        : undefined;
  const body = (
    <>
      <span className="text-text-3">{label}</span>
      <span className="num text-text-2">{shortHex(hash, 6, 4)}</span>
      {href ? <ArrowUpRight className="size-3 text-text-3" /> : null}
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={cn(base, "hover:border-border-strong hover:text-text")} title={hash}>
      {body}
    </a>
  ) : (
    <span className={base} title={config?.demo ? "Demo data: not on-chain" : hash}>
      {body}
    </span>
  );
}

export function CopyText({ value, display, className }: { value: string; display?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1_200);
        });
      }}
      className={cn(
        "num inline-flex min-h-11 max-w-full items-center gap-1.5 truncate text-text-2 transition-ui hover:text-text sm:min-h-0",
        className,
      )}
      title={value}
    >
      <span className="truncate">{display ?? shortHex(value, 6, 4)}</span>
      {done ? <Check className="size-3 shrink-0 text-positive" /> : <Copy className="size-3 shrink-0 text-text-3" />}
    </button>
  );
}
