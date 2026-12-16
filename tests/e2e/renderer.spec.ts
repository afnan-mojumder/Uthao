import { test, expect } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';

test('screenshot chase cam and fps probe @dev-only', async ({ page }, testInfo) => {
  await page.goto('/?debug=1');
  await page.waitForSelector('#game-canvas');
  await page.waitForFunction(() => document.documentElement.dataset.uthaoReady === '1');
  await page.waitForFunction(
    () => (window.__uthao?.getDrawCalls() ?? 0) > 0,
    undefined,
    { timeout: 10000 }
  );
  await page.waitForTimeout(300); // Allow several frames to render

  const screenshotsDir = path.resolve('tests/e2e/__screenshots__');
  if (!fs.existsSync(screenshotsDir)) {
    fs.mkdirSync(screenshotsDir, { recursive: true });
  }

  const projectName = testInfo.project.name;
  const screenshotPath = path.join(
    screenshotsDir,
    `chase-cam-${projectName}.png`
  );
  await page.screenshot({ path: screenshotPath });

  expect(fs.existsSync(screenshotPath)).toBe(true);

  await page.waitForFunction(
    () => {
      const cb = window.__uthao?.renderer?.cityBuilder;
      return Boolean(cb?.loadedDistricts?.has('mirpara') && cb.buildQueue.length === 0);
    },
    undefined,
    { timeout: 10000 }
  );

  const glbStats = await page.evaluate(() => window.__uthao?.renderer?.cityBuilder?.getGlbStats());
  console.log(`[${projectName}] Start district GLB stats:`, glbStats);
  expect(glbStats?.buildings).toBe(113);
  expect(glbStats?.props).toBe(664);

  // Probe FPS and renderer metrics via debugApi
  const metrics = await page.evaluate(() => {
    const api = window.__uthao;
    return {
      fps: api?.getFps() ?? 0,
      drawCalls: api?.getDrawCalls() ?? 0,
      triangles: api?.getTriangles() ?? 0,
    };
  });

  console.log(`[${projectName}] FPS probe:`, metrics);
  expect(metrics.drawCalls).toBeGreaterThan(0);
  expect(metrics.triangles).toBeGreaterThan(0);
});
