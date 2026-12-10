import { test, expect } from '@playwright/test';

test.describe('TerraPrinter Backdrop FPS check @dev-only', () => {
  for (const quality of ['low', 'medium'] as const) {
    test(`measures FPS on world with quality=${quality}`, async ({ page }, testInfo) => {
      test.setTimeout(60000);
      await page.goto(`/?debug=1&district=world&quality=${quality}&encounters=0`);
      await page.waitForSelector('#game-canvas');
      await page.waitForFunction(() => Boolean(window.__uthao));

      await page.evaluate(() => {
        window.__uthao?.autopilot(true);
      });
      await page.waitForTimeout(3000);

      const fpsSamples: number[] = [];
      let drawCalls = 0;
      let triangles = 0;
      for (let i = 0; i < 4; i++) {
        await page.waitForTimeout(2000);
        const m = await page.evaluate(() => ({
          fps: window.__uthao?.getFps() ?? 0,
          drawCalls: window.__uthao?.getDrawCalls() ?? 0,
          triangles: window.__uthao?.getTriangles() ?? 0,
        }));
        fpsSamples.push(m.fps);
        drawCalls = m.drawCalls;
        triangles = m.triangles;
      }

      const avgFps = Math.round(fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length);
      console.log(
        `[${testInfo.project.name}][quality=${quality}] Avg FPS=${avgFps}, samples=[${fpsSamples.join(',')}], drawCalls=${drawCalls}, triangles=${triangles}`
      );
      expect(avgFps).toBeGreaterThan(0);
    });
  }
});
