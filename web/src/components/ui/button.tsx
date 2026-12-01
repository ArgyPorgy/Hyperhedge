import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium transition-ui disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-accent text-bg hover:bg-accent/90 active:bg-accent/80",
        secondary: "border border-border-strong bg-surface-2 text-text hover:border-text-3 active:bg-surface-1",
        ghost: "text-text-2 hover:bg-surface-2 hover:text-text",
        danger: "border border-negative/40 bg-transparent text-negative hover:border-negative hover:bg-negative/10",
      },
      size: {
        sm: "min-h-11 px-3 text-sm sm:h-8 sm:min-h-0",
        md: "min-h-11 px-4 text-base sm:h-9 sm:min-h-0",
        lg: "h-11 px-5 text-base",
        icon: "size-11 sm:size-8",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export interface ButtonProps extends ComponentProps<"button">, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** Chain the action runs on, shown on the button (e.g. "Base"). */
  chain?: string;
}

export function Button({ className, variant, size, asChild, chain, children, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp className={cn(buttonVariants({ variant, size }), className)} {...props}>
      {asChild ? (
        children
      ) : (
        <>
          {children}
          {chain ? (
            <span
              className={cn(
                "rounded-full px-1.5 text-xs font-medium",
                variant === "primary" ? "bg-bg/15 text-bg" : "bg-surface-1 text-text-2",
              )}
            >
              {chain}
            </span>
          ) : null}
        </>
      )}
    </Comp>
  );
}

export { buttonVariants };
