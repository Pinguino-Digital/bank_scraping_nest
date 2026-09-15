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
  | 'scrape_failed';
