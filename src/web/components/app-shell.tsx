import * as React from "react";
import {
  Activity,
  BarChart3,
  Check,
  ChevronsUpDown,
  Columns3,
  Laptop,
  LogOut,
  Moon,
  Play,
  Radar,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Users,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { Link, navigate, usePath } from "@/lib/router";
import { api, invalidate } from "@/lib/api";
import { canAdmin, logout, useMe, useTheme, useWorkspace, type Workspace } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Avatar, Kbd } from "@/components/ui/misc";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/overlay";
import { Logo } from "@/components/logo";

const NAV = [
  { to: "overview", label: "Overview", icon: BarChart3 },
  { to: "leads", label: "Lead board", icon: Columns3 },
  { to: "runs", label: "Runs", icon: Workflow },
  { to: "sources", label: "Sources", icon: Radar },
  { to: "config", label: "Configuration", icon: SlidersHorizontal },
];
const NAV_2 = [
  { to: "members", label: "Members", icon: Users },
  { to: "activity", label: "Activity", icon: Activity },
  { to: "settings", label: "Settings", icon: Settings },
];

export async function runNow(tenantId: string) {
  try {
    await api(`/t/${tenantId}/runs`, { method: "POST" });
    toast.success("Run started", { description: "Collecting from your sources. Leads appear as they are researched." });
    invalidate(`/t/${tenantId}`);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "Could not start run");
  }
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const ws = useWorkspace();
  const base = `/w/${ws.id}`;
  const [cmd, setCmd] = React.useState(false);
  const [mobileNav, setMobileNav] = React.useState(false);
  const path = usePath();

  React.useEffect(() => setMobileNav(false), [path]);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmd((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const navItem = (item: (typeof NAV)[number]) => (
    <Link
      key={item.to}
      to={`${base}/${item.to}`}
      className="group flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      activeClassName="bg-accent text-foreground font-medium"
    >
      <item.icon className="size-4 opacity-80" />
      {item.label}
    </Link>
  );

  const sidebar = (
    <div className="flex h-full flex-col gap-4 p-3">
      <WorkspaceSwitcher current={ws} />
      <button
        onClick={() => setCmd(true)}
        className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-[13px] text-muted-foreground shadow-xs transition-colors hover:text-foreground dark:bg-input/20"
      >
        <Search className="size-3.5" />
        <span className="flex-1 text-left">Search…</span>
        <Kbd>⌘K</Kbd>
      </button>
      <nav className="flex flex-col gap-0.5">{NAV.map(navItem)}</nav>
      <div className="px-2 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">Workspace</div>
      <nav className="-mt-2 flex flex-col gap-0.5">{NAV_2.map(navItem)}</nav>
      <div className="mt-auto">
        <UserMenu />
      </div>
    </div>
  );

  return (
    <div className="flex min-h-svh">
      <aside className="sticky top-0 hidden h-svh w-60 shrink-0 border-r bg-sidebar md:block">{sidebar}</aside>
      {mobileNav && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setMobileNav(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <aside className="absolute inset-y-0 left-0 w-64 border-r bg-sidebar animate-sheet" onClick={(e) => e.stopPropagation()}>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur md:hidden">
          <Button variant="ghost" size="icon-sm" onClick={() => setMobileNav(true)} aria-label="Open navigation">
            <ChevronsUpDown className="rotate-90" />
          </Button>
          <Logo className="size-5" />
          <span className="font-semibold">{ws.name}</span>
        </header>
        <main className="flex-1">{children}</main>
      </div>
      <CommandMenu open={cmd} onOpenChange={setCmd} />
    </div>
  );
}

function WorkspaceSwitcher({ current }: { current: Workspace }) {
  const { data } = useMe();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex h-10 items-center gap-2.5 rounded-md px-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/40">
        <Logo className="size-6" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold leading-tight">{current.name}</div>
          <div className="text-[11px] capitalize leading-tight text-muted-foreground">{current.role}</div>
        </div>
        <ChevronsUpDown className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
        {data?.workspaces.map((w) => (
          <DropdownMenuItem key={w.id} onSelect={() => navigate(`/w/${w.id}/${w.onboarding_state === "active" ? "leads" : "onboarding"}`)}>
            <span className="flex size-5 items-center justify-center rounded bg-secondary text-[10px] font-semibold">{w.name[0]?.toUpperCase()}</span>
            <span className="flex-1 truncate">{w.name}</span>
            {w.id === current.id && <Check className="!text-foreground" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const { data } = useMe();
  const { theme, setTheme } = useTheme();
  const user = data?.user;
  if (!user) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-2.5 rounded-md p-2 text-left outline-none transition-colors hover:bg-accent">
        <Avatar name={user.name} className="size-7" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium leading-tight">{user.name}</div>
          <div className="truncate text-[11px] leading-tight text-muted-foreground">{user.email}</div>
        </div>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-56">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <div className="grid grid-cols-3 gap-1 px-1 pb-1">
          {(
            [
              ["light", Sun],
              ["dark", Moon],
              ["system", Laptop],
            ] as const
          ).map(([t, Icon]) => (
            <button
              key={t}
              onClick={() => setTheme(t)}
              className={cn(
                "flex h-8 items-center justify-center gap-1 rounded-md border text-xs capitalize transition-colors",
                theme === t ? "border-foreground/30 bg-accent text-foreground" : "border-transparent text-muted-foreground hover:bg-accent",
              )}
            >
              <Icon className="size-3.5" />
            </button>
          ))}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void logout()}>
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CommandMenu({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const ws = useWorkspace();
  const { setTheme } = useTheme();
  const base = `/w/${ws.id}`;
  const go = (to: string) => {
    onOpenChange(false);
    navigate(to);
  };
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Type a command or search…" />
      <CommandList>
        <CommandEmpty>No results.</CommandEmpty>
        <CommandGroup heading="Navigate">
          {[...NAV, ...NAV_2].map((n) => (
            <CommandItem key={n.to} onSelect={() => go(`${base}/${n.to}`)}>
              <n.icon /> {n.label}
            </CommandItem>
          ))}
        </CommandGroup>
        {canAdmin(ws) && (
          <CommandGroup heading="Actions">
            <CommandItem
              onSelect={() => {
                onOpenChange(false);
                void runNow(ws.id);
              }}
            >
              <Play /> Run crawl now
            </CommandItem>
            <CommandItem onSelect={() => go(`${base}/config`)}>
              <SlidersHorizontal /> Edit engine configuration
            </CommandItem>
          </CommandGroup>
        )}
        <CommandGroup heading="Theme">
          <CommandItem onSelect={() => (setTheme("light"), onOpenChange(false))}>
            <Sun /> Light
          </CommandItem>
          <CommandItem onSelect={() => (setTheme("dark"), onOpenChange(false))}>
            <Moon /> Dark
          </CommandItem>
          <CommandItem onSelect={() => (setTheme("system"), onOpenChange(false))}>
            <Laptop /> System
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
