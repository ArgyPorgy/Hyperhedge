"use client";

import { X } from "lucide-react";
import { Dialog as R } from "radix-ui";
import type { ReactNode } from "react";

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <R.Root open={open} onOpenChange={onOpenChange}>
      <R.Portal>
        <R.Overlay className="fixed inset-0 z-40 bg-bg/80 data-[state=open]:animate-slide-in" />
        <R.Content className="fixed top-1/2 left-1/2 z-50 max-h-[min(90dvh,720px)] w-[min(440px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-card border border-border-strong bg-surface-1 focus:outline-none">
          <div className="flex items-start justify-between gap-4 border-b border-border px-4 py-4 sm:px-5">
            <div className="flex min-w-0 flex-col gap-1">
              <R.Title className="text-md font-medium text-text">{title}</R.Title>
              {description ? <R.Description className="text-sm text-text-2">{description}</R.Description> : null}
            </div>
            <R.Close className="flex size-11 shrink-0 items-center justify-center rounded-control text-text-3 transition-ui hover:text-text sm:size-8" aria-label="Close">
              <X className="size-4" />
            </R.Close>
          </div>
          <div className="p-4 sm:p-5">{children}</div>
        </R.Content>
      </R.Portal>
    </R.Root>
  );
}
