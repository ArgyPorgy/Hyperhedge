"use client";

import { chainName, fmtAgo, shortHex } from "@hyperhedge/shared";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useAccount } from "wagmi";
import { HashChip } from "@/components/ui/hash-chip";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Empty, ErrorState } from "@/components/ui/states";
import { useActivity } from "@/lib/api";
import { ACTION_LABEL } from "@/lib/copy";

export default function ActivityPage() {
  const { address } = useAccount();
  const [scope, setScope] = useState<"all" | "mine">("all");
  const owner = scope === "mine" ? address : undefined;
  const q = useActivity(owner);
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-lg font-semibold">Activity</h1>
        {address ? (
          <Segmented
            label="Scope"
            value={scope}
            onChange={setScope}
            options={[
              { value: "all", label: "All" },
              { value: "mine", label: "Mine" },
            ]}
          />
        ) : null}
      </div>

      <Card>
        <CardHeader title="Actions" meta={`${items.length}${q.hasNextPage ? "+" : ""}`} />
        {q.isPending ? (
          <SkeletonRows rows={8} />
        ) : q.isError && items.length === 0 ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : items.length === 0 ? (
          <Empty title="No activity." />
        ) : (
          <div>
            <ul className="divide-y divide-border">
              {items.map((a) => (
                <li key={a.id} className="flex flex-col gap-2 px-4 py-3 sm:grid sm:min-h-12 sm:grid-cols-[120px_minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-center sm:gap-4 sm:px-5 sm:py-2">
                  <div className="flex items-center justify-between gap-2 sm:contents">
                    <span className="num text-xs text-text-3">{fmtAgo(a.ts * 1000)}</span>
                    <span className="truncate text-sm text-text sm:hidden">{ACTION_LABEL[a.action] ?? a.action}</span>
                  </div>
                  <span className="hidden truncate text-sm text-text sm:block">{ACTION_LABEL[a.action] ?? a.action}</span>
                  <span className="min-w-0">
                    {a.strategyId ? (
                      <Link href={`/s/${a.strategyId}`} className="num text-sm text-text-2 hover:text-accent">
                        {shortHex(a.strategyId, 8, 6)}
                      </Link>
                    ) : (
                      <span className="text-sm text-text-3">—</span>
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-2 sm:justify-self-end">
                    <HashChip chainId={a.chainId} hash={a.txHash} />
                    <span className="text-xs text-text-3 sm:hidden">{chainName(a.chainId)}</span>
                  </span>
                  <span className="col-span-full hidden text-xs text-text-3 sm:block">{chainName(a.chainId)}</span>
                </li>
              ))}
            </ul>
            {q.hasNextPage ? (
              <div className="flex justify-center border-t border-border p-3">
                <Button size="sm" variant="ghost" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                  {q.isFetchingNextPage ? "Loading" : "Older"}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  );
}
