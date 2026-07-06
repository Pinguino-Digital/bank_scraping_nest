import { BadRequestException, Injectable } from '@nestjs/common';
import { BrowserService } from './browser.service';
import { BdvScraper } from './bdv.scraper';
import { BncScraper } from './bnc.scraper';
import { IBankScraper } from './scraper.interface';
import { DecryptedAccount } from '../accounts/account.types';

/**
 * Maps an account's `bank` field to a scraper instance, mirroring the
 * `if account_info.get("bank") == "vzla" ... elif "bnc"` branch from
 * `transaction/routes.py`. For BNC, `username` holds the card number and
 * `ci` holds the online user ID (that's how BNC's login form is split).
 */
@Injectable()
export class ScraperFactory {
  constructor(private readonly browserService: BrowserService) {}

  create(account: DecryptedAccount): IBankScraper {
    switch (account.bank) {
      case 'vzla':
        return new BdvScraper(this.browserService, account.username, account.password);
      case 'bnc':
        if (!account.ci) {
          throw new BadRequestException(
            `Account '${account.accountName}' is missing 'ci' (required as BNC's user ID)`,
          );
        }
        return new BncScraper(this.browserService, account.username, account.ci, account.password);
      default:
        throw new BadRequestException(`Unsupported bank type: ${account.bank}`);
    }
  }
}
