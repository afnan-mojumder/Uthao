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
      const b = api.getBikeState();
      if (b) {
        api.renderer?.cityBuilder?.update({ x: b.x, z: b.z }, 250, 500);
      }
    });
    await page.waitForFunction(
      () => {
        const api = window.__uthao;
        const cb = api?.renderer?.cityBuilder;
        const b = api?.getBikeState();
        if (!cb || !b) return false;
        if (!cb.loadedDistricts.has('mohakhal')) {
          cb.update({ x: b.x, z: b.z }, 250, 100);
        }
        return cb.loadedDistricts.has('mohakhal');
      },
      undefined,
      { timeout: 15000 }
    );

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
      let stuckSteps = 0;
      let maxStuckSteps = 0;
      let prevX = 0;
      let prevZ = 0;
      let finalY = 0;
      let finalX = 0;

      const { angleDiff, clamp } = await (
        new Function('u', 'return import(u)') as (u: string) => Promise<typeof import('../../src/core/math')>
      )('/src/core/math.ts');
      const road = api.rideManager!.roadNetwork;

      // Orient bike toward the first waypoint before starting
      void road;

      for (let step = 0; step < 1200 && wpIdx < waypoints.length; step++) {
        const b = api.getBikeState()!;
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
        // KeyA (steerLeft) is negative steer, KeyD (steerRight) is positive steer
        const steer = clamp(-diff * 2.2, -1, 1);

        // Step 3 fixed 60Hz ticks (50ms of sim time) deterministically without wall-clock sleep
        api.stepSim(3, { throttle: 1, brake: 0, steer });

        if (step > 20 && Math.hypot(b.x - prevX, b.z - prevZ) < 0.05) {
          stuckSteps++;
          if (stuckSteps > maxStuckSteps) maxStuckSteps = stuckSteps;
        } else {
          stuckSteps = 0;
        }
        prevX = b.x;
        prevZ = b.z;
      }
      return { wpIdx, totalWp: waypoints.length, maxY, minDeckY, finalY, finalX, maxStuckSteps };
    });

    console.log('[T9.45] Mohakhal flyover trace:', JSON.stringify(trace));
    expect(trace.maxY).toBeGreaterThanOrEqual(5.5);
    expect(trace.minDeckY).toBeGreaterThanOrEqual(5.0);
    expect(trace.wpIdx).toBe(trace.totalWp);
    expect(trace.finalY).toBeLessThan(0.5);
    expect(trace.maxStuckSteps).toBeLessThanOrEqual(10);
  });
});
