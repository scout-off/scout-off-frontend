import { test, expect, type Page } from '@playwright/test';
import { E2E_TEST_WALLET_SECRET } from './fixtures';
import { E2E_ADMIN_SECRET } from './fixtures/admin';
import { DEFAULT_PLAYER, mockSorobanRpc } from './fixtures/mock-contract';
import { mockIndexer } from './fixtures/mock-indexer';
import { installMockFreighter } from './fixtures/wallet-mock';

/**
 * CSP-violation gate (issues #1664 and #1817).
 *
 * Runs against a production build (E2E_PROD_BUILD=1, which makes
 * playwright.config.ts boot `next build && next start`; CI runs it as its own
 * step in the `e2e` job). The dev server deliberately adds 'unsafe-inline' /
 * 'unsafe-eval' for the dev overlay (lib/csp.ts), so these checks are skipped
 * there.
 *
 * Fails if script-src or style-src allows unsafe-inline/unsafe-eval, if the
 * server HTML contains a style attribute or a <style> tag, if any
 * `securitypolicyviolation` event fires, if the browser logs a CSP error, or
 * if the page POSTs a violation report to `/api/csp-report` (report-uri).
 */

const PAGES = ['/en', '/en/player/1', '/en/scout', '/en/sponsorship'];

interface Violation {
  blockedURI: string;
  violatedDirective: string;
  sourceFile: string;
}

function attachViolationListeners(page: Page): Violation[] {
  const violations: Violation[] = [];

  // report-uri delivery: the browser POSTs each violation to /api/csp-report.
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().includes('/api/csp-report')) {
      violations.push({
        blockedURI: req.postData() ?? '',
        violatedDirective: 'report-uri',
        sourceFile: '',
      });
    }
  });

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (
      /content security policy|refused to (load|execute|apply|connect)/i.test(
        text,
      )
    ) {
      violations.push({
        blockedURI: text,
        violatedDirective: 'console',
        sourceFile: '',
      });
    }
  });

  // `securitypolicyviolation` fires on the document; register before navigation.
  page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const detail = {
        blockedURI: event.blockedURI,
        violatedDirective: event.violatedDirective,
        sourceFile: event.sourceFile,
      };
      // Surface to the test via console so the Node-side listener can collect it.
      // eslint-disable-next-line no-console
      console.error(`CSP_VIOLATION ${JSON.stringify(detail)}`);
    });
  });

  page.on('console', (msg) => {
    const text = msg.text();
    const marker = 'CSP_VIOLATION ';
    const idx = text.indexOf(marker);
    if (idx === -1) return;
    try {
      violations.push(JSON.parse(text.slice(idx + marker.length)) as Violation);
    } catch {
      violations.push({
        blockedURI: text,
        violatedDirective: 'unknown',
        sourceFile: '',
      });
    }
  });

  return violations;
}

async function signIn(page: Page, secret: string): Promise<void> {
  const { publicKey } = await installMockFreighter(page, { secret });
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect Wallet' }).click();
  await page.getByRole('button', { name: /freighter/i }).click();
  await expect(
    page.getByText(`${publicKey.slice(0, 4)}…${publicKey.slice(-4)}`),
  ).toBeVisible();
}

test.describe('Content-Security-Policy', () => {
  test.skip(
    process.env.E2E_PROD_BUILD !== '1',
    'needs a production build: run with E2E_PROD_BUILD=1',
  );

  for (const path of PAGES) {
    test(`no CSP violations on ${path}`, async ({ page }) => {
      const violations = attachViolationListeners(page);

      const response = await page.goto(path, { waitUntil: 'networkidle' });
      expect(response, `navigation to ${path} should succeed`).not.toBeNull();

      const csp = response?.headers()['content-security-policy'];
      expect(csp, `CSP header missing on ${path}`).toBeTruthy();
      const directive = (name: string) =>
        csp!
          .split(';')
          .map((d) => d.trim())
          .find((d) => d.startsWith(`${name} `)) ?? '';
      const scriptSrc = directive('script-src');
      expect(scriptSrc).toContain("script-src 'self'");
      expect(scriptSrc).toContain("'nonce-");
      expect(scriptSrc).not.toContain("'unsafe-inline'");
      expect(scriptSrc).not.toContain("'unsafe-eval'");
      expect(directive('style-src')).toMatch(
        /^style-src 'self' 'nonce-[A-Za-z0-9+/=]+'$/,
      );

      // Names the offending markup, which a violation event does not.
      const html = await response!.text();
      expect(html.match(/<[a-z][^>]*\sstyle="[^"]*"|<style\b/gi) ?? []).toEqual(
        [],
      );

      // Give late inline scripts (analytics, Sentry) a chance to run and report.
      await page.waitForTimeout(500);

      expect(
        violations,
        `CSP violations on ${path}: ${JSON.stringify(violations)}`,
      ).toEqual([]);
    });
  }

  test('no CSP violations on a populated player grid and profile', async ({
    page,
  }) => {
    const violations = attachViolationListeners(page);
    mockSorobanRpc(page, {
      subscription: {
        tier: 'pro',
        expiresAt: Math.floor(Date.now() / 1000) + 86_400,
      },
    });
    mockIndexer(page);

    await signIn(page, E2E_TEST_WALLET_SECRET);
    await page.goto('/en/scout');
    await expect(page.getByTestId('player-grid')).toBeVisible();
    await page.goto(`/en/player/${DEFAULT_PLAYER.id}`);
    await expect(
      page.getByRole('heading', { name: DEFAULT_PLAYER.vitals.name }).first(),
    ).toBeVisible();
    await page.waitForTimeout(500);

    expect(violations, JSON.stringify(violations)).toEqual([]);
  });

  test('no CSP violations on the signed-in admin charts', async ({ page }) => {
    const violations = attachViolationListeners(page);
    mockSorobanRpc(page);
    const now = Math.floor(Date.now() / 1000);
    mockIndexer(
      page,
      [DEFAULT_PLAYER],
      ['player_registered', 'scout_subscribed', 'milestone_approved'].flatMap(
        (type, t) =>
          [1, 2, 3].map((day) => ({
            id: t * 10 + day,
            type,
            playerId: String(day),
            scout: `scout-${day}`,
            validator: null,
            ledger: day,
            timestamp: now - day * 86_400,
            data: {},
          })),
      ),
    );

    await signIn(page, E2E_ADMIN_SECRET);
    await page.goto('/en/admin');
    const chart = page.locator('.recharts-surface').first();
    await expect(chart).toBeVisible();
    await chart.hover(); // opens the chart tooltip
    await page.waitForTimeout(500);

    expect(violations, JSON.stringify(violations)).toEqual([]);
  });
});
