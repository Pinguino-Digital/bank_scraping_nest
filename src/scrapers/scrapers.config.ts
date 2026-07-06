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
  navbar: '.navbar',
} as const;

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
