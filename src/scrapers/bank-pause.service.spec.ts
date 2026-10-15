import { BankPauseService } from './bank-pause.service';

describe('BankPauseService', () => {
  const MIN = 60_000;

  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-10-15T16:06:00Z') }));
  afterEach(() => jest.useRealTimers());

  it('pauses a bank for 15 min once its firewall blocks our IP', () => {
    const pauses = new BankPauseService();
    pauses.recordFailure('bnc', 'BNC-PAOLA', 'ip_blocked');

    expect(pauses.pausedFor('bnc')).toEqual({ reason: 'ip_blocked', remainingMs: 15 * MIN });
    jest.advanceTimersByTime(15 * MIN);
    expect(pauses.pausedFor('bnc')).toBeNull();
  });

  describe('BNC outages', () => {
    it('tolerates a couple of failed logins before deciding the bank is down', () => {
      const pauses = new BankPauseService();
      pauses.recordFailure('bnc', 'BNC-PAOLA', 'login_failed');
      pauses.recordFailure('bnc', 'BNC-ALEXANDRA', 'login_failed');

      expect(pauses.pausedFor('bnc')).toBeNull();
    });

    it('backs off longer with every failed probe, up to 15 min', () => {
      const pauses = new BankPauseService();
      const pauseAfterFailure = () => {
        pauses.recordFailure('bnc', 'BNC-PAOLA', 'login_failed');
        return pauses.pausedFor('bnc')?.remainingMs;
      };

      pauseAfterFailure();
      pauseAfterFailure();
      expect(pauseAfterFailure()).toBe(2 * MIN);
      expect(pauseAfterFailure()).toBe(4 * MIN);
      expect(pauseAfterFailure()).toBe(8 * MIN);
      expect(pauseAfterFailure()).toBe(15 * MIN);
      expect(pauseAfterFailure()).toBe(15 * MIN);
      expect(pauses.pausedFor('bnc')?.reason).toBe('login_failed');
    });

    it('starts over once a scrape gets through', () => {
      const pauses = new BankPauseService();
      for (let i = 0; i < 4; i++) pauses.recordFailure('bnc', 'BNC-PAOLA', 'login_failed');
      pauses.recordSuccess('bnc');

      expect(pauses.pausedFor('bnc')).toBeNull();
      pauses.recordFailure('bnc', 'BNC-PAOLA', 'login_failed');
      pauses.recordFailure('bnc', 'BNC-PAOLA', 'login_failed');
      expect(pauses.pausedFor('bnc')).toBeNull();
    });

    it('ignores per-account failures', () => {
      const pauses = new BankPauseService();
      for (let i = 0; i < 5; i++) pauses.recordFailure('bnc', 'BNC-PAOLA', 'active_session');

      expect(pauses.pausedFor('bnc')).toBeNull();
    });
  });

  describe('BDV outages', () => {
    it('pauses when the movements stop loading across accounts', () => {
      const pauses = new BankPauseService();
      pauses.recordFailure('vzla', 'VENEZUELA RAYMAR', 'scrape_failed');
      pauses.recordFailure('vzla', 'llave-bdv-4', 'scrape_failed');
      expect(pauses.pausedFor('vzla')).toBeNull();

      pauses.recordFailure('vzla', 'adrian-bdv', 'scrape_failed');
      expect(pauses.pausedFor('vzla')).toEqual({ reason: 'scrape_failed', remainingMs: 2 * MIN });
    });

    it('never pauses every account over one account failing — a changed password is not an outage', () => {
      const pauses = new BankPauseService();
      for (let i = 0; i < 10; i++) pauses.recordFailure('vzla', 'llave-bdv-4', 'login_failed');

      expect(pauses.pausedFor('vzla')).toBeNull();
    });

    it('pauses once that run spreads to a second account', () => {
      const pauses = new BankPauseService();
      for (let i = 0; i < 3; i++) pauses.recordFailure('vzla', 'llave-bdv-4', 'scrape_failed');
      pauses.recordFailure('vzla', 'adrian-bdv', 'scrape_failed');

      expect(pauses.pausedFor('vzla')?.remainingMs).toBe(4 * MIN);
    });

    it('ignores an active session — that is one account, not the bank', () => {
      const pauses = new BankPauseService();
      pauses.recordFailure('vzla', 'VENEZUELA RAYMAR', 'active_session');
      pauses.recordFailure('vzla', 'llave-bdv-4', 'active_session');
      pauses.recordFailure('vzla', 'adrian-bdv', 'active_session');

      expect(pauses.pausedFor('vzla')).toBeNull();
    });
  });
});
