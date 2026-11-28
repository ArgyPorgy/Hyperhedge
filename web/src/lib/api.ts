"use client";

import type {
  ApiActivity,
  ApiConfig,
  ApiHealth,
  ApiLoop,
  ApiLoopStats,
  ApiMarket,
  ApiOverview,
  ApiSeries,
  ApiStrategy,
  LoopStatus,
  Page,
} from "@hyperhedge/shared";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { API_URL } from "./env";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { signal, cache: "no-store" });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "API unreachable");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
};

export const keys = {
  config: ["config"] as const,
  overview: ["overview"] as const,
  market: ["market"] as const,
  health: ["health"] as const,
  strategies: (owner?: string) => ["strategies", owner ?? "all"] as const,
  strategy: (id: string) => ["strategy", id] as const,
  series: (id: string, window: string) => ["series", id, window] as const,
  loops: (f: LoopFilters) => ["loops", f] as const,
  loopStats: (window: string, strategy?: string) => ["loop-stats", window, strategy ?? "all"] as const,
  activity: (owner?: string, strategy?: string) => ["activity", owner ?? "all", strategy ?? "all"] as const,
};

export interface LoopFilters {
  strategy?: string;
  owner?: string;
  status?: LoopStatus;
  kind?: string;
  limit?: number;
}

export function useConfig() {
  return useQuery({ queryKey: keys.config, queryFn: ({ signal }) => api<ApiConfig>("/v1/config", signal), staleTime: 60_000 });
}

export function useOverview() {
  return useQuery({
    queryKey: keys.overview,
    queryFn: ({ signal }) => api<ApiOverview>("/v1/overview", signal),
    refetchInterval: 30_000,
  });
}

export function useMarket() {
  return useQuery({
    queryKey: keys.market,
    queryFn: ({ signal }) => api<ApiMarket>("/v1/market", signal),
    refetchInterval: 30_000,
  });
}

export function useHealth() {
  return useQuery({
    queryKey: keys.health,
    queryFn: ({ signal }) => api<ApiHealth>("/v1/health", signal),
    refetchInterval: 20_000,
  });
}

export function useStrategies(owner?: string) {
  return useQuery({
    queryKey: keys.strategies(owner),
    queryFn: ({ signal }) => api<ApiStrategy[]>(`/v1/strategies${qs({ owner })}`, signal),
    refetchInterval: 30_000,
  });
}

export function useStrategy(id: string) {
  return useQuery({
    queryKey: keys.strategy(id),
    queryFn: ({ signal }) => api<ApiStrategy>(`/v1/strategies/${id}`, signal),
    refetchInterval: 30_000,
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
  });
}

export function useSeries(id: string, window: string) {
  return useQuery({
    queryKey: keys.series(id, window),
    queryFn: ({ signal }) => api<ApiSeries>(`/v1/strategies/${id}/series${qs({ window })}`, signal),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
}

export function useLoops(f: LoopFilters) {
  return useInfiniteQuery({
    queryKey: keys.loops(f),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      api<Page<ApiLoop>>(
        `/v1/loops${qs({ strategy: f.strategy, owner: f.owner, status: f.status, kind: f.kind, limit: f.limit ?? 30, before: pageParam })}`,
        signal,
      ),
    getNextPageParam: (last) => last.next ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useLoopStats(window: string, strategy?: string) {
  return useQuery({
    queryKey: keys.loopStats(window, strategy),
    queryFn: ({ signal }) => api<ApiLoopStats>(`/v1/loops/stats${qs({ window, strategy })}`, signal),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
}

export function useActivity(owner?: string, strategy?: string) {
  return useInfiniteQuery({
    queryKey: keys.activity(owner, strategy),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      api<Page<ApiActivity>>(`/v1/activity${qs({ owner, strategy, limit: 40, before: pageParam })}`, signal),
    getNextPageParam: (last) => last.next ?? undefined,
  });
}
