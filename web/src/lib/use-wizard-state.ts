"use client";

import { DEFAULT_HEDGE_PARAMS, type HedgeAssetId } from "@hyperhedge/shared";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { CFG } from "./env";

const STORAGE_KEY = "hh:new-strategy:v2";

export type PositionMode = "pick" | "mint" | "manual";

export type WizardState = {
  step: number;
  pool: Address | null;
  fee: number;
  /** Selected hedge asset (ETH / BTC / SOL). Drives vault + factory addresses. */
  assetId: HedgeAssetId;
  tokenId: string;
  positionMode: PositionMode;
  hedgeBps: number;
  bandEth: string;
  cooldown: number;
  maxSlipBps: number;
  maxLevX100: number;
  closeOnPause: boolean;
  marginUsdc: string;
  mintAmount0: string;
  mintAmount1: string;
  mintUseEth: boolean;
  rangePreset: string;
  priceLow: string;
  priceHigh: string;
  slipBps: number;
};

const defaults = (): WizardState => ({
  step: 0,
  pool: CFG.pool,
  fee: 500,
  assetId: "ETH",
  tokenId: "",
  positionMode: "pick",
  hedgeBps: DEFAULT_HEDGE_PARAMS.hedgeBps,
  bandEth: "0.0075",
  cooldown: DEFAULT_HEDGE_PARAMS.cooldown,
  maxSlipBps: DEFAULT_HEDGE_PARAMS.maxSlipBps,
  maxLevX100: DEFAULT_HEDGE_PARAMS.maxLevX100,
  closeOnPause: DEFAULT_HEDGE_PARAMS.closeOnPause,
  marginUsdc: "25",
  mintAmount0: "",
  mintAmount1: "",
  mintUseEth: true,
  rangePreset: "10",
  priceLow: "",
  priceHigh: "",
  slipBps: 50,
});

function readStorage(): Partial<WizardState> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<WizardState>;
  } catch {
    return null;
  }
}

function parseParams(sp: URLSearchParams): Partial<WizardState> {
  const out: Partial<WizardState> = {};
  const step = sp.get("step");
  if (step != null && Number.isFinite(Number(step))) out.step = Math.max(0, Math.min(4, Number(step)));
  const pool = sp.get("pool");
  if (pool && /^0x[a-fA-F0-9]{40}$/.test(pool)) out.pool = pool as Address;
  const fee = sp.get("fee");
  if (fee && Number.isFinite(Number(fee))) out.fee = Number(fee);
  const asset = sp.get("asset");
  if (asset === "ETH" || asset === "BTC" || asset === "SOL") out.assetId = asset;
  const tokenId = sp.get("tokenId");
  if (tokenId) out.tokenId = tokenId;
  const mode = sp.get("mode");
  if (mode === "pick" || mode === "mint" || mode === "manual") out.positionMode = mode;
  return out;
}

export function useWizardState() {
  const searchParams = useSearchParams();
  const [state, setState] = useState<WizardState>(() => {
    const base = defaults();
    const stored = typeof window !== "undefined" ? readStorage() : null;
    return { ...base, ...stored };
  });
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const stored = readStorage();
    const url = parseParams(new URLSearchParams(searchParams.toString()));
    setState((s) => ({ ...s, ...stored, ...url }));
    setHydrated(true);
    // Only on mount + when the URL is first available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* ignore quota */
    }
    const sp = new URLSearchParams();
    if (state.step > 0) sp.set("step", String(state.step));
    if (state.pool) sp.set("pool", state.pool);
    if (state.fee) sp.set("fee", String(state.fee));
    if (state.assetId !== "ETH") sp.set("asset", state.assetId);
    if (state.tokenId) sp.set("tokenId", state.tokenId);
    if (state.positionMode !== "pick") sp.set("mode", state.positionMode);
    const qs = sp.toString();
    const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, "", next);
  }, [state, hydrated]);

  const patch = useCallback((partial: Partial<WizardState>) => {
    setState((s) => ({ ...s, ...partial }));
  }, []);

  const reset = useCallback(() => {
    const d = defaults();
    setState(d);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* */
    }
  }, []);

  const tokenIdBn = useMemo(() => {
    try {
      return state.tokenId.trim() ? BigInt(state.tokenId.trim()) : null;
    } catch {
      return null;
    }
  }, [state.tokenId]);

  return { state, patch, reset, tokenIdBn, hydrated };
}
