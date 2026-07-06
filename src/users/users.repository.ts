import { CreateUserData, UserRecord } from './user.types';

/**
 * Abstract repository contract for user persistence.
 *
 * This is the seam the whole "easy to migrate off Supabase" requirement
 * hinges on: `UsersService` and `AuthGuard` depend only on this class, never
 * on `@supabase/supabase-js`. To move to another store, write a new class
 * implementing this interface and swap the `useClass` binding in
 * `users.module.ts` — no other file changes.
 */
export abstract class UsersRepository {
  abstract findAll(): Promise<UserRecord[]>;
  abstract findById(id: number): Promise<UserRecord | null>;
  abstract findByUsername(username: string): Promise<UserRecord | null>;
  abstract findByTokenHash(tokenHash: string): Promise<UserRecord | null>;
  abstract create(data: CreateUserData): Promise<UserRecord>;
}
