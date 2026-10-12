import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { SupabaseService } from '../database/supabase.service';
import { TransactionsRepository } from './transactions.repository';
import {
  CreateTransactionData,
  ListTransactionsFilter,
  MarkUsedResult,
  TransactionRecord,
  ValidateTransactionQuery,
} from './transaction.types';

const TABLE = 'transactions';

interface TransactionRow {
  id: number;
  cuenta: string | null;
  account_name: string;
  fecha: string;
  referencia: string;
  descripcion: string | null;
  tipo: string | null;
  monto: string; // numeric columns come back as strings over PostgREST
  saldo: string | null;
  scraped_at: string;
  used: boolean;
  used_by: string | null;
}

function toRecord(row: TransactionRow): TransactionRecord {
  return {
    id: row.id,
    cuenta: row.cuenta,
    accountName: row.account_name,
    fecha: row.fecha,
    referencia: row.referencia,
    descripcion: row.descripcion,
    tipo: row.tipo,
    monto: Number(row.monto),
    saldo: row.saldo === null ? null : Number(row.saldo),
    scrapedAt: row.scraped_at,
    used: row.used,
    usedBy: row.used_by ?? null,
  };
}

@Injectable()
export class TransactionsSupabaseRepository extends TransactionsRepository {
  constructor(private readonly supabase: SupabaseService) {
    super();
  }

  async findMany(filter: ListTransactionsFilter): Promise<TransactionRecord[]> {
    let query = this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .order('scraped_at', { ascending: false })
      .range(filter.offset, filter.offset + filter.limit - 1);

    if (filter.cuenta) {
      query = query.eq('cuenta', filter.cuenta);
    }
    if (filter.accountName) {
      query = query.eq('account_name', filter.accountName);
    }
    if (filter.referencia) {
      query = query.like('referencia', `%${filter.referencia}`);
    }

    const { data, error } = await query;
    if (error) {
      throw new InternalServerErrorException(
        `Error retrieving transactions: ${error.message}`,
      );
    }
    return (data as TransactionRow[]).map(toRecord);
  }

  async findOneForValidate(
    query: ValidateTransactionQuery,
  ): Promise<TransactionRecord | null> {
    let dbQuery = this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .eq('account_name', query.accountName);

    // Only set when the suffix is all digits (see toUnpaddedReference), so
    // both values are safe to splice into the filter string.
    dbQuery = query.referenciaUnpadded
      ? dbQuery.or(
          `referencia.like.%${query.referenciaSuffix},referencia.eq.${query.referenciaUnpadded}`,
        )
      : dbQuery.like('referencia', `%${query.referenciaSuffix}`);

    dbQuery = dbQuery
      .gte('fecha', query.dateRange.start.toISOString())
      .lte('fecha', query.dateRange.end.toISOString());

    if (query.used !== undefined) {
      dbQuery = dbQuery.eq('used', query.used);
    }
    if (query.monto !== undefined) {
      dbQuery = dbQuery.eq('monto', query.monto);
    }

    const { data, error } = await dbQuery.limit(1).maybeSingle();

    if (error) {
      throw new InternalServerErrorException(
        `Error validating transaction: ${error.message}`,
      );
    }
    return data ? toRecord(data as TransactionRow) : null;
  }

  async markUsed(id: number, usedBy: string | null): Promise<MarkUsedResult> {
    // `used = false` in the WHERE makes this a compare-and-set: of two
    // concurrent claims only one gets the row back.
    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .update({ used: true, used_by: usedBy })
      .eq('id', id)
      .eq('used', false)
      .select('*')
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException(
        `Error marking transaction ${id} as used: ${error.message}`,
      );
    }
    if (data) {
      return { claimed: true, record: toRecord(data as TransactionRow) };
    }

    const { data: current, error: readError } = await this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .eq('id', id)
      .single();

    if (readError) {
      throw new InternalServerErrorException(
        `Error reading transaction ${id} after a lost claim: ${readError.message}`,
      );
    }
    return { claimed: false, record: toRecord(current as TransactionRow) };
  }

  async bulkInsertIgnoringDuplicates(
    transactions: CreateTransactionData[],
  ): Promise<number> {
    if (transactions.length === 0) return 0;

    const rows = transactions.map((t) => ({
      cuenta: t.cuenta,
      account_name: t.accountName,
      fecha: t.fecha.toISOString(),
      referencia: t.referencia,
      descripcion: t.descripcion,
      tipo: t.tipo,
      monto: t.monto,
      saldo: t.saldo,
    }));

    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .upsert(rows, { onConflict: 'referencia,fecha', ignoreDuplicates: true })
      .select('id');

    if (error) {
      throw new InternalServerErrorException(
        `Error saving transactions: ${error.message}`,
      );
    }
    return (data as unknown[])?.length ?? 0;
  }
}
