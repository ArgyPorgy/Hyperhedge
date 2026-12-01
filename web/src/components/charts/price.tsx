"use client";

import { useEffect, useRef } from "react";
import {
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import type { ApiLoop, ApiSeries } from "@hyperhedge/shared";

function toTime(ms: number): Time {
  return Math.floor(ms > 1e12 ? ms / 1000 : ms) as Time;
}

export function PriceChart({
  series,
  loops,
  rangeLow,
  rangeHigh,
}: {
  series: ApiSeries;
  loops?: ApiLoop[];
  rangeLow?: number | null;
  rangeHigh?: number | null;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceRef = useRef<ISeriesApi<"Line"> | null>(null);
  const upperRef = useRef<ISeriesApi<"Line"> | null>(null);
  const lowerRef = useRef<ISeriesApi<"Line"> | null>(null);
  const hedgeRef = useRef<ISeriesApi<"Line"> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  useEffect(() => {
    if (!wrap.current) return;
    const chart = createChart(wrap.current, {
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#8A96A3",
        fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "rgba(26,33,43,0.9)" },
        horzLines: { color: "rgba(26,33,43,0.9)" },
      },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: {
        vertLine: { color: "rgba(231,236,242,0.18)", style: LineStyle.Dotted, width: 1 },
        horzLine: { color: "rgba(231,236,242,0.18)", style: LineStyle.Dotted, width: 1 },
      },
      width: wrap.current.clientWidth,
      height: wrap.current.clientHeight || 280,
    });

    const price = chart.addSeries(LineSeries, {
      color: "#E7ECF2",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
    });
    const upper = chart.addSeries(LineSeries, {
      color: "rgba(45,212,160,0.55)",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const lower = chart.addSeries(LineSeries, {
      color: "rgba(45,212,160,0.55)",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const hedge = chart.addSeries(LineSeries, {
      color: "#22D3EE",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      priceScaleId: "hedge",
    });
    chart.priceScale("hedge").applyOptions({ visible: false });

    chartRef.current = chart;
    priceRef.current = price;
    upperRef.current = upper;
    lowerRef.current = lower;
    hedgeRef.current = hedge;
    markersRef.current = createSeriesMarkers(price, []);

    const ro = new ResizeObserver(() => {
      if (!wrap.current || !chartRef.current) return;
      chartRef.current.applyOptions({
        width: wrap.current.clientWidth,
        height: wrap.current.clientHeight || 280,
      });
    });
    ro.observe(wrap.current);

    return () => {
      ro.disconnect();
      markersRef.current?.detach();
      markersRef.current = null;
      chart.remove();
      chartRef.current = null;
      priceRef.current = null;
      upperRef.current = null;
      lowerRef.current = null;
      hedgeRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!priceRef.current) return;
    const points = [...series.price]
      .map((p) => ({ time: toTime(p.t), value: p.px }))
      .sort((a, b) => (a.time as number) - (b.time as number));
    priceRef.current.setData(points);

    if (upperRef.current && lowerRef.current && points.length && rangeLow != null && rangeHigh != null) {
      upperRef.current.setData(points.map((p) => ({ time: p.time, value: rangeHigh })));
      lowerRef.current.setData(points.map((p) => ({ time: p.time, value: rangeLow })));
    }

    if (hedgeRef.current) {
      const h = [...series.hedge]
        .map((p) => ({ time: toTime(p.t), value: p.szi }))
        .sort((a, b) => (a.time as number) - (b.time as number));
      hedgeRef.current.setData(h);
    }

    chartRef.current?.timeScale().fitContent();
  }, [series, rangeLow, rangeHigh]);

  useEffect(() => {
    if (!markersRef.current || !loops) return;
    const markers: SeriesMarker<Time>[] = [];
    for (const loop of loops) {
      const ts = loop.originSeenMs ?? (loop.originTs != null ? loop.originTs * 1000 : null);
      if (ts == null) continue;
      const ok = loop.status === "filled" || loop.status === "partial";
      markers.push({
        time: toTime(ts),
        position: "belowBar",
        color: ok ? "#2DD4A0" : loop.status === "pending" ? "#22D3EE" : "#F2616B",
        shape: "circle",
        text: loop.status.slice(0, 3).toUpperCase(),
      });
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    // Deduplicate identical timestamps (LWC requires unique times per series markers).
    const seen = new Set<number>();
    const unique = markers.filter((m) => {
      const t = m.time as number;
      if (seen.has(t)) return false;
      seen.add(t);
      return true;
    });
    markersRef.current.setMarkers(unique);
  }, [loops]);

  return <div ref={wrap} className="h-[220px] w-full min-w-0 overflow-hidden sm:h-[280px]" />;
}
