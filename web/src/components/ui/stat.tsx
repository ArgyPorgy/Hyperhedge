import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Skeleton } from "./skeleton";

export function Stat({
  label,
  value,
  sub,
  loading,
  size = "md",
  tone,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  loading?: boolean;
  size?: "md" | "lg";
  tone?: "positive" | "negative" | "warning";
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <span className="label">{label}</span>
      {loading ? (
        <Skeleton className={size === "lg" ? "h-8 w-28" : "h-5 w-20"} />
      ) : (
        <span
          className={cn(
            "num truncate text-text",
            size === "lg" ? "text-xl font-medium" : "text-md",
            tone === "positive" && "text-positive",
            tone === "negative" && "text-negative",
            tone === "warning" && "text-warning",
          )}
        >
          {value}
        </span>
      )}
      {sub && !loading ? <span className="num truncate text-xs text-text-3">{sub}</span> : null}
    </div>
  );
}

/** Label/value row for dense panels. */
export function Row({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-h-8 items-center justify-between gap-3 py-1", className)}>
      <span className="shrink-0 text-sm text-text-2">{label}</span>
      <span className="num min-w-0 truncate text-right text-sm text-text">{value}</span>
    </div>
  );
}
