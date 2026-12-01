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

function linkActive(path: string, href: string) {
  return href === "/" ? path === "/" || path.startsWith("/s/") : path.startsWith(href);
}

export function Nav() {
  const path = usePathname();
  const { state } = useLive();

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-border bg-bg/95 pt-[env(safe-area-inset-top)] backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1240px] items-center gap-3 px-4 sm:gap-6 sm:px-6">
          <Link href="/" className="flex min-w-0 items-center gap-2.5 text-md font-semibold tracking-tight text-text">
            <Logo className="size-5 shrink-0" />
            <span className="truncate">HyperHedge</span>
          </Link>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Main">
            {LINKS.map((l) => {
              const active = linkActive(path, l.href);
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

          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
            <span className="hidden items-center gap-2 text-sm text-text-3 lg:flex" title="Live updates from the API">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  state === "live" ? "bg-positive" : state === "connecting" ? "animate-pulse-dot bg-text-3" : "bg-negative",
                )}
              />
              {state === "live" ? "Live" : state === "connecting" ? "Connecting" : "Offline"}
            </span>
            <span className="hidden h-6 items-center rounded-full border border-border px-2.5 text-xs text-text-2 xl:inline-flex">
              {NETWORK === "mainnet" ? "Base · Reactive · HyperEVM" : "Base Sepolia · Lasna mirror"}
            </span>
            <Button asChild size="sm" variant="primary" className="min-h-11 sm:min-h-0">
              <Link href="/new" aria-label="New strategy">
                <Plus />
                <span className="hidden sm:inline">New strategy</span>
              </Link>
            </Button>
            <Connect />
          </div>
        </div>
      </header>

      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm md:hidden"
      >
        <ul className="mx-auto grid max-w-[1240px] grid-cols-4">
          {LINKS.map((l) => {
            const active = linkActive(path, l.href);
            return (
              <li key={l.href}>
                <Link
                  href={l.href}
                  className={cn(
                    "flex min-h-12 flex-col items-center justify-center gap-0.5 px-1 text-xs transition-ui",
                    active ? "text-accent" : "text-text-3 hover:text-text",
                  )}
                >
                  <span className="truncate">{l.label}</span>
                  <span className={cn("h-0.5 w-4 rounded-full", active ? "bg-accent" : "bg-transparent")} />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
