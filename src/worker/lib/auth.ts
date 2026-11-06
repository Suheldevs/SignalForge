/** Cookie sessions + tenant membership middleware.
 *
 *  - The cookie holds a random token; D1 stores only its SHA-256, so a DB leak
 *    does not leak live sessions.
 *  - Mutating requests must send `x-sf: 1`. Browsers cannot add custom headers
 *    cross-site without a CORS preflight we never grant, so this blocks CSRF.
 *  - Tenant routes live under /api/t/:tenantId and require a membership row.
 */
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv, SessionUser, TenantContext } from "../env";
import { HttpError, now, randomToken, sha256 } from "./util";

const COOKIE = "sf_session";
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export async function createSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomToken();
  const id = await sha256(token);
  const t = now();
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, userId, t + SESSION_TTL_MS, t)
    .run();
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256(token)).run();
  deleteCookie(c, COOKIE, { path: "/" });
}

export async function currentUser(c: Context<AppEnv>): Promise<SessionUser | null> {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`,
  )
    .bind(await sha256(token), now())
    .first<SessionUser>();
  return row ?? null;
}

const bearer = (c: Context<AppEnv>) => {
  const h = c.req.header("authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
};

export const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Bearer-token requests carry no cookies, so they cannot be forged cross-site.
  if (!bearer(c) && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("x-sf") !== "1") {
    throw new HttpError(403, "Missing request header");
  }
  await next();
};

/** Paths a Capture-extension token may call. Everything else needs a session. */
const TOKEN_PATHS = [/^\/api\/ext\//, /^\/api\/t\/[^/]+\/capture(\/|$)/];

async function tokenUser(c: Context<AppEnv>, token: string): Promise<SessionUser | null> {
  if (!TOKEN_PATHS.some((re) => re.test(new URL(c.req.url).pathname))) throw new HttpError(403, "This token can only be used for capture");
  const row = await c.env.DB.prepare(
    `SELECT t.id AS token_id, t.tenant_id, u.id, u.email, u.name FROM api_tokens t JOIN users u ON u.id = t.user_id
     JOIN memberships m ON m.tenant_id = t.tenant_id AND m.user_id = t.user_id
     WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
  )
    .bind(await sha256(token))
    .first<SessionUser & { token_id: string; tenant_id: string }>();
  if (!row) return null;
  c.set("tokenTenant", row.tenant_id);
  c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").bind(now(), row.token_id).run());
  return { id: row.id, email: row.email, name: row.name };
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = bearer(c);
  const user = token ? await tokenUser(c, token) : await currentUser(c);
  if (!user) throw new HttpError(401, token ? "Token is invalid or revoked" : "Sign in required");
  c.set("user", user);
  await next();
};

/** Resolves :tenantId against the signed-in user's memberships. A user who is
 *  not a member gets 404, not 403, so tenant ids cannot be probed. */
export const requireTenant: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get("user");
  const tenantId = c.req.param("tenantId");
  if (!tenantId) throw new HttpError(404, "Workspace not found");
  const tokenTenant = c.get("tokenTenant");
  if (tokenTenant && tokenTenant !== tenantId) throw new HttpError(404, "Workspace not found");
  const m = await c.env.DB.prepare("SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?")
    .bind(tenantId, user.id)
    .first<{ role: TenantContext["role"] }>();
  if (!m) throw new HttpError(404, "Workspace not found");
  c.set("tenant", { tenantId, role: m.role });
  await next();
};

const RANK = { member: 1, admin: 2, owner: 3 } as const;

export function requireRole(c: Context<AppEnv>, min: TenantContext["role"]): void {
  if (RANK[c.get("tenant").role] < RANK[min]) throw new HttpError(403, `Requires ${min} role`);
}
