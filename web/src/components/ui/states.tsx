import { AlertTriangle, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Button } from "./button";

export function Empty({ title, action, className }: { title: string; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-4 px-6 py-14 text-center", className)}>
      <p className="text-base text-text-2">{title}</p>
      {action}
    </div>
  );
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return "API unreachable.";
    return `API error: ${err.message}.`;
  }
  return err instanceof Error ? err.message : "Request failed.";
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 px-6 py-12 text-center", className)}>
      <div className="flex items-center gap-2 text-base text-text">
        <AlertTriangle className="size-4 text-negative" />
        {errorText(error)}
      </div>
      {onRetry ? (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          <RotateCw />
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function Banner({
  tone,
  children,
  action,
}: {
  tone: "warning" | "negative" | "accent" | "neutral";
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex min-h-10 flex-col items-start justify-between gap-2 rounded-control border px-4 py-2 text-sm sm:flex-row sm:items-center sm:gap-4",
        tone === "warning" && "border-warning/30 bg-warning/5 text-warning",
        tone === "negative" && "border-negative/30 bg-negative/5 text-negative",
        tone === "accent" && "border-accent/30 bg-accent/5 text-accent",
        tone === "neutral" && "border-border bg-surface-1 text-text-2",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
      {action}
    </div>
  );
}
