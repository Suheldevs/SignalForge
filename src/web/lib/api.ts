import * as React from "react";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json", "x-sf": "1" },
    credentials: "same-origin",
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = data as { error?: string; detail?: unknown } | null;
    throw new ApiError(res.status, d?.error ?? `Request failed (${res.status})`, d?.detail);
  }
  return data as T;
}

/** Tiny stale-while-revalidate cache: pages render cached data instantly and
 *  refresh in the background. `mutate` lets callers update optimistically. */
const cache = new Map<string, unknown>();
const listeners = new Map<string, Set<() => void>>();
const inflight = new Map<string, Promise<unknown>>();

function notify(key: string) {
  listeners.get(key)?.forEach((fn) => fn());
}

export function invalidate(prefix: string) {
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
  for (const key of listeners.keys()) if (key.startsWith(prefix)) notify(key);
}

export function useApi<T>(path: string | null, opts: { refreshMs?: number } = {}) {
  const [, force] = React.useReducer((x: number) => x + 1, 0);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [loading, setLoading] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      // Share one request between components asking for the same path.
      let p = inflight.get(path);
      if (!p) {
        p = api<T>(path).finally(() => inflight.delete(path));
        inflight.set(path, p);
        cache.set(path, await p);
        notify(path);
      } else {
        await p;
      }
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, String(e)));
    } finally {
      setLoading(false);
    }
  }, [path]);

  React.useEffect(() => {
    if (!path) return;
    const set = listeners.get(path) ?? new Set();
    // Re-render on updates; refetch when the entry was invalidated.
    const fn = () => (cache.has(path) ? force() : void load());
    set.add(fn);
    listeners.set(path, set);
    if (!cache.has(path)) void load();
    return () => {
      set.delete(fn);
    };
  }, [path, load]);

  React.useEffect(() => {
    if (!path || !opts.refreshMs) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, opts.refreshMs);
    return () => clearInterval(id);
  }, [path, opts.refreshMs, load]);

  const mutate = React.useCallback(
    (updater: (prev: T | undefined) => T) => {
      if (!path) return;
      cache.set(path, updater(cache.get(path) as T | undefined));
      notify(path);
    },
    [path],
  );

  return {
    data: path ? (cache.get(path) as T | undefined) : undefined,
    error,
    loading: loading && !(path && cache.has(path)),
    reload: load,
    mutate,
  };
}
