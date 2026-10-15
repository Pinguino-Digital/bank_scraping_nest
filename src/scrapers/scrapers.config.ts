/**
 * Bank URLs and selectors, ported verbatim from `scrapping_bank/config.py`.
 * This is the single place to touch when a bank changes its site's HTML —
 * selectors intentionally aren't scattered across the scraper classes.
 */

import { BankId } from '../accounts/account.types';
import { ScrapeFailureReason } from './scraper.errors';

export const BDV_URL = 'https://bdvenlinea.banvenez.com/';

export const BDV_SELECTORS = {
  usernameField: 'input[formcontrolname="username"]',
  loginButton: 'button[type="submit"]',
  passwordField: 'input[formcontrolname="password"]',
  continueButton: "mat-dialog-container button[type='submit']",
  positionTable: 'app-saldoscuenta table tbody tr',
  accountCell: 'td:nth-child(2)',
  subjectIcon: 'mat-icon',
  modalContainer: 'mat-dialog-container',
  // `mat-dialog-actions` is an attribute directive on a <div>, not a custom
  // element — `mat-dialog-actions button[...]` (tag selector) never matches.
  closeButton: '[mat-dialog-actions] button[mat-dialog-close]',
  transactionTable: 'mat-table',
  transactionRows: 'mat-row',
  transactionCell: 'mat-cell',
  nextPageButton: 'button.mat-paginator-navigation-next:not([disabled])',
} as const;

/**
 * BDV's app shell renders its chrome as Angular Material buttons with no
 * stable id or class, so these are matched by accessible name instead of
 * CSS. `menu` is the mat-icon ligature text of the drawer toggle (there are
 * two in the DOM — a desktop and a responsive variant — and only one is
 * visible at a time). "Salir" lives *inside* that drawer: it is not visible
 * on the position-consolidated page until the drawer is opened, which is why
 * waiting for it directly only ever timed out.
 */
export const BDV_BUTTON_NAMES = {
  menu: /^menu$/i,
} as const;

/**
 * Where "Salir" actually lives, confirmed by [diag:logout-probe] against
 * production: `<a class="menu-list-item mat-list-item">Salir</a>`, a sidenav
 * item inside the `mat-sidenav`.
 *
 * It is an <a> with no href, so it has no implicit ARIA role — neither
 * `getByRole('button')` nor `getByRole('link')` can see it. That is why
 * every attempt to locate it by role failed, and why the button dumps that
 * were supposed to diagnose the problem never listed it either.
 *
 * Ordered most specific first; the first selector that matches anything
 * wins, so document order can't hand us the wrong "Salir" (a second, hidden
 * one exists in a mat-button elsewhere in the shell).
 */
export const BDV_LOGOUT_CONTROLS = [
  'a.menu-list-item',
  'a.mat-list-item',
  '[mat-list-item]',
  'button',
] as const;

/** Anchored: these selectors match leaf controls, so the whole label is "Salir". */
export const BDV_LOGOUT_TEXT = /^\s*Salir\s*$/i;

/**
 * What a completed logout actually looks like. BDV does *not* return to the
 * login form — it lands on /logoff with "Tu sesión finalizó exitosamente"
 * and an "Aceptar" button. Waiting for the username field therefore timed
 * out on a logout that had genuinely worked, reporting a false failure.
 *
 * The username field stays in the check as a third accepted outcome, in
 * case the bank ever redirects straight back to the form.
 */
export const BDV_LOGOFF_URL_PATTERN = /\/logoff/i;
export const BDV_LOGOUT_CONFIRMATION_TEXT = /sesi[oó]n\s+finaliz/i;

/**
 * Shown on the login form when BDV still holds a session for this client
 * server-side ("Cliente tiene una sesion activa" — unaccented, as the bank
 * spells it). Matched case-insensitively on a normalised substring so a
 * change of wording around it doesn't break detection.
 */
export const BDV_ACTIVE_SESSION_TEXT = /sesi[oó]n activa/i;

/**
 * BDV's own "this account has no movements" notice inside the per-account
 * modal. Not yet seen live — the wording here is a tolerant guess. A modal
 * that shows neither rows nor this notice is reported as `scrape_failed`
 * (with the modal's text in a `[diag:movements]` log line, which is where
 * the real wording will come from), never as an empty account: under load
 * BDV routinely renders the table seconds before its rows.
 */
export const BDV_NO_MOVEMENTS_TEXT =
  /no (posee|hay|existen|se encontraron|tiene|registra) (movimientos|transacciones|operaciones)|sin movimientos/i;

/**
 * How long the movements modal may take to fill in. The old 5s wait expired
 * in ~28% of peak-hour reads (2026-09-30 → 10-02) and was taken as "0
 * movements", answering 404 for payments that had posted.
 */
export const BDV_MOVEMENTS_TIMEOUT_MS = 20_000;

/**
 * Wall-clock budget for one browser session, held under browserless's
 * `CONNECTION_TIMEOUT` (180s in production) — it kills the browser mid-flight
 * when exceeded, turning a recoverable failure into a dead session. A retry
 * is only started when its worst case still fits inside what's left.
 */
export const SESSION_BUDGET_MS = 150_000;

/**
 * Budget that must remain before a login retry is worth starting. It covers
 * the whole remainder of the run — the second login *plus* the scrape and
 * logout that still have to follow it — not just the login itself. Sized
 * from typical step timings with headroom rather than from every timeout
 * maxing out at once: if they all did, the run is failing regardless.
 */
export const RETRY_RUN_COST_MS = 80_000;

/**
 * How long to wait before retrying a login BDV rejected for an active
 * session. Short on purpose: this only helps when the holder is a scrape
 * that is about to finish and log out, and a longer wait would eat the
 * session budget without clearing a genuinely stuck server-side session
 * (those expire on the bank's own inactivity timer, minutes later).
 */
export const ACTIVE_SESSION_RETRY_WAIT_MS = 8_000;

export const BNC_URL = 'https://personas.bncenlinea.com/';
/**
 * "Movimientos → En línea" (today's movements). Used instead of "25 Últimos"
 * (`/Accounts/Transactions/Last25`), which BNC gates behind a Cloudflare
 * challenge for automated browsers; this one is not (seen live 2026-09-25).
 * Same filter form, same `#Tbl_Transactions` table and date format.
 */
export const BNC_ONLINE_URL = 'https://personas.bncenlinea.com/Accounts/Transactions/Online';
/** "Día Anterior" — read best-effort so a payment made just before midnight isn't missed. */
export const BNC_PREVIOUS_DAY_URL = 'https://personas.bncenlinea.com/Accounts/Transactions/Previous_Day';

export const BNC_SELECTORS = {
  cardNumberField: '#CardNumber',
  userIdField: '#UserID',
  continueButton: '#BtnSend',
  passwordField: '#UserPassword',
  loginButton: '#BtnSend',
  // Account picker of the movements form (a bootstrap-select). BNC only
  // preselects it when the user has a single account.
  accountSelect: 'select#Account',
  aceptarButton: 'button[type="submit"] i.fas.fa-search',
  transactionsTable: '#Tbl_Transactions tbody tr',
  transactionRows: '#Tbl_Transactions tbody tr:not(.dtrg-group)',
  // DataTables' "next" pager control, only used when its JS API isn't
  // reachable. Plain DataTables renders an <a class="paginate_button next">;
  // the Bootstrap integration an <li class="paginate_button next"><a>. Both
  // get `disabled` on the last page.
  nextPageButton:
    '#Tbl_Transactions_wrapper li.paginate_button.next:not(.disabled) a, ' +
    '#Tbl_Transactions_wrapper a.paginate_button.next:not(.disabled)',
  logoutButton: '#btn-logout',
  confirmLogoutYes: '#Mdl-Confirm-Yes',
} as const;

/** Text BNC shows when it refuses a login because another session is open. */
export const BNC_ACTIVE_SESSION_TEXT = /sesi[oó]n previa activa/i;

/**
 * Cloudflare's interstitial BNC shows in front of some pages (seen live on
 * Last25, 2026-09-25). Detected so it becomes `bot_challenge`, never solved.
 */
export const BOT_CHALLENGE_TEXT = /verificaci[oó]n de seguridad en curso|verifique que es un ser humano|verify you are human/i;

/** BNC's own "session ended" page — the only proof a logout actually worked. */
export const BNC_LOGGED_OUT_URL = /\/Auth\/LogOut/i;
export const BNC_LOGGED_OUT_TEXT = /sesi[oó]n finalizada/i;

/** Cap on pager clicks when walking BNC's movements table page by page. */
export const BNC_MAX_TABLE_PAGES = 10;

/** Both banks only ever show ~1 page of "last N" transactions per account in practice. */
export const DEFAULT_MAX_PAGES = 1;

/**
 * The block page a bank's firewall serves instead of the site when it has
 * refused our IP (BNC, 2026-10-15: title "The URL you requested has been
 * blocked", body "Web Page Blocked! … Event ID … Attack ID …").
 */
export const WAF_BLOCK_TEXT = /web page blocked|the url you requested has been blocked/i;

/** Minimum time between scrapes of the same account — avoids hammering the bank with back-to-back logins. */
export const SCRAPE_COOLDOWN_MS = 60_000;

/**
 * Per-bank overrides of SCRAPE_COOLDOWN_MS. BNC's firewall blocked our IP
 * on 2026-10-15 after ~10 logins in 12 minutes across its two accounts —
 * it counts per IP, not per account — so BNC accounts wait longer.
 */
const SCRAPE_COOLDOWN_MS_BY_BANK: Partial<Record<BankId, number>> = {
  bnc: 120_000,
};

export function scrapeCooldownMs(bank: BankId): number {
  return SCRAPE_COOLDOWN_MS_BY_BANK[bank] ?? SCRAPE_COOLDOWN_MS;
}

/**
 * How long a bank stays paused after its firewall blocks us. Every login
 * attempt in the meantime would only land on the block page again (and may
 * keep the block alive), so the only request in this window is one probe
 * once it ends.
 */
export const BANK_BLOCK_PAUSE_MS = 15 * 60_000;

export interface OutageBackoff {
  /** Failures that, in a run, mean the bank itself is down. */
  reasons: ReadonlySet<ScrapeFailureReason>;
  /** Consecutive such failures (any account) before the bank pauses. */
  threshold: number;
  /**
   * Distinct accounts the run must span: one account failing over and over
   * (a changed password) is that account's problem, not an outage.
   */
  minAccounts: number;
  baseMs: number;
  maxMs: number;
}

/**
 * Backoff for a bank that looks down, per bank: once a run of failures
 * meets `threshold` and `minAccounts`, the bank pauses `baseMs`, doubling
 * with each further failure up to `maxMs`, until a scrape succeeds.
 *
 * - BNC: failed logins (`login_failed` includes the site timing out). The
 *   2026-10-15 IP block followed a BNC outage callers kept retrying through.
 * - BDV: off for now. Its accounts carry the projects, so even a degraded
 *   BDV (2026-10-15 from 18:50 UTC the movements modal came up empty for
 *   ~75% of scrapes) is worth trying every minute. To turn it back on:
 *   `vzla: { reasons: new Set(['login_failed', 'scrape_failed']),
 *   threshold: 3, minAccounts: 2, baseMs: 2 * 60_000, maxMs: BANK_BLOCK_PAUSE_MS }`
 *   — minAccounts 2 so one account's bad password never pauses the rest.
 */
export const OUTAGE_BACKOFF: Partial<Record<BankId, OutageBackoff>> = {
  bnc: {
    reasons: new Set(['login_failed']),
    threshold: 3,
    minAccounts: 1,
    baseMs: 2 * 60_000,
    maxMs: BANK_BLOCK_PAUSE_MS,
  },
};
