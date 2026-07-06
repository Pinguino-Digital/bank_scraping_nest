import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { UsersRepository } from './users.repository';
import { PasswordService } from './password.service';
import { CreateUserDto } from './dto/create-user.dto';
import { SafeUser, toSafeUser } from './user.types';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class UsersService implements OnModuleInit {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly passwordService: PasswordService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Port of `ensure_admin_users()`: seeds a single admin account from
   * TOKEN_ADMIN / ADMIN_EMAIL / ADMIN_PASSWORD on startup, idempotently.
   * Looked up by token hash (not id=1 like the original) since Supabase
   * identity columns don't guarantee a stable first id across environments.
   */
  async onModuleInit() {
    const adminToken = this.config.get<string>('TOKEN_ADMIN');
    const adminEmail = this.config.get<string>('ADMIN_EMAIL');
    const adminPassword = this.config.get<string>('ADMIN_PASSWORD');
    if (!adminToken || !adminEmail || !adminPassword) {
      this.logger.warn(
        'TOKEN_ADMIN/ADMIN_EMAIL/ADMIN_PASSWORD not fully set — skipping admin seed',
      );
      return;
    }

    const tokenHash = sha256(adminToken);
    const existing = await this.usersRepository.findByTokenHash(tokenHash);
    if (existing) {
      this.logger.log(`Admin user already present (id=${existing.id})`);
      return;
    }

    const passwordHash = await this.passwordService.hash(adminPassword);
    const created = await this.usersRepository.create({
      username: 'admin',
      email: adminEmail,
      passwordHash,
      tokenHash,
      admin: true,
      active: true,
    });
    this.logger.log(`Seeded admin user (id=${created.id})`);
  }

  async findAll(): Promise<SafeUser[]> {
    const users = await this.usersRepository.findAll();
    return users.map(toSafeUser);
  }

  async findById(id: number): Promise<SafeUser> {
    const user = await this.usersRepository.findById(id);
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return toSafeUser(user);
  }

  async create(dto: CreateUserDto): Promise<SafeUser> {
    const passwordHash = await this.passwordService.hash(dto.password);
    const tokenHash = sha256(dto.token);
    const created = await this.usersRepository.create({
      username: dto.username,
      email: dto.email,
      passwordHash,
      tokenHash,
      admin: dto.admin ?? false,
      active: dto.active ?? true,
    });
    return toSafeUser(created);
  }
}
