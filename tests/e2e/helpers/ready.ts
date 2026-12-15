import { expect, type Page } from '@playwright/test';

export async function waitForGameReady(page: Page): Promise<void> {
  await page.waitForSelector('#game-canvas');
  await page.waitForFunction(() => window.__uthao?.ready === true);
  await expect(page.locator('#hud')).toBeVisible();
}
