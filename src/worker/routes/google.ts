/** Sign in with Google — server-side authorization-code flow with PKCE.
 *
 *  1. POST /api/auth/google/start  (x-sf header, JSON: optional invite / bootstrapToken / workspaceName)
 *     → sets a short-lived HttpOnly cookie holding state + PKCE verifier + intent, returns { url }.
 *  2. Google redirects to GET /api/auth/google/callback?code&state
 *     → state must match the cookie; code is exchanged server-side (client secret never leaves
 *       the Worker); the id_token comes straight from Google's token endpoint over TLS, so its
 *       claims are trusted after checking iss / aud / exp / email_verified.
 *  3. Existing user (by google_sub, else by verified email → linked) is signed in. A new user
 *     needs an invite or the bootstrap token, exactly like password sign-up.
 */
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../env";
import { createSession } from "../lib/auth";
import { b64url, b64urlToBytes, HttpError, randomToken } from "../lib/util";
import { provisionUser } from "./auth";

export const google = new Hono<AppEnv>();

const COOKIE = "sf_oauth";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

interface OAuthState {
  state: string;
  verifier: string;
  invite?: string;
  bootstrapToken?: string;
  workspaceName?: string;
}

interface IdClaims {
  iss: string;
  aud: string;
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  exp: number;
}

function config(c: Context<AppEnv>) {
  const id = c.env.GOOGLE_CLIENT_ID;
  const secret = c.env.GOOGLE_CLIENT_SECRET;
  if (!id || !secret) throw new HttpError(503, "Sign in with Google is not configured");
  return { id, secret, redirect: `${new URL(c.req.url).origin}/api/auth/google/callback` };
}

async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

google.post("/start", async (c) => {
  const { id, redirect } = config(c);
  const body = z
    .object({
      invite: z.string().max(200).optional(),
      bootstrapToken: z.string().max(200).optional(),
      workspaceName: z.string().trim().min(1).max(80).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  const st: OAuthState = { state: randomToken(24), verifier: randomToken(48), ...body };
  setCookie(c, COOKIE, b64url(new TextEncoder().encode(JSON.stringify(st))), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax", // must survive the top-level redirect back from Google
    path: "/api/auth/google",
    maxAge: 600,
  });
  const u = new URL(AUTH_URL);
  u.searchParams.set("client_id", id);
  u.searchParams.set("redirect_uri", redirect);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", "openid email profile");
  u.searchParams.set("state", st.state);
  u.searchParams.set("code_challenge", await pkceChallenge(st.verifier));
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("prompt", "select_account");
  return c.json({ url: u.toString() });
});

google.get("/callback", async (c) => {
  const fail = (code: string) => {
    deleteCookie(c, COOKIE, { path: "/api/auth/google" });
    return c.redirect(`/login?error=${encodeURIComponent(code)}`, 302);
  };
  const { id, secret, redirect } = config(c);

  const raw = getCookie(c, COOKIE);
  if (!raw) return fail("expired");
  let st: OAuthState;
  try {
    st = JSON.parse(new TextDecoder().decode(b64urlToBytes(raw))) as OAuthState;
  } catch {
    return fail("expired");
  }
  if (c.req.query("error")) return fail("cancelled");
  const code = c.req.query("code");
  if (!code || c.req.query("state") !== st.state) return fail("state");

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: id,
      client_secret: secret,
      redirect_uri: redirect,
      grant_type: "authorization_code",
      code_verifier: st.verifier,
    }),
  });
  if (!res.ok) return fail("token");
  const tok = (await res.json()) as { id_token?: string };
  const payload = tok.id_token?.split(".")[1];
  if (!payload) return fail("token");
  let claims: IdClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(payload))) as IdClaims;
  } catch {
    return fail("token");
  }
  if (
    !["https://accounts.google.com", "accounts.google.com"].includes(claims.iss) ||
    claims.aud !== id ||
    claims.exp * 1000 < Date.now() ||
    !claims.email ||
    claims.email_verified !== true
  ) {
    return fail("unverified");
  }

  const db = c.env.DB;
  const email = claims.email.toLowerCase();
  let user = await db.prepare("SELECT id FROM users WHERE google_sub = ?").bind(claims.sub).first<{ id: string }>();
  if (!user) {
    // Same verified email as an existing account → link it.
    user = await db.prepare("SELECT id FROM users WHERE email = ? AND google_sub IS NULL").bind(email).first<{ id: string }>();
    if (user) await db.prepare("UPDATE users SET google_sub = ? WHERE id = ?").bind(claims.sub, user.id).run();
  }

  let target = "/";
  if (!user) {
    if (!st.invite && !st.bootstrapToken) return fail("invite_required");
    try {
      const created = await provisionUser(c.env, {
        email,
        name: (claims.name ?? email.split("@")[0] ?? "User").slice(0, 80),
        pwHash: "",
        googleSub: claims.sub,
        invite: st.invite,
        bootstrapToken: st.bootstrapToken,
        workspaceName: st.workspaceName,
      });
      user = { id: created.userId };
      target = `/w/${created.tenantId}/onboarding`;
    } catch (e) {
      return fail(e instanceof HttpError && e.status === 403 ? "invite_invalid" : "signup");
    }
  } else if (st.invite) {
    // Existing user arriving from an invite link: send them back to accept it.
    target = `/invite/${encodeURIComponent(st.invite)}`;
  }

  deleteCookie(c, COOKIE, { path: "/api/auth/google" });
  await createSession(c, user.id);
  return c.redirect(target, 302);
});
