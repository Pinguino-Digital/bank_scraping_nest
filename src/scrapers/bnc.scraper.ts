import { Logger } from '@nestjs/common';
import { Browser, Page } from 'playwright-core';
import { BrowserService } from './browser.service';
import { IBankScraper, RawTransaction } from './scraper.interface';
import { ScraperUnavailableError } from './scraper.errors';
import { BNC_LAST25_URL, BNC_SELECTORS, BNC_URL, DEFAULT_MAX_PAGES } from './scrapers.config';

/**
 * Port of `scrapping_bank/scraper_bnc.py` (`BNCScraper`) — BNC's two-step
 * login (card number + user ID, then password) followed by a direct
 * navigation to the "last 25 transactions" page.
 *
 * The handful of fixed `waitForTimeout` calls mirror the original's
 * `time.sleep()` calls — BNC's session/page transitions don't expose a
 * reliable DOM signal to wait on instead, so a short fixed wait is the
 * pragmatic (if unlovely) choice, same as upstream.
 */
export class BncScraper implements IBankScraper {
  private readonly logger = new Logger(BncScraper.name);

  constructor(
    private readonly browserService: BrowserService,
    private readonly cardNumber: string,
    private readonly userId: string,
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
        // Throw rather than return `[]`: callers must be able to tell "the
        // bank was unreachable" from "the transaction isn't there".
        this.logger.error('BNC login failed');
        throw new ScraperUnavailableError('BNC', 'login_failed', 'BNC login failed');
      }

      await page.waitForTimeout(3_000);
      // Logged in from here on, so the logout must run on every exit path —
      // including a scrape that throws — or the session outlives the run.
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

  private async login(page: Page): Promise<boolean> {
    try {
      this.logger.log('Starting BNC login process - Step 1: Card and User ID');
      await page.goto(BNC_URL, { waitUntil: 'domcontentloaded' });

      const cardField = page.locator(BNC_SELECTORS.cardNumberField).first();
      await cardField.waitFor({ state: 'visible', timeout: 10_000 });
      await cardField.fill(this.cardNumber);

      const userIdField = page.locator(BNC_SELECTORS.userIdField).first();
      await userIdField.waitFor({ state: 'visible', timeout: 10_000 });
      await userIdField.fill(this.userId);

      await page.locator(BNC_SELECTORS.continueButton).first().click();

      const passwordField = page.locator(BNC_SELECTORS.passwordField).first();
      await passwordField.waitFor({ state: 'visible', timeout: 10_000 });
      this.logger.log('BNC login step 1 completed, proceeding to password');
      await passwordField.fill(this.password);

      await page.locator(BNC_SELECTORS.loginButton).first().click();

      // Wait for a post-login signal: URL/content indicating success or error.
      await page.waitForFunction(
        () =>
          location.href.toLowerCase().includes('dashboard') ||
          document.body.innerText.toLowerCase().includes('error') ||
          document.body.innerText.toLowerCase().includes('saldo') ||
          document.body.innerText.toLowerCase().includes('cuenta'),
        undefined,
        { timeout: 15_000 },
      );
      this.logger.log('BNC login completed successfully');

      // Session needs a moment to stabilize before the next navigation (as in the original).
      await page.waitForTimeout(3_000);

      await page.goto(BNC_LAST25_URL, { waitUntil: 'domcontentloaded' });
      this.logger.log('Navigated directly to Last25 transactions page');

      await page.waitForFunction(
        () => location.href.includes('Last25') || document.body.innerText.toLowerCase().includes('transactions'),
        undefined,
        { timeout: 10_000 },
      );
      this.logger.log('Last25 transactions page loaded');

      return true;
    } catch (error) {
      this.logger.error(`BNC login failed: ${(error as Error).message}`);
      return false;
    }
  }

  private async scrapeTransactions(page: Page): Promise<RawTransaction[]> {
    const transactions: RawTransaction[] = [];
    try {
      this.logger.log('Scraping transactions from table');

      const aceptarButton = page.locator(BNC_SELECTORS.aceptarButton).first();
      await aceptarButton.waitFor({ state: 'visible', timeout: 10_000 });
      await aceptarButton.click();
      this.logger.log("Clicked 'Aceptar' button");

      await page.locator(BNC_SELECTORS.transactionsTable).first().waitFor({
        state: 'visible',
        timeout: 10_000,
      });
      this.logger.log('Transactions table loaded');

      const rows = page.locator(BNC_SELECTORS.transactionRows);
      await page.waitForTimeout(2_000); // let all rows finish rendering
      const rowCount = await rows.count();
      this.logger.log(`Found ${rowCount} transaction rows`);

      for (let i = 0; i < rowCount; i++) {
        try {
          const row = rows.nth(i);
          const cells = row.locator('td');
          const cellCount = await cells.count();
          if (cellCount >= 5) {
            const fechaRaw = (await cells.nth(0).innerText()).trim();
            const descripcion = (await cells.nth(1).innerText()).trim();
            const referencia = (await cells.nth(2).innerText()).trim();
            const monto = (await cells.nth(3).innerText()).trim();
            const saldo = (await cells.nth(4).innerText()).trim();

            if (!fechaRaw || !descripcion) {
              this.logger.warn(`Row ${i} has empty essential fields, skipping`);
              continue;
            }

            if (!monto.startsWith('-')) {
              transactions.push({
                cuenta: null,
                fechaRaw,
                descripcion,
                referencia,
                montoRaw: monto,
                saldoRaw: saldo,
                tipo: null,
              });
            }
          } else {
            this.logger.warn(`Row ${i} has only ${cellCount} cells, skipping`);
          }
        } catch (error) {
          this.logger.warn(`Error parsing transaction row ${i}: ${(error as Error).message}`);
        }
      }

      this.logger.log(`Scraped ${transactions.length} transactions`);
      return transactions;
    } catch (error) {
      // Per-row failures above stay non-fatal. Reaching here means the table
      // itself could not be read — "couldn't look", not "nothing there".
      const message = (error as Error).message.split('\n')[0];
      this.logger.error(`Transaction scraping failed: ${message}`);
      throw new ScraperUnavailableError('BNC', 'scrape_failed', `BNC scrape failed: ${message}`);
    }
  }

  private async logout(page: Page): Promise<void> {
    try {
      this.logger.log('Attempting to logout from BNC');

      const logoutButton = page.locator(BNC_SELECTORS.logoutButton).first();
      await logoutButton.waitFor({ state: 'visible', timeout: 10_000 });
      await logoutButton.click();
      this.logger.log('Clicked logout button');

      const confirmButton = page.locator(BNC_SELECTORS.confirmLogoutYes).first();
      await confirmButton.waitFor({ state: 'visible', timeout: 10_000 });
      await confirmButton.click();
      this.logger.log('Confirmed logout');

      await page.waitForFunction(
        () => location.href.toLowerCase().includes('login') || location.href.toLowerCase().includes('bncenlinea'),
        undefined,
        { timeout: 10_000 },
      );
      await page.waitForTimeout(5_000);
      this.logger.log('Logout successful');
    } catch (error) {
      // Non-fatal (the transactions were already scraped) but never silent:
      // an unclosed session is what refuses the *next* login, and that
      // symptom surfaces far from its cause.
      this.logger.error(
        `Failed to logout — BNC session may stay open: ${(error as Error).message.split('\n')[0]}`,
      );
    }
  }
}
