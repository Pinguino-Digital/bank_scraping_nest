import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { AccountLockService, ScrapeCooldownException } from '../scrapers/account-lock.service';
import { ScraperUnavailableError } from '../scrapers/scraper.errors';

/**
 * These pin down the distinction that `/transaction/validate` previously
 * collapsed: "I scraped and the transaction isn't there" (404, final) versus
 * "I never got to look" (503, retryable). They were indistinguishable from
 * outside, so a failed BDV login was reported to callers as a non-existent
 * payment.
 */
describe('TransactionsService.validate', () => {
  const dto = { account_name: 'adrian-bdv', reference: '007337070174', date: '2026-09-15' } as never;

  function build(scrape: () => Promise<unknown>, found: unknown = null) {
    const repository = {
      findOneForValidate: jest.fn().mockResolvedValue(found),
      bulkInsertIgnoringDuplicates: jest.fn().mockResolvedValue(0),
    };
    const accounts = {
      getDecryptedByName: jest.fn().mockResolvedValue({ bank: 'BDV', accountName: 'adrian-bdv' }),
      recordScrapeOutcome: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TransactionsService(
      repository as never,
      accounts as never,
      { create: jest.fn().mockReturnValue({ scrapeAndReturn: scrape }) } as never,
      new AccountLockService(),
    );
    return { service, repository, accounts };
  }

  it('reports a failed scrape as 503, not as a missing transaction', async () => {
    const { service } = build(() =>
      Promise.reject(new ScraperUnavailableError('BDV', 'login_failed', 'BDV login failed')),
    );

    const error = await service.validate(dto).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error).not.toBeInstanceOf(NotFoundException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      reason: 'login_failed',
      success: false,
    });
  });

  it('passes the failure reason through so callers can tell an active session apart', async () => {
    const { service } = build(() =>
      Promise.reject(new ScraperUnavailableError('BDV', 'active_session', 'still open')),
    );

    const error = (await service.validate(dto).catch((e: unknown) => e)) as ServiceUnavailableException;

    expect(error.getResponse()).toMatchObject({ reason: 'active_session' });
  });

  it('flags a bot challenge as needing manual review, and persists it on the account', async () => {
    const { service, accounts } = build(() =>
      Promise.reject(new ScraperUnavailableError('BNC', 'bot_challenge', 'cloudflare')),
    );

    const error = (await service.validate(dto).catch((e: unknown) => e)) as ServiceUnavailableException;

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getResponse()).toMatchObject({ reason: 'bot_challenge', manual_review: true });
    expect(accounts.recordScrapeOutcome).toHaveBeenCalledWith('adrian-bdv', 'bot_challenge');
  });

  it('keeps transient failures retryable — no manual review for a login failure', async () => {
    const { service } = build(() =>
      Promise.reject(new ScraperUnavailableError('BDV', 'login_failed', 'BDV login failed')),
    );

    const error = (await service.validate(dto).catch((e: unknown) => e)) as ServiceUnavailableException;

    expect(error.getResponse()).toMatchObject({ manual_review: false });
  });

  it('records a successful scrape so a previous manual-review flag is cleared', async () => {
    const { service, accounts } = build(() => Promise.resolve([]));

    await service.validate(dto).catch(() => undefined);

    expect(accounts.recordScrapeOutcome).toHaveBeenCalledWith('adrian-bdv', 'ok');
  });

  it('still reports 404 when the scrape succeeded and the transaction is genuinely absent', async () => {
    const { service } = build(() => Promise.resolve([]));

    const error = await service.validate(dto).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(NotFoundException);
  });

  it('leaves deliberate answers alone — a cooldown stays a 429, not a 503', async () => {
    const { service } = build(() => Promise.resolve([]));
    await service.validate(dto).catch(() => undefined); // arms the cooldown

    const error = await service.validate(dto).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ScrapeCooldownException);
    expect(error).not.toBeInstanceOf(ServiceUnavailableException);
  });

  it("scopes the lookup to the caller's account", async () => {
    // Accounts from several projects share the transactions table, so a bare
    // reference-tail match could hand back another account's movement —
    // already used over there — and turn a payment we never saw into a 409.
    const { service, repository } = build(() => Promise.resolve([]), {
      id: 1,
      used: false,
      referencia: 'x',
    });

    await service.validate(dto);

    expect(repository.findOneForValidate).toHaveBeenCalledWith(
      expect.objectContaining({ accountName: 'adrian-bdv' }),
    );
  });

  it('does not scrape at all when the transaction is already on record', async () => {
    const scrape = jest.fn();
    const { service } = build(scrape, { id: 1, used: true, referencia: 'x' });

    // Already-used rows are a 409, and reaching that verdict must not
    // require touching the bank.
    await expect(service.validate(dto)).rejects.toBeInstanceOf(ConflictException);
    expect(scrape).not.toHaveBeenCalled();
  });
});
