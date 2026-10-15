import { Injectable, Logger } from '@nestjs/common';
import { BankId } from '../accounts/account.types';
import { ScrapeFailureReason } from './scraper.errors';
import { BANK_BLOCK_PAUSE_MS } from './scrapers.config';

/**
 * Bank-wide circuit breaker. A firewall block (`ip_blocked`) refuses our IP
 * for every account of that bank at once, so a per-account cooldown doesn't
 * help: on 2026-10-15 BNC's block page answered a fresh login attempt every
 * ~30s for hours. Once a bank blocks us, nothing logs into it until the
 * pause ends; then a single scrape probes whether the block was lifted.
 *
 * Shared between `TransactionsService.validate()` and the scheduler, like
 * AccountLockService. In-memory: a restart forgets the pause, which costs
 * one probe.
 */
@Injectable()
export class BankPauseService {
  private readonly logger = new Logger(BankPauseService.name);
  private readonly pausedUntil = new Map<BankId, number>();

  /** Pauses the bank if the failure is one that covers all its accounts. */
  recordFailure(bank: BankId, reason: ScrapeFailureReason): void {
    if (reason !== 'ip_blocked') return;
    this.pausedUntil.set(bank, Date.now() + BANK_BLOCK_PAUSE_MS);
    this.logger.error(
      `${bank} blocked our IP — pausing all ${bank} scrapes for ${BANK_BLOCK_PAUSE_MS / 60_000} min`,
    );
  }

  /** Milliseconds left on the bank's pause, or 0 if it may be scraped. */
  remainingMs(bank: BankId): number {
    const until = this.pausedUntil.get(bank);
    if (until === undefined) return 0;
    const remaining = until - Date.now();
    if (remaining <= 0) {
      this.pausedUntil.delete(bank);
      return 0;
    }
    return remaining;
  }
}
