import { cn } from "@/lib/utils";

/** "Better signals. Better research. Better leads." — the product promise.
 *  hero: stacked, large (sign-in panel). inline: one quiet line. */
export function Tagline({ variant = "inline", className }: { variant?: "hero" | "inline"; className?: string }) {
  if (variant === "hero") {
    return (
      <h2 className={cn("font-display text-[44px] leading-[1.08] tracking-[-0.035em]", className)}>
        <span className="block text-muted-foreground">
          Better <span className="text-primary">signals.</span>
        </span>
        <span className="block text-muted-foreground">
          Better <span className="text-foreground">research.</span>
        </span>
        <span className="block text-muted-foreground">
          Better <span className="text-signal">leads.</span>
        </span>
      </h2>
    );
  }
  return (
    <p className={cn("text-[12px] font-medium tracking-[-0.005em] text-muted-foreground", className)}>
      Better signals. Better research. Better leads.
    </p>
  );
}
