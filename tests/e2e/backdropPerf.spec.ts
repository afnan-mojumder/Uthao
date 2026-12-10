import { test, expect } from '@playwright/test';
import path from 'node:path';

test.describe('TerraPrinter Backdrop FPS check @dev-only', () => {
  for (const quality of ['low', 'medium'] as const) {
    test(`measures FPS on world with quality=${quality}`, async ({ page }, testInfo) => {
      test.setTimeout(60000);
      await page.goto(`/?debug=1&district=world&quality=${quality}&encounters=0`);
      await page.waitForSelector('#game-canvas');
      await page.waitForFunction(() => Boolean(window.__uthao));

      if (quality === 'medium') {
        await page.waitForFunction(() => {
          const stats = window.__uthao?.getBackdropStats();
          return Boolean(stats?.loaded && stats.triangles > 0);
        });
        const backdrop = await page.evaluate(() => window.__uthao?.getBackdropStats());
        console.log(`[${testInfo.project.name}][quality=medium] BackdropStats=${JSON.stringify(backdrop)}`);
        expect(backdrop?.loaded).toBe(true);
        expect(backdrop?.visible).toBe(true);
        expect(backdrop?.meshes).toBeGreaterThan(0);
        expect(backdrop?.triangles).toBeGreaterThan(5000);

        if (testInfo.project.name === 'desktop-chrome') {
          // Teleport to northernmost road node of Mirpara looking outward (-Z) to capture the skyline
          await page.evaluate(() => {
            const api = window.__uthao;
            if (!api) return;
            api.autopilot(false);
            api.teleport('res_n1_2');
          });
          await page.waitForTimeout(800);
          const outShot = path.resolve(
            'C:/Users/ASUS BANGLADESH/.gemini/antigravity/brain/b341159a-1e07-46b9-84e5-bf55ff46dd46/skyline_north_mirpara.png'
          );
          await page.screenshot({ path: outShot });
        }
      }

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
