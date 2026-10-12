export interface TransactionRecord {
  id: number;
  cuenta: string | null;
  accountName: string;
  fecha: string; // ISO timestamptz
  referencia: string;
  descripcion: string | null;
  tipo: string | null;
  monto: number;
  saldo: number | null;
  scrapedAt: string;
  used: boolean;
  /** Who consumed it (`used_by` on /transaction/validate); null for legacy or unlabelled claims. */
  usedBy: string | null;
}

export interface CreateTransactionData {
  cuenta: string | null;
  accountName: string;
  fecha: Date;
  referencia: string;
  descripcion: string | null;
  tipo: string | null;
  monto: number;
  saldo: number | null;
}

export interface ListTransactionsFilter {
  limit: number;
  offset: number;
  cuenta?: string;
  accountName?: string;
  /** Matches referencia ending with this value, same as ValidateTransactionQuery. */
  referencia?: string;
}

export interface ValidateTransactionQuery {
  /**
   * Restricts the match to one account's movements. Mandatory, not optional:
   * several projects' accounts share this table, and a 6-digit tail does
   * collide across them (two players hit it on 2026-09-17 alone). Without
   * this filter a lookup can return another account's transaction — already
   * used by that project — and the caller reads it as "this payment was
   * already claimed" for a payment it had never even seen.
   */
  accountName: string;
  /** Matches referencia ending with this value (parity with the original's `LIKE '%ref'`). */
  referenciaSuffix: string;
  /**
   * `referenciaSuffix` without its leading zeros, matched by *equality* as an
   * alternative. BNC drops them from short references (shows `91243` for a
   * receipt's `091243`), and `LIKE '%091243'` can never match that. Equality
   * — not a shorter LIKE — so `191243` doesn't start matching. Only set
   * when the suffix is all digits and actually starts with a zero.
   */
  referenciaUnpadded?: string;
  dateRange: { start: Date; end: Date };
  /**
   * Filters on the `used` flag when set. Left `undefined` on the payment
   * path so the row is found regardless of its used state — that's what
   * lets `validate()` tell "already used" apart from "doesn't exist" and
   * reject a re-use with 409 instead of an ambiguous 404 + wasted scrape.
   */
  used?: boolean;
  /** Optional exact-amount check — narrows a short referenciaSuffix match. */
  monto?: number;
}

/** Outcome of `markUsed`: whether this call flipped the flag, and the row as it now stands. */
export interface MarkUsedResult {
  claimed: boolean;
  record: TransactionRecord;
}
