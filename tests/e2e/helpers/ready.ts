import { expect, type Page } from '@playwright/test';

export async function waitForGameReady(page: Page): Promise<void> {
  await page.waitForSelector('#game-canvas');
  await page.waitForFunction(() => document.documentElement.dataset.uthaoReady === '1');
  await expect(page.locator('#hud')).toBeVisible();
}
