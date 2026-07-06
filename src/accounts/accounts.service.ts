import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountsRepository } from './accounts.repository';
import { CryptoService } from '../common/crypto/crypto.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { AccountRecord, DecryptedAccount } from './account.types';

@Injectable()
export class AccountsService {
  constructor(
    private readonly accountsRepository: AccountsRepository,
    private readonly crypto: CryptoService,
  ) {}

  async findAll(): Promise<Omit<AccountRecord, 'usernameEnc' | 'passwordEnc'>[]> {
    const accounts = await this.accountsRepository.findAll();
    return accounts.map(({ usernameEnc: _u, passwordEnc: _p, ...rest }) => rest);
  }

  async create(dto: CreateAccountDto): Promise<{ message: string; account_id: number }> {
    const existing = await this.accountsRepository.findByAccountName(dto.account_name);
    if (existing) {
      throw new BadRequestException(
        `Account '${dto.account_name}' already exists`,
      );
    }

    const created = await this.accountsRepository.create({
      bank: dto.bank,
      accountName: dto.account_name,
      usernameEnc: this.crypto.encrypt(dto.username),
      passwordEnc: this.crypto.encrypt(dto.password),
      ci: dto.ci ?? null,
    });

    return { message: 'Account created successfully', account_id: created.id };
  }

  /** Decrypted credentials for internal use by the scraping flow only. */
  async getDecryptedByName(accountName: string): Promise<DecryptedAccount> {
    const account = await this.accountsRepository.findByAccountName(accountName);
    if (!account) {
      throw new NotFoundException(
        `Account with account name '${accountName}' not found`,
      );
    }
    return {
      accountName: account.accountName,
      bank: account.bank,
      username: this.crypto.decrypt(account.usernameEnc),
      password: this.crypto.decrypt(account.passwordEnc),
      ci: account.ci,
    };
  }

  /** All accounts with decrypted credentials — used only by the scheduler. */
  async getAllDecrypted(): Promise<DecryptedAccount[]> {
    const accounts = await this.accountsRepository.findAll();
    return accounts.map((account) => ({
      accountName: account.accountName,
      bank: account.bank,
      username: this.crypto.decrypt(account.usernameEnc),
      password: this.crypto.decrypt(account.passwordEnc),
      ci: account.ci,
    }));
  }
}
