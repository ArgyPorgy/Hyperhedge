"use client";

import { Slider as RSlider, Switch as RSwitch } from "radix-ui";
import { type ComponentProps, type ReactNode, useId } from "react";
import { cn } from "@/lib/cn";

export function Field({
  label,
  hint,
  error,
  children,
  className,
  htmlFor,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="label">
          {label}
        </label>
        {hint ? <span className="num text-xs text-text-3">{hint}</span> : null}
      </div>
      {children}
      {error ? (
        <span role="alert" className="text-xs text-negative">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function Input({
  className,
  suffix,
  invalid,
  ...props
}: ComponentProps<"input"> & { suffix?: ReactNode; invalid?: boolean }) {
  return (
    <div
      className={cn(
        "flex h-10 items-center rounded-control border bg-surface-2 transition-ui focus-within:border-accent",
        invalid ? "border-negative/60" : "border-border",
        className,
      )}
    >
      <input
        className="num h-full min-w-0 flex-1 bg-transparent px-3 text-base text-text outline-none placeholder:text-text-3"
        aria-invalid={invalid || undefined}
        {...props}
      />
      {suffix ? <span className="pr-3 text-sm text-text-3">{suffix}</span> : null}
    </div>
  );
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step,
  label,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  label: string;
}) {
  return (
    <RSlider.Root
      value={[value]}
      min={min}
      max={max}
      step={step}
      aria-label={label}
      onValueChange={(v) => onChange(v[0] ?? value)}
      className="relative flex h-11 w-full touch-none select-none items-center sm:h-5"
    >
      <RSlider.Track className="relative h-1 grow rounded-full bg-surface-2">
        <RSlider.Range className="absolute h-full rounded-full bg-accent" />
      </RSlider.Track>
      <RSlider.Thumb className="block size-5 rounded-full border-2 border-accent bg-bg transition-ui hover:scale-110 focus-visible:outline-none sm:size-4" />
    </RSlider.Root>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <label htmlFor={id} className="flex flex-col gap-0.5">
        <span className="text-base text-text">{label}</span>
        {description ? <span className="text-sm text-text-3">{description}</span> : null}
      </label>
      <RSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        className="relative h-7 w-11 shrink-0 rounded-full border border-border-strong bg-surface-2 transition-ui data-[state=checked]:border-accent data-[state=checked]:bg-accent/20 sm:h-5 sm:w-9"
      >
        <RSwitch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-text-2 transition-ui data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-accent sm:size-3.5 sm:data-[state=checked]:translate-x-[18px]" />
      </RSwitch.Root>
    </div>
  );
}
