import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { SupabaseService } from '../database/supabase.service';
import { UsersRepository } from './users.repository';
import { CreateUserData, UserRecord } from './user.types';

const TABLE = 'users';

interface UserRow {
  id: number;
  username: string;
  email: string;
  password_hash: string;
  token_hash: string;
  admin: boolean;
  active: boolean;
  created_at: string;
  last_login: string | null;
}

function toRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    passwordHash: row.password_hash,
    tokenHash: row.token_hash,
    admin: row.admin,
    active: row.active,
    createdAt: row.created_at,
    lastLogin: row.last_login,
  };
}

@Injectable()
export class UsersSupabaseRepository extends UsersRepository {
  constructor(private readonly supabase: SupabaseService) {
    super();
  }

  async findAll(): Promise<UserRecord[]> {
    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .order('id', { ascending: true });

    if (error) {
      throw new InternalServerErrorException(
        `Error listing users: ${error.message}`,
      );
    }
    return (data as UserRow[]).map(toRecord);
  }

  async findById(id: number): Promise<UserRecord | null> {
    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException(
        `Error fetching user ${id}: ${error.message}`,
      );
    }
    return data ? toRecord(data as UserRow) : null;
  }

  async findByUsername(username: string): Promise<UserRecord | null> {
    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .eq('username', username)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException(
        `Error fetching user by username: ${error.message}`,
      );
    }
    return data ? toRecord(data as UserRow) : null;
  }

  async findByTokenHash(tokenHash: string): Promise<UserRecord | null> {
    const { data, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException(
        `Error fetching user by token: ${error.message}`,
      );
    }
    return data ? toRecord(data as UserRow) : null;
  }

  async create(data: CreateUserData): Promise<UserRecord> {
    const { data: row, error } = await this.supabase
      .getClient()
      .from(TABLE)
      .insert({
        username: data.username,
        email: data.email,
        password_hash: data.passwordHash,
        token_hash: data.tokenHash,
        admin: data.admin,
        active: data.active,
      })
      .select('*')
      .single();

    if (error) {
      throw new InternalServerErrorException(
        `Error creating user: ${error.message}`,
      );
    }
    return toRecord(row as UserRow);
  }
}
