import { Module } from '@nestjs/common';
import { BrowserService } from './browser.service';
import { ScraperFactory } from './scraper.factory';
import { AccountLockService } from './account-lock.service';
import { BankPauseService } from './bank-pause.service';

@Module({
  providers: [BrowserService, ScraperFactory, AccountLockService, BankPauseService],
  exports: [ScraperFactory, AccountLockService, BankPauseService],
})
export class ScrapersModule {}
