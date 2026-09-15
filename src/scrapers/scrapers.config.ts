/**
 * Bank URLs and selectors, ported verbatim from `scrapping_bank/config.py`.
 * This is the single place to touch when a bank changes its site's HTML —
 * selectors intentionally aren't scattered across the scraper classes.
 */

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
export const BNC_LAST25_URL = 'https://personas.bncenlinea.com/Accounts/Transactions/Last25';

export const BNC_SELECTORS = {
  cardNumberField: '#CardNumber',
  userIdField: '#UserID',
  continueButton: '#BtnSend',
  passwordField: '#UserPassword',
  loginButton: '#BtnSend',
  aceptarButton: 'button[type="submit"] i.fas.fa-search',
  transactionsTable: '#Tbl_Transactions tbody tr',
  transactionRows: '#Tbl_Transactions tbody tr:not(.dtrg-group)',
  logoutButton: '#btn-logout',
  confirmLogoutYes: '#Mdl-Confirm-Yes',
} as const;

/** Both banks only ever show ~1 page of "last N" transactions per account in practice. */
export const DEFAULT_MAX_PAGES = 1;

/** Minimum time between scrapes of the same account — avoids hammering the bank with back-to-back logins. */
export const SCRAPE_COOLDOWN_MS = 60_000;
