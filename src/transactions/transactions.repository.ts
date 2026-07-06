import {
  CreateTransactionData,
  ListTransactionsFilter,
  TransactionRecord,
  ValidateTransactionQuery,
} from './transaction.types';

export abstract class TransactionsRepository {
  abstract findMany(filter: ListTransactionsFilter): Promise<TransactionRecord[]>;

  /** Single transaction lookup used by GET /transaction/validate. */
  abstract findOneForValidate(
    query: ValidateTransactionQuery,
  ): Promise<TransactionRecord | null>;

  abstract markUsed(id: number): Promise<void>;

  /**
   * Inserts new transactions, silently skipping ones that already exist
   * with the same (referencia, fecha) pair — equivalent to the original's
   * per-row existence check + IntegrityError swallow, but done as a single
   * upsert instead of N round-trips.
   */
  abstract bulkInsertIgnoringDuplicates(
    transactions: CreateTransactionData[],
  ): Promise<number>;
}
