import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { chromium, Browser, BrowserContext } from 'playwright-core';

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

  /**
   * A `newContext()` that looks less like a remote-datacenter bot to
   * anti-fraud/anti-bot WAFs (e.g. Radware, in front of BDV's site): the
   * browserless self-hosted image dropped its server-side stealth support,
   * so evasion has to happen client-side via context locale/headers plus
   * `navigator` patches applied before any page script runs.
   *
   * Hardened on 2026-10-15 after BNC's firewall (rule 20000051) began
   * blocking our automated Chromium while a plain fetch from the same host
   * passed — i.e. it fingerprints the browser, not the IP. The two biggest
   * tells it removes: the default `HeadlessChrome` token in the User-Agent
   * (replaced with a plain Chrome UA + matching `sec-ch-ua` client hints),
   * and WebGL reporting SwiftShader instead of a real GPU. Everything is
   * kept consistent with the backing browser's real platform (Linux) —
   * a fingerprint that contradicts itself is a stronger bot signal than an
   * unusual-but-coherent one. This does not touch the TLS/HTTP2 fingerprint,
   * which a connected Chromium can't change from here.
   */
  async createStealthContext(
    browser: Browser,
    viewport: { width: number; height: number } = { width: 1920, height: 1080 },
  ): Promise<BrowserContext> {
    // Derive the UA from the real engine version so the UA, the client-hint
    // headers and `navigator` all agree — a mismatch is itself detectable.
    const major = /\b(\d+)\./.exec(browser.version())?.[1] ?? '131';
    const userAgent =
      `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ` +
      `(KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;

    const context = await browser.newContext({
      viewport,
      locale: 'es-VE',
      timezoneId: 'America/Caracas',
      userAgent,
      extraHTTPHeaders: {
        'Accept-Language': 'es-VE,es;q=0.9',
        // Client hints a real Chrome sends on navigation; headless omits or
        // mangles them. GREASE brand ("Not?A_Brand") mirrors Chrome's own.
        'sec-ch-ua': `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not?A_Brand";v="24"`,
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Linux"',
      },
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'languages', { get: () => ['es-VE', 'es'] });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
      // Headless defaults (2 cores, no deviceMemory) read as a VM/bot.
      Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
      Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
      (window as unknown as { chrome: unknown }).chrome = { runtime: {} };

      // Headless WebGL reports "Google Inc." / "SwiftShader" (software
      // rendering) — a dead giveaway. Report a common real GPU instead.
      const getParameter = WebGLRenderingContext.prototype.getParameter;
      WebGLRenderingContext.prototype.getParameter = function (parameter: number) {
        if (parameter === 37445) return 'Intel Inc.'; // UNMASKED_VENDOR_WEBGL
        if (parameter === 37446) return 'Intel Iris OpenGL Engine'; // UNMASKED_RENDERER_WEBGL
        return getParameter.call(this, parameter);
      };

      const originalQuery = window.navigator.permissions.query.bind(window.navigator.permissions);
      window.navigator.permissions.query = (parameters: PermissionDescriptor) =>
        parameters.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission } as PermissionStatus)
          : originalQuery(parameters);
    });

    return context;
  }
}
