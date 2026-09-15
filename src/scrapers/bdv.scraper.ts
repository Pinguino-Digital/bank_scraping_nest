import { Logger } from '@nestjs/common';
import { Browser, Locator, Page } from 'playwright-core';
import { BrowserService } from './browser.service';
import { IBankScraper, RawTransaction } from './scraper.interface';
import { ScrapeFailureReason, ScraperUnavailableError } from './scraper.errors';
import {
  ACTIVE_SESSION_RETRY_WAIT_MS,
  BDV_ACTIVE_SESSION_TEXT,
  BDV_BUTTON_NAMES,
  BDV_SELECTORS,
  BDV_URL,
  DEFAULT_MAX_PAGES,
  RETRY_RUN_COST_MS,
  SESSION_BUDGET_MS,
} from './scrapers.config';

/** How long each individual login step may take before it counts as stalled. */
const LOGIN_STEP_TIMEOUT_MS = 10_000;
/** Gap between checks while waiting to see how BDV answered the username step. */
const LOGIN_POLL_INTERVAL_MS = 400;
/** How long the navigation drawer gets to slide open and render "Salir". */
const DRAWER_OPEN_TIMEOUT_MS = 5_000;
/** How long to let a logout-confirmation dialog appear before assuming there isn't one. */
const LOGOUT_DIALOG_TIMEOUT_MS = 1_500;
/** How long to wait for the login form to come back, which is what proves the logout landed. */
const LOGOUT_VERIFY_TIMEOUT_MS = 15_000;
/** Shared wording so the API message and the logs name the same condition. */
const ACTIVE_SESSION_MESSAGE = 'BDV refused login: a previous session is still open';

/**
 * Port of `scrapping_bank/scraper_vzla.py` (`BankScraper`) — Banco de
 * Venezuela's Angular Material online banking. Login opens a password
 * modal after the username step; transactions live in a per-account modal
 * with its own paginator.
 *
 * One instance per scrape: construct with decrypted credentials, call
 * `scrapeAndReturn()` once, discard.
 */
export class BdvScraper implements IBankScraper {
  private readonly logger = new Logger(BdvScraper.name);

  /**
   * When this run's browser session must be finished by. browserless kills
   * the connection at its own `CONNECTION_TIMEOUT` with no warning, so any
   * retry has to check there's room for it first rather than discovering
   * mid-flight that the browser is gone.
   */
  private sessionDeadline = Number.POSITIVE_INFINITY;

  constructor(
    private readonly browserService: BrowserService,
    private readonly username: string,
    private readonly password: string,
    private readonly maxPages: number = DEFAULT_MAX_PAGES,
  ) {}

  async scrapeAndReturn(): Promise<RawTransaction[]> {
    let browser: Browser | undefined;
    this.sessionDeadline = Date.now() + SESSION_BUDGET_MS;
    try {
      browser = await this.browserService.connect();
      const context = await this.browserService.createStealthContext(browser);
      const page = await context.newPage();

      await this.loginOrThrow(page);

      await this.dismissBlockingOverlay(page);

      // Once logged in, the logout has to run on every exit path. A scrape
      // that throws still left a live session behind on the bank's side, so
      // it cannot be allowed to skip the one step that ends it. `logout`
      // swallows its own failures, so it never masks a scrape error.
      try {
        return await this.scrapeTransactions(page);
      } finally {
        await this.logout(page);
      }
    } finally {
      if (browser) {
        await browser.close();
        this.logger.log('Browser connection closed');
      }
    }
  }

  /**
   * Logs in, retrying once when BDV refuses because a previous session is
   * still open server-side, and throwing rather than reporting failure as an
   * empty result set — a login that never happened is an outage, and callers
   * have to be able to tell that apart from "no such transaction".
   */
  private async loginOrThrow(page: Page): Promise<void> {
    const failure = await this.login(page);
    if (failure === null) return;
    if (failure !== 'active_session') {
      throw new ScraperUnavailableError('BDV', failure, 'BDV login failed');
    }

    // The session holder is most often a scrape that is seconds from
    // finishing and logging out, so one short-delayed retry is worth trying
    // — but only while the budget still covers the retry *and* the scrape
    // and logout that follow it. Overrunning would have browserless kill the
    // browser mid-run, stranding an open bank session: the very thing this
    // is trying to prevent, and a strictly worse failure than reporting now.
    const remainingMs = this.sessionDeadline - Date.now();
    if (remainingMs < ACTIVE_SESSION_RETRY_WAIT_MS + RETRY_RUN_COST_MS) {
      this.logger.error(
        `BDV refused login (active session) and only ${Math.round(remainingMs / 1000)}s ` +
          'of session budget remain — not retrying',
      );
      throw new ScraperUnavailableError('BDV', 'active_session', ACTIVE_SESSION_MESSAGE);
    }

    this.logger.warn(
      `BDV refused login (active session) — retrying once in ${ACTIVE_SESSION_RETRY_WAIT_MS / 1000}s`,
    );
    await page.waitForTimeout(ACTIVE_SESSION_RETRY_WAIT_MS);

    const retryFailure = await this.login(page);
    if (retryFailure === null) return;
    throw new ScraperUnavailableError(
      'BDV',
      retryFailure,
      retryFailure === 'active_session' ? ACTIVE_SESSION_MESSAGE : 'BDV login failed',
    );
  }

  /** Returns `null` on success, or why the login could not be completed. */
  private async login(page: Page): Promise<ScrapeFailureReason | null> {
    try {
      this.logger.log('Starting login process');
      await this.gotoWithRetry(page, BDV_URL);

      const usernameField = page.locator(BDV_SELECTORS.usernameField).first();
      await usernameField.waitFor({ state: 'visible', timeout: LOGIN_STEP_TIMEOUT_MS });
      await usernameField.fill(this.username);

      await page.locator(BDV_SELECTORS.loginButton).first().click();

      // BDV answers the username step one of two ways: the password modal,
      // or the same form re-rendered with "Cliente tiene una sesion activa".
      // Waiting only for the password field spent the full timeout on the
      // second case and then reported it as a generic login failure, hiding
      // the single most common reason logins fail here.
      const outcome = await this.awaitUsernameStepOutcome(page);
      if (outcome === 'active_session') {
        this.logger.warn('Login rejected: BDV reports an active session for this client');
        return 'active_session';
      }
      if (outcome === 'timeout') {
        throw new Error(
          `Neither the password field nor an active-session notice appeared within ${LOGIN_STEP_TIMEOUT_MS}ms`,
        );
      }

      const passwordField = page.locator(BDV_SELECTORS.passwordField).first();
      await passwordField.fill(this.password);

      const continueButton = page.locator(BDV_SELECTORS.continueButton).first();
      await continueButton.waitFor({ state: 'visible', timeout: LOGIN_STEP_TIMEOUT_MS });
      try {
        await continueButton.click();
      } catch {
        await continueButton.evaluate((el: HTMLElement) => el.click());
      }

      // Wait for the consolidated-position table — a much more meaningful
      // "logged in" signal than the original's `body` selector. BDV's
      // dashboard can be slow to render under load, so give it more room
      // than the rest of the login steps.
      await page.locator(BDV_SELECTORS.positionTable).first().waitFor({
        state: 'attached',
        timeout: 25_000,
      });

      this.logger.log('Login successful');
      return null;
    } catch (error) {
      this.logger.error(`Login failed: ${(error as Error).message.split('\n')[0]}`);
      await this.dumpPageState(page, 'login');
      return 'login_failed';
    }
  }

  /**
   * Resolves as soon as BDV commits to an answer for the username step.
   * Polled rather than raced: `Promise.race` over two `waitFor`s leaves the
   * loser rejecting into nothing once the winner settles, and the loser
   * failing *first* (a closed page, say) would decide the race wrongly.
   *
   * The password field is checked first each round so that a notice left
   * over from a previous attempt can never outvote a login that did advance.
   */
  private async awaitUsernameStepOutcome(
    page: Page,
  ): Promise<'password' | 'active_session' | 'timeout'> {
    const passwordField = page.locator(BDV_SELECTORS.passwordField).first();
    const activeSessionNotice = page.getByText(BDV_ACTIVE_SESSION_TEXT).first();
    const deadline = Date.now() + LOGIN_STEP_TIMEOUT_MS;

    while (Date.now() < deadline) {
      if (await passwordField.isVisible().catch(() => false)) return 'password';
      if (await activeSessionNotice.isVisible().catch(() => false)) return 'active_session';
      await page.waitForTimeout(LOGIN_POLL_INTERVAL_MS);
    }
    return 'timeout';
  }

  /**
   * Log what the page actually shows when a step times out. Without this we
   * only learn that a selector never matched, not what BDV put on screen
   * instead — an active-session notice, an error page, or a redirect all look
   * identical from the timeout alone.
   *
   * Diagnostics must never mask the failure they describe, so every step is
   * best-effort and the whole thing is wrapped: a closed page here should not
   * turn a timeout into a different error.
   */
  /**
   * The logout dump runs while logged in, so the page text carries account
   * numbers and balances. Railway's logs are not the place for those: keep
   * enough of each number to recognise a layout, drop the rest.
   */
  private redact(text: string): string {
    return text.replace(/\d[\d.,]{3,}/g, '***');
  }

  /**
   * Ground truth for where the logout control actually lives.
   *
   * The first attempt assumed "Salir" was inside the navigation drawer.
   * Production disproved that: opening the menu left the button and link
   * lists byte-identical. Rather than guess a second time, this reports
   * every element that looks like a logout affordance — *including hidden
   * ones*, which is the whole point, since anything in a closed drawer is
   * absent from both `innerText` and the default accessible tree and so is
   * indistinguishable from not existing.
   */
  private async dumpLogoutCandidates(page: Page): Promise<void> {
    try {
      // The visible-only lists already proved unhelpful; hidden ones are
      // where a collapsed menu's contents would actually show up.
      const hiddenButtons = await page
        .getByRole('button', { includeHidden: true })
        .allInnerTexts()
        .catch(() => [] as string[]);
      this.logger.warn(
        `[diag:logout-probe] allButtons=${JSON.stringify(
          hiddenButtons.map((b) => b.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 25),
        )}`,
      );

      const candidates = await page.evaluate(() => {
        const pattern = /salir|logout|cerrar\s*sesi|sign\s*out|desconect/i;
        const attr = (el: Element, name: string) => el.getAttribute(name) ?? '';
        return Array.from(document.querySelectorAll('*'))
          .filter((el) => {
            // Leaf-ish only: every ancestor matches on textContent too, and
            // <body> is not a useful selector.
            if (el.children.length > 2) return false;
            const haystack = [
              el.textContent ?? '',
              attr(el, 'aria-label'),
              attr(el, 'id'),
              attr(el, 'class'),
              attr(el, 'routerlink'),
              attr(el, 'ng-reflect-router-link'),
            ].join(' ');
            return pattern.test(haystack);
          })
          .slice(0, 12)
          .map((el) => ({
            tag: el.tagName.toLowerCase(),
            id: attr(el, 'id') || undefined,
            cls: (attr(el, 'class') || '').slice(0, 80) || undefined,
            label: attr(el, 'aria-label') || undefined,
            link: attr(el, 'routerlink') || attr(el, 'ng-reflect-router-link') || undefined,
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
            hidden: !(el as HTMLElement).offsetParent && getComputedStyle(el).position !== 'fixed',
          }));
      });

      this.logger.warn(`[diag:logout-probe] candidates=${JSON.stringify(candidates)}`);
    } catch (error) {
      this.logger.warn(
        `[diag:logout-probe] unavailable: ${(error as Error).message.split('\n')[0]}`,
      );
    }
  }

  private async controlLabels(page: Page, role: 'button' | 'link'): Promise<string[]> {
    const texts = await page
      .getByRole(role)
      .allInnerTexts()
      .catch(() => [] as string[]);
    return texts
      .map((t) => t.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 15);
  }

  private async dumpPageState(page: Page, step: string): Promise<void> {
    try {
      const url = page.url();
      const title = await page.title().catch(() => '<unavailable>');
      const text = this.redact(
        ((await page.locator('body').innerText().catch(() => '')) || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 600),
      );
      // Names of the controls actually on screen — this is what a stale
      // logout/continue selector needs in order to be corrected.
      const labels = await this.controlLabels(page, 'button');
      // Links too: a control rendered as an anchor is invisible in a
      // button-only dump, which is indistinguishable from it not existing.
      const links = await this.controlLabels(page, 'link');

      this.logger.warn(`[diag:${step}] url=${url} title=${JSON.stringify(title)}`);
      this.logger.warn(`[diag:${step}] buttons=${JSON.stringify(labels)}`);
      this.logger.warn(`[diag:${step}] links=${JSON.stringify(links)}`);
      this.logger.warn(`[diag:${step}] body=${JSON.stringify(text)}`);
    } catch (error) {
      this.logger.warn(`[diag:${step}] unavailable: ${(error as Error).message.split('\n')[0]}`);
    }
  }

  /**
   * BDV's site occasionally stalls on the initial navigation — one retry absorbs
   * that without failing the whole login. Both attempts must fit inside
   * browserless's per-session `TIMEOUT`, which kills the browser mid-flight when
   * exceeded: at 45s each the retry was being cut off before it could finish,
   * turning a recoverable stall into a dead session.
   */
  private async gotoWithRetry(page: Page, url: string): Promise<void> {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    } catch (error) {
      this.logger.warn(`Navigation to ${url} timed out, retrying once: ${(error as Error).message}`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    }
  }

  /**
   * BDV occasionally throws up a full-screen promo/greeting dialog right
   * after login — e.g. the "¡Feliz cumpleaños!" modal. It's a CDK overlay
   * with NO close button that intercepts pointer events on the whole page,
   * so every click afterwards (account rows, "Salir") times out until it's
   * gone. It isn't `disableClose`, so we dismiss it best-effort: press
   * Escape, then click an empty screen corner (the overlay backdrop).
   *
   * We deliberately click a BOTTOM corner — the top corners hold the menu
   * toggles (and, once opened, the drawer holding "Salir"), and a stray
   * click there would end the session before anything has been scraped.
   * Runs unconditionally after login and is a no-op when no overlay is
   * present, so it's safe on the normal path.
   */
  private async dismissBlockingOverlay(page: Page): Promise<void> {
    try {
      const overlay = page
        .locator('.cdk-overlay-backdrop, mat-dialog-container')
        .first();
      if ((await overlay.count()) === 0) return;
      if (!(await overlay.isVisible().catch(() => false))) return;

      this.logger.log('Blocking overlay detected after login — dismissing');

      // Escape closes most mat-dialogs outright.
      await page.keyboard.press('Escape').catch(() => undefined);

      // Fall back to clicking the backdrop at an empty bottom-left corner.
      const viewport = page.viewportSize();
      if (viewport) {
        await page.mouse
          .click(8, viewport.height - 8)
          .catch(() => undefined);
      }

      // Let it animate out; don't fail if it lingers — the account-row
      // clicks below will surface any real problem soon enough.
      await overlay
        .waitFor({ state: 'hidden', timeout: 5_000 })
        .catch(() => undefined);
    } catch (error) {
      this.logger.warn(
        `Overlay dismiss (non-fatal): ${(error as Error).message}`,
      );
    }
  }

  private async scrapeTransactions(page: Page): Promise<RawTransaction[]> {
    const transactions: RawTransaction[] = [];
    try {
      this.logger.log('Scraping transactions');
      const rows = page.locator(BDV_SELECTORS.positionTable);
      const rowCount = await rows.count();

      for (let i = 0; i < rowCount; i++) {
        const row = rows.nth(i);
        try {
          const account = (await row.locator(BDV_SELECTORS.accountCell).innerText()).trim();
          this.logger.log(`Processing account: ${account}`);

          await row.locator(BDV_SELECTORS.subjectIcon).first().click();

          const modal = page.locator(BDV_SELECTORS.modalContainer).first();
          await modal.waitFor({ state: 'visible', timeout: 5_000 });

          const modalTransactions = await this.extractTransactionsFromModal(page, modal, account);
          transactions.push(...modalTransactions);

          await modal.locator(BDV_SELECTORS.closeButton).first().click();
          await modal.waitFor({ state: 'hidden', timeout: 5_000 });
        } catch (error) {
          this.logger.warn(`Error processing account row: ${(error as Error).message}`);
        }
      }

      this.logger.log(`Scraped ${transactions.length} transactions`);
      return transactions;
    } catch (error) {
      // Per-row failures above stay non-fatal — partial data is still data.
      // Reaching here means the table itself could not be read, which is the
      // same "couldn't look" condition as a failed login and must not be
      // reported to callers as an empty result set.
      const message = (error as Error).message.split('\n')[0];
      this.logger.error(`Transaction scraping failed: ${message}`);
      await this.dumpPageState(page, 'scrape');
      throw new ScraperUnavailableError('BDV', 'scrape_failed', `BDV scrape failed: ${message}`);
    }
  }

  private async extractTransactionsFromModal(
    page: Page,
    modal: ReturnType<Page['locator']>,
    account: string,
  ): Promise<RawTransaction[]> {
    const transactions: RawTransaction[] = [];
    let currentPage = 0;

    while (currentPage < this.maxPages) {
      await modal.locator(BDV_SELECTORS.transactionTable).first().waitFor({
        state: 'visible',
        timeout: 5_000,
      });
      // The table container renders before its rows (async data binding) —
      // wait for the first row to attach so we don't count 0 on a race.
      // A real empty result set just times out here, which is fine.
      await modal
        .locator(BDV_SELECTORS.transactionRows)
        .first()
        .waitFor({ state: 'attached', timeout: 5_000 })
        .catch(() => undefined);
      const rows = modal.locator(BDV_SELECTORS.transactionRows);
      const rowCount = await rows.count();

      for (let i = 0; i < rowCount; i++) {
        try {
          const row = rows.nth(i);
          const cells = row.locator(BDV_SELECTORS.transactionCell);
          const cellCount = await cells.count();
          if (cellCount >= 6) {
            const monto = (await cells.nth(4).innerText()).trim();
            if (!monto.includes('-')) {
              transactions.push({
                cuenta: account,
                fechaRaw: (await cells.nth(0).innerText()).trim(),
                referencia: (await cells.nth(1).innerText()).trim(),
                descripcion: (await cells.nth(2).innerText()).trim(),
                tipo: (await cells.nth(3).innerText()).trim(),
                montoRaw: monto,
                saldoRaw: (await cells.nth(5).innerText()).trim(),
              });
            }
          }
        } catch (error) {
          this.logger.warn(`Error parsing row: ${(error as Error).message}`);
        }
      }

      const nextButton = modal.locator(BDV_SELECTORS.nextPageButton).first();
      if ((await nextButton.count()) > 0 && (await nextButton.isEnabled())) {
        await nextButton.click();
        currentPage += 1;
      } else {
        break;
      }
    }

    return transactions;
  }

  /**
   * Ends the session on BDV's side. Closing the browser afterwards is *not*
   * a substitute: that only drops the client end, while the bank keeps the
   * session open until its own inactivity timer expires — and refuses the
   * next login with "Cliente tiene una sesion activa" until it does. Every
   * successful scrape was sabotaging the following one this way.
   */
  private async logout(page: Page): Promise<void> {
    try {
      // No page-level "Regresar" step is needed here: transaction detail is
      // viewed through the per-account modal (already closed in
      // scrapeTransactions), so we're still on the main position-table page.
      this.logger.log('Attempting to logout');
      const logoutButton = await this.revealLogoutButton(page);
      await logoutButton.click();
      await this.confirmLogoutIfPrompted(page);

      // A click is not a logout. The only thing that proves the session
      // ended is being handed the login form back, so wait for that rather
      // than assuming the click did what its label says.
      await page
        .locator(BDV_SELECTORS.usernameField)
        .first()
        .waitFor({ state: 'visible', timeout: LOGOUT_VERIFY_TIMEOUT_MS });

      this.logger.log('Logout successful');
    } catch (error) {
      const message = (error as Error).message.split('\n')[0];
      // Loud on purpose. A logout that fails quietly leaves the session open
      // and the symptom surfaces minutes later somewhere else entirely, as
      // the *next* login being refused — which is exactly how this went
      // undiagnosed. The dump names the controls actually on screen.
      this.logger.error(`Failed to logout — BDV session may stay open: ${message}`);
      await this.dumpPageState(page, 'logout');
      await this.dumpLogoutCandidates(page);
    }
  }

  /**
   * "Salir" lives inside the collapsed navigation drawer, so it has to be
   * opened first — waiting for the button on the bare position-consolidated
   * page only ever timed out, because it isn't rendered there at all.
   *
   * The button is still probed directly first, cheaply, in case a layout
   * change puts it back on the shell. Failing that, each visible `menu`
   * toggle is tried in turn: the desktop and responsive variants are both in
   * the DOM and only one of them is live at any viewport.
   */
  private async revealLogoutButton(page: Page): Promise<Locator> {
    // Matched as button *or* link: the drawer's markup has never been
    // observed (it was never opened), and an anchor styled as a menu item is
    // just as likely as a <button> here. Getting the role wrong would look
    // exactly like the bug being fixed, so don't bet on one.
    const logoutButton = page
      .getByRole('button', { name: BDV_BUTTON_NAMES.logout })
      .or(page.getByRole('link', { name: BDV_BUTTON_NAMES.logout }))
      .first();
    if (await logoutButton.isVisible().catch(() => false)) return logoutButton;

    const toggles = page.getByRole('button', { name: BDV_BUTTON_NAMES.menu });
    const toggleCount = await toggles.count();
    for (let i = 0; i < toggleCount; i++) {
      const toggle = toggles.nth(i);
      if (!(await toggle.isVisible().catch(() => false))) continue;

      await toggle.click().catch(() => undefined);
      try {
        await logoutButton.waitFor({ state: 'visible', timeout: DRAWER_OPEN_TIMEOUT_MS });
        this.logger.log('Opened navigation drawer to reach "Salir"');
        return logoutButton;
      } catch {
        // Capture what the drawer actually rendered while it is still open.
        // The existing failure dump ran against the *closed* page, which is
        // why it only ever showed the shell and never named "Salir".
        await this.dumpPageState(page, `logout-drawer-${i}`);
        // Wrong toggle, or it opened something else — put it back so the
        // next candidate starts from the same state this one did.
        await toggle.click().catch(() => undefined);
      }
    }

    throw new Error(
      `"Salir" never became visible, with or without the navigation drawer open (${toggleCount} menu toggle(s) tried)`,
    );
  }

  /**
   * BDV may ask to confirm before ending the session. Best-effort by design:
   * when no dialog appears this is a no-op, and when one does, it's the
   * verification step in `logout` — not this click — that decides whether
   * the logout actually landed.
   */
  private async confirmLogoutIfPrompted(page: Page): Promise<void> {
    const dialog = page.locator(BDV_SELECTORS.modalContainer).first();
    await dialog
      .waitFor({ state: 'visible', timeout: LOGOUT_DIALOG_TIMEOUT_MS })
      .catch(() => undefined);
    if (!(await dialog.isVisible().catch(() => false))) return;

    this.logger.log('Logout confirmation dialog shown — confirming');
    await dialog
      .locator('button[type="submit"]')
      .first()
      .click()
      .catch(() => undefined);
  }
}
