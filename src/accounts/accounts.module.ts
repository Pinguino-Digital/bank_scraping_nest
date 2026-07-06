import { Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { AccountsRepository } from './accounts.repository';
import { AccountsSupabaseRepository } from './accounts.supabase.repository';

@Module({
  controllers: [AccountsController],
  providers: [
    AccountsService,
    { provide: AccountsRepository, useClass: AccountsSupabaseRepository },
  ],
  exports: [AccountsService],
})
export class AccountsModule {}
