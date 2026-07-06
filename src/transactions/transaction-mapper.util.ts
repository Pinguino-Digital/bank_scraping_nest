import { Logger } from '@nestjs/common';
import { RawTransaction } from '../scrapers/scraper.interface';
import { parseBdvDate, parseBncDate, parseVenezuelanAmount } from '../scrapers/date.util';
import { BankId } from '../accounts/account.types';
import { CreateTransactionData } from './transaction.types';

const logger = new Logger('TransactionMapper');

/**
 * Converts raw scraped rows into typed data ready for insertion, picking
 * the right date parser per bank. Shared by the on-demand `validate` flow
 * and the scheduler so both persist data identically.
 */
export function mapRawTransactions(
  raw: RawTransaction[],
  bank: BankId,
  accountName: string,
): CreateTransactionData[] {
  const parseDate = bank === 'vzla' ? parseBdvDate : parseBncDate;
  const result: CreateTransactionData[] = [];

  for (const tx of raw) {
    const fecha = parseDate(tx.fechaRaw);
    if (!fecha) {
      logger.warn(`Skipping transaction with unparseable date: '${tx.fechaRaw}'`);
      continue;
    }
    const monto = parseVenezuelanAmount(tx.montoRaw);
    if (Number.isNaN(monto)) {
      logger.warn(`Skipping transaction with unparseable amount: '${tx.montoRaw}'`);
      continue;
    }
    const saldoParsed = tx.saldoRaw ? parseVenezuelanAmount(tx.saldoRaw) : null;
    const saldo = saldoParsed !== null && Number.isNaN(saldoParsed) ? null : saldoParsed;

    result.push({
      cuenta: tx.cuenta ?? accountName,
      accountName,
      fecha,
      referencia: tx.referencia,
      descripcion: tx.descripcion,
      tipo: tx.tipo,
      monto,
      saldo,
    });
  }
  return result;
}
