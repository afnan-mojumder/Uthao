import { test, expect } from '@playwright/test';

test.describe('Phase 3 Whole-World OSM Integration @dev-only', () => {
  test('rides across OSM-rebuilt world on autopilot with 0 page errors and backdrop outside playable bounds', async ({
    page,
  }) => {
    test.setTimeout(60000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/?debug=1&district=world&quality=medium&encounters=0');
    await page.waitForSelector('#game-canvas');
    await page.waitForFunction(() => Boolean(window.__uthao));

    await page.waitForFunction(() => {
      const stats = window.__uthao?.getBackdropStats();
      return Boolean(stats?.loaded && stats.triangles > 0);
    });

    await page.evaluate(() => {
      window.__uthao?.autopilot(true);
    });
    await page.waitForTimeout(8000);

    const state = await page.evaluate(() => {
      const api = window.__uthao!;
      return {
        drawCalls: api.getDrawCalls(),
        triangles: api.getTriangles(),
        backdrop: api.getBackdropStats(),
        cameraClipping: api.isCameraClipping(),
      };
    });

    expect(errors).toEqual([]);
    expect(state.drawCalls).toBeGreaterThan(0);
    expect(state.triangles).toBeGreaterThan(0);
    expect(state.backdrop.loaded).toBe(true);
    expect(state.backdrop.triangles).toBeGreaterThan(5000);
    expect(state.cameraClipping).toBe(false);
  });
});
