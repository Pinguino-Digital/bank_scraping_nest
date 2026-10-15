import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { TransactionsRepository } from './transactions.repository';
import { ListTransactionsDto } from './dto/list-transactions.dto';
import { ValidateTransactionDto } from './dto/validate-transaction.dto';
import { AccountsService } from '../accounts/accounts.service';
import { ScraperFactory } from '../scrapers/scraper.factory';
import { AccountLockService } from '../scrapers/account-lock.service';
import { BankPauseService } from '../scrapers/bank-pause.service';
import {
  ScrapeFailureReason,
  ScraperUnavailableError,
  requiresManualReview,
} from '../scrapers/scraper.errors';
import { parseQueryDateToDayRange } from '../scrapers/date.util';
import { scrapeCooldownMs } from '../scrapers/scrapers.config';
import { mapRawTransactions } from './transaction-mapper.util';
import { TransactionRecord, ValidateTransactionQuery } from './transaction.types';

// The receiving bank's internal reference for a transfer often differs from
// the one shown on the payer's own receipt — in practice only the trailing
// digits line up (e.g. an interbank Pago Móvil ref vs. BDV's own reference
// for the same movement). Match on the tail only, always scoped to the
// requested account (several projects share this table and a 6-digit tail
// collides across them), optionally narrowed further by an exact `monto`
// check (see ValidateTransactionDto).
const REFERENCE_SUFFIX_LENGTH = 6;

function toReferenceSuffix(reference: string): string {
  return reference.length > REFERENCE_SUFFIX_LENGTH
    ? reference.slice(-REFERENCE_SUFFIX_LENGTH)
    : reference;
}

/**
 * BNC drops leading zeros from short references (`91243` for a receipt's
 * `091243`) — see ValidateTransactionQuery.referenciaUnpadded. Digits only,
 * so nothing but a number ever reaches the PostgREST `or` filter.
 */
export function toUnpaddedReference(suffix: string): string | undefined {
  if (!/^0\d*$/.test(suffix)) return undefined;
  const unpadded = suffix.replace(/^0+/, '');
  return unpadded || undefined;
}

// A row committed by the scrape's upsert has occasionally been missed by the
// very next select against Supabase (observed ~100ms after the insert log
// line) — a transient read-after-write blip through Supavisor/PgBouncer
// rather than a matching-logic bug (the same query finds the row moments
// later). Retry briefly instead of failing the request outright.
const POST_SCRAPE_LOOKUP_RETRIES = 3;
const POST_SCRAPE_LOOKUP_DELAY_MS = 300;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toValidateData(t: TransactionRecord) {
  return {
    referencia: t.referencia,
    monto: t.monto,
    tipo_movimieto: t.tipo,
    descripcion: t.descripcion,
    fecha: t.fecha,
    used: t.used,
  };
}

function formatValidateResponse(t: TransactionRecord) {
  return { success: true, data: toValidateData(t) };
}

/** The used row was consumed by this same caller (see resolveMatch). Never true without a `used_by`. */
function isOwnClaim(t: TransactionRecord, dto: ValidateTransactionDto): boolean {
  return !!dto.set_used && !!dto.used_by && t.usedBy === dto.used_by;
}

/** The 503 for "couldn't look at the bank" — see validate(). */
function bankUnavailable(
  bank: string,
  reason: ScrapeFailureReason,
  retryAfterSeconds?: number,
): ServiceUnavailableException {
  // `manual_review` tells the platform a retry won't help: route this
  // payment to a person instead of looping on the endpoint.
  const manualReview = requiresManualReview(reason);
  return new ServiceUnavailableException({
    statusCode: HttpStatus.SERVICE_UNAVAILABLE,
    success: false,
    reason,
    manual_review: manualReview,
    ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
    message: manualReview
      ? `${bank} blocked the automated check (${reason}) — ` +
        'this transaction must be validated manually.'
      : `Could not reach ${bank} to check this transaction — ` +
        'its status is unknown, not confirmed absent. Retry shortly.',
  });
}

function alreadyUsed(t: TransactionRecord): ConflictException {
  return new ConflictException({
    success: false,
    reason: 'already_used',
    message: 'Transaction already used.',
    data: toValidateData(t),
  });
}

@Injectable()
export class TransactionsService {
  private readonly logger = new Logger(TransactionsService.name);

  constructor(
    private readonly transactionsRepository: TransactionsRepository,
    private readonly accountsService: AccountsService,
    private readonly scraperFactory: ScraperFactory,
    private readonly accountLock: AccountLockService,
    private readonly bankPause: BankPauseService,
  ) {}

  async list(dto: ListTransactionsDto): Promise<Omit<TransactionRecord, 'usedBy'>[]> {
    // Filtering happens in the query itself now, unlike the original which
    // fetched `limit` rows first and then filtered in Python (silently
    // shrinking the effective page size whenever a filter was applied).
    const records = await this.transactionsRepository.findMany({
      limit: dto.limit,
      offset: dto.offset,
      cuenta: dto.cuenta,
      accountName: dto.account_name,
      referencia: dto.referencia,
    });
    // `usedBy` is internal (see resolveMatch) — keep this response exactly
    // as the other projects that consume it have always seen it.
    return records.map(({ usedBy: _usedBy, ...record }) => record);
  }

  /**
   * Port of `GET /transaction/validate` (`transaction/routes.py`). Looks up
   * the transaction first; only scrapes the bank on a miss. The original
   * had a latent bug where the per-account lock key and the scraper
   * constructor args were read from mismatched dict keys — this version
   * uses `account_name` as the lock key and the decrypted credentials
   * directly, so there's no ambiguity.
   */
  async validate(dto: ValidateTransactionDto) {
    const dateRange = parseQueryDateToDayRange(dto.date);
    if (!dateRange) {
      throw new BadRequestException(
        `Invalid date '${dto.date}' — expected YYYY-MM-DD or DD/MM/YYYY`,
      );
    }

    const referenciaSuffix = toReferenceSuffix(dto.reference);

    // On the payment path (get_used=false) look up regardless of the `used`
    // flag so an already-claimed row is *found* — that lets us reject a
    // re-use with a clear 409 instead of the row being invisible and falling
    // through to an ambiguous 404 + a needless bank scrape. When the caller
    // explicitly wants an already-used row (get_used=true), keep filtering.
    const lookup: ValidateTransactionQuery = {
      accountName: dto.account_name,
      referenciaSuffix,
      referenciaUnpadded: toUnpaddedReference(referenciaSuffix),
      dateRange,
      used: dto.get_used ? true : undefined,
      monto: dto.monto,
    };

    const existing = await this.transactionsRepository.findOneForValidate(lookup);
    if (existing) {
      return this.resolveMatch(existing, dto);
    }

    // Not found — scrape the account (serialized per account_name so two
    // concurrent requests for the same account don't scrape twice at once).
    const account = await this.accountsService.getDecryptedByName(dto.account_name);

    // The bank blocked our IP or looks down (see BankPauseService): another
    // login would only fail the same way, or make it worse. Answer as that
    // failure did, without one.
    const pause = this.bankPause.pausedFor(account.bank);
    if (pause) {
      this.logger.warn(`Not scraping '${dto.account_name}': ${account.bank} is paused (${pause.reason})`);
      throw bankUnavailable(account.bank.toUpperCase(), pause.reason, Math.ceil(pause.remainingMs / 1000));
    }

    let newTransactionsSaved: number;
    try {
      newTransactionsSaved = await this.accountLock.withCooldownLock(
        dto.account_name,
        scrapeCooldownMs(account.bank),
        async () => {
          this.logger.log(`Scraping account '${dto.account_name}' (${account.bank}) on demand`);
          const scraper = this.scraperFactory.create(account);
          const raw = await scraper.scrapeAndReturn();
          this.bankPause.recordSuccess(account.bank);
          const parsed = mapRawTransactions(raw, account.bank, account.accountName);
          const saved = await this.transactionsRepository.bulkInsertIgnoringDuplicates(parsed);
          await this.accountsService.recordScrapeOutcome(dto.account_name, 'ok');
          return saved;
        },
      );
    } catch (error) {
      // A scrape that couldn't run is not evidence about the transaction.
      // Answering 404 here told callers "that payment doesn't exist" when
      // the truth was "the bank was unreachable" — opposite conclusions,
      // one retryable and one not. Anything else (e.g. the 429 cooldown)
      // is already a deliberate answer and propagates untouched.
      if (error instanceof ScraperUnavailableError) {
        await this.accountsService.recordScrapeOutcome(dto.account_name, error.reason);
        this.bankPause.recordFailure(account.bank, account.accountName, error.reason);

        // Part of the bank may still have been read (one account's modal
        // loaded, another's didn't). That part is real data: save it, and if
        // the payment is in it, the answer is "found" — a failure elsewhere
        // doesn't change that. Only its absence stays inconclusive.
        if (error.partialTransactions.length > 0) {
          const parsed = mapRawTransactions(error.partialTransactions, account.bank, account.accountName);
          const saved = await this.transactionsRepository.bulkInsertIgnoringDuplicates(parsed);
          this.logger.log(`Saved ${saved} new transaction(s) for '${dto.account_name}' from a partial scrape`);
          const found = await this.findAfterScrape(lookup);
          if (found) return this.resolveMatch(found, dto);
        }

        this.logger.error(
          `Scrape of '${dto.account_name}' failed (${error.reason}) — reporting 503: ${error.message}`,
        );
        throw bankUnavailable(error.bank, error.reason);
      }
      throw error;
    }
    this.logger.log(`Saved ${newTransactionsSaved} new transaction(s) for '${dto.account_name}'`);

    const afterScrape = await this.findAfterScrape(lookup);
    if (!afterScrape) {
      // Reached only when the scrape genuinely succeeded, so this now means
      // what it says: we looked, and the transaction is not there.
      throw new NotFoundException('Transaction not found after scraping.');
    }

    return this.resolveMatch(afterScrape, dto);
  }

  /** The lookup right after a scrape's insert — see POST_SCRAPE_LOOKUP_RETRIES. */
  private async findAfterScrape(lookup: ValidateTransactionQuery): Promise<TransactionRecord | null> {
    for (let attempt = 1; attempt <= POST_SCRAPE_LOOKUP_RETRIES; attempt++) {
      const found = await this.transactionsRepository.findOneForValidate(lookup);
      if (found) return found;
      if (attempt < POST_SCRAPE_LOOKUP_RETRIES) {
        this.logger.warn(
          `Transaction not visible yet after scraping '${lookup.accountName}' (attempt ${attempt}/${POST_SCRAPE_LOOKUP_RETRIES}) — retrying`,
        );
        await sleep(POST_SCRAPE_LOOKUP_DELAY_MS);
      }
    }
    return null;
  }

  /**
   * Turns a matched transaction into the endpoint's response, enforcing the
   * single-use rule that stops the same bank transaction from paying across
   * different projects: the `used` flag is global (one transaction, one use
   * system-wide), so on the payment path an already-used row is rejected
   * with 409 rather than silently re-validated.
   *
   * The one exception is the claim's own retry. A caller whose request was
   * cut off mid-scrape (connection reset, client timeout) never sees the 200,
   * but the scrape carries on and consumes the transaction anyway; its retry
   * then hit our own 409 and the payment was lost — used, never credited.
   * Passing the same `used_by` on the retry is how the caller proves the
   * claim was its own, and gets the 200 it missed.
   */
  private async resolveMatch(t: TransactionRecord, dto: ValidateTransactionDto) {
    // Payment path (get_used=false): if it's already used, it was claimed
    // before — possibly by another project. Reject with a distinct 409 so
    // the caller can show "ya utilizada" instead of confusing it with an
    // invalid/nonexistent reference (404).
    if (!dto.get_used && t.used) {
      if (isOwnClaim(t, dto)) return this.replayClaim(t);
      throw alreadyUsed(t);
    }

    if (dto.set_used && !t.used) {
      const { claimed, record } = await this.transactionsRepository.markUsed(t.id, dto.used_by ?? null);
      // Lost a race to a concurrent claim: same verdict as finding it used.
      if (!claimed) {
        if (isOwnClaim(record, dto)) return this.replayClaim(record);
        throw alreadyUsed(record);
      }
      return formatValidateResponse(record);
    }
    return formatValidateResponse(t);
  }

  private replayClaim(t: TransactionRecord) {
    this.logger.warn(`Transaction ${t.id} already claimed by '${t.usedBy}' — replaying the claim`);
    return formatValidateResponse(t);
  }
}
