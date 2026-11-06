import * as React from "react";
import { toast } from "sonner";
import { ArrowRight } from "lucide-react";
import { api, invalidate, useApi } from "@/lib/api";
import { Link, navigate } from "@/lib/router";
import { useMe } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Wordmark } from "@/components/logo";
import { Skeleton } from "@/components/ui/misc";

function AuthFrame({ title, subtitle, children, footer }: { title: string; subtitle: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className="grid min-h-svh lg:grid-cols-[1.05fr_1fr]">
      {/* Editorial panel */}
      <aside className="paper-grain relative hidden flex-col justify-between overflow-hidden border-r bg-sidebar p-12 lg:flex">
        <Wordmark />
        <div className="max-w-md">
          <p className="eyebrow mb-5">For software agencies</p>
          <h2 className="font-display text-[56px] leading-[0.98]">
            Find the work <span className="italic text-signal">worth</span> winning.
          </h2>
          <p className="mt-6 max-w-sm text-[15px] leading-relaxed text-muted-foreground">
            SignalForge reads project boards and tenders, researches every post against what you sell, and shows you why each one is worth a
            reply — with the evidence quoted.
          </p>
        </div>
        <figure className="max-w-md rounded-xl border bg-card p-5 shadow-card">
          <div className="eyebrow mb-3 flex items-center justify-between">
            <span>Freelancer · 2 hours ago</span>
            <span className="tabular font-mono text-[13px] tracking-normal text-signal">82</span>
          </div>
          <div className="text-[15px] font-medium">Build a B2B marketplace</div>
          <blockquote className="mt-3 border-l-2 border-signal/50 pl-3 font-display text-[17px] italic leading-snug text-foreground/80">
            “Looking for a team to build a marketplace with buyer and seller dashboards…”
          </blockquote>
          <div className="mt-4 flex gap-1.5 text-[11px]">
            <span className="rounded border border-success/25 bg-success/8 px-1.5 py-0.5 font-medium text-success">Active demand</span>
            <span className="rounded border px-1.5 py-0.5 font-mono">$5–8k</span>
            <span className="rounded border px-1.5 py-0.5">React</span>
          </div>
        </figure>
      </aside>

      {/* Form */}
      <main className="pt-safe pb-safe flex flex-col px-5 py-8 sm:px-10">
        <div className="lg:hidden">
          <Wordmark />
        </div>
        <div className="mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center py-10 animate-in-soft">
          <h1 className="font-display text-[40px] leading-[1.02]">{title}</h1>
          <p className="mb-8 mt-3 text-[14px] leading-relaxed text-muted-foreground">{subtitle}</p>
          {children}
          {footer && <div className="mt-8 border-t pt-6 text-[13px] text-muted-foreground">{footer}</div>}
        </div>
      </main>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-4">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A10.6 10.6 0 0 0 12 1 11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z" />
    </svg>
  );
}

/** Starts the server-side OAuth flow. Intent (invite / bootstrap) travels in an
 *  HttpOnly cookie set by the Worker, never in the URL. */
export function GoogleButton({ intent, label = "Continue with Google", disabled }: { intent?: { invite?: string; bootstrapToken?: string; workspaceName?: string }; label?: string; disabled?: boolean }) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      className="w-full"
      loading={busy}
      disabled={disabled}
      onClick={async () => {
        setBusy(true);
        try {
          const { url } = await api<{ url: string }>("/auth/google/start", { body: intent ?? {} });
          location.href = url;
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Google sign-in unavailable");
          setBusy(false);
        }
      }}
    >
      {!busy && <GoogleIcon />} {label}
    </Button>
  );
}

function OrDivider() {
  return (
    <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-muted-foreground">
      <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
    </div>
  );
}

const OAUTH_ERRORS: Record<string, string> = {
  expired: "Google sign-in took too long. Please try again.",
  cancelled: "Google sign-in was cancelled.",
  state: "Sign-in could not be verified. Please try again.",
  token: "Google did not accept the sign-in. Please try again.",
  unverified: "Your Google account email is not verified.",
  invite_required: "No SignalForge account for that Google account. Open your invite link first.",
  invite_invalid: "That invite link is invalid, expired, or for a different email.",
  signup: "Could not create your account. An account with this email may already exist — sign in with your password.",
};

async function afterAuth(tenantId?: string) {
  invalidate("/");
  const me = await api<{ workspaces: { id: string; onboarding_state: string }[] }>("/auth/me");
  const w = me.workspaces.find((x) => x.id === tenantId) ?? me.workspaces[0];
  navigate(w ? `/w/${w.id}/${w.onboarding_state === "active" ? "leads" : "onboarding"}` : "/", { replace: true });
}

export function LoginPage() {
  const [busy, setBusy] = React.useState(false);
  const boot = useApi<{ needsBootstrap: boolean; configured: boolean; google: boolean }>("/auth/bootstrap");
  React.useEffect(() => {
    const err = new URLSearchParams(location.search).get("error");
    if (err) {
      toast.error(OAUTH_ERRORS[err] ?? "Sign-in failed");
      history.replaceState({}, "", "/login");
    }
  }, []);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      await api("/auth/login", { body: { email: f.get("email"), password: f.get("password") } });
      await afterAuth();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthFrame
      title="Welcome back"
      subtitle="Sign in to see what's new on your board."
      footer={
        boot.data?.needsBootstrap ? (
          <Link to="/setup" className="font-medium text-foreground underline-offset-4 hover:underline">
            First time? Set up the owner account →
          </Link>
        ) : (
          "Access is by invitation."
        )
      }
    >
      <form onSubmit={submit} className="grid gap-4">
        {boot.data?.google && (
          <>
            <GoogleButton />
            <OrDivider />
          </>
        )}
        <Field label="Email" htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" required placeholder="you@agency.com" />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input id="password" name="password" type="password" autoComplete="current-password" required />
        </Field>
        <Button type="submit" loading={busy} className="mt-1 w-full">
          Continue <ArrowRight />
        </Button>
      </form>
    </AuthFrame>
  );
}

/** /setup (first owner, needs BOOTSTRAP_TOKEN) and /invite/:token share this form. */
export function SignupPage({ invite }: { invite?: string }) {
  const [busy, setBusy] = React.useState(false);
  const me = useMe();
  const info = useApi<{ kind: "member" | "workspace"; email: string | null; workspace: string | null; role: string }>(
    invite ? `/auth/invite/${invite}` : null,
  );
  const needsWorkspace = !invite || info.data?.kind === "workspace";
  const boot = useApi<{ google: boolean }>("/auth/bootstrap");
  const [token, setToken] = React.useState("");
  const [workspace, setWorkspace] = React.useState("");
  const googleIntent = invite
    ? { invite, workspaceName: workspace.trim() || undefined }
    : { bootstrapToken: token.trim(), workspaceName: workspace.trim() || undefined };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      const res = await api<{ tenantId: string }>("/auth/signup", {
        body: {
          email: f.get("email"),
          name: f.get("name"),
          password: f.get("password"),
          workspaceName: needsWorkspace ? f.get("workspace") : undefined,
          invite,
          bootstrapToken: invite ? undefined : token,
        },
      });
      await afterAuth(res.tenantId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Sign up failed");
    } finally {
      setBusy(false);
    }
  };

  const accept = async () => {
    setBusy(true);
    try {
      const res = await api<{ tenantId: string }>(`/auth/invite/${invite}/accept`, { body: {} });
      await afterAuth(res.tenantId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not accept invite");
    } finally {
      setBusy(false);
    }
  };

  if (invite && info.loading) {
    return (
      <AuthFrame title="Checking invite…" subtitle=" ">
        <Skeleton className="h-40" />
      </AuthFrame>
    );
  }
  if (invite && info.error) {
    return (
      <AuthFrame title="Invite unavailable" subtitle={info.error.message} footer={<Link to="/login">Back to sign in</Link>}>
        <p className="text-[13px] text-muted-foreground">Ask a workspace owner for a new invite link.</p>
      </AuthFrame>
    );
  }

  // Already signed in: one-click accept.
  if (invite && me.data?.user) {
    return (
      <AuthFrame
        title={info.data?.workspace ? `Join ${info.data.workspace}` : "Create a new workspace"}
        subtitle={`Signed in as ${me.data.user.email}`}
      >
        <Button className="w-full" loading={busy} onClick={accept}>
          Accept invite <ArrowRight />
        </Button>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title={invite ? (info.data?.workspace ? `Join ${info.data.workspace}` : "Create your workspace") : "Set up SignalForge"}
      subtitle={invite ? `You've been invited as ${info.data?.role ?? "member"}.` : "Create the first owner account with your bootstrap token."}
      footer={
        <>
          Already have an account?{" "}
          <Link to="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="grid gap-4">
        {!invite && (
          <Field
            label="Setup code"
            htmlFor="token"
            hint="One-time code from whoever deployed SignalForge. It only works until the first owner account exists."
          >
            <Input id="token" name="token" type="password" required autoFocus value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
        )}
        {boot.data?.google && (
          <>
            <GoogleButton
              intent={googleIntent}
              label={invite ? "Join with Google" : "Create owner with Google"}
              disabled={!invite && !token.trim()}
            />
            <OrDivider />
          </>
        )}
        <Field label="Your name" htmlFor="name">
          <Input id="name" name="name" autoComplete="name" required autoFocus={!!invite} />
        </Field>
        <Field label="Email" htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" required defaultValue={info.data?.email ?? ""} readOnly={!!info.data?.email} />
        </Field>
        <Field label="Password" htmlFor="password" hint="At least 10 characters.">
          <Input id="password" name="password" type="password" autoComplete="new-password" minLength={10} required />
        </Field>
        {needsWorkspace && (
          <Field label="Agency / workspace name" htmlFor="workspace">
            <Input id="workspace" name="workspace" required placeholder="Acme Studio" value={workspace} onChange={(e) => setWorkspace(e.target.value)} />
          </Field>
        )}
        <Button type="submit" loading={busy} className="mt-1 w-full">
          Create account <ArrowRight />
        </Button>
      </form>
    </AuthFrame>
  );
}
