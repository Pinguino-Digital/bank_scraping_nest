import { AccountRecord, CreateAccountData } from './account.types';

/**
 * Abstract repository contract for account persistence. See
 * `users.repository.ts` for the rationale — same pattern, applied here so
 * the Supabase-specific code is confined to `accounts.supabase.repository.ts`.
 */
export abstract class AccountsRepository {
  abstract findAll(): Promise<AccountRecord[]>;
  abstract findByAccountName(accountName: string): Promise<AccountRecord | null>;
  abstract create(data: CreateAccountData): Promise<AccountRecord>;
}
