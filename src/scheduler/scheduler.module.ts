import { Module } from '@nestjs/common';
import { SchedulerService } from './scheduler.service';
import { AccountsModule } from '../accounts/accounts.module';
import { TransactionsModule } from '../transactions/transactions.module';
import { ScrapersModule } from '../scrapers/scrapers.module';

@Module({
  imports: [AccountsModule, TransactionsModule, ScrapersModule],
  providers: [SchedulerService],
})
export class SchedulerModule {}
