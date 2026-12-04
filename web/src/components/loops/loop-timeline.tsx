"use client";

import type { ApiLoop } from "@hyperhedge/shared";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Empty, ErrorState } from "@/components/ui/states";
import { type LoopFilters, useLoops } from "@/lib/api";
import { cn } from "@/lib/cn";
import { LOOP_GRID, LoopRow } from "./loop-row";

/** Leg bars share one scale: the slowest visible loop, at least 8 s. */
function scaleFor(loops: ApiLoop[]) {
  const totals = loops.map((l) => l.legs.total ?? 0);
  return Math.max(8_000, ...totals);
}

export function LoopHeader({ showStrategy }: { showStrategy?: boolean }) {
  return (
    <div className={cn(LOOP_GRID, "hidden h-9 border-b border-border px-5 text-xs text-text-3 md:grid")}>
      <span>Seq</span>
      <span>Trigger</span>
      <span title="Pool price at this loop">At loop</span>
      <span>{showStrategy ? "Strategy · " : ""}Origin · Reactive · Callback · Fill</span>
      <span className="hidden xl:block">Legs</span>
      <span className="text-right">Total</span>
      <span className="text-right">Status</span>
      <span />
    </div>
  );
}

export function LoopList({ loops, showStrategy }: { loops: ApiLoop[]; showStrategy?: boolean }) {
  const scale = useMemo(() => scaleFor(loops), [loops]);
  return (
    <ul>
      {loops.map((l) => (
        <LoopRow key={l.id} loop={l} scaleMs={scale} showStrategy={showStrategy} />
      ))}
    </ul>
  );
}

export function LoopTimeline({
  filters,
  showStrategy,
  emptyText,
  pageLimit,
  paginate = true,
}: {
  filters: LoopFilters;
  showStrategy?: boolean;
  emptyText: string;
  pageLimit?: number;
  paginate?: boolean;
}) {
  const q = useLoops({ ...filters, limit: pageLimit ?? filters.limit });
  const loops = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  if (q.isPending) return <SkeletonRows rows={6} />;
  if (q.isError && loops.length === 0) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (loops.length === 0) return <Empty title={emptyText} />;
  return (
    <div>
      <LoopHeader showStrategy={showStrategy} />
      <LoopList loops={loops} showStrategy={showStrategy} />
      {paginate && q.hasNextPage ? (
        <div className="flex justify-center border-t border-border p-3">
          <Button size="sm" variant="ghost" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
            {q.isFetchingNextPage ? "Loading" : "Older loops"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
