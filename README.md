# Bank Automation API

A REST API that answers one question for businesses that get paid in
Venezuela: **"did this payment actually land in my bank account?"** It logs
into the account holder's own online banking (BNC and Banco de Venezuela /
BDV), reads the movements, stores them in **Supabase** (Postgres), and lets
other systems look a payment up by reference, date and amount, and mark it
as used so it can't be credited twice.

It's the NestJS port of the original FastAPI + Selenium backend
(`bank_scraping_app`), now on Postgres instead of MySQL.

## The problem it solves

### There is no practical way to get your own transactions out of a Venezuelan bank

Most payments in Venezuela move as **Pago Móvil** and bank transfers in
bolívares. A business that sells online (a store, a game, a subscription)
gets a message from the customer saying "I already paid, here's the
reference", and before delivering anything it has to confirm that the money
is really in its account.

In most countries that check is automated: the bank offers an API, a webhook,
or an open-banking connection, or an aggregator (Plaid, Belvo and similar)
connects to it for you. In Venezuela, in practice, none of that is within
reach:

- **No open banking.** There is no regulatory standard that obliges banks to
  give account holders programmatic access to their own data, and the
  regional aggregators don't connect to Venezuelan banks.
- **Bank APIs are hard to obtain.** Where a bank does offer a payments or
  conciliation API, it isn't self-service: there's no developer portal where
  you sign up and get a key. Access goes through a commercial agreement and
  paperwork with the bank, takes a long time, is aimed at large merchants,
  and small businesses and independent developers rarely get it.
- **Each bank is a separate effort.** Even with one bank's API, a business
  that receives payments at two or three banks needs an agreement and an
  integration for each — and nothing in common between them.
- **The only interface that always exists is the web portal**, built for a
  person sitting at a browser.

### What doing it by hand costs

Without an API, someone has to log into online banking, search the movements
for the reference, compare the amount and date, and approve the payment in
the business's system. That:

- **Doesn't scale.** Every recharge or order waits for a person to be
  available; at night, on weekends or at peak times, customers wait.
- **Is error-prone.** References are long, banks show them differently (see
  below), and a typo approves the wrong payment or rejects a good one.
- **Opens the door to fraud.** An edited receipt screenshot looks real, and
  the same genuine receipt can be sent twice — or to two different businesses
  that use the same account — unless someone keeps track of what has already
  been credited.

### How this service solves it

The service does what that person does, automatically, on the account
holder's own accounts and with their credentials:

1. **Reads the bank like a person would.** A Playwright browser logs into the
   bank's web portal, opens the movements, reads them, and logs out. No bank
   agreement or API access needed — only the online banking credentials the
   account holder already has, stored encrypted (AES-256-GCM).
2. **Keeps a copy of the movements in Postgres**, so most lookups are answered
   from the database in milliseconds and the bank is only visited when a
   payment isn't there yet (*scrape on miss*), plus an optional periodic sync
   (`SCHEDULER_ENABLED`).
3. **Exposes one endpoint, `GET /transaction/validate`**, that any system
   (several projects share the same instance) can call with
   `account_name + reference + date [+ monto]`, and gets a clear answer.

It also handles the details that make verifying Venezuelan payments by hand
fragile:

| Real-world problem | What the service does |
|---|---|
| The reference on the payer's receipt is not the one the receiving bank records — often only the last digits match (e.g. interbank Pago Móvil). | Matches on the **last 6 digits**, always scoped to the requested account, optionally narrowed by exact `monto`. |
| BNC drops leading zeros from short references (`91243` for a receipt's `091243`). | Also matches the reference without its leading zeros (by equality, so `191243` doesn't match). |
| The same payment sent twice, or to two projects sharing one bank account. | A global `used` flag: once a transaction is consumed (`set_used=true`) any later attempt gets **409 `already_used`**, across every project. |
| The caller's connection drops after the payment was marked used, and its retry gets rejected — the customer paid but was never credited. | `used_by` makes the claim idempotent: retrying with the same `used_by` returns the 200 it missed. |
| "The payment doesn't exist" vs. "we couldn't reach the bank" are opposite answers, but a naive scraper returns an empty list for both. | **404** only when the bank was actually read and the payment isn't there; **503** (with a `reason`) when the bank couldn't be read, so the caller retries instead of rejecting a real payment. |
| Banks sometimes put an anti-bot challenge or a firewall block in front of the portal, which no retry will clear. | The 503 carries `manual_review: true`: the payment goes to a person instead of the caller looping. The service never tries to solve those challenges. |
| Banks don't tolerate parallel sessions on one account (BDV rejects a login while another session is open) and penalise too many logins. | One scrape at a time per account (`AccountLockService`), a per-account cooldown (**429**), and a bank-wide pause after a firewall block or a run of failures that look like an outage (`BankPauseService`). |

### What it is not

- **Read-only.** It reads movements; it never makes transfers or touches
  anything else in the account.
- **Not a replacement for an official API.** It depends on each bank's web
  page: when a bank changes its UI, the selectors in
  `scrapers/scrapers.config.ts` have to be updated, and a bank can decide to
  block automated access at any time (when it does, payments fall back to
  manual review). If you can get an official API from your bank, use it.
- **Only for your own accounts.** Use it with accounts you own or are
  explicitly authorised to operate, and check your bank's terms of use —
  automating access to the web portal may go against them.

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
| GET | `/transaction/validate` | `set_used,get_used,account_name,reference,date,monto?,used_by?` — core scrape-on-miss flow; 200 found, 404 not in the bank, 409 already used, 429 cooldown, 503 bank unreachable |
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
