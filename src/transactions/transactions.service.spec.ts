import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { TransactionsService, toUnpaddedReference } from './transactions.service';
import { AccountLockService, ScrapeCooldownException } from '../scrapers/account-lock.service';
import { BankPauseService } from '../scrapers/bank-pause.service';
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
      markUsed: jest.fn().mockImplementation(async (id: number, usedBy: string | null) => ({
        claimed: true,
        record: { id, used: true, usedBy, referencia: '007337070174' },
      })),
    };
    const accounts = {
      getDecryptedByName: jest.fn().mockResolvedValue({ bank: 'BDV', accountName: 'adrian-bdv' }),
      recordScrapeOutcome: jest.fn().mockResolvedValue(undefined),
    };
    const scrapeMock = jest.fn(scrape);
    const service = new TransactionsService(
      repository as never,
      accounts as never,
      { create: jest.fn().mockReturnValue({ scrapeAndReturn: scrapeMock }) } as never,
      new AccountLockService(),
      new BankPauseService(),
    );
    return { service, repository, accounts, scrape: scrapeMock };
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

  describe("when the bank's firewall blocks our IP", () => {
    const blocked = () =>
      Promise.reject(new ScraperUnavailableError('BNC', 'ip_blocked', "BNC's firewall blocked our IP"));

    function buildBlocked() {
      const built = build(blocked);
      built.accounts.getDecryptedByName.mockImplementation(async (accountName: string) => ({
        bank: accountName.startsWith('BNC') ? 'bnc' : 'vzla',
        accountName,
      }));
      return built;
    }

    it('flags it for manual review and persists it on the account', async () => {
      const { service, accounts } = buildBlocked();

      const error = (await service
        .validate({ ...(dto as object), account_name: 'BNC-PAOLA' } as never)
        .catch((e: unknown) => e)) as ServiceUnavailableException;

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(error.getResponse()).toMatchObject({ reason: 'ip_blocked', manual_review: true });
      expect(accounts.recordScrapeOutcome).toHaveBeenCalledWith('BNC-PAOLA', 'ip_blocked');
    });

    it("stops logging into any of the bank's accounts until the pause ends", async () => {
      const { service, scrape } = buildBlocked();
      await service.validate({ ...(dto as object), account_name: 'BNC-PAOLA' } as never).catch(() => undefined);

      const error = (await service
        .validate({ ...(dto as object), account_name: 'BNC-ALEXANDRA' } as never)
        .catch((e: unknown) => e)) as ServiceUnavailableException;

      expect(scrape).toHaveBeenCalledTimes(1);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(error.getResponse()).toMatchObject({
        reason: 'ip_blocked',
        manual_review: true,
        retryAfterSeconds: expect.any(Number),
      });
    });

    it('leaves other banks alone', async () => {
      const { service, scrape } = buildBlocked();
      await service.validate({ ...(dto as object), account_name: 'BNC-PAOLA' } as never).catch(() => undefined);
      scrape.mockResolvedValue([]);

      const error = await service.validate(dto).catch((e: unknown) => e);

      expect(scrape).toHaveBeenCalledTimes(2);
      expect(error).toBeInstanceOf(NotFoundException);
    });
  });

  describe('when part of the bank was read before the scrape failed', () => {
    const partial = [
      {
        cuenta: '0102',
        fechaRaw: '15-09-2026 10:00',
        referencia: '007337070174',
        descripcion: 'PAGO MOVIL',
        tipo: 'NC',
        montoRaw: '100,00',
        saldoRaw: '1.000,00',
      },
    ];
    const failure = () =>
      Promise.reject(new ScraperUnavailableError('BDV', 'scrape_failed', 'one account did not load', partial));

    function buildPartial() {
      const built = build(failure);
      built.accounts.getDecryptedByName.mockResolvedValue({ bank: 'vzla', accountName: 'adrian-bdv' });
      return built;
    }

    it('saves what was read and answers "found" when the payment is in it', async () => {
      const { service, repository } = buildPartial();
      repository.findOneForValidate
        .mockResolvedValueOnce(null)
        .mockResolvedValue({ id: 7, used: false, referencia: '007337070174' });

      const result = await service.validate({ ...(dto as object), set_used: true } as never);

      expect(result).toMatchObject({ success: true, data: { referencia: '007337070174', used: true } });
      expect(repository.bulkInsertIgnoringDuplicates).toHaveBeenCalledWith([
        expect.objectContaining({ referencia: '007337070174', accountName: 'adrian-bdv' }),
      ]);
      expect(repository.markUsed).toHaveBeenCalledWith(7, null);
    });

    it('still answers 503 when the payment is not in the part that was read', async () => {
      const { service, repository } = buildPartial();

      const error = (await service.validate(dto).catch((e: unknown) => e)) as ServiceUnavailableException;

      expect(repository.bulkInsertIgnoringDuplicates).toHaveBeenCalled();
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(error.getResponse()).toMatchObject({ reason: 'scrape_failed' });
    });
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

  it('offers the lookup an unpadded alternative for a zero-led reference', async () => {
    const { service, repository } = build(jest.fn(), { id: 1, used: false, referencia: '91243' });

    await service.validate({ ...(dto as object), reference: '091243' } as never);

    expect(repository.findOneForValidate).toHaveBeenCalledWith(
      expect.objectContaining({ referenciaSuffix: '091243', referenciaUnpadded: '91243' }),
    );
  });
});

describe('TransactionsService.validate — consuming a transaction', () => {
  const claim = {
    account_name: 'BNC-ALEXANDRA',
    reference: '132247',
    date: '2026-10-12',
    set_used: true,
    get_used: false,
    used_by: 'siembra:25200',
  };

  function build(found: unknown) {
    const repository = {
      findOneForValidate: jest.fn().mockResolvedValue(found),
      bulkInsertIgnoringDuplicates: jest.fn().mockResolvedValue(0),
      markUsed: jest.fn(),
    };
    const scrape = jest.fn();
    const service = new TransactionsService(
      repository as never,
      { getDecryptedByName: jest.fn(), recordScrapeOutcome: jest.fn() } as never,
      { create: jest.fn().mockReturnValue({ scrapeAndReturn: scrape }) } as never,
      new AccountLockService(),
      new BankPauseService(),
    );
    return { service, repository, scrape };
  }

  it('stamps the claimant on the transaction it consumes', async () => {
    const { service, repository } = build({ id: 7, used: false, usedBy: null, referencia: '7640132247' });
    repository.markUsed.mockResolvedValue({
      claimed: true,
      record: { id: 7, used: true, usedBy: 'siembra:25200', referencia: '7640132247' },
    });

    const result = await service.validate(claim as never);

    expect(repository.markUsed).toHaveBeenCalledWith(7, 'siembra:25200');
    expect(result).toMatchObject({ success: true, data: { used: true } });
  });

  it("answers 200 to the claimant's own retry after its first call was cut off", async () => {
    // 2026-10-12: the worker's call was reset at 30s, the scrape finished at
    // 50s and consumed the transaction, and the retry got a 409 — the
    // payment ended up used and never credited.
    const { service, repository, scrape } = build({
      id: 7,
      used: true,
      usedBy: 'siembra:25200',
      referencia: '7640132247',
    });

    const result = await service.validate(claim as never);

    expect(result).toMatchObject({ success: true, data: { referencia: '7640132247', used: true } });
    expect(repository.markUsed).not.toHaveBeenCalled();
    expect(scrape).not.toHaveBeenCalled();
  });

  it('still answers 409 to anyone else, even with a used_by of their own', async () => {
    const { service } = build({ id: 7, used: true, usedBy: 'siembra:25200', referencia: 'x' });

    await expect(
      service.validate({ ...claim, used_by: 'siembra:25201' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('never treats an unlabelled claim as a replay', async () => {
    const { service } = build({ id: 7, used: true, usedBy: null, referencia: 'x' });

    await expect(
      service.validate({ ...claim, used_by: undefined } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a lookup that does not consume never replays, even with the same used_by', async () => {
    const { service } = build({ id: 7, used: true, usedBy: 'siembra:25200', referencia: 'x' });

    await expect(
      service.validate({ ...claim, set_used: false } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 409 when a concurrent claim consumes it first', async () => {
    const { service, repository } = build({ id: 7, used: false, usedBy: null, referencia: 'x' });
    repository.markUsed.mockResolvedValue({
      claimed: false,
      record: { id: 7, used: true, usedBy: 'juegoculebrita:99', referencia: 'x' },
    });

    await expect(service.validate(claim as never)).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 200 when the concurrent claim that won was its own', async () => {
    const { service, repository } = build({ id: 7, used: false, usedBy: null, referencia: 'x' });
    repository.markUsed.mockResolvedValue({
      claimed: false,
      record: { id: 7, used: true, usedBy: 'siembra:25200', referencia: 'x' },
    });

    await expect(service.validate(claim as never)).resolves.toMatchObject({ success: true });
  });
});

describe('toUnpaddedReference', () => {
  // BNC shows `91243` for a receipt's `091243`; LIKE '%091243' never matches it.
  it('drops leading zeros from a zero-led numeric suffix', () => {
    expect(toUnpaddedReference('091243')).toBe('91243');
    expect(toUnpaddedReference('004673')).toBe('4673');
  });

  it('adds nothing when there is no leading zero to drop', () => {
    expect(toUnpaddedReference('123456')).toBeUndefined();
  });

  it('never yields an empty match for an all-zero suffix', () => {
    expect(toUnpaddedReference('000000')).toBeUndefined();
  });

  it('keeps anything but digits out of the PostgREST filter string', () => {
    expect(toUnpaddedReference('0,used.eq.true')).toBeUndefined();
  });
});
