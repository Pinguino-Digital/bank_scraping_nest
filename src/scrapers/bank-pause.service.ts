import { Injectable, Logger } from '@nestjs/common';
import { BankId } from '../accounts/account.types';
import { ScrapeFailureReason } from './scraper.errors';
import { BANK_BLOCK_PAUSE_MS, OUTAGE_BACKOFF } from './scrapers.config';

export interface BankPause {
  /** What the paused scrapes would most likely have failed with. */
  reason: ScrapeFailureReason;
  remainingMs: number;
}

/**
 * Bank-wide circuit breaker, for failures that hit every account of a bank
 * at once — a per-account cooldown doesn't help with those:
 *
 * - A firewall block (`ip_blocked`) refuses our IP outright: on 2026-10-15
 *   BNC's block page answered a fresh login attempt every ~30s for hours.
 * - An outage: that block followed a short BNC outage (16:06–16:08 UTC)
 *   during which callers kept retrying, so logins quadrupled right as the
 *   site came back. After OUTAGE_BACKOFF's threshold of consecutive failed
 *   logins the bank pauses, longer each time, until a login succeeds.
 *
 * While paused nothing logs into the bank; when the pause ends a single
 * scrape probes it. Shared between `TransactionsService.validate()` and the
 * scheduler, like AccountLockService. In-memory: a restart forgets the
 * pause, which costs one probe.
 */
@Injectable()
export class BankPauseService {
  private readonly logger = new Logger(BankPauseService.name);
  private readonly pauses = new Map<BankId, { until: number; reason: ScrapeFailureReason }>();
  private readonly consecutiveLoginFailures = new Map<BankId, number>();

  recordFailure(bank: BankId, reason: ScrapeFailureReason): void {
    if (reason === 'ip_blocked') {
      this.pause(bank, BANK_BLOCK_PAUSE_MS, reason, `${bank} blocked our IP`);
      return;
    }

    const backoff = OUTAGE_BACKOFF[bank];
    if (reason !== 'login_failed' || !backoff) return;

    const failures = (this.consecutiveLoginFailures.get(bank) ?? 0) + 1;
    this.consecutiveLoginFailures.set(bank, failures);
    if (failures < backoff.threshold) return;

    const ms = Math.min(backoff.baseMs * 2 ** (failures - backoff.threshold), backoff.maxMs);
    this.pause(bank, ms, reason, `${failures} ${bank} logins failed in a row — the bank looks down`);
  }

  /** A login got through: the bank is up, so the outage backoff starts over. */
  recordSuccess(bank: BankId): void {
    this.consecutiveLoginFailures.delete(bank);
    this.pauses.delete(bank);
  }

  /** The bank's current pause, or null if it may be scraped. */
  pausedFor(bank: BankId): BankPause | null {
    const pause = this.pauses.get(bank);
    if (!pause) return null;
    const remainingMs = pause.until - Date.now();
    if (remainingMs <= 0) {
      this.pauses.delete(bank);
      return null;
    }
    return { reason: pause.reason, remainingMs };
  }

  private pause(bank: BankId, ms: number, reason: ScrapeFailureReason, why: string): void {
    this.pauses.set(bank, { until: Date.now() + ms, reason });
    this.logger.error(`${why} — pausing all ${bank} scrapes for ${Math.round(ms / 1000)}s`);
  }
}
