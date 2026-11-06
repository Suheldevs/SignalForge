/** Minimal history router (no dependency): usePath, navigate, Link, match. */
import * as React from "react";
import { cn } from "./utils";

const subscribers = new Set<() => void>();
window.addEventListener("popstate", () => subscribers.forEach((f) => f()));

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (to === location.pathname + location.search) return;
  history[opts.replace ? "replaceState" : "pushState"]({}, "", to);
  subscribers.forEach((f) => f());
  window.scrollTo({ top: 0 });
}

export function usePath(): string {
  return React.useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    () => location.pathname,
  );
}

export function useQuery(): URLSearchParams {
  const s = React.useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    () => location.search,
  );
  return React.useMemo(() => new URLSearchParams(s), [s]);
}

/** match("/w/:id/leads", "/w/abc/leads") → { id: "abc" } */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean);
  const a = path.split("/").filter(Boolean);
  if (p.length !== a.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i]!;
    if (seg.startsWith(":")) out[seg.slice(1)] = decodeURIComponent(a[i]!);
    else if (seg !== a[i]) return null;
  }
  return out;
}

export function Link({
  to,
  className,
  activeClassName,
  exact,
  children,
  ...rest
}: Omit<React.ComponentProps<"a">, "href"> & { to: string; activeClassName?: string; exact?: boolean }) {
  const path = usePath();
  const active = exact ? path === to : path === to || path.startsWith(to + "/");
  return (
    <a
      href={to}
      className={cn(className, active && activeClassName)}
      data-active={active || undefined}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
