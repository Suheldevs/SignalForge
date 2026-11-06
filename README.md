# SignalForge

Multi-tenant lead intelligence for software agencies. Each workspace (tenant) answers business questions once; SignalForge generates three versioned engine configurations — **crawler**, **intelligence**, **filters** — then collects public project posts, researches them with Gemini against the tenant's brief, scores them with the tenant's rules, and puts qualified leads on a shared, tenant-isolated board.

Built from the *SignalForge Concept & Prototype* deck, adapted to Cloudflare.

## Stack

| Deck | This build | Why |
| --- | --- | --- |
| Next.js | React + Vite SPA, shadcn/ui (Tailwind v4 + Radix), dnd-kit, cmdk | Served by the same Worker; light builds on a small VPS |
| NestJS API | Hono on Cloudflare Workers | One deploy, no servers to run |
| PostgreSQL + Prisma (RLS) | Cloudflare D1 (SQLite) | Tenant isolation enforced in the data layer: every tenant table has `tenant_id`, every route resolves the tenant from membership |
| Redis + BullMQ | D1 `jobs` table + cron (every 15 min) | Leases, retries with exponential backoff / Retry-After, per-query checkpoints |
| Crawlee | Source adapters over official/public APIs | Both MVP sources are JSON APIs; no browser crawling |
| LLM | Gemini (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`) | JSON schema output; every field verified against a literal quote |

## Pipeline

```
profile ─▶ generate configs (defaults + Gemini suggestions) ─▶ admin reviews & approves (versioned)
run ─▶ collect (Freelancer, Hacker News) ─▶ dedupe (source, source_record_id)
    ─▶ keyword pre-filter (no AI spend) ─▶ Gemini research (daily budget per tenant)
    ─▶ evidence check (quote must exist in source, else "unverified") ─▶ score + hard filters ─▶ lead board
```

- Source-provided fields (Freelancer budget with exchange rate, skills) are verified by definition.
- Scores are explainable: 5 weighted components, reasons, rejections, missing info.
- Contacts are never collected automatically; reviewers add a contact path by hand.

## Layout

```
migrations/0001_init.sql     D1 schema
src/shared/schemas.ts        Zod schemas + types shared by API and UI
src/worker/                  Hono API, cron, pipeline, sources, config generation
src/web/                     React app (pages/, components/ui = shadcn-style primitives)
test/pipeline.test.ts        Unit tests: pre-filter, evidence, scoring, normalisation
scripts/check-gemini.ts      One real research call (key/model sanity check)
```

## Develop / verify

```bash
npm install
npm run typecheck
npm test
npm run build
GK=<gemini key> GM=gemini-3.5-flash-lite npx vite-node --root . scripts/check-gemini.ts
```

## Deploy (Cloudflare)

```bash
source /home/suhel/Pilot-Job-Scraper/.cf-credentials          # same account as Pilot / live-chat
npx wrangler d1 create signalforge                             # paste database_id into wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put BOOTSTRAP_TOKEN                        # any long random string
npx wrangler secret put GOOGLE_CLIENT_SECRET                   # optional: Sign in with Google
npm run deploy                                                 # Worker: API + cron
cd pages && npx wrangler pages deploy --branch main            # Pages: signalforge-9ny.pages.dev, proxies /api/* to the Worker
```

Live: https://signalforge-9ny.pages.dev (Worker also reachable at https://signalforge.suhel-f75.workers.dev).

Google OAuth client: add `https://signalforge-9ny.pages.dev/api/auth/google/callback` as an authorized redirect URI. `GOOGLE_CLIENT_ID` lives in `wrangler.jsonc` vars.

Then open `https://signalforge-9ny.pages.dev/setup`, enter the bootstrap token and create the first owner + workspace. Invite teammates (or other agencies as new workspaces) from **Members**.

Free-plan notes: cron runs every 15 minutes and processes up to 15 jobs per tick (~1 outbound request each), which stays under the Workers free subrequest limit. Raise `maxJobs` in `src/worker/index.ts` on a paid plan.
