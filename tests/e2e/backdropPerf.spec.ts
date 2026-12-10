import { test, expect } from '@playwright/test';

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
          // Teleport to northernmost road node of Mirpara and wait ~2s for city streaming
          await page.evaluate(() => {
            const api = window.__uthao;
            if (!api) return;
            api.autopilot(false);
            api.teleport('res_n1_2');
          });
          await page.waitForTimeout(2000);
          await page.screenshot({ path: testInfo.outputPath('skyline_north_mirpara.png') });

          // Also capture a skyline-only screenshot with the city layer hidden
          await page.evaluate(() => {
            const cb = window.__uthao?.renderer?.cityBuilder;
            if (cb) {
              cb.lodManager.root.visible = false;
              cb.roadGroup.visible = false;
            }
          });
          await page.waitForTimeout(250);
          await page.screenshot({ path: testInfo.outputPath('skyline_north_mirpara_backdrop_only.png') });
          await page.evaluate(() => {
            const cb = window.__uthao?.renderer?.cityBuilder;
            if (cb) {
              cb.lodManager.root.visible = true;
              cb.roadGroup.visible = true;
            }
          });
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
