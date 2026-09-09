import { Logger } from '@nestjs/common';
import { Browser, Page } from 'playwright-core';
import { BrowserService } from './browser.service';
import { IBankScraper, RawTransaction } from './scraper.interface';
import { BDV_SELECTORS, BDV_URL, DEFAULT_MAX_PAGES } from './scrapers.config';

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

  constructor(
    private readonly browserService: BrowserService,
    private readonly username: string,
    private readonly password: string,
    private readonly maxPages: number = DEFAULT_MAX_PAGES,
  ) {}

  async scrapeAndReturn(): Promise<RawTransaction[]> {
    let browser: Browser | undefined;
    try {
      browser = await this.browserService.connect();
      const context = await this.browserService.createStealthContext(browser);
      const page = await context.newPage();

      const loggedIn = await this.login(page);
      if (!loggedIn) {
        this.logger.error('BDV login failed');
        return [];
      }

      await this.dismissBlockingOverlay(page);

      const transactions = await this.scrapeTransactions(page);
      await this.logout(page);
      return transactions;
    } finally {
      if (browser) {
        await browser.close();
        this.logger.log('Browser connection closed');
      }
    }
  }

  private async login(page: Page): Promise<boolean> {
    try {
      this.logger.log('Starting login process');
      await this.gotoWithRetry(page, BDV_URL);

      const usernameField = page.locator(BDV_SELECTORS.usernameField).first();
      await usernameField.waitFor({ state: 'visible', timeout: 10_000 });
      await usernameField.fill(this.username);

      await page.locator(BDV_SELECTORS.loginButton).first().click();

      const passwordField = page.locator(BDV_SELECTORS.passwordField).first();
      await passwordField.waitFor({ state: 'visible', timeout: 10_000 });
      await passwordField.fill(this.password);

      const continueButton = page.locator(BDV_SELECTORS.continueButton).first();
      await continueButton.waitFor({ state: 'visible', timeout: 10_000 });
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
      return true;
    } catch (error) {
      this.logger.error(`Login failed: ${(error as Error).message}`);
      await this.dumpPageState(page, 'login');
      return false;
    }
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
      const buttons = await page
        .getByRole('button')
        .allInnerTexts()
        .catch(() => [] as string[]);
      const labels = buttons
        .map((b) => b.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 15);

      this.logger.warn(`[diag:${step}] url=${url} title=${JSON.stringify(title)}`);
      this.logger.warn(`[diag:${step}] buttons=${JSON.stringify(labels)}`);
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
   * We deliberately click a BOTTOM corner — the top corners hold "Salir"
   * (logout) and the menu, and a stray click there would end the session.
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
      this.logger.error(`Transaction scraping failed: ${(error as Error).message}`);
      return [];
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

  private async logout(page: Page): Promise<void> {
    try {
      // No page-level "Regresar" step is needed here: transaction detail is
      // viewed through the per-account modal (already closed in
      // scrapeTransactions), so we're still on the main position-table page.
      // `.navbar` matches more than one element in this app (a
      // responsive/mobile variant stays in the DOM but hidden) and `.first()`
      // isn't guaranteed to land on the visible one, so target the "Salir"
      // button directly across the page instead of gating on navbar
      // visibility.
      this.logger.log('Attempting to logout');
      const logoutButton = page.getByRole('button', { name: /Salir/i }).first();
      await logoutButton.waitFor({ state: 'visible', timeout: 10_000 });
      await logoutButton.click();
      this.logger.log('Logged out successfully');
    } catch (error) {
      // Best-effort: the caller closes the browser connection right after
      // this regardless, which ends the bank session either way. Log only
      // the first line — the rest of Playwright's message is repeated
      // locator-polling noise.
      const message = (error as Error).message.split('\n')[0];
      this.logger.warn(`Failed to logout (non-fatal): ${message}`);
      // This branch is currently hit on every run, which leaves the session
      // open server-side; the dump names the control that should have been
      // clicked.
      await this.dumpPageState(page, 'logout');
    }
  }
}
