import { cn } from "@/lib/utils";

/** Ink tile, paper signal line, orange point — the "found it" moment. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-6 shrink-0", className)} aria-hidden>
      <rect width="32" height="32" rx="7.5" className="fill-primary" />
      <path d="M7.7 19.8l5.1-7 4.5 5.8 5.1-7.7" className="stroke-primary-foreground" strokeWidth="2.7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="22.4" cy="10.9" r="2.6" className="fill-signal" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <Logo />
      <span className="text-[17px] font-semibold leading-none tracking-[-0.02em]">
        SignalForge
      </span>
    </span>
  );
}
