import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { chromium, Browser } from 'playwright-core';

/**
 * In production (BROWSER_WS_ENDPOINT set), connects to a remote,
 * already-running Chromium instance (e.g. browserless.io) instead of
 * launching a local browser — same approach the Python scrapers used with
 * `webdriver.Remote`. Keeps the Docker image thin (no bundled Chromium)
 * since the actual browser lives elsewhere.
 *
 * For local development, leave BROWSER_WS_ENDPOINT unset and this launches
 * a local Chromium instead (run `npx playwright install chromium` once).
 * Either way the caller just gets a `Browser` and calls `.close()` on it —
 * that works the same whether it was connected-to or launched.
 *
 * A fresh browser is obtained per scrape (mirrors the old `setup_driver` /
 * `driver.quit()` per-run lifecycle) rather than pooling, since scraping is
 * infrequent and short-lived; pooling can be added here later without
 * touching callers.
 */
@Injectable()
export class BrowserService {
  private readonly logger = new Logger(BrowserService.name);

  constructor(private readonly config: ConfigService) {}

  async connect(): Promise<Browser> {
    const endpoint = this.config.get<string>('BROWSER_WS_ENDPOINT');
    if (endpoint) {
      this.logger.log('Connecting to remote browser...');
      const browser = await chromium.connect(endpoint, { timeout: 30_000 });
      this.logger.log('Connected to remote browser');
      return browser;
    }

    this.logger.warn(
      'BROWSER_WS_ENDPOINT not set — launching a local Chromium (dev only). ' +
        'Run "npx playwright install chromium" if this fails with a missing-browser error.',
    );
    const headless = this.config.get<string>('HEADLESS_MODE') !== 'false';
    return chromium.launch({ headless });
  }
}
