import * as React from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import "./styles.css";
import { match, navigate, usePath } from "@/lib/router";
import { useMe, useTheme, WorkspaceContext } from "@/lib/session";
import { TooltipProvider, Skeleton } from "@/components/ui/misc";
import { AppShell } from "@/components/app-shell";
import { LoginPage, SignupPage } from "@/pages/auth";
import { OnboardingPage } from "@/pages/onboarding";
import { BoardPage } from "@/pages/board";
import { OverviewPage, RunDetailPage, RunsPage, SourcesPage } from "@/pages/ops";
import { ActivityPage, ConfigPage, MembersPage, SettingsPage } from "@/pages/workspace";

function Splash() {
  return (
    <div className="flex min-h-svh items-center justify-center">
      <Skeleton className="size-10 rounded-xl" />
    </div>
  );
}

function Redirect({ to }: { to: string }) {
  React.useEffect(() => navigate(to, { replace: true }), [to]);
  return <Splash />;
}

function WorkspaceRoutes({ tenantId, rest }: { tenantId: string; rest: string }) {
  const { data } = useMe();
  const ws = data?.workspaces.find((w) => w.id === tenantId);
  if (!data) return <Splash />;
  if (!ws) return <Redirect to="/" />;

  // Not onboarded yet: everything goes through the onboarding flow.
  if (ws.onboarding_state !== "active") {
    return (
      <WorkspaceContext.Provider value={ws}>
        {rest === "onboarding" ? <OnboardingPage /> : <Redirect to={`/w/${ws.id}/onboarding`} />}
      </WorkspaceContext.Provider>
    );
  }

  let page: React.ReactNode;
  let m: Record<string, string> | null;
  if (rest === "overview") page = <OverviewPage />;
  else if (rest === "leads") page = <BoardPage />;
  else if ((m = match("leads/:leadId", rest))) page = <BoardPage leadId={m.leadId} />;
  else if (rest === "runs") page = <RunsPage />;
  else if ((m = match("runs/:runId", rest))) page = <RunDetailPage runId={m.runId!} />;
  else if (rest === "sources") page = <SourcesPage />;
  else if (rest === "config") page = <ConfigPage />;
  else if (rest === "members") page = <MembersPage />;
  else if (rest === "activity") page = <ActivityPage />;
  else if (rest === "settings") page = <SettingsPage />;
  else return <Redirect to={`/w/${ws.id}/leads`} />;

  return (
    <WorkspaceContext.Provider value={ws}>
      <AppShell>{page}</AppShell>
    </WorkspaceContext.Provider>
  );
}

function App() {
  const path = usePath();
  const { data, error } = useMe();

  let m: Record<string, string> | null;
  if ((m = match("/invite/:token", path))) return <SignupPage invite={m.token} />;
  if (path === "/setup") return <SignupPage />;
  if (path === "/login") return data?.user ? <Redirect to="/" /> : <LoginPage />;

  if (!data && !error) return <Splash />;
  if (!data?.user) return <Redirect to="/login" />;

  const wsMatch = path.match(/^\/w\/([^/]+)\/?(.*)$/);
  if (wsMatch) return <WorkspaceRoutes key={wsMatch[1]} tenantId={wsMatch[1]!} rest={wsMatch[2]!.replace(/\/$/, "")} />;

  const first = data.workspaces[0];
  if (!first) {
    return (
      <div className="flex min-h-svh items-center justify-center px-6 text-center text-[13px] text-muted-foreground">
        You're not a member of any workspace yet. Ask an owner for an invite link.
      </div>
    );
  }
  return <Redirect to={`/w/${first.id}/${first.onboarding_state === "active" ? "leads" : "onboarding"}`} />;
}

function Root() {
  const { theme } = useTheme();
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  return (
    <TooltipProvider>
      <App />
      <Toaster position="bottom-right" theme={dark ? "dark" : "light"} toastOptions={{ className: "!font-sans !text-[13px] !rounded-lg" }} />
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
