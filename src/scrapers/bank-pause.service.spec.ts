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

  describe('BDV', () => {
    it('keeps scraping through an outage — its backoff is off for now', () => {
      const pauses = new BankPauseService();
      for (const account of ['VENEZUELA RAYMAR', 'llave-bdv-4', 'adrian-bdv', 'VENEZUELA RAYMAR']) {
        pauses.recordFailure('vzla', account, 'scrape_failed');
        pauses.recordFailure('vzla', account, 'login_failed');
      }

      expect(pauses.pausedFor('vzla')).toBeNull();
    });

    it('still pauses on a firewall block', () => {
      const pauses = new BankPauseService();
      pauses.recordFailure('vzla', 'adrian-bdv', 'ip_blocked');

      expect(pauses.pausedFor('vzla')?.reason).toBe('ip_blocked');
    });
  });
});
