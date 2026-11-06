/** Invite-only auth. Three ways to get in:
 *  1. Bootstrap: no users exist yet + BOOTSTRAP_TOKEN secret → first owner + workspace.
 *  2. Workspace invite (tenant_id NULL) → new user creates their own workspace.
 *  3. Member invite → new or existing user joins an existing workspace. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { createSession, destroySession, currentUser, requireUser } from "../lib/auth";
import { hashPassword, verifyPassword } from "../lib/password";
import { eventStmt } from "../lib/events";
import { HttpError, newId, now, sha256, slugify } from "../lib/util";

export const auth = new Hono<AppEnv>();

const Email = z.string().trim().toLowerCase().email().max(200);
const Password = z.string().min(10, "Use at least 10 characters").max(200);

interface InviteRow {
  token_hash: string;
  tenant_id: string | null;
  email: string | null;
  role: string;
  expires_at: number;
  used_at: number | null;
  tenant_name: string | null;
}

async function loadInvite(db: D1Database, token: string): Promise<InviteRow> {
  const inv = await db
    .prepare(
      `SELECT i.*, t.name AS tenant_name FROM invites i LEFT JOIN tenants t ON t.id = i.tenant_id WHERE i.token_hash = ?`,
    )
    .bind(await sha256(token))
    .first<InviteRow>();
  if (!inv || inv.used_at || inv.expires_at < now()) throw new HttpError(410, "This invite link is invalid or has expired");
  return inv;
}

export async function memberships(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      `SELECT t.id, t.name, t.slug, t.onboarding_state, m.role FROM memberships m JOIN tenants t ON t.id = m.tenant_id
       WHERE m.user_id = ? ORDER BY t.created_at`,
    )
    .bind(userId)
    .all();
  return results;
}

function tenantStmts(db: D1Database, userId: string, name: string) {
  const tenantId = newId("tn");
  const t = now();
  return {
    tenantId,
    stmts: [
      db
        .prepare("INSERT INTO tenants (id, name, slug, onboarding_state, created_at) VALUES (?, ?, ?, 'profile', ?)")
        .bind(tenantId, name, `${slugify(name)}-${tenantId.slice(-6)}`, t),
      db.prepare("INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(tenantId, userId, t),
      eventStmt(db, tenantId, userId, "tenant", tenantId, "created", { name }),
    ],
  };
}

auth.get("/me", async (c) => {
  const user = await currentUser(c);
  if (!user) return c.json({ user: null, workspaces: [] });
  return c.json({ user, workspaces: await memberships(c.env.DB, user.id) });
});

auth.get("/bootstrap", async (c) => {
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
  return c.json({
    needsBootstrap: (n?.n ?? 0) === 0,
    configured: !!c.env.BOOTSTRAP_TOKEN,
    google: !!(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
  });
});

auth.get("/invite/:token", async (c) => {
  const inv = await loadInvite(c.env.DB, c.req.param("token"));
  return c.json({ kind: inv.tenant_id ? "member" : "workspace", email: inv.email, workspace: inv.tenant_name, role: inv.role });
});

auth.post("/signup", async (c) => {
  const body = z
    .object({
      email: Email,
      name: z.string().trim().min(1).max(80),
      password: Password,
      invite: z.string().max(200).optional(),
      bootstrapToken: z.string().max(200).optional(),
      workspaceName: z.string().trim().min(1).max(80).optional(),
    })
    .parse(await c.req.json());
  const { userId, tenantId } = await provisionUser(c.env, {
    email: body.email,
    name: body.name,
    pwHash: await hashPassword(body.password),
    googleSub: null,
    invite: body.invite,
    bootstrapToken: body.bootstrapToken,
    workspaceName: body.workspaceName,
  });
  await createSession(c, userId);
  return c.json({ ok: true, tenantId });
});

/** Creates a brand-new user through an invite or the one-time bootstrap.
 *  Shared by password sign-up and Sign in with Google so both obey the same
 *  invite-only rules. */
export async function provisionUser(
  env: AppEnv["Bindings"],
  u: {
    email: string;
    name: string;
    pwHash: string;
    googleSub: string | null;
    invite?: string;
    bootstrapToken?: string;
    workspaceName?: string;
  },
): Promise<{ userId: string; tenantId: string }> {
  const db = env.DB;
  let invite: InviteRow | null = null;
  if (u.bootstrapToken) {
    const users = await db.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    if (!env.BOOTSTRAP_TOKEN || (users?.n ?? 0) > 0 || !(await timingSafeEqualStr(u.bootstrapToken, env.BOOTSTRAP_TOKEN))) {
      throw new HttpError(403, "Bootstrap is not available");
    }
  } else if (u.invite) {
    invite = await loadInvite(db, u.invite);
    if (invite.email && invite.email.toLowerCase() !== u.email.toLowerCase()) throw new HttpError(403, "This invite is for a different email");
  } else {
    throw new HttpError(403, "SignalForge is invite-only");
  }

  const existing = await db.prepare("SELECT id FROM users WHERE email = ?").bind(u.email).first();
  if (existing) throw new HttpError(409, "An account with this email exists — sign in and open the invite link");

  const userId = newId("usr");
  const t = now();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("INSERT INTO users (id, email, name, pw_hash, google_sub, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(userId, u.email.toLowerCase(), u.name, u.pwHash, u.googleSub, t),
  ];
  let tenantId: string;
  if (invite?.tenant_id) {
    tenantId = invite.tenant_id;
    stmts.push(
      db.prepare("INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?)").bind(tenantId, userId, invite.role, t),
      eventStmt(db, tenantId, userId, "member", userId, "joined", { role: invite.role }),
    );
  } else {
    const ts = tenantStmts(db, userId, u.workspaceName ?? `${u.name}'s agency`);
    tenantId = ts.tenantId;
    stmts.push(...ts.stmts);
  }
  if (invite) stmts.push(db.prepare("UPDATE invites SET used_at = ? WHERE token_hash = ?").bind(t, invite.token_hash));
  await db.batch(stmts);
  return { userId, tenantId };
}

/** Compare secrets via their hashes so timing does not leak a prefix match. */
async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  return (await sha256(a)) === (await sha256(b));
}

auth.post("/login", async (c) => {
  const body = z.object({ email: Email, password: z.string().min(1).max(200) }).parse(await c.req.json());
  const user = await c.env.DB.prepare("SELECT id, pw_hash FROM users WHERE email = ?").bind(body.email).first<{ id: string; pw_hash: string }>();
  // Verify against a dummy hash when the user is unknown so timing doesn't reveal accounts.
  const ok = await verifyPassword(body.password, user?.pw_hash ?? "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  if (!user || !ok) throw new HttpError(401, "Email or password is incorrect");
  await createSession(c, user.id);
  return c.json({ ok: true });
});

auth.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

/** Signed-in user accepts an invite (join workspace, or create one). */
auth.post("/invite/:token/accept", requireUser, async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const inv = await loadInvite(db, c.req.param("token"));
  if (inv.email && inv.email.toLowerCase() !== user.email.toLowerCase()) throw new HttpError(403, "This invite is for a different email");
  const body = z.object({ workspaceName: z.string().trim().min(1).max(80).optional() }).parse(await c.req.json().catch(() => ({})));
  const t = now();
  let tenantId: string;
  const stmts: D1PreparedStatement[] = [db.prepare("UPDATE invites SET used_at = ? WHERE token_hash = ?").bind(t, inv.token_hash)];
  if (inv.tenant_id) {
    tenantId = inv.tenant_id;
    stmts.push(
      db
        .prepare("INSERT OR IGNORE INTO memberships (tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?)")
        .bind(tenantId, user.id, inv.role, t),
      eventStmt(db, tenantId, user.id, "member", user.id, "joined", { role: inv.role }),
    );
  } else {
    const ts = tenantStmts(db, user.id, body.workspaceName ?? "New workspace");
    tenantId = ts.tenantId;
    stmts.push(...ts.stmts);
  }
  await db.batch(stmts);
  return c.json({ ok: true, tenantId });
});
