"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { NETWORK } from "@/lib/env";
import { useLive } from "@/lib/live";
import { Connect } from "./connect";
import { Logo } from "./logo";

const LINKS = [
  { href: "/", label: "Overview" },
  { href: "/loops", label: "Loops" },
  { href: "/health", label: "Health" },
  { href: "/activity", label: "Activity" },
];

export function Nav() {
  const path = usePathname();
  const { state } = useLive();
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur-sm">
      <div className="mx-auto flex h-14 max-w-[1240px] items-center gap-6 px-6">
        <Link href="/" className="flex items-center gap-2.5 text-md font-semibold tracking-tight text-text">
          <Logo className="size-5" />
          HyperHedge
        </Link>
        <nav className="flex items-center gap-1" aria-label="Main">
          {LINKS.map((l) => {
            const active = l.href === "/" ? path === "/" || path.startsWith("/s/") : path.startsWith(l.href);
            return (
              <Link
                key={l.href}
                href={l.href}
                className={cn(
                  "relative flex h-14 items-center px-3 text-base transition-ui",
                  active ? "text-text" : "text-text-2 hover:text-text",
                )}
              >
                {l.label}
                {active ? <span className="absolute inset-x-3 bottom-0 h-px bg-accent" /> : null}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden items-center gap-2 text-sm text-text-3 md:flex" title="Live updates from the API">
            <span
              className={cn(
                "size-1.5 rounded-full",
                state === "live" ? "bg-positive" : state === "connecting" ? "animate-pulse-dot bg-text-3" : "bg-negative",
              )}
            />
            {state === "live" ? "Live" : state === "connecting" ? "Connecting" : "Offline"}
          </span>
          <span className="hidden h-6 items-center rounded-full border border-border px-2.5 text-xs text-text-2 lg:inline-flex">
            {NETWORK === "mainnet" ? "Base · Reactive · HyperEVM" : "Base Sepolia · Lasna mirror"}
          </span>
          <Button asChild size="sm" variant="primary">
            <Link href="/new">
              <Plus />
              New strategy
            </Link>
          </Button>
          <Connect />
        </div>
      </div>
    </header>
  );
}
