import * as React from "react";
import {
  Activity,
  Check,
  ChevronsUpDown,
  Columns3,
  Home,
  Laptop,
  LogOut,
  Menu,
  Moon,
  Play,
  Radar,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Link, navigate, usePath } from "@/lib/router";
import { api, invalidate } from "@/lib/api";
import { canAdmin, logout, useMe, useTheme, useWorkspace, type Workspace } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Avatar, Kbd } from "@/components/ui/misc";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/overlay";
import { Logo } from "@/components/logo";
import { Tagline } from "@/components/tagline";

type NavItem = { to: string; label: string; short?: string; icon: LucideIcon };

const NAV: NavItem[] = [
  { to: "overview", label: "Overview", short: "Home", icon: Home },
  { to: "leads", label: "Lead board", short: "Board", icon: Columns3 },
  { to: "runs", label: "Runs", icon: Workflow },
  { to: "sources", label: "Sources", icon: Radar },
  { to: "config", label: "Configuration", short: "Config", icon: SlidersHorizontal },
];
const NAV_2: NavItem[] = [
  { to: "members", label: "Members", icon: Users },
  { to: "activity", label: "Activity", icon: Activity },
  { to: "settings", label: "Settings", icon: Settings },
];
/** Bottom tab bar on phones: the four daily destinations + More. */
const TABS = ["overview", "leads", "runs", "config"];

export async function runNow(tenantId: string) {
  try {
    await api(`/t/${tenantId}/runs`, { method: "POST" });
    toast.success("Run started", { description: "Collecting from your sources. Leads appear as they're researched." });
    invalidate(`/t/${tenantId}`);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "Could not start run");
  }
}

function useIsActive() {
  const path = usePath();
  return (to: string) => path === to || path.startsWith(to + "/");
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const ws = useWorkspace();
  const base = `/w/${ws.id}`;
  const [cmd, setCmd] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const path = usePath();
  const isActive = useIsActive();

  React.useEffect(() => setMore(false), [path]);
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

  const sideItem = (item: NavItem) => {
    const active = isActive(`${base}/${item.to}`);
    return (
      <Link
        key={item.to}
        to={`${base}/${item.to}`}
        className={cn(
          "group relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors",
          active ? "bg-primary/10 font-medium text-primary" : "text-foreground/75 hover:bg-accent hover:text-foreground",
        )}
      >
        <item.icon className={cn("size-[15px]", active ? "text-primary" : "opacity-70")} strokeWidth={1.8} />
        {item.label}
      </Link>
    );
  };

  return (
    <div className="flex min-h-svh">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-svh w-[236px] shrink-0 flex-col gap-5 border-r bg-sidebar px-3 py-3 md:flex">
        <WorkspaceSwitcher current={ws} />
        <button
          onClick={() => setCmd(true)}
          className="flex h-8 items-center gap-2 rounded-md border border-input bg-card px-2.5 text-[13px] text-muted-foreground shadow-card transition-colors hover:text-foreground"
        >
          <Search className="size-3.5" />
          <span className="flex-1 text-left">Search or jump to…</span>
          <Kbd>⌘K</Kbd>
        </button>
        <nav className="flex flex-col gap-0.5">{NAV.map(sideItem)}</nav>
        <div>
          <div className="eyebrow px-2.5 pb-1.5">Workspace</div>
          <nav className="flex flex-col gap-0.5">{NAV_2.map(sideItem)}</nav>
        </div>
        <div className="mt-auto border-t pt-3">
          <UserMenu />
          <Tagline className="px-2 pt-3 text-[11px] text-muted-foreground/80" />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <header className="pt-safe sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md md:hidden">
          <div className="flex h-14 items-center gap-2 px-4">
            <WorkspaceSwitcher current={ws} compact />
            <button
              onClick={() => setCmd(true)}
              aria-label="Search"
              className="ml-auto flex size-10 items-center justify-center rounded-full text-primary active:bg-primary/10"
            >
              <Search className="size-[18px]" />
            </button>
            <UserMenu compact />
          </div>
        </header>

        <main className="pb-tabbar flex-1">{children}</main>
      </div>

      {/* Mobile tab bar */}
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t bg-background/92 backdrop-blur-md md:hidden" aria-label="Primary">
        <div className="grid h-16 grid-cols-5">
          {NAV.filter((n) => TABS.includes(n.to)).map((n) => {
            const active = isActive(`${base}/${n.to}`);
            return (
              <Link key={n.to} to={`${base}/${n.to}`} className="relative flex flex-col items-center justify-center gap-1 text-[10.5px] font-medium">
                <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", active && "bg-primary/10")}>
                  <n.icon className={cn("size-[20px]", active ? "text-primary" : "text-muted-foreground/80")} strokeWidth={active ? 2.2 : 1.7} />
                </span>
                <span className={active ? "font-semibold text-primary" : "text-muted-foreground"}>{n.short ?? n.label}</span>
              </Link>
            );
          })}
          <button onClick={() => setMore(true)} className="flex flex-col items-center justify-center gap-1 text-[10.5px] font-medium text-muted-foreground">
            <span className="flex h-7 w-12 items-center justify-center rounded-full">
              <Menu className="size-[20px] text-muted-foreground/80" strokeWidth={1.7} />
            </span>
            More
          </button>
        </div>
      </nav>

      <MoreSheet open={more} onOpenChange={setMore} base={base} />
      <CommandMenu open={cmd} onOpenChange={setCmd} />
    </div>
  );
}

function MoreSheet({ open, onOpenChange, base }: { open: boolean; onOpenChange: (o: boolean) => void; base: string }) {
  const ws = useWorkspace();
  const { theme, setTheme } = useTheme();
  const isActive = useIsActive();
  const items = [...NAV.filter((n) => !TABS.includes(n.to)), ...NAV_2];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideClose className="gap-0 px-0 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2">
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-input" />
        <DialogTitle className="px-5 pb-3 pt-1 font-display text-[17px]">{ws.name}</DialogTitle>
        <div className="grid px-2">
          {items.map((n) => (
            <Link
              key={n.to}
              to={`${base}/${n.to}`}
              className={cn("flex h-12 items-center gap-3 rounded-lg px-3 text-[15px]", isActive(`${base}/${n.to}`) ? "bg-accent font-medium" : "active:bg-accent")}
            >
              <n.icon className="size-5 text-primary" strokeWidth={1.8} />
              {n.label}
            </Link>
          ))}
          {canAdmin(ws) && (
            <button
              onClick={() => {
                onOpenChange(false);
                void runNow(ws.id);
              }}
              className="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-[15px] active:bg-accent"
            >
              <Play className="size-5 text-signal" strokeWidth={1.7} /> Run crawl now
            </button>
          )}
        </div>
        <div className="mx-5 mt-3 border-t pt-4">
          <div className="eyebrow mb-2">Appearance</div>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ["light", Sun, "Light"],
                ["dark", Moon, "Dark"],
                ["system", Laptop, "Auto"],
              ] as const
            ).map(([t, Icon, label]) => (
              <button
                key={t}
                onClick={() => setTheme(t)}
                className={cn(
                  "flex h-11 items-center justify-center gap-2 rounded-lg border text-[13px]",
                  theme === t ? "border-foreground/40 bg-card font-medium shadow-card" : "text-muted-foreground",
                )}
              >
                <Icon className="size-4" /> {label}
              </button>
            ))}
          </div>
        </div>
        <button onClick={() => void logout()} className="mx-5 mb-2 mt-4 flex h-11 items-center gap-2 text-[15px] text-destructive">
          <LogOut className="size-4" /> Sign out
        </button>
      </DialogContent>
    </Dialog>
  );
}

function WorkspaceSwitcher({ current, compact }: { current: Workspace; compact?: boolean }) {
  const { data } = useMe();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex min-w-0 items-center gap-2.5 rounded-md text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40",
          compact ? "h-10 px-1" : "h-11 px-2 hover:bg-accent/70",
        )}
      >
        <Logo className={compact ? "size-7" : "size-7"} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold leading-none tracking-[-0.01em]">{current.name}</div>
          {!compact && <div className="mt-1 text-[11px] capitalize leading-none text-muted-foreground">{current.role}</div>}
        </div>
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel className="eyebrow">Workspaces</DropdownMenuLabel>
        {data?.workspaces.map((w) => (
          <DropdownMenuItem key={w.id} onSelect={() => navigate(`/w/${w.id}/${w.onboarding_state === "active" ? "leads" : "onboarding"}`)}>
            <span className="flex size-6 items-center justify-center rounded-md border bg-card text-xs font-semibold">{w.name[0]?.toUpperCase()}</span>
            <span className="flex-1 truncate">{w.name}</span>
            {w.id === current.id && <Check className="!text-primary" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu({ compact }: { compact?: boolean }) {
  const { data } = useMe();
  const { theme, setTheme } = useTheme();
  const user = data?.user;
  if (!user) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex items-center gap-2.5 rounded-md text-left outline-none transition-colors",
          compact ? "size-10 justify-center rounded-full" : "w-full p-1.5 hover:bg-accent/70",
        )}
        aria-label="Account"
      >
        <Avatar name={user.name} className="size-7" />
        {!compact && (
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium leading-tight">{user.name}</div>
            <div className="truncate text-[11px] leading-tight text-muted-foreground">{user.email}</div>
          </div>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? "end" : "start"} side={compact ? "bottom" : "top"} className="w-60">
        <div className="px-2 py-2">
          <div className="text-[13px] font-medium">{user.name}</div>
          <div className="truncate text-xs text-muted-foreground">{user.email}</div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="eyebrow">Appearance</DropdownMenuLabel>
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
              aria-label={`${t} theme`}
              className={cn(
                "flex h-8 items-center justify-center rounded-md border transition-colors",
                theme === t ? "border-foreground/30 bg-card text-foreground shadow-card" : "border-transparent text-muted-foreground hover:bg-accent",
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
      <CommandInput placeholder="Jump to a page or run a command…" />
      <CommandList>
        <CommandEmpty>Nothing matches.</CommandEmpty>
        <CommandGroup heading="Go to">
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
            <CommandItem onSelect={() => go(`${base}/settings#extension`)}>
              <Settings /> Connect Chrome extension
            </CommandItem>
          </CommandGroup>
        )}
        <CommandGroup heading="Appearance">
          <CommandItem onSelect={() => (setTheme("light"), onOpenChange(false))}>
            <Sun /> Light
          </CommandItem>
          <CommandItem onSelect={() => (setTheme("dark"), onOpenChange(false))}>
            <Moon /> Dark
          </CommandItem>
          <CommandItem onSelect={() => (setTheme("system"), onOpenChange(false))}>
            <Laptop /> Match system
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
