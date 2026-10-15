import { BankPauseService } from './bank-pause.service';

describe('BankPauseService', () => {
  const MIN = 60_000;

  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-10-15T16:06:00Z') }));
  afterEach(() => jest.useRealTimers());

  it('pauses a bank for 15 min once its firewall blocks our IP', () => {
    const pauses = new BankPauseService();
    pauses.recordFailure('bnc', 'ip_blocked');

    expect(pauses.pausedFor('bnc')).toEqual({ reason: 'ip_blocked', remainingMs: 15 * MIN });
    jest.advanceTimersByTime(15 * MIN);
    expect(pauses.pausedFor('bnc')).toBeNull();
  });

  it('tolerates a couple of failed logins before deciding the bank is down', () => {
    const pauses = new BankPauseService();
    pauses.recordFailure('bnc', 'login_failed');
    pauses.recordFailure('bnc', 'login_failed');

    expect(pauses.pausedFor('bnc')).toBeNull();
  });

  it('backs off longer with every failed probe during an outage, up to 15 min', () => {
    const pauses = new BankPauseService();
    const pauseAfterFailure = () => {
      pauses.recordFailure('bnc', 'login_failed');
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

  it('starts over once a login gets through', () => {
    const pauses = new BankPauseService();
    for (let i = 0; i < 4; i++) pauses.recordFailure('bnc', 'login_failed');
    pauses.recordSuccess('bnc');

    expect(pauses.pausedFor('bnc')).toBeNull();
    pauses.recordFailure('bnc', 'login_failed');
    pauses.recordFailure('bnc', 'login_failed');
    expect(pauses.pausedFor('bnc')).toBeNull();
  });

  it('never pauses BDV over failed logins — one bad credential must not stop every account', () => {
    const pauses = new BankPauseService();
    for (let i = 0; i < 10; i++) pauses.recordFailure('vzla', 'login_failed');

    expect(pauses.pausedFor('vzla')).toBeNull();
  });

  it('ignores per-account failures', () => {
    const pauses = new BankPauseService();
    for (let i = 0; i < 5; i++) pauses.recordFailure('bnc', 'active_session');

    expect(pauses.pausedFor('bnc')).toBeNull();
  });
});
