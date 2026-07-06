import { Module } from '@nestjs/common';
import { TransactionsController } from './transactions.controller';
import { TransactionsService } from './transactions.service';
import { TransactionsRepository } from './transactions.repository';
import { TransactionsSupabaseRepository } from './transactions.supabase.repository';
import { AccountsModule } from '../accounts/accounts.module';
import { ScrapersModule } from '../scrapers/scrapers.module';

@Module({
  imports: [AccountsModule, ScrapersModule],
  controllers: [TransactionsController],
  providers: [
    TransactionsService,
    { provide: TransactionsRepository, useClass: TransactionsSupabaseRepository },
  ],
  exports: [TransactionsService, TransactionsRepository],
})
export class TransactionsModule {}
