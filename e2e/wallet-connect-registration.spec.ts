import { test, expect } from '@playwright/test';

const CONTRACT_ID = process.env.E2E_CONTRACT_ID;

test.describe('wallet connect and registration', () => {
  test.skip(
    !CONTRACT_ID,
    'Requires E2E_CONTRACT_ID — set up local Soroban network or export testnet contract id',
  );

  test('home page shows Connect Wallet button', async ({ page }) => {
    await page.goto('/en');
    await expect(page).toHaveTitle(/ScoutOff/);

    // The WalletButton is rendered in the Navbar — visible on every page
    const connectBtn = page.getByRole('button', { name: /connect wallet/i });
    await expect(connectBtn).toBeVisible();
  });

  test('wallet modal opens on Connect Wallet click', async ({ page }) => {
    await page.goto('/en');

    const connectBtn = page.getByRole('button', { name: /connect wallet/i });
    await connectBtn.click();

    // Modal heading or provider-select hint should become visible
    const modalHint = page.getByText(/choose a stellar wallet/i);
    await expect(modalHint).toBeVisible();
  });

  test('player registration page is reachable', async ({ page }) => {
    await page.goto('/en/player');

    // Page should load within the main layout — not 404
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page).not.toHaveURL(/not-found/);
  });

  test('scout dashboard page is reachable', async ({ page }) => {
    await page.goto('/en/scout');

    await expect(page.getByRole('main')).toBeVisible();
    await expect(page).not.toHaveURL(/not-found/);
  });
});
