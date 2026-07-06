export type BankId = 'vzla' | 'bnc';

export interface AccountRecord {
  id: number;
  bank: BankId;
  accountName: string;
  usernameEnc: string;
  passwordEnc: string;
  ci: string | null;
  createdAt: string;
}

export interface CreateAccountData {
  bank: BankId;
  accountName: string;
  usernameEnc: string;
  passwordEnc: string;
  ci: string | null;
}

/** Credentials after decryption — what the scrapers actually consume. */
export interface DecryptedAccount {
  accountName: string;
  bank: BankId;
  username: string;
  password: string;
  ci: string | null;
}
