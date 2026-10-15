import { Logger } from '@nestjs/common';
import { Browser, Locator, Page } from 'playwright-core';
import { BrowserService } from './browser.service';
import { IBankScraper, RawTransaction } from './scraper.interface';
import { ScraperUnavailableError } from './scraper.errors';
import {
  BNC_ACTIVE_SESSION_TEXT,
  BNC_LOGGED_OUT_TEXT,
  BNC_LOGGED_OUT_URL,
  BNC_MAX_TABLE_PAGES,
  BNC_ONLINE_URL,
  BNC_PREVIOUS_DAY_URL,
  BNC_SELECTORS,
  BNC_URL,
  BOT_CHALLENGE_TEXT,
  DEFAULT_MAX_PAGES,
  WAF_BLOCK_TEXT,
} from './scrapers.config';

type LoginOutcome = 'ok' | 'active_session' | 'ip_blocked' | 'failed';

/**
 * Port of `scrapping_bank/scraper_bnc.py` (`BNCScraper`) — BNC's two-step
 * login (card number + cédula, then password), then today's movements
 * ("En línea") plus, best-effort, the previous day's. The original read
 * "25 Últimos", which BNC now gates behind a Cloudflare challenge.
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

      const outcome = await this.login(page);
      if (outcome === 'ip_blocked') {
        throw new ScraperUnavailableError('BNC', 'ip_blocked', "BNC's firewall blocked our IP");
      }
      if (outcome !== 'ok') {
        // Throw rather than return `[]`: callers must be able to tell "the
        // bank was unreachable" from "the transaction isn't there".
        const reason = outcome === 'active_session' ? 'active_session' : 'login_failed';
        this.logger.error(`BNC login failed (${reason})`);
        throw new ScraperUnavailableError('BNC', reason, `BNC login failed: ${reason}`);
      }

      // Logged in from here on, so the logout must run on every exit path —
      // including a scrape that throws — or the session outlives the run,
      // and BNC refuses the next login with "Existe una sesión previa activa".
      try {
        if (!(await this.openTransactionsPage(page, BNC_ONLINE_URL))) {
          this.logger.error('BNC put a Cloudflare bot challenge in front of today\'s movements — manual review needed');
          throw new ScraperUnavailableError(
            'BNC',
            'bot_challenge',
            'BNC showed a Cloudflare "verify you are human" challenge on the transactions page',
          );
        }
        const transactions = await this.scrapeTransactions(page);
        transactions.push(...(await this.scrapePreviousDay(page)));
        return transactions;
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

  private async login(page: Page): Promise<LoginOutcome> {
    try {
      this.logger.log('Starting BNC login process - Step 1: Card and User ID');
      await page.goto(BNC_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      // The block page is final — don't wait out the card field's timeout.
      if (await this.isFirewallBlock(page)) return 'ip_blocked';

      const cardField = page.locator(BNC_SELECTORS.cardNumberField).first();
      await cardField.waitFor({ state: 'visible', timeout: 20_000 });
      await cardField.fill(this.cardNumber);

      const userIdField = page.locator(BNC_SELECTORS.userIdField).first();
      await userIdField.waitFor({ state: 'visible', timeout: 10_000 });
      await userIdField.fill(this.userId);

      await page.locator(BNC_SELECTORS.continueButton).first().click();

      const passwordField = page.locator(BNC_SELECTORS.passwordField).first();
      await passwordField.waitFor({ state: 'visible', timeout: 20_000 });
      this.logger.log('BNC login step 1 completed, proceeding to password');
      await passwordField.fill(this.password);

      await page.locator(BNC_SELECTORS.loginButton).first().click();

      // Success is the "Salir" control of the logged-in shell — nothing
      // looser: generic words like "cuenta" or "error" also appear on the
      // login page itself, which used to make a rejected login look fine.
      // A refusal lands back on the login form with a modal, so poll for
      // either rather than wait out the full timeout.
      const logoutControl = page.locator(BNC_SELECTORS.logoutButton).first();
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (await logoutControl.isVisible().catch(() => false)) {
          this.logger.log('BNC login completed successfully');
          return 'ok';
        }
        const text = await page.locator('body').innerText().catch(() => '');
        if (BNC_ACTIVE_SESSION_TEXT.test(text)) {
          this.logger.error('BNC refused the login: a previous session is still open');
          return 'active_session';
        }
        await page.waitForTimeout(500);
      }
      await this.dumpPageState(page, 'login');
      return 'failed';
    } catch (error) {
      // The block page can also render after a step already timed out.
      if (await this.isFirewallBlock(page)) return 'ip_blocked';
      this.logger.error(`BNC login failed: ${(error as Error).message.split('\n')[0]}`);
      await this.dumpPageState(page, 'login');
      return 'failed';
    }
  }

  /**
   * BNC's firewall page ("Web Page Blocked!"). Logs its Event/Attack IDs
   * unredacted — they're the firewall's own incident numbers, not customer
   * data, and BNC needs them to find and lift the block.
   */
  private async isFirewallBlock(page: Page): Promise<boolean> {
    const title = await page.title().catch(() => '');
    const text = await page.locator('body').innerText().catch(() => '');
    if (!WAF_BLOCK_TEXT.test(title) && !WAF_BLOCK_TEXT.test(text)) return false;

    const field = (label: string) =>
      new RegExp(`${label}:\\s*([^\\s]+)`, 'i').exec(text)?.[1] ?? 'unknown';
    this.logger.error(
      `BNC's firewall blocked this IP — client IP ${field('Client IP')}, ` +
        `event ID ${field('Event ID')}, attack ID ${field('Attack ID')} (quote these to BNC to get it lifted)`,
    );
    return true;
  }

  /**
   * Opens one of the "Movimientos" pages. The app's own menu items do no
   * more than `location.href = <url>`, so going there directly is the same
   * request. Returns `false` when BNC answered with its Cloudflare challenge
   * instead — that is reported, never solved.
   */
  private async openTransactionsPage(page: Page, url: string): Promise<boolean> {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    // The challenge page renders after the navigation commits; give it a
    // beat to show before deciding the real page is there.
    await page.waitForTimeout(2_000);
    if (await this.isBotChallenge(page)) {
      return false;
    }
    this.logger.log(`Transactions page loaded: ${new URL(url).pathname}`);
    return true;
  }

  /**
   * Yesterday's movements, best-effort: today's page already answered the
   * question for almost every payment, so a failure here only logs.
   */
  private async scrapePreviousDay(page: Page): Promise<RawTransaction[]> {
    try {
      if (!(await this.openTransactionsPage(page, BNC_PREVIOUS_DAY_URL))) {
        this.logger.warn('BNC challenged "Día Anterior" — continuing with today\'s movements only');
        await page.goBack({ waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => undefined);
        return [];
      }
      return await this.scrapeTransactions(page);
    } catch (error) {
      this.logger.warn(
        `BNC "Día Anterior" unavailable — continuing with today's movements only: ${(error as Error).message.split('\n')[0]}`,
      );
      return [];
    }
  }

  private async isBotChallenge(page: Page): Promise<boolean> {
    const text = await page.locator('body').innerText().catch(() => '');
    return BOT_CHALLENGE_TEXT.test(text);
  }

  private async scrapeTransactions(page: Page): Promise<RawTransaction[]> {
    const transactions: RawTransaction[] = [];
    try {
      this.logger.log('Scraping transactions from table');

      await this.selectBolivaresAccount(page);

      const aceptarButton = page.locator(BNC_SELECTORS.aceptarButton).first();
      await aceptarButton.waitFor({ state: 'visible', timeout: 10_000 });
      await this.clickOrDomClick(aceptarButton, 'Aceptar');
      this.logger.log("Clicked 'Aceptar' button");

      await page.locator(BNC_SELECTORS.transactionsTable).first().waitFor({
        state: 'visible',
        timeout: 10_000,
      });
      this.logger.log('Transactions table loaded');
      await page.waitForTimeout(2_000); // let all rows finish rendering

      const paging = await this.showAllRows(page);
      if (paging === null) {
        // No DataTables API to lean on: walk the pager instead.
        for (let pageIndex = 0; pageIndex < BNC_MAX_TABLE_PAGES; pageIndex++) {
          transactions.push(...(await this.parseVisibleRows(page)));
          const next = page.locator(BNC_SELECTORS.nextPageButton).first();
          if (pageIndex === BNC_MAX_TABLE_PAGES - 1 || (await next.count()) === 0) break;
          await this.clickOrDomClick(next, 'next page');
          await page.waitForTimeout(1_000);
        }
      } else {
        transactions.push(...(await this.parseVisibleRows(page)));
      }

      this.logger.log(`Scraped ${transactions.length} transactions`);
      return transactions;
    } catch (error) {
      // Per-row failures above stay non-fatal. Reaching here means the table
      // itself could not be read — "couldn't look", not "nothing there".
      const message = (error as Error).message.split('\n')[0];
      this.logger.error(`Transaction scraping failed: ${message}`);
      await this.dumpPageState(page, 'scrape');
      throw new ScraperUnavailableError('BNC', 'scrape_failed', `BNC scrape failed: ${message}`);
    }
  }

  /**
   * BNC's movements table is a DataTables grid paged 10 at a time, and only
   * the visible page is in the DOM: 2,318 of ~2,459 reads came back with
   * exactly 10 rows. That's only been safe because accounts are scraped
   * about once a minute — more than 10 movements (debits included) between
   * two scrapes and the oldest credits were never seen. Ask DataTables to
   * draw everything on one page instead.
   *
   * Returns `null` when the page has no DataTables API to ask, so the caller
   * falls back to clicking through the pager.
   */
  private async showAllRows(page: Page): Promise<{ total: number; pages: number } | null> {
    const info = await page
      .evaluate(() => {
        type DataTable = {
          page: { info(): { recordsDisplay: number; pages: number }; len(n: number): DataTable };
          draw(paging?: boolean): DataTable;
        };
        type JQuery = ((selector: string) => { DataTable(): DataTable }) & {
          fn?: { dataTable?: { isDataTable(selector: string): boolean } };
        };
        const jq = (window as unknown as { jQuery?: JQuery }).jQuery;
        // `.DataTable()` on a table that isn't one yet would *create* one, so
        // only ever ask a table DataTables already owns.
        if (!jq?.fn?.dataTable?.isDataTable('#Tbl_Transactions')) return null;
        const table = jq('#Tbl_Transactions').DataTable();
        const before = table.page.info();
        if (before.pages > 1) table.page.len(-1).draw(false);
        return { total: before.recordsDisplay, pages: before.pages };
      })
      .catch(() => null);

    if (info === null) {
      this.logger.warn('BNC table has no DataTables API — paging through it instead');
      return null;
    }
    this.logger.log(`BNC table reports recordsTotal=${info.total} across ${info.pages} page(s)`);

    if (info.pages > 1) {
      // A server-side table redraws asynchronously; wait for the rows to land.
      const rows = page.locator(BNC_SELECTORS.transactionRows);
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && (await rows.count()) < info.total) {
        await page.waitForTimeout(300);
      }
    }
    return info;
  }

  /** Credits on the table page currently drawn. Per-row failures only log. */
  private async parseVisibleRows(page: Page): Promise<RawTransaction[]> {
    const transactions: RawTransaction[] = [];
    const rows = page.locator(BNC_SELECTORS.transactionRows);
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
    return transactions;
  }

  private async logout(page: Page): Promise<void> {
    try {
      this.logger.log('Attempting to logout from BNC');

      // The challenge page has no "Salir"; the Welcome page behind it still
      // holds a live session, so step back to it rather than leave it open.
      if (await this.isBotChallenge(page)) {
        await page.goBack({ waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => undefined);
      }

      const logoutButton = page.locator(BNC_SELECTORS.logoutButton).first();
      await logoutButton.waitFor({ state: 'visible', timeout: 10_000 });
      await this.clickOrDomClick(logoutButton, 'Salir');
      this.logger.log('Clicked logout button');

      const confirmButton = page.locator(BNC_SELECTORS.confirmLogoutYes).first();
      await confirmButton.waitFor({ state: 'visible', timeout: 10_000 });
      await this.clickOrDomClick(confirmButton, 'confirm logout');
      this.logger.log('Confirmed logout');

      // Only BNC's own "Sesión Finalizada" page proves the session ended —
      // the old check accepted any bncenlinea URL, i.e. every page.
      await page.waitForURL(BNC_LOGGED_OUT_URL, { timeout: 15_000 }).catch(() => undefined);
      const text = await page.locator('body').innerText().catch(() => '');
      if (!BNC_LOGGED_OUT_URL.test(page.url()) && !BNC_LOGGED_OUT_TEXT.test(text)) {
        throw new Error(`no logout confirmation (url=${page.url()})`);
      }
      this.logger.log('Logout successful');
    } catch (error) {
      // Non-fatal (the transactions were already scraped) but never silent:
      // an unclosed session is what refuses the *next* login, and that
      // symptom surfaces far from its cause.
      this.logger.error(
        `Failed to logout — BNC session may stay open: ${(error as Error).message.split('\n')[0]}`,
      );
      await this.dumpPageState(page, 'logout');
    }
  }

  /**
   * In production (remote browserless) something covered the page: the
   * "Aceptar" and "Salir" controls were visible yet every click timed out
   * for 30s — which also left the session open. Locally the same clicks
   * went through. Try a real click briefly, name whatever intercepts it
   * (Playwright reports that in the call log), then click through the DOM,
   * which no overlay can block — the same fallback BdvScraper uses.
   */
  private async clickOrDomClick(control: Locator, label: string): Promise<void> {
    try {
      await control.click({ timeout: 8_000 });
    } catch (error) {
      const blocker = (error as Error).message
        .split('\n')
        .find((line) => line.includes('intercepts pointer events'));
      this.logger.warn(
        `"${label}" click did not go through (${blocker?.trim() ?? (error as Error).message.split('\n')[0]}) — dispatching a direct DOM click`,
      );
      await control.evaluate((el) => {
        const target = (el.closest('button, a') ?? el) as HTMLElement;
        target.click();
      });
    }
  }

  /**
   * With several accounts (e.g. Bs + two USD ones) BNC leaves the movements
   * form's account picker on "-- Seleccione --" and refuses "Aceptar" with
   * "El Número de Cuenta es requerido", so the table never loads. Pick the
   * first bolívares account — the one Pago Móvil credits. A picker BNC
   * already filled (single-account users) is left alone.
   */
  private async selectBolivaresAccount(page: Page): Promise<void> {
    const picker = page.locator(BNC_SELECTORS.accountSelect).first();
    if ((await picker.count()) === 0) return;

    const chosen = await picker.evaluate((el) => {
      const select = el as HTMLSelectElement;
      const isPlaceholder = (o: HTMLOptionElement) => !o.value || /^\s*--/.test(o.text);
      const current = select.options[select.selectedIndex];
      if (current && !isPlaceholder(current)) return null;

      const bolivares = Array.from(select.options).find(
        (o) => !isPlaceholder(o) && !/usd|divisa|euro/i.test(o.text),
      );
      if (!bolivares) return null;

      select.value = bolivares.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      // Keep the bootstrap-select widget in sync with the native <select>.
      const jq = (window as unknown as { jQuery?: (el: Element) => { selectpicker?: (m: string) => void } }).jQuery;
      jq?.(select).selectpicker?.('refresh');
      return bolivares.text;
    });

    if (chosen) {
      // Only the account type ("Cta.Corriente ******"), never the holder's name.
      this.logger.log(`Selected account: ${this.redact(chosen.split(' - ')[0].trim())}`);
    }
  }

  /** Account numbers and balances stay out of the logs — see BdvScraper.redact. */
  private redact(text: string): string {
    return text.replace(/\d[\d.,]{3,}/g, '***');
  }

  private async dumpPageState(page: Page, step: string): Promise<void> {
    try {
      const title = await page.title().catch(() => '<unavailable>');
      const text = this.redact(
        ((await page.locator('body').innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim().slice(0, 600),
      );
      this.logger.warn(`[diag:${step}] url=${page.url()} title=${JSON.stringify(title)}`);
      this.logger.warn(`[diag:${step}] body=${JSON.stringify(text)}`);
    } catch (error) {
      this.logger.warn(`[diag:${step}] unavailable: ${(error as Error).message.split('\n')[0]}`);
    }
  }
}
