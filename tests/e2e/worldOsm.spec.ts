import { test, expect } from '@playwright/test';

const DISTRICTS = [
  { id: 'mirpara', nodeId: 'art_n_0', labelRe: /Mirpur|মিরপুর/ },
  { id: 'fulgate', nodeId: 'fulgate_art_n_0', labelRe: /Farmgate|ফার্মগেট/ },
  { id: 'dhanbagh', nodeId: 'dhanbagh_art_n_0', labelRe: /Dhanmondi|ধানমন্ডি/ },
  { id: 'mohakhal', nodeId: 'mohakhal_art_n_0', labelRe: /Mohakhali|মহাখালী/ },
  { id: 'gulbari', nodeId: 'gulbari_art_n_0', labelRe: /Gulshan|গুলশান/ },
  { id: 'puranpara', nodeId: 'puranpara_art_0', labelRe: /Puran Dhaka|পুরান ঢাকা/ },
  { id: 'motinagar', nodeId: 'motinagar_art_n_0', labelRe: /Motijheel|মতিঝিল/ },
] as const;

test.describe('Phase 3 Whole-World OSM Integration @dev-only', () => {
  test('visits all 7 OSM districts with autopilot, 0 page errors, no camera clipping, bike on road, correct district label, and backdrop visible', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/?debug=1&district=world&quality=medium&encounters=0');
    await page.waitForSelector('#game-canvas');
    await page.waitForFunction(() => Boolean(window.__uthao));

    await page.waitForFunction(() => {
      const stats = window.__uthao?.getBackdropStats();
      return Boolean(stats?.loaded && stats.triangles > 5000);
    });

    const hud = page.locator('#hud');
    await expect(hud).toBeVisible();

    for (const d of DISTRICTS) {
      await page.evaluate((nodeId) => {
        const api = window.__uthao!;
        api.autopilot(false);
        api.teleport(nodeId);
        api.autopilot(true);
      }, d.nodeId);

      await page.waitForTimeout(1500);

      const check = await page.evaluate(() => {
        const api = window.__uthao!;
        const pos = api.renderer!.bikeMesh.root.position;
        const seg = api.rideManager?.roadNetwork.segmentAt(pos.x, pos.z);
        return {
          cameraClipping: api.isCameraClipping(),
          onRoad: Boolean(seg),
          x: pos.x,
          z: pos.z,
          drawCalls: api.getDrawCalls(),
          triangles: api.getTriangles(),
          backdrop: api.getBackdropStats(),
        };
      });

      expect(errors, `page errors in ${d.id}`).toEqual([]);
      expect(check.cameraClipping, `camera clipping in ${d.id}`).toBe(false);
      expect(check.onRoad, `bike off road in ${d.id} at (${check.x.toFixed(1)}, ${check.z.toFixed(1)})`).toBe(true);
      await expect(hud, `district label for ${d.id}`).toContainText(d.labelRe);
      expect(check.drawCalls).toBeGreaterThan(0);
      expect(check.triangles).toBeGreaterThan(0);
      expect(check.backdrop.loaded).toBe(true);
      expect(check.backdrop.triangles).toBeGreaterThan(5000);
    }
  });
});
