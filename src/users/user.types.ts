export interface UserRecord {
  id: number;
  username: string;
  email: string;
  passwordHash: string;
  tokenHash: string;
  admin: boolean;
  active: boolean;
  createdAt: string;
  lastLogin: string | null;
}

export type SafeUser = Omit<UserRecord, 'passwordHash' | 'tokenHash'>;

export interface CreateUserData {
  username: string;
  email: string;
  passwordHash: string;
  tokenHash: string;
  admin: boolean;
  active: boolean;
}

export function toSafeUser(user: UserRecord): SafeUser {
  const { passwordHash: _passwordHash, tokenHash: _tokenHash, ...safe } = user;
  return safe;
}
