"use client";

import { priceFromSqrt } from "@hyperhedge/shared";
import { uniswapV3PoolAbi } from "@hyperhedge/shared/abis";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";
import { CFG } from "./env";

export type PoolPrice = {
  sqrtPriceX96: bigint;
  tick: number;
  priceUsd: number;
  updatedAt: number;
};

const REFRESH_MS = 4_500;

/** Live Uniswap v3 slot0 for a Base pool: poll ~4.5s and refresh on window focus. */
export function usePoolPrice(pool: Address | undefined | null, opts?: { enabled?: boolean }) {
  const client = usePublicClient({ chainId: CFG.originChainId });
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") setFocused(true);
      else setFocused(false);
    });
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", off);
    };
  }, []);

  return useQuery({
    queryKey: ["pool-slot0", CFG.originChainId, pool],
    enabled: !!pool && !!client && (opts?.enabled ?? true),
    refetchInterval: focused ? REFRESH_MS : false,
    refetchOnWindowFocus: true,
    staleTime: 2_000,
    retry: 2,
    queryFn: async (): Promise<PoolPrice> => {
      if (!client || !pool) throw new Error("no client");
      const slot0 = await client.readContract({
        address: pool,
        abi: uniswapV3PoolAbi,
        functionName: "slot0",
      });
      const sqrtPriceX96 = slot0[0] as bigint;
      const tick = Number(slot0[1]);
      return {
        sqrtPriceX96,
        tick,
        priceUsd: priceFromSqrt(sqrtPriceX96),
        updatedAt: Date.now(),
      };
    },
  });
}
