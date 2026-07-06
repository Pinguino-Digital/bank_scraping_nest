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
  /** Matches referencia ending with this value (parity with the original's `LIKE '%ref'`). */
  referenciaSuffix: string;
  dateRange: { start: Date; end: Date };
  used: boolean;
  /** Optional exact-amount check — narrows a short referenciaSuffix match. */
  monto?: number;
}
