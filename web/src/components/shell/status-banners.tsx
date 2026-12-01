"use client";

import { fmtAgo } from "@hyperhedge/shared";
import { useConfig, useHealth } from "@/lib/api";
import { NETWORK } from "@/lib/env";
import { Banner } from "../ui/states";

const NAMES: Record<string, string> = { vault: "vault", reactive: "reactive contract", hedgerFactory: "HedgerFactory" };

export function StatusBanners() {
  const config = useConfig();
  const health = useHealth();
  const items: React.ReactNode[] = [];

  if (config.data?.demo) {
    items.push(
      <Banner key="demo" tone="accent">
        Demo dataset. Nothing on this page is on-chain; explorer links are off.
      </Banner>,
    );
  }
  if (config.error && !config.data) {
    items.push(
      <Banner key="api" tone="negative">
        API unreachable. Start it with pnpm --filter @hyperhedge/api dev.
      </Banner>,
    );
  }
  const missing = config.data?.deployment.missing ?? [];
  if (config.data && !config.data.demo && missing.length > 0) {
    items.push(
      <Banner key="deploy" tone="warning">
        Not deployed on {NETWORK}: {missing.map((m) => NAMES[m] ?? m).join(", ")}. Addresses go in
        contracts/deployments/{NETWORK}.json.
      </Banner>,
    );
  }
  const idx = health.data?.indexer;
  if (idx && config.data && missing.length === 0 && idx.delayed) {
    const newest = idx.chains.length ? Math.max(...idx.chains.map((c) => c.timestamp)) * 1000 : null;
    items.push(
      <Banner key="delayed" tone="warning">
        Data delayed. {newest ? `Last indexed block ${fmtAgo(newest)}.` : "Indexer not started."} Hedging continues
        on-chain.
      </Banner>,
    );
  }
  if (items.length === 0) return null;
  return <div className="mx-auto flex max-w-[1240px] flex-col gap-2 px-4 pt-4 sm:px-6">{items}</div>;
}
