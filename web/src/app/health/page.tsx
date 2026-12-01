"use client";

import { fmtDuration, fmtUsd, shortHex } from "@hyperhedge/shared";
import Link from "next/link";
import { Card, CardHeader } from "@/components/ui/card";
import { Pill } from "@/components/ui/pill";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Row, Stat } from "@/components/ui/stat";
import { Empty, ErrorState } from "@/components/ui/states";
import { useHealth } from "@/lib/api";
import { ALERT_COPY } from "@/lib/copy";

const wei = (v: string | null) => (v == null ? null : Number(BigInt(v)) / 1e18);

export default function HealthPage() {
  const health = useHealth();
  if (health.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-lg font-semibold">Health</h1>
        <Card>
          <SkeletonRows rows={6} />
        </Card>
      </div>
    );
  }
  if (health.isError || !health.data) {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-lg font-semibold">Health</h1>
        <Card>
          <ErrorState error={health.error} onRetry={() => health.refetch()} />
        </Card>
      </div>
    );
  }
  const h = health.data;
  const open = h.alerts.open;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-lg font-semibold">Health</h1>

      <div className="grid gap-px overflow-hidden rounded-card border border-border bg-border md:grid-cols-3">
        <div className="bg-surface-1 p-5">
          <Stat
            label="Indexer"
            value={h.indexer.ready ? (h.indexer.delayed ? "Delayed" : "Live") : "Down"}
            tone={h.indexer.ready ? (h.indexer.delayed ? "warning" : "positive") : "negative"}
            sub={
              h.indexer.chains.length
                ? h.indexer.chains.map((c) => `${c.name} lag ${c.lagS}s`).join(" · ")
                : "No checkpoints"
            }
          />
        </div>
        <div className="bg-surface-1 p-5">
          <Stat
            label="REACT runway"
            value={h.reactive.runwayDays == null ? "—" : `${h.reactive.runwayDays.toFixed(1)} d`}
            tone={
              h.reactive.runwayDays == null
                ? undefined
                : h.reactive.runwayDays < 7
                  ? "warning"
                  : "positive"
            }
            sub={`Balance ${wei(h.reactive.balance)?.toFixed(2) ?? "—"} · debt ${wei(h.reactive.debt)?.toFixed(4) ?? "—"}`}
          />
        </div>
        <div className="bg-surface-1 p-5">
          <Stat
            label="Subscriptions"
            value={h.reactive.subscriptions}
            sub={
              h.reactive.callbacksPaused
                ? "Callbacks paused"
                : h.reactive.blacklisted
                  ? "Blacklisted"
                  : "Callbacks active"
            }
            tone={h.reactive.callbacksPaused || h.reactive.blacklisted ? "warning" : undefined}
          />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Reactive" meta={shortHex(h.reactive.address, 6, 4)} />
          <div className="px-5 py-2">
            <Row label="Balance" value={wei(h.reactive.balance)?.toFixed(4) ?? "—"} />
            <Row label="Reserves" value={wei(h.reactive.reserves)?.toFixed(4) ?? "—"} />
            <Row label="Debt" value={wei(h.reactive.debt)?.toFixed(4) ?? "—"} />
            <Row
              label="Burn / day"
              value={h.reactive.burnPerDay == null ? "—" : wei(h.reactive.burnPerDay)?.toFixed(4) ?? "—"}
            />
          </div>
        </Card>

        <Card>
          <CardHeader title="Workers" />
          <div className="divide-y divide-border">
            {h.workers.length === 0 ? (
              <Empty title="No workers reporting." className="py-8" />
            ) : (
              h.workers.map((w) => (
                <div key={w.name} className="flex h-10 items-center justify-between gap-3 px-5">
                  <span className="text-sm text-text">{w.name}</span>
                  <div className="flex items-center gap-3">
                    <span className="num text-xs text-text-3">
                      {w.okMs ? fmtDuration((h.nowMs - w.okMs) / 1000) + " ago" : "—"}
                    </span>
                    <Pill tone={w.error || w.stale ? "warning" : "positive"}>
                      {w.error ? "Error" : w.stale ? "Stale" : "Ok"}
                    </Pill>
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Hedgers" meta={`${h.hedgers.length}`} />
        {h.hedgers.length === 0 ? (
          <Empty title="No Hedgers." />
        ) : (
          <>
            <ul className="divide-y divide-border md:hidden">
              {h.hedgers.map((x) => (
                <li key={x.address} className="flex flex-col gap-2 px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="num truncate text-sm text-text">{shortHex(x.address, 8, 6)}</span>
                    <span className="num shrink-0 text-sm text-text-2">
                      {x.runwayDays == null ? "—" : `${x.runwayDays.toFixed(1)} d`}
                    </span>
                  </div>
                  <Link href={`/s/${x.strategyId}`} className="num truncate text-sm text-text-2 hover:text-accent">
                    {shortHex(x.strategyId, 8, 6)}
                  </Link>
                  <div className="flex justify-between gap-3 text-sm">
                    <span className="text-text-3">
                      Bal <span className="num text-text">{wei(x.balance)?.toFixed(4) ?? "—"}</span>
                    </span>
                    <span className="text-text-3">
                      Debt <span className="num text-text">{wei(x.proxyDebt)?.toFixed(4) ?? "—"}</span>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            <div className="hidden scroll-x md:block">
              <div className="min-w-[720px]">
                <div className="grid h-9 grid-cols-[minmax(0,1.4fr)_minmax(0,1.4fr)_100px_100px_100px] items-center gap-4 border-b border-border px-5 text-xs text-text-3">
                  <span>Hedger</span>
                  <span>Strategy</span>
                  <span className="text-right">Balance</span>
                  <span className="text-right">Debt</span>
                  <span className="text-right">Runway</span>
                </div>
                <ul>
                  {h.hedgers.map((x) => (
                    <li
                      key={x.address}
                      className="grid h-10 grid-cols-[minmax(0,1.4fr)_minmax(0,1.4fr)_100px_100px_100px] items-center gap-4 border-b border-border px-5 last:border-0"
                    >
                      <span className="num truncate text-sm text-text">{shortHex(x.address, 8, 6)}</span>
                      <Link href={`/s/${x.strategyId}`} className="num truncate text-sm text-text-2 hover:text-accent">
                        {shortHex(x.strategyId, 8, 6)}
                      </Link>
                      <span className="num text-right text-sm">{wei(x.balance)?.toFixed(4) ?? "—"}</span>
                      <span className="num text-right text-sm">{wei(x.proxyDebt)?.toFixed(4) ?? "—"}</span>
                      <span className="num text-right text-sm">
                        {x.runwayDays == null ? "—" : `${x.runwayDays.toFixed(1)} d`}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </>
        )}
      </Card>

      <Card>
        <CardHeader title="Open alerts" meta={`${open.length}`} />
        {open.length === 0 ? (
          <Empty title="No open alerts." />
        ) : (
          <ul className="divide-y divide-border">
            {open.map((a) => {
              const copy = ALERT_COPY[a.kind];
              return (
                <li key={a.id} className="flex flex-col gap-1 px-5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={a.severity === "page" ? "negative" : a.severity === "warn" ? "warning" : "neutral"}>
                      {a.severity}
                    </Pill>
                    <span className="text-sm text-text">{copy?.title ?? a.message}</span>
                    {a.strategyId ? (
                      <Link href={`/s/${a.strategyId}`} className="num text-xs text-text-3 hover:text-accent">
                        {shortHex(a.strategyId, 6, 4)}
                      </Link>
                    ) : null}
                  </div>
                  <p className="text-sm text-text-2">{copy?.action ?? a.message}</p>
                  {a.kind === "funding" && a.detail && "funding24h" in a.detail ? (
                    <span className="num text-xs text-text-3">{fmtUsd(Number(a.detail.funding24h), { sign: true })}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
