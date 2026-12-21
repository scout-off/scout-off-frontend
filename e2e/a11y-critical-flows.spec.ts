import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const CONTRACT_ID = process.env.E2E_CONTRACT_ID;

test.describe('keyboard accessibility on critical flows', () => {
  test.skip(
    !CONTRACT_ID,
    'Requires E2E_CONTRACT_ID — set up local Soroban network or export testnet contract id',
  );

  test('home page has no critical a11y violations', async ({ page }) => {
    await page.goto('/en');
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    expect(results.violations.filter((v) => v.impact === 'critical')).toHaveLength(0);
  });

  test('player page has no critical a11y violations', async ({ page }) => {
    await page.goto('/en/player');
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    expect(results.violations.filter((v) => v.impact === 'critical')).toHaveLength(0);
  });

  test('can navigate to main CTA links via keyboard', async ({ page }) => {
    await page.goto('/en');

    // Tab through interactive elements — first focusable element should be reachable
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus');
    await expect(focused).toBeVisible();
  });

  test('Connect Wallet button is keyboard-reachable', async ({ page }) => {
    await page.goto('/en');

    // Tab until we reach the Connect Wallet button (up to 10 presses)
    let found = false;
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab');
      const focused = page.locator(':focus');
      const text = await focused.textContent().catch(() => '');
      if (/connect wallet/i.test(text ?? '')) {
        found = true;
        break;
      }
    }

    expect(found).toBe(true);
  });
});
