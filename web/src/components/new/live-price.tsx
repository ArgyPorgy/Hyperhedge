"use client";

import { fmtUsd } from "@hyperhedge/shared";
import { Pill } from "@/components/ui/pill";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import type { PoolPrice } from "@/lib/use-pool-price";

export function LivePrice({
  data,
  isLoading,
  isError,
  onRetry,
  className,
  size = "md",
}: {
  data: PoolPrice | undefined;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  if (isLoading && !data) {
    return <Skeleton className={cn("h-6 w-28", className)} />;
  }
  if (isError && !data) {
    return (
      <button type="button" onClick={onRetry} className={cn("text-sm text-negative hover:underline", className)}>
        Price unavailable · retry
      </button>
    );
  }
  if (!data) return <span className={cn("num text-text-3", className)}>—</span>;

  const pxClass =
    size === "lg" ? "text-xl font-semibold" : size === "sm" ? "text-sm" : "text-base font-medium";

  return (
    <span className={cn("inline-flex flex-wrap items-center gap-2", className)}>
      <span className={cn("num text-text", pxClass)}>{fmtUsd(data.priceUsd)}</span>
      <span className="num text-xs text-text-3">tick {data.tick}</span>
      <Pill tone="accent" pulse title="Live from pool slot0">
        Live
      </Pill>
    </span>
  );
}
