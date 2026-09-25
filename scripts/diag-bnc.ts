/**
 * One-off live reconnaissance of BNC en Línea for a stored account.
 *
 *   npx ts-node scripts/diag-bnc.ts <account_name> <out_dir>
 *
 * Walks the same steps as `BncScraper` but never throws past a step: each
 * one is screenshotted and its DOM summarised (numbers redacted) into
 * <out_dir>, and the logout is always attempted and then *verified* by
 * dumping what the page looks like afterwards. Uses the local Google Chrome
 * (playwright-core 1.41 has no matching bundled Chromium here).
 */
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createDecipheriv } from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { chromium, Page } from 'playwright-core';
import { BNC_SELECTORS, BNC_URL } from '../src/scrapers/scrapers.config';

process.loadEnvFile('.env');

const [accountName, outDir] = process.argv.slice(2);
if (!accountName || !outDir) {
  console.error('usage: ts-node scripts/diag-bnc.ts <account_name> <out_dir>');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

function decrypt(blob: string): string {
  const key = Buffer.from(process.env.ENC_KEY!, 'base64');
  const [iv, tag, data] = blob.split('.').map((p) => Buffer.from(p, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

const redact = (text: string) => text.replace(/\d[\d.,]{3,}/g, '***');
let stepNo = 0;

async function dump(page: Page, step: string): Promise<void> {
  const name = `${String(++stepNo).padStart(2, '0')}-${step}`;
  try {
    await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: true });
    const summary = await page.evaluate(() => {
      const attr = (el: Element, n: string) => el.getAttribute(n) ?? undefined;
      const controls = Array.from(
        document.querySelectorAll('input, button, a, select, [role=button], .modal, [id]'),
      )
        .slice(0, 150)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          id: attr(el, 'id'),
          name: attr(el, 'name'),
          type: attr(el, 'type'),
          cls: (attr(el, 'class') ?? '').slice(0, 60) || undefined,
          href: attr(el, 'href'),
          text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50) || undefined,
          visible: !!(el as HTMLElement).offsetParent,
        }));
      return { url: location.href, title: document.title, body: document.body.innerText, controls };
    });
    writeFileSync(
      join(outDir, `${name}.json`),
      redact(JSON.stringify({ ...summary, body: summary.body.slice(0, 4000) }, null, 2)),
    );
    console.log(`[${name}] url=${summary.url}`);
  } catch (error) {
    console.log(`[${name}] dump failed: ${(error as Error).message.split('\n')[0]}`);
  }
}

async function step(page: Page, name: string, fn: () => Promise<void>): Promise<boolean> {
  try {
    await fn();
    await dump(page, name);
    return true;
  } catch (error) {
    console.log(`[${name}] FAILED: ${(error as Error).message.split('\n')[0]}`);
    await dump(page, `${name}-FAILED`);
    return false;
  }
}

async function isChallenge(page: Page): Promise<boolean> {
  const text = await page.locator('body').innerText().catch(() => '');
  return /verificaci[oó]n de seguridad|verify you are human|ser humano/i.test(text);
}

async function main(): Promise<void> {
  const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data: row, error } = await supabase
    .from('accounts')
    .select('*')
    .eq('account_name', accountName)
    .maybeSingle();
  if (error || !row) throw new Error(`account '${accountName}' not found: ${error?.message}`);

  const card = decrypt(row.username_enc);
  const password = decrypt(row.password_enc);
  const userId: string = row.ci ?? '';
  console.log(
    `account bank=${row.bank} card=${card.length} digits (…${card.slice(-4)}) ` +
      `ci/userId="${userId.replace(/.(?=.{3})/g, '*')}" (len ${userId.length}, ` +
      `numeric=${/^\d+$/.test(userId)}) password=${password.length} chars`,
  );

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: process.env.HEADLESS_MODE !== 'false',
  });
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    locale: 'es-VE',
    timezoneId: 'America/Caracas',
  });
  const page = await context.newPage();
  let loggedIn = false;

  try {
    if (!(await step(page, 'landing', async () => {
      await page.goto(BNC_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await page.locator(BNC_SELECTORS.cardNumberField).first().waitFor({ state: 'visible', timeout: 20_000 });
    }))) return;

    if (!(await step(page, 'login-step1', async () => {
      await page.locator(BNC_SELECTORS.cardNumberField).first().fill(card);
      await page.locator(BNC_SELECTORS.userIdField).first().fill(userId);
      await page.locator(BNC_SELECTORS.continueButton).first().click();
      await page.locator(BNC_SELECTORS.passwordField).first().waitFor({ state: 'visible', timeout: 20_000 });
    }))) return;

    await step(page, 'login-step2', async () => {
      await page.locator(BNC_SELECTORS.passwordField).first().fill(password);
      await page.locator(BNC_SELECTORS.loginButton).first().click();
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(8_000);
    });
    loggedIn = await page
      .locator(BNC_SELECTORS.logoutButton)
      .first()
      .isVisible()
      .catch(() => false);
    console.log(`logout control visible after login: ${loggedIn}`);
    if (!loggedIn) return;

    // A direct page.goto(Last25) is what drew the Cloudflare challenge on
    // the first run; reach it through the app's own navigation instead.
    const movLinks = await page
      .locator('a, button')
      .filter({ hasText: /movimientos|últimos|ultimos/i })
      .evaluateAll((els) =>
        els.map((e) => ({
          text: (e.textContent ?? '').replace(/\s+/g, ' ').trim(),
          href: e.getAttribute('href'),
          onclick: e.getAttribute('onclick'),
          visible: !!(e as HTMLElement).offsetParent,
        })),
      );
    console.log(`movimientos candidates: ${JSON.stringify(movLinks)}`);

    // Menu path seen on the Welcome page: "Cuentas" (hover dropdown) →
    // "Movimientos" (opens #popover-content-transactions) → "25 Últimos".
    await step(page, 'menu-cuentas', async () => {
      await page.locator('a.u-header__nav-link-toggle', { hasText: /^\s*Cuentas\s*$/ }).first().click();
      await page.waitForTimeout(800);
      const src = await page.evaluate(() => String((window as any).CustomRedirect ?? 'undefined'));
      console.log(`CustomRedirect = ${src.slice(0, 1200)}`);
    });
    await step(page, 'menu-movimientos', async () => {
      await page.locator('a.u-header__sub-menu-nav-link', { hasText: /^\s*Movimientos\s*$/ }).first().click({ timeout: 10_000 });
      await page.getByText(/^\s*25 Últimos\s*$/).locator('visible=true').first().waitFor({ state: 'visible', timeout: 10_000 });
    });
    const popover = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#popover-content-transactions a, .popover a')).map((a) => ({
        text: (a.textContent ?? '').replace(/\s+/g, ' ').trim(),
        onclick: a.getAttribute('onclick'),
        href: a.getAttribute('href'),
      })),
    );
    console.log(`popover links: ${JSON.stringify(popover)}`);
    await step(page, 'menu-enlinea', async () => {
      await page.getByText(/^\s*En l[ií]nea\s*$/).locator('visible=true').first().click({ timeout: 10_000 });
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(5_000);
    });
    if (await isChallenge(page)) {
      console.log('CLOUDFLARE CHALLENGE after menu navigation');
      await page.goBack().catch(() => undefined);
      await page.waitForTimeout(3_000);
      await dump(page, 'after-goback');
      return;
    }

    await step(page, 'aceptar', async () => {
      await page.locator(BNC_SELECTORS.aceptarButton).first().click({ timeout: 15_000 });
      await page.locator(BNC_SELECTORS.transactionsTable).first().waitFor({ state: 'visible', timeout: 20_000 });
      await page.waitForTimeout(2_000);
    });

    const rows = await page
      .locator(BNC_SELECTORS.transactionRows)
      .evaluateAll((trs) =>
        trs.slice(0, 12).map((tr) => ({
          cls: tr.className,
          cells: Array.from(tr.querySelectorAll('td')).map((td) => (td as HTMLElement).innerText),
        })),
      )
      .catch(() => []);
    // Dates, amounts and signs are what we need verbatim; mask only the
    // reference digits beyond the last 4.
    const shown = rows.map((r) => ({
      cls: r.cls,
      cells: r.cells.map((c, i) => (i === 2 ? c.replace(/\d(?=\d{4})/g, '*') : c)),
    }));
    writeFileSync(join(outDir, 'rows.json'), JSON.stringify(shown, null, 2));
    console.log(`rows captured: ${rows.length}`);
    console.log(JSON.stringify(shown.slice(0, 4)));
  } finally {
    if (loggedIn) {
      await step(page, 'logout-click', async () => {
        await page.locator(BNC_SELECTORS.logoutButton).first().click({ timeout: 15_000 });
        await page.waitForTimeout(1_500);
      });
      await step(page, 'logout-confirm', async () => {
        await page.locator(BNC_SELECTORS.confirmLogoutYes).first().click({ timeout: 15_000 });
        await page.waitForLoadState('domcontentloaded');
        await page.waitForTimeout(5_000);
      });
      const stillIn = await page.locator(BNC_SELECTORS.logoutButton).first().isVisible().catch(() => false);
      const loginBack = await page.locator(BNC_SELECTORS.cardNumberField).first().isVisible().catch(() => false);
      console.log(`after logout: url=${page.url()} logoutStillVisible=${stillIn} loginFormVisible=${loginBack}`);
    }
    await browser.close();
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error);
  process.exit(1);
});
