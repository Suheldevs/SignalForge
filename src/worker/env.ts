export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Binding to this same Worker, used to fan jobs out to fresh invocations. */
  SELF?: Fetcher;
  /** Shared secret for /api/internal/* (only the cron calls it). */
  INTERNAL_TOKEN?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_FALLBACK_MODEL?: string;
  /** Company research agent (web search + JS page rendering). Secret. */
  FIRECRAWL_API_KEY?: string;
  /** Primary LLM (OpenAI Responses API). Secret; OPENAI_MODEL is a var. */
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  APP_NAME?: string;
  /** One-time secret that lets the very first owner create a workspace. */
  BOOTSTRAP_TOKEN?: string;
  /** Google OAuth web client (Sign in with Google). Secret is a wrangler secret. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export interface TenantContext {
  tenantId: string;
  role: "owner" | "admin" | "member";
}

export type AppVars = {
  user: SessionUser;
  tenant: TenantContext;
  /** Set when the request authenticated with a Capture-extension token. */
  tokenTenant?: string;
};

export type AppEnv = { Bindings: Env; Variables: AppVars };
