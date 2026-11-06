import * as React from "react";
import { api, invalidate, useApi } from "./api";

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  onboarding_state: "profile" | "review" | "active";
  role: "owner" | "admin" | "member";
}

export interface Me {
  user: { id: string; email: string; name: string } | null;
  workspaces: Workspace[];
}

export function useMe() {
  return useApi<Me>("/auth/me");
}

export async function logout() {
  await api("/auth/logout", { method: "POST" });
  invalidate("/");
  location.href = "/login";
}

/* Theme */
type Theme = "light" | "dark" | "system";

let currentTheme: Theme = (() => {
  try {
    return (localStorage.getItem("sf-theme") as Theme) || "system";
  } catch {
    return "system";
  }
})();
const themeSubs = new Set<() => void>();
const mq = matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const dark = currentTheme === "dark" || (currentTheme === "system" && mq.matches);
  document.documentElement.classList.toggle("dark", dark);
}
mq.addEventListener("change", applyTheme);

function setTheme(t: Theme) {
  currentTheme = t;
  try {
    localStorage.setItem("sf-theme", t);
  } catch {
    /* private mode */
  }
  applyTheme();
  themeSubs.forEach((f) => f());
}

export function useTheme() {
  const theme = React.useSyncExternalStore(
    (cb) => {
      themeSubs.add(cb);
      return () => themeSubs.delete(cb);
    },
    () => currentTheme,
  );
  return { theme, setTheme };
}

/* Workspace context for pages under /w/:tenantId */
export const WorkspaceContext = React.createContext<Workspace | null>(null);
export function useWorkspace(): Workspace {
  const w = React.useContext(WorkspaceContext);
  if (!w) throw new Error("useWorkspace outside a workspace");
  return w;
}
export const canAdmin = (w: Workspace) => w.role === "owner" || w.role === "admin";
