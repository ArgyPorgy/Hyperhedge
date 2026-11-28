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
                <li key={a.id} className="grid min-h-12 grid-cols-[140px_minmax(0,1.4fr)_minmax(0,1fr)_120px] items-center gap-4 px-5 py-2">
                  <span className="num text-xs text-text-3">{fmtAgo(a.ts * 1000)}</span>
                  <span className="truncate text-sm text-text">{ACTION_LABEL[a.action] ?? a.action}</span>
                  <span className="min-w-0">
                    {a.strategyId ? (
                      <Link href={`/s/${a.strategyId}`} className="num text-sm text-text-2 hover:text-accent">
                        {shortHex(a.strategyId, 8, 6)}
                      </Link>
                    ) : (
                      <span className="text-sm text-text-3">—</span>
                    )}
                  </span>
                  <span className="justify-self-end">
                    <HashChip chainId={a.chainId} hash={a.txHash} />
                  </span>
                  <span className="col-span-full -mt-1 mb-1 text-xs text-text-3">{chainName(a.chainId)}</span>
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
