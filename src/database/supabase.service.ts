import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { createResilientFetch } from './resilient-fetch';

/**
 * Thin wrapper around the Supabase JS client, isolated behind its own
 * service so it is the *only* place `@supabase/supabase-js` is imported
 * outside of the `*.supabase.repository.ts` files. Repositories depend on
 * this, not the other way around — swapping persistence later means
 * deleting this file and the Supabase repository implementations, nothing
 * else in the app.
 *
 * Uses the service_role key: this API is a trusted backend and talks to
 * Postgres directly, bypassing RLS (RLS stays on to protect against any
 * other, less trusted, access path to the same project).
 *
 * Client is built in the constructor, not `onModuleInit`: other services
 * (e.g. `UsersService.onModuleInit` seeding the admin user) call
 * `getClient()` from their own `onModuleInit`, and Nest doesn't guarantee
 * hook ordering across modules that only share a `@Global()` provider —
 * only constructor-time DI order is guaranteed.
 *
 * Resilience: the client is built with a custom `fetch` (see
 * `resilient-fetch.ts`) that gives every Supabase call a hard timeout and
 * retries idempotent reads on a fresh connection. On top of that, a watchdog
 * counts *consecutive* network-layer failures and, once they cross a
 * threshold, exits the process so Railway's `restartPolicyType: ON_FAILURE`
 * restarts the container with a fresh undici pool and DNS. This is the
 * mechanism that would have auto-recovered the 2026-08-16 incident, where a
 * poisoned connection pool made every `findByTokenHash` hang ~48s and 500 for
 * ~10h until a manual redeploy — pushing every recharge to manual review.
 */
@Injectable()
export class SupabaseService {
  private readonly logger = new Logger(SupabaseService.name);
  private readonly client: SupabaseClient;

  private consecutiveNetworkFailures = 0;
  private readonly watchdogEnabled: boolean;
  private readonly watchdogThreshold: number;

  constructor(private readonly config: ConfigService) {
    const url = this.config.get<string>('SUPABASE_URL');
    const key = this.config.get<string>('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) {
      throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set');
    }

    const timeoutMs = this.numberEnv('SUPABASE_FETCH_TIMEOUT_MS', 8000);
    const maxRetries = this.numberEnv('SUPABASE_FETCH_MAX_RETRIES', 2);
    this.watchdogEnabled =
      (this.config.get<string>('SUPABASE_WATCHDOG_ENABLED') ?? 'true') !==
      'false';
    this.watchdogThreshold = this.numberEnv('SUPABASE_WATCHDOG_THRESHOLD', 15);

    const resilientFetch = createResilientFetch({
      timeoutMs,
      maxRetries,
      retryBaseDelayMs: 300,
      onOutcome: (ok, isNetworkError) => this.recordOutcome(ok, isNetworkError),
      log: (message) => this.logger.warn(message),
    });

    this.client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: resilientFetch },
    });
    this.logger.log(
      `Supabase client initialized (timeout=${timeoutMs}ms retries=${maxRetries} ` +
        `watchdog=${this.watchdogEnabled ? `on@${this.watchdogThreshold}` : 'off'})`,
    );
  }

  getClient(): SupabaseClient {
    return this.client;
  }

  /** Used by GET /health to confirm connectivity to Postgres. */
  async ping(): Promise<boolean> {
    const { error } = await this.client
      .from('users')
      .select('id', { count: 'exact', head: true });
    if (error) {
      this.logger.error(`Health check query failed: ${error.message}`);
      return false;
    }
    return true;
  }

  /**
   * Watchdog: a successful call (even one that returns an HTTP error status)
   * resets the counter; only *network-layer* failures accumulate. Once
   * `watchdogThreshold` consecutive network failures pile up — i.e. Supabase
   * has been unreachable from this process for a sustained stretch that the
   * per-request timeout+retry could not shake off — exit so Railway restarts
   * the container with a fresh connection pool and DNS resolution.
   */
  private recordOutcome(ok: boolean, isNetworkError: boolean): void {
    if (ok || !isNetworkError) {
      if (this.consecutiveNetworkFailures > 0) {
        this.logger.log(
          `Supabase connectivity recovered after ${this.consecutiveNetworkFailures} consecutive network failure(s)`,
        );
      }
      this.consecutiveNetworkFailures = 0;
      return;
    }

    this.consecutiveNetworkFailures += 1;
    this.logger.error(
      `Supabase network failure #${this.consecutiveNetworkFailures}` +
        (this.watchdogEnabled ? ` (restart at ${this.watchdogThreshold})` : ''),
    );

    if (
      this.watchdogEnabled &&
      this.consecutiveNetworkFailures >= this.watchdogThreshold
    ) {
      this.logger.error(
        `Supabase unreachable for ${this.consecutiveNetworkFailures} consecutive calls — ` +
          `exiting so the platform restarts with a fresh connection pool.`,
      );
      // ON_FAILURE restart policy in railway.json turns this into a self-heal.
      // Give the log a tick to flush before the process dies.
      setTimeout(() => process.exit(1), 100);
    }
  }

  private numberEnv(name: string, fallback: number): number {
    const raw = this.config.get<string>(name);
    if (raw === undefined || raw === null || raw === '') return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }
}
