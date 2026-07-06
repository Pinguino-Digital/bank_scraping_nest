import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

/** Thrown by `withCooldownLock` when an account was scraped too recently. */
export class ScrapeCooldownException extends HttpException {
  constructor(accountName: string, retryAfterSeconds: number) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: `Account '${accountName}' was scraped recently — try again in ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/**
 * Keyed async mutex — Node equivalent of the original's module-level
 * `account_locks: dict[username -> asyncio.Lock]`. Serializes scraping runs
 * for the *same* account (so two concurrent requests don't scrape it
 * twice) while letting different accounts scrape fully in parallel.
 *
 * Shared between `TransactionsService.validate()` and the scheduler so a
 * scheduled run and an on-demand `/transaction/validate` never race on the
 * same account's browser session.
 */
@Injectable()
export class AccountLockService {
  private readonly queue = new Map<string, Promise<unknown>>();
  private readonly lastScrapedAt = new Map<string, number>();

  async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queue.get(key) ?? Promise.resolve();
    // Chain onto the previous run regardless of whether it succeeded or
    // failed, so one bad scrape doesn't wedge the queue for this account.
    const next = previous.catch(() => undefined).then(fn);
    // Store a version that never rejects as the new tail — only used to
    // sequence future callers, never awaited by the caller directly.
    this.queue.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  /**
   * Like `withLock`, but also enforces a minimum interval between scrapes of
   * the *same* account — real bank sessions shouldn't be hit with
   * back-to-back logins. Throws `ScrapeCooldownException` (429) instead of
   * scraping again if `cooldownMs` hasn't elapsed since the last attempt.
   * The cooldown clock starts at the beginning of a scrape, not its end, so
   * a slow/failed scrape still blocks immediate retries.
   */
  async withCooldownLock<T>(key: string, cooldownMs: number, fn: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const last = this.lastScrapedAt.get(key);
    if (last !== undefined && now - last < cooldownMs) {
      throw new ScrapeCooldownException(key, Math.ceil((cooldownMs - (now - last)) / 1000));
    }
    this.lastScrapedAt.set(key, now);
    return this.withLock(key, fn);
  }
}
