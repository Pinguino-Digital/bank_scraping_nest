import { Module } from '@nestjs/common';
import { BrowserService } from './browser.service';
import { ScraperFactory } from './scraper.factory';
import { AccountLockService } from './account-lock.service';

@Module({
  providers: [BrowserService, ScraperFactory, AccountLockService],
  exports: [ScraperFactory, AccountLockService],
})
export class ScrapersModule {}
