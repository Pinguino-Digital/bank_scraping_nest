import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AccountsService } from '../accounts/accounts.service';
import { TransactionsRepository } from '../transactions/transactions.repository';
import { ScraperFactory } from '../scrapers/scraper.factory';
import { AccountLockService } from '../scrapers/account-lock.service';
import { BankPauseService } from '../scrapers/bank-pause.service';
import { scrapeCooldownMs } from '../scrapers/scrapers.config';
import { mapRawTransactions } from '../transactions/transaction-mapper.util';
import { ScraperUnavailableError } from '../scrapers/scraper.errors';

const INTERVAL_NAME = 'bank-account-scraper';

/**
 * Port of `data_service/scheduler.py` (`ScraperScheduler`), re-enabled per
 * request — the original had this fully wired up but commented out.
 *
 * Runs every `SCHEDULER_INTERVAL_SECONDS` (default 900s / 15min): fetches
 * every configured account and scrapes it for new transactions. Uses the
 * same `AccountLockService` as `/transaction/validate`, so a scheduled run
 * and an on-demand request for the same account never scrape concurrently.
 *
 * The interval is registered dynamically (not via `@Interval()`) because
 * its period is configurable at runtime through an env var.
 */
@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  private running = false;

  constructor(
    private readonly config: ConfigService,
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly accountsService: AccountsService,
    private readonly transactionsRepository: TransactionsRepository,
    private readonly scraperFactory: ScraperFactory,
    private readonly accountLock: AccountLockService,
    private readonly bankPause: BankPauseService,
  ) {}

  onModuleInit() {
    const enabled = this.config.get<string>('SCHEDULER_ENABLED') === 'true';
    if (!enabled) {
      this.logger.log('Scheduler disabled (SCHEDULER_ENABLED is not "true")');
      return;
    }

    const intervalSeconds = parseInt(
      this.config.get<string>('SCHEDULER_INTERVAL_SECONDS') ?? '900',
      10,
    );
    const interval = setInterval(() => this.runOnce(), intervalSeconds * 1000);
    this.schedulerRegistry.addInterval(INTERVAL_NAME, interval);
    this.logger.log(`Scheduler enabled — running every ${intervalSeconds}s`);
  }

  onModuleDestroy() {
    if (this.schedulerRegistry.doesExist('interval', INTERVAL_NAME)) {
      this.schedulerRegistry.deleteInterval(INTERVAL_NAME);
    }
  }

  private async runOnce(): Promise<void> {
    if (this.running) {
      this.logger.warn('Previous scheduler tick still running — skipping this tick');
      return;
    }
    this.running = true;

    try {
      const all = await this.accountsService.getAllDecrypted();
      // Accounts of a paused bank (IP block or outage) wait out the pause.
      const accounts = all.filter((account) => !this.bankPause.pausedFor(account.bank));
      const skipped = all.length - accounts.length;
      this.logger.log(
        `Scheduler tick: scraping ${accounts.length} account(s)` +
          (skipped > 0 ? ` (${skipped} skipped: bank paused)` : ''),
      );

      await Promise.all(
        accounts.map((account) =>
          this.accountLock
            .withCooldownLock(account.accountName, scrapeCooldownMs(account.bank), async () => {
              const scraper = this.scraperFactory.create(account);
              const raw = await scraper.scrapeAndReturn();
              this.bankPause.recordSuccess(account.bank);
              const parsed = mapRawTransactions(raw, account.bank, account.accountName);
              const saved = await this.transactionsRepository.bulkInsertIgnoringDuplicates(parsed);
              this.logger.log(`[${account.accountName}] saved ${saved} new transaction(s)`);
              await this.accountsService.recordScrapeOutcome(account.accountName, 'ok');
            })
            .catch(async (error) => {
              this.logger.error(
                `[${account.accountName}] scheduled scrape failed: ${(error as Error).message}`,
              );
              if (error instanceof ScraperUnavailableError) {
                await this.accountsService.recordScrapeOutcome(account.accountName, error.reason);
                this.bankPause.recordFailure(account.bank, account.accountName, error.reason);
                // Whatever was read before the failure is still real data.
                if (error.partialTransactions.length > 0) {
                  const parsed = mapRawTransactions(
                    error.partialTransactions,
                    account.bank,
                    account.accountName,
                  );
                  // Inside an interval callback a rejection here would go
                  // unhandled, so a failed save only logs.
                  await this.transactionsRepository
                    .bulkInsertIgnoringDuplicates(parsed)
                    .then((saved) =>
                      this.logger.log(
                        `[${account.accountName}] saved ${saved} new transaction(s) from a partial scrape`,
                      ),
                    )
                    .catch((saveError: Error) =>
                      this.logger.error(
                        `[${account.accountName}] could not save partial scrape: ${saveError.message}`,
                      ),
                    );
                }
              }
            }),
        ),
      );
    } finally {
      this.running = false;
    }
  }
}
