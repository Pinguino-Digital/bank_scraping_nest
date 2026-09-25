export type BankId = 'vzla' | 'bnc';

export interface AccountRecord {
  id: number;
  bank: BankId;
  accountName: string;
  usernameEnc: string;
  passwordEnc: string;
  ci: string | null;
  createdAt: string;
  /** Outcome of the most recent scrape: `ok`, or a ScrapeFailureReason. Null until the first one. */
  lastScrapeStatus: string | null;
  lastScrapeAt: string | null;
  /**
   * Set when the last scrape failed in a way only a person can resolve (see
   * `requiresManualReview`) — platforms should validate this account's
   * payments by hand until a later scrape succeeds and clears it.
   */
  needsManualReview: boolean;
}

export interface ScrapeStatusUpdate {
  status: string;
  needsManualReview: boolean;
}

export interface CreateAccountData {
  bank: BankId;
  accountName: string;
  usernameEnc: string;
  passwordEnc: string;
  ci: string | null;
}

/** Credentials after decryption — what the scrapers actually consume. */
export interface DecryptedAccount {
  accountName: string;
  bank: BankId;
  username: string;
  password: string;
  ci: string | null;
}
