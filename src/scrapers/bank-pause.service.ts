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
 *   site came back. Once a run of failures meets the bank's OUTAGE_BACKOFF
 *   the bank pauses, longer each time, until a scrape succeeds.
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
  /** The bank's current run of outage-like failures, oldest first. */
  private readonly failureRuns = new Map<BankId, string[]>();

  recordFailure(bank: BankId, accountName: string, reason: ScrapeFailureReason): void {
    if (reason === 'ip_blocked') {
      this.pause(bank, BANK_BLOCK_PAUSE_MS, reason, `${bank} blocked our IP`);
      return;
    }

    const backoff = OUTAGE_BACKOFF[bank];
    if (!backoff?.reasons.has(reason)) return;

    const run = [...(this.failureRuns.get(bank) ?? []), accountName];
    this.failureRuns.set(bank, run);
    const accounts = new Set(run).size;
    if (run.length < backoff.threshold || accounts < backoff.minAccounts) return;

    // Doubles from the first failure that met the threshold on.
    const ms = Math.min(backoff.baseMs * 2 ** (run.length - backoff.threshold), backoff.maxMs);
    this.pause(
      bank,
      ms,
      reason,
      `${run.length} ${bank} scrapes failed in a row across ${accounts} account(s) — the bank looks down`,
    );
  }

  /** A scrape got through: the bank is up, so the outage backoff starts over. */
  recordSuccess(bank: BankId): void {
    this.failureRuns.delete(bank);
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
