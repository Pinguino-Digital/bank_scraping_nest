import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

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
 */
@Injectable()
export class SupabaseService {
  private readonly logger = new Logger(SupabaseService.name);
  private readonly client: SupabaseClient;

  constructor(private readonly config: ConfigService) {
    const url = this.config.get<string>('SUPABASE_URL');
    const key = this.config.get<string>('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) {
      throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set');
    }

    this.client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    this.logger.log('Supabase client initialized');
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
}
