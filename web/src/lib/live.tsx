"use client";

import type { ApiLoop, Page } from "@hyperhedge/shared";
import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { API_URL } from "./env";

type LiveState = "connecting" | "live" | "offline";

const LiveContext = createContext<{ state: LiveState; lastEventMs: number | null }>({
  state: "connecting",
  lastEventMs: null,
});

export const useLive = () => useContext(LiveContext);

/** Loops whose ids arrived over SSE in this session; rows use it to play the slide-in once. */
export const freshLoops = new Set<string>();

function matches(loop: ApiLoop, key: readonly unknown[]): boolean {
  const f = (key[1] ?? {}) as { strategy?: string; status?: string; kind?: string; owner?: string };
  if (f.strategy && f.strategy.toLowerCase() !== loop.strategyId.toLowerCase()) return false;
  if (f.status && f.status !== loop.status) return false;
  if (f.kind && !f.kind.split(",").includes(String(loop.kind))) return false;
  // Owner filters cannot be checked client-side; those lists refresh on invalidation instead.
  return !f.owner;
}

/**
 * One EventSource for the app. Loop events are merged into every cached loop list (newest first, replaced by id);
 * aggregate queries are invalidated at most every few seconds.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveState>("connecting");
  const [lastEventMs, setLastEventMs] = useState<number | null>(null);
  const pending = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let backoff = 1_000;
    let closed = false;

    const flush = () => {
      timer.current = null;
      for (const key of pending.current) qc.invalidateQueries({ queryKey: [key] });
      pending.current.clear();
    };
    const invalidate = (...ks: string[]) => {
      for (const k of ks) pending.current.add(k);
      if (!timer.current) timer.current = setTimeout(flush, 3_000);
    };

    const onLoop = (ev: MessageEvent<string>) => {
      const loop = JSON.parse(ev.data) as ApiLoop;
      setLastEventMs(Date.now());
      let known = false;
      qc.setQueriesData<InfiniteData<Page<ApiLoop>>>({ queryKey: ["loops"] }, (data) => {
        if (!data) return data;
        const pages = data.pages.map((p) => ({ ...p, items: p.items.map((l) => (l.id === loop.id ? ((known = true), loop) : l)) }));
        return { ...data, pages };
      });
      if (!known) {
        freshLoops.add(loop.id);
        for (const q of qc.getQueryCache().findAll({ queryKey: ["loops"] })) {
          if (!matches(loop, q.queryKey)) continue;
          qc.setQueryData<InfiniteData<Page<ApiLoop>>>(q.queryKey, (data) => {
            if (!data?.pages[0]) return data;
            const [first, ...rest] = data.pages;
            return { ...data, pages: [{ ...first, items: [loop, ...first.items] }, ...rest] };
          });
        }
      }
      invalidate("overview", "strategy", "strategies", "loop-stats", "series");
    };

    const connect = () => {
      if (closed) return;
      es = new EventSource(`${API_URL}/v1/stream`);
      es.onopen = () => {
        backoff = 1_000;
        setState("live");
      };
      es.addEventListener("loop", onLoop as EventListener);
      es.addEventListener("alert", () => invalidate("health", "strategy", "strategies", "overview"));
      es.addEventListener("snapshot", () => invalidate("strategy", "strategies", "overview"));
      es.onerror = () => {
        es?.close();
        setState("offline");
        retry = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 30_000);
      };
    };
    connect();
    return () => {
      closed = true;
      es?.close();
      if (retry) clearTimeout(retry);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [qc]);

  return <LiveContext.Provider value={{ state, lastEventMs }}>{children}</LiveContext.Provider>;
}
