"use client";

import type { LoopStatus } from "@hyperhedge/shared";
import { HedgeKind } from "@hyperhedge/shared";
import { useMemo, useState } from "react";
import { LatencyPanel } from "@/components/charts/latency";
import { LegLegend } from "@/components/loops/leg-bar";
import { LoopTimeline } from "@/components/loops/loop-timeline";
import { Card, CardHeader } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Stat } from "@/components/ui/stat";
import { ErrorState } from "@/components/ui/states";
import { useLoopStats } from "@/lib/api";
import { STATUS_LABEL } from "@/lib/copy";

const WINDOWS = [
  { value: "1h", label: "1h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
] as const;

const STATUS_OPTS: { value: "" | LoopStatus; label: string }[] = [
  { value: "", label: "All" },
  { value: "filled", label: "Filled" },
  { value: "pending", label: "Pending" },
  { value: "rejected", label: "Rejected" },
  { value: "skipped", label: "Skipped" },
  { value: "missed", label: "Missed" },
  { value: "failed", label: "Failed" },
];

const KIND_OPTS = [
  { value: "", label: "All" },
  { value: String(HedgeKind.SWAP), label: "Swap" },
  { value: String(HedgeKind.HEARTBEAT), label: "Heartbeat" },
  { value: String(HedgeKind.REGISTER), label: "Register" },
  { value: String(HedgeKind.PAUSE), label: "Pause" },
  { value: String(HedgeKind.CLOSE), label: "Close" },
];

export default function LoopsPage() {
  const [window, setWindow] = useState<(typeof WINDOWS)[number]["value"]>("7d");
  const [status, setStatus] = useState<"" | LoopStatus>("");
  const [kind, setKind] = useState("");
  const stats = useLoopStats(window);
  // A skipped loop means the hedge was already inside its band, so nothing was due. Only loops that
  // needed an order count toward the success rate.
  const { success, skipped } = useMemo(() => {
    const by = stats.data?.byStatus ?? {};
    const filled = (by.filled ?? 0) + (by.partial ?? 0);
    const skippedN = by.skipped ?? 0;
    const acted = Object.values(by).reduce((a, b) => a + b, 0) - skippedN;
    return { success: acted <= 0 ? null : filled / acted, skipped: skippedN };
  }, [stats.data]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-lg font-semibold">Loops</h1>
        <Segmented label="Window" value={window} onChange={setWindow} options={[...WINDOWS]} />
      </div>

      <Card>
        <CardHeader title="Latency" meta={stats.data ? `${stats.data.count} loops` : undefined} />
        <div className="p-5">
          {stats.isPending ? (
            <Skeleton className="h-48 w-full" />
          ) : stats.isError ? (
            <ErrorState error={stats.error} onRetry={() => stats.refetch()} />
          ) : stats.data ? (
            <LatencyPanel stats={stats.data} />
          ) : null}
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-border bg-border md:grid-cols-4">
        <div className="bg-surface-1 p-5">
          <Stat
            label="Success rate"
            loading={stats.isPending}
            value={success == null ? "—" : `${(success * 100).toFixed(0)}%`}
            sub={skipped > 0 ? `${skipped} skipped, hedge already in band` : undefined}
          />
        </div>
        {(["filled", "rejected", "missed"] as const).map((k) => (
          <div key={k} className="bg-surface-1 p-5">
            <Stat label={STATUS_LABEL[k]} loading={stats.isPending} value={stats.data?.byStatus[k] ?? 0} />
          </div>
        ))}
      </div>

      <Card>
        <CardHeader
          title="Feed"
          action={
            <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
              <Segmented label="Status" value={status} onChange={setStatus} options={STATUS_OPTS} />
              <Segmented label="Kind" value={kind} onChange={setKind} options={KIND_OPTS} />
            </div>
          }
        />
        <div className="border-b border-border px-4 py-2 sm:px-5">
          <LegLegend />
        </div>
        <LoopTimeline
          filters={{ status: status || undefined, kind: kind || undefined, limit: 40 }}
          showStrategy
          emptyText="No loops match these filters."
        />
      </Card>
    </div>
  );
}
