/** Two strokes that cancel: the LP's long delta and the short that offsets it. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} aria-hidden fill="none">
      <rect x="0.5" y="0.5" width="19" height="19" rx="5.5" stroke="#263040" />
      <path d="M5 13.5 L10 6.5 L15 13.5" stroke="#22D3EE" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 10 H15" stroke="#8A96A3" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
