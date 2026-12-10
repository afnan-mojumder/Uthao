import { test, expect } from '@playwright/test';

test.describe('Mirpur-10 OSM dev district @dev-only', () => {
  test('loads mirpur10, rides roads on autopilot with no camera clipping or page errors', async ({
    page,
  }) => {
    test.setTimeout(45000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/?debug=1&district=mirpur10&encounters=0');
    await page.waitForSelector('#game-canvas');
    await page.waitForFunction(
      () => (window as unknown as { __uthao?: unknown }).__uthao !== undefined
    );

    await page.evaluate(() => {
      (window as unknown as { __uthao: { autopilot: (on: boolean) => void } }).__uthao.autopilot(
        true
      );
    });
    await page.waitForTimeout(5000);

    const metrics = await page.evaluate(() => {
      const api = (
        window as unknown as {
          __uthao: {
            getDrawCalls: () => number;
            getTriangles: () => number;
            isCameraClipping: () => boolean;
          };
        }
      ).__uthao;
      return {
        drawCalls: api.getDrawCalls(),
        triangles: api.getTriangles(),
        cameraClipping: api.isCameraClipping(),
      };
    });

    expect(errors).toEqual([]);
    expect(metrics.drawCalls).toBeGreaterThan(0);
    expect(metrics.triangles).toBeGreaterThan(0);
    expect(metrics.cameraClipping).toBe(false);
  });
});
