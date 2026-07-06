# Bank Automation API

NestJS port of the original FastAPI + Selenium bank-scraping backend, backed by
**Supabase** (Postgres) instead of MySQL. Logs into Venezuelan bank web portals
(BNC and Banco de Venezuela / "vzla"), extracts transactions, and exposes a
REST API for querying/validating them.

> **Educational project.** Scraping bank portals may violate the bank's ToS or
> local law — keep that in mind before using this against a real account.

## Architecture

Organized by domain module, each following the same shape:

```
src/
├── common/            # crypto (AES-256-GCM), env validation, auth guard
├── database/           # SupabaseService — the ONLY file that talks to @supabase/supabase-js directly
├── users/              # users.repository.ts (abstract) + users.supabase.repository.ts (impl)
├── accounts/            # same pattern — encrypted bank credentials
├── transactions/         # same pattern — list + validate (core scrape-on-miss flow)
├── scrapers/            # Playwright-over-CDP scrapers (BDV + BNC) + per-account lock
└── scheduler/            # optional periodic auto-scrape (SCHEDULER_ENABLED)
```

### Repository pattern

Every domain module defines an **abstract repository class** (e.g.
`AccountsRepository`) that services depend on — never on Supabase directly.
The concrete `*.supabase.repository.ts` implementation is wired in with
`useClass` inside the module:

```ts
providers: [
  AccountsService,
  { provide: AccountsRepository, useClass: AccountsSupabaseRepository },
]
```

To move off Supabase later (Prisma, raw Postgres, another provider): write a
new class implementing the same abstract repository and change one line.
Nothing in a service, controller, or DTO needs to change.

### Request flow: `GET /transaction/validate`

The core endpoint, same as the original:
1. Look up the transaction in Postgres (by referencia suffix + date range).
2. On a miss, decrypt the account's credentials (`AccountsService`), acquire a
   per-account lock (`AccountLockService` — same idea as the old
   `asyncio.Lock` dict, different accounts run concurrently), scrape via the
   matching `IBankScraper` (`ScraperFactory`), persist new rows, and re-query.

### Scrapers

`BrowserService` (`scrapers/browser.service.ts`) picks its browser based on
`BROWSER_WS_ENDPOINT`:
- **Set** (production/Railway): connects to a **remote** Chromium over
  CDP/WS — e.g. [browserless.io](https://browserless.io) — mirroring the
  original's `webdriver.Remote(...)` approach. Keeps the Docker image small
  since no browser is bundled.
- **Unset** (local dev): launches a **local** Chromium via the `playwright`
  devDependency. Run `npx playwright install chromium` once after `npm
  install`. Not installed in the production image (it's a devDependency,
  and the Dockerfile sets `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` even for the
  build stage) — production always uses the remote path.

Either way callers just get a `Browser` and call `.close()` on it; nothing
else in the scraper classes needs to know which mode is active. Selectors
for both banks live in `scrapers/scrapers.config.ts` — that's the one file
to touch when a bank changes its UI.

### Security changes vs. the original

- Bank credentials: **AES-256-GCM** at the application layer (was Fernet).
- Bearer tokens: stored as **sha256 hashes**, never plaintext (the original
  compared raw tokens).
- Schema uses proper `timestamptz`/`numeric` columns instead of strings for
  `fecha`/`monto`/`saldo`.

## Running locally

```bash
npm install
npx playwright install chromium   # local browser for scraping — skip if you'll only hit non-scraper endpoints
cp .env.example .env               # fill in Supabase, ENC_KEY, TOKEN_ADMIN...
npm run start:dev                  # http://localhost:8000
```

Leave `BROWSER_WS_ENDPOINT` empty in `.env` for local dev — see
[Scrapers](#scrapers) above. No browserless (or similar) account needed
unless you specifically want to test against a remote browser.

Generate an encryption key:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Docker

```bash
docker build -t bank-automation-api .
docker run --env-file .env -p 8000:8000 bank-automation-api
```

The image never launches a local browser (scraping uses a remote one via
`BROWSER_WS_ENDPOINT`), so it stays small — no Chromium bundled.

## Deploying to Railway

**Yes, this is deployable on Railway as-is.** `railway.json` is already
configured to build from the `Dockerfile` and healthcheck `/health`.

1. `railway init` (or connect the repo from the Railway dashboard).
2. Set the environment variables from `.env.example` in the Railway project
   settings (Supabase URL/key, `ENC_KEY`, `TOKEN_ADMIN`, `BROWSER_WS_ENDPOINT`, etc).
3. Deploy — Railway builds the Dockerfile and runs `node dist/main.js`.
   `PORT` is injected automatically by Railway and read in `main.ts`.

No Express fallback was needed: NestJS on Nest's default HTTP adapter
(`@nestjs/platform-express`, i.e. Express under the hood) runs on Railway the
same as any other Node service — the earlier concern only applied if the
scraper needed a *local* browser bundled into the image, which it doesn't.

## Endpoints

All routes except `/` and `/health` require `Authorization: Bearer <token>`.

| Method | Path | Notes |
|---|---|---|
| GET | `/` | service info |
| GET | `/health` | pings Supabase |
| GET | `/transaction` | `limit,offset,cuenta?,referencia?` |
| GET | `/transaction/validate` | `set_used,get_used,account_name,reference,date` — core scrape-on-miss flow |
| GET | `/user`, `/user/:id` | list/get users |
| POST | `/user/create` | body: `{username,password,email,token,admin?,active?}` |
| GET | `/account` | list accounts (credentials never returned) |
| POST | `/account` | body: `{bank,account_name,username,password,ci?}` |

## API docs (Swagger)

Interactive OpenAPI docs are served at `/docs` (e.g. `http://localhost:8000/docs`)
once the app is running — generated from `@nestjs/swagger` decorators on the
DTOs and controllers. Use the "Authorize" button to set the bearer token for
trying protected routes directly from the UI. The raw OpenAPI JSON is
available at `/docs-json`.

## Scheduler

Set `SCHEDULER_ENABLED=true` and `SCHEDULER_INTERVAL_SECONDS` to periodically
scrape every stored account in the background, in addition to the on-demand
`/transaction/validate` flow.
