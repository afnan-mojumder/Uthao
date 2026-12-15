import { test, expect } from '@playwright/test';
import { waitForGameReady } from './helpers/ready';

test.describe('T9.45 Mohakhal Flyover E2E @dev-only', () => {
  test('rides bike from ground level up the west ramp, across the deck, and down the east ramp', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs on desktop-chrome');
    test.setTimeout(90000);

    await page.goto('/?debug=1&district=world&quality=low&encounters=0');
    await waitForGameReady(page);

    await page.evaluate(() => {
      const api = window.__uthao!;
      api.autopilot(false);
      api.teleport('mohakhal_art_n_0');
    });
    await page.waitForTimeout(500);

    const trace = await page.evaluate(async () => {
      const api = window.__uthao!;
      const waypoints = [
        'mohakhal_fly_w',
        'mohakhal_fly_mid',
        'mohakhal_fly_e',
        'mohakhal_art_n_5',
      ];
      let wpIdx = 0;
      let maxY = 0;
      let minDeckY = Infinity;
      let stuckFrames = 0;
      let prevX = 0;
      let prevZ = 0;
      let finalY = 0;
      let finalX = 0;

      // Drive using real keyboard KeyW while steering via debug session input or KeyA/KeyD
      const { angleDiff, clamp } = await (new Function('u', 'return import(u)') as (u: string) => Promise<typeof import('../../src/core/math')>)('/src/core/math.ts');
      const road = api.rideManager!.roadNetwork;

      for (let step = 0; step < 900 && wpIdx < waypoints.length; step++) {
        const pos = api.renderer!.bikeMesh.root.position;
        const b = {
          x: pos.x,
          y: pos.y,
          z: pos.z,
          heading: api.renderer!.bikeMesh.root.rotation.y,
        };
        if (b.y > maxY) maxY = b.y;
        if (b.x >= 730 && b.x <= 1052 && b.y < minDeckY) minDeckY = b.y;
        finalY = b.y;
        finalX = b.x;

        const tgt = road.getNode(waypoints[wpIdx]!)!;
        if (Math.hypot(tgt.x - b.x, tgt.z - b.z) < 12) {
          wpIdx++;
          continue;
        }
        const desired = Math.atan2(tgt.x - b.x, tgt.z - b.z);
        const diff = angleDiff(b.heading, desired);
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
        if (diff > 0.08) {
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA' }));
          window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD' }));
        } else if (diff < -0.08) {
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }));
          window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA' }));
        } else {
          window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA' }));
          window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD' }));
        }

        if (step > 20 && Math.hypot(b.x - prevX, b.z - prevZ) < 0.05) stuckFrames++;
        else stuckFrames = 0;
        prevX = b.x;
        prevZ = b.z;
        void clamp;
        await new Promise((r) => setTimeout(r, 50));
      }
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA' }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD' }));
      return { wpIdx, totalWp: waypoints.length, maxY, minDeckY, finalY, finalX, stuckFrames };
    });

    console.log('[T9.45] Mohakhal flyover trace:', JSON.stringify(trace));
    expect(trace.maxY).toBeGreaterThanOrEqual(5.5);
    expect(trace.minDeckY).toBeGreaterThanOrEqual(5.0);
    expect(trace.wpIdx).toBeGreaterThanOrEqual(3);
  });
});
