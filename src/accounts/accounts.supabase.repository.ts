import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { SupabaseService } from '../database/supabase.service';
import { AccountsRepository } from './accounts.repository';
import { AccountRecord, BankId, CreateAccountData, ScrapeStatusUpdate } from './account.types';

const TABLE = 'accounts';

interface AccountRow {
  id: number;
  bank: BankId;
  account_name: string;
  username_enc: string;
  password_enc: string;
  ci: string | null;
  created_at: string;
  last_scrape_status: string | null;
  last_scrape_at: string | null;
  needs_manual_review: boolean;
}

function toRecord(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    bank: row.bank,
    accountName: row.account_name,
    usernameEnc: row.username_enc,
    passwordEnc: row.password_enc,
    ci: row.ci,
    createdAt: row.created_at,
    lastScrapeStatus: row.last_scrape_status,
    lastScrapeAt: row.last_scrape_at,
    needsManualReview: row.needs_manual_review,
  };
}

@Injectable()
export class AccountsSupabaseRepository extends AccountsRepository {
  constructor(private readonly supabase: SupabaseService) {
    super();
  }

  async findAll(): Promise<AccountRecord[]> {
    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .order('id', { ascending: true });

    if (error) {
      throw new InternalServerErrorException(
        `Error listing accounts: ${error.message}`,
      );
    }
    return (data as AccountRow[]).map(toRecord);
  }

  async findByAccountName(accountName: string): Promise<AccountRecord | null> {
    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .eq('account_name', accountName)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException(
        `Error fetching account '${accountName}': ${error.message}`,
      );
    }
    return data ? toRecord(data as AccountRow) : null;
  }

  async create(data: CreateAccountData): Promise<AccountRecord> {
    const { data: row, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .insert({
        bank: data.bank,
        account_name: data.accountName,
        username_enc: data.usernameEnc,
        password_enc: data.passwordEnc,
        ci: data.ci,
      })
      .select('*')
      .single();

    if (error) {
      throw new InternalServerErrorException(
        `Error creating account: ${error.message}`,
      );
    }
    return toRecord(row as AccountRow);
  }

  async updateScrapeStatus(accountName: string, update: ScrapeStatusUpdate): Promise<void> {
    const { error } = await this.supabase
      .getClient()
      .from(TABLE)
      .update({
        last_scrape_status: update.status,
        last_scrape_at: new Date().toISOString(),
        needs_manual_review: update.needsManualReview,
      })
      .eq('account_name', accountName);

    if (error) {
      throw new InternalServerErrorException(
        `Error updating scrape status of '${accountName}': ${error.message}`,
      );
    }
  }
}
