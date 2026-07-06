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
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
      const page = await context.newPage();

      const loggedIn = await this.login(page);
      if (!loggedIn) {
        this.logger.error('BDV login failed');
        return [];
      }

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
      await page.goto(BDV_URL, { waitUntil: 'domcontentloaded' });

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
      // "logged in" signal than the original's `body` selector.
      await page.locator(BDV_SELECTORS.positionTable).first().waitFor({
        state: 'attached',
        timeout: 15_000,
      });

      this.logger.log('Login successful');
      return true;
    } catch (error) {
      this.logger.error(`Login failed: ${(error as Error).message}`);
      return false;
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
      // scrapeTransactions), so we're still on the main position-table page
      // and the navbar's "Salir" is available directly.
      await page.locator(BDV_SELECTORS.navbar).first().waitFor({ state: 'visible', timeout: 10_000 });
      this.logger.log('Attempting to logout');

      const logoutButton = page
        .locator(BDV_SELECTORS.navbar)
        .getByRole('button', { name: /Salir/i })
        .first();
      await logoutButton.waitFor({ state: 'visible', timeout: 10_000 });
      await logoutButton.click();
      this.logger.log('Logged out successfully');
    } catch (error) {
      this.logger.error(`Failed to logout: ${(error as Error).message}`);
    }
  }
}
