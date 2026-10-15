import { RawTransaction } from './scraper.interface';

/**
 * Raised when a scrape could not *look* at the bank at all — a failed login,
 * an unreachable site, a session killed mid-flight.
 *
 * This is deliberately distinct from "the scrape worked and the transaction
 * isn't there": the two are opposite answers for a caller. "Not there" means
 * the payment wasn't made (or hasn't posted yet) and retrying is pointless;
 * "couldn't look" is an infrastructure fault and is worth retrying. Returning
 * an empty result set for both made them indistinguishable from outside, so
 * `/transaction/validate` answered 404 "not found" to what were really
 * outages. Scrapers throw this instead of returning `[]` on failure.
 */
export class ScraperUnavailableError extends Error {
  constructor(
    /** Bank code, e.g. `BDV` — used in the log line and the API message. */
    readonly bank: string,
    /** Machine-readable cause, surfaced to API callers for metrics. */
    readonly reason: ScrapeFailureReason,
    message: string,
    /**
     * What *was* read before the failure — e.g. one account's movements when
     * another account's modal never loaded. Not proof of absence (the failed
     * part may hold the payment), but proof of presence for whatever it does
     * contain, so callers save it and can still answer "found".
     */
    readonly partialTransactions: RawTransaction[] = [],
  ) {
    super(message);
    this.name = 'ScraperUnavailableError';
  }
}

export type ScrapeFailureReason =
  /** Credentials/site reachable but the login flow never completed. */
  | 'login_failed'
  /** BDV refused the login because a previous session is still open. */
  | 'active_session'
  /** Logged in, but the transaction table could not be read. */
  | 'scrape_failed'
  /**
   * The bank put an anti-bot challenge (e.g. Cloudflare's "Verifique que es
   * un ser humano") in front of the page. Deliberately not solved: it needs
   * a person, so retrying automatically will not clear it.
   */
  | 'bot_challenge'
  /**
   * The bank's firewall refused our IP outright ("Web Page Blocked!", seen on
   * BNC 2026-10-15). It covers every account of that bank at once and only
   * the bank can lift it, so scraping it is paused (see BankPauseService)
   * rather than retried.
   */
  | 'ip_blocked';

/**
 * Failures a retry will not fix — someone has to check the payment by hand
 * (and, for the account, look at why). Callers get `manual_review: true` on
 * the 503, and the account's persisted scrape status says the same.
 */
const MANUAL_REVIEW_REASONS: ReadonlySet<ScrapeFailureReason> = new Set(['bot_challenge', 'ip_blocked']);

export function requiresManualReview(reason: ScrapeFailureReason): boolean {
  return MANUAL_REVIEW_REASONS.has(reason);
}
