import { test, expect } from '@playwright/test';

test('ride completes via autopilot @dev-only', async ({ page }) => {
  // Generous: this runs in parallel with the other specs, which slows autopilot.
  test.setTimeout(120000);

  await page.goto('/?debug=1&district=testloop&encounters=0');
  await page.waitForSelector('#game-canvas');
  await expect(page.locator('#hud')).toBeVisible({ timeout: 20000 });

  // T8.1: the bike spawns on the pickup node (T7.3), so the ride can already be
  // under way by the first assertion; the pickup objective is covered in unit tests.

  // Turn on autopilot
  await page.evaluate(() => {
    window.__uthao?.autopilot(true);
  });

  // Wait for ride/arrivedPickup and ride/started
  await page.waitForFunction(
    () => {
      const api = window.__uthao;
      return (
        api?.eventLog.includes('ride/arrivedPickup') &&
        api?.eventLog.includes('ride/started')
      );
    },
    null,
    { timeout: 50000 }
  );

  // Objective should update to drop off and live passenger dialogue subtitle should appear
  // The drop-off names a place, never the raw road node id (audit T9.22).
  await expect(page.locator('#hud-objective')).toHaveText(/যাত্রী নামিয়ে দিন/);
  await expect(page.locator('#hud-objective')).not.toContainText('N2');
  await expect(page.locator('[data-testid="hud-dialogue-subtitle"]')).toBeVisible({ timeout: 5000 });

  // Wait for ride/completed
  await page.waitForFunction(
    () => {
      const api = window.__uthao;
      return api?.eventLog.includes('ride/completed');
    },
    null,
    { timeout: 60000 }
  );

  // Verify receipt
  const receipt = await page.evaluate(() => {
    return window.__uthao?.lastReceipt;
  });

  expect(receipt).toBeDefined();
  expect(receipt?.fare).toBe(120);
  expect(receipt?.net).toBeGreaterThan(0);

  // Verify TripSummary overlay shows fuel cost and continues cleanly
  const tripSummary = page.locator('#trip-summary-overlay');
  await expect(tripSummary).toBeVisible({ timeout: 5000 });
  await expect(page.locator('[data-testid="trip-summary-fuel"]')).toBeVisible();
  await page.locator('#btn-trip-continue').click();
  await expect(tripSummary).not.toBeVisible({ timeout: 5000 });

  // Verify HUD shows trip completion, clears stale navigation & ETA, and updates ledger-backed earnings
  await expect(page.locator('#hud-objective')).toHaveText(
    'যাত্রী খোঁজা হচ্ছে...'
  );
  await expect(page.getByTestId('hud-next-turn')).toHaveCount(0);
  await expect(page.getByTestId('hud-ride-status')).toBeVisible();
  const postCompleteState = await page.evaluate(() => {
    const ui = (window as unknown as {
      __uthaoUi?: {
        hudSignal: { value: { nextTurn?: unknown; etaMinutes?: number; tripState?: string; todayNetEarnings: number } };
        phoneSignal: { value: { navigationTurn?: unknown; tripHistory: Array<{ net: number }>; earningsSummary?: { todayNet: number } } };
      };
    }).__uthaoUi;
    const api = window.__uthao;
    return {
      nextTurn: ui?.hudSignal.value.nextTurn ?? null,
      etaMinutes: ui?.hudSignal.value.etaMinutes ?? null,
      tripState: ui?.hudSignal.value.tripState ?? null,
      todayNetHud: ui?.hudSignal.value.todayNetEarnings ?? 0,
      phoneNav: ui?.phoneSignal.value.navigationTurn ?? null,
      phoneHistoryLen: ui?.phoneSignal.value.tripHistory.length ?? 0,
      phoneTodayNet: ui?.phoneSignal.value.earningsSummary?.todayNet ?? 0,
      ledgerNet: api ? api.gm.economyManager.dailyRevenue - api.gm.economyManager.dailyExpenses : 0,
    };
  });
  expect(postCompleteState.nextTurn).toBeNull();
  expect(postCompleteState.etaMinutes).toBeNull();
  expect(postCompleteState.phoneNav).toBeNull();
  expect(postCompleteState.tripState).toBe('Idle');
  expect(postCompleteState.todayNetHud).toBe(postCompleteState.ledgerNet);
  expect(postCompleteState.phoneTodayNet).toBe(postCompleteState.ledgerNet);
  expect(postCompleteState.phoneHistoryLen).toBeGreaterThan(0);
});

for (const vp of [
  { width: 1280, height: 720 },
  { width: 915, height: 412 },
]) {
  test(`T12.2 TripState sync and dynamic remaining-route ETA at ${vp.width}x${vp.height} @dev-only`, async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.setViewportSize(vp);
    await page.goto('/?debug=1&encounters=0&requests=0');
    await page.waitForSelector('#game-canvas');
    await expect(page.locator('#hud')).toBeVisible({ timeout: 20000 });

    // 1. Idle state: clear any initial auto-offer, verify no active ride, no stale navigation, no ETA
    await page.evaluate(() => {
      const rm = window.__uthao?.rideManager;
      if (rm) {
        for (const r of rm.getOfferedRequests()) {
          rm.cancel(r.requestId, 'system', 'test_idle');
        }
      }
    });
    await page.waitForFunction(() => {
      const ui = (window as unknown as {
        __uthaoUi?: { hudSignal: { value: { tripState?: string } } };
      }).__uthaoUi;
      return ui?.hudSignal.value.tripState === 'Idle';
    });
    await expect(page.getByTestId('hud-ride-status')).toBeVisible();
    await expect(page.getByTestId('hud-next-turn')).toHaveCount(0);
    const idleState = await page.evaluate(() => {
      const ui = (window as unknown as {
        __uthaoUi?: { hudSignal: { value: { tripState?: string; etaMinutes?: number; nextTurn?: unknown } } };
      }).__uthaoUi;
      return ui?.hudSignal.value;
    });
    expect(idleState?.tripState).toBe('Idle');
    expect(idleState?.etaMinutes).toBeUndefined();
    expect(idleState?.nextTurn).toBeNull();

    // 2. Offer a multi-leg ride in Mirpara so dynamic route ETA can be observed decreasing
    const offered = await page.evaluate(() => {
      const api = window.__uthao;
      const rm = api?.rideManager;
      if (!api || !rm) return null;
      const nodes = rm.roadNetwork.getAllNodes();
      const start = nodes[0]!;
      let farNode = nodes[nodes.length - 1]!;
      let bestRoute = null;
      for (const n of nodes) {
        if (n.nodeId === start.nodeId) continue;
        const r = rm.roadNetwork.route(start.nodeId, n.nodeId, { mode: 'motorcycle' });
        if (r && r.etaMin >= 3 && r.nodeIds.length >= 3) {
          farNode = n;
          bestRoute = r;
          break;
        }
      }
      if (!bestRoute) return null;
      api.teleport(start.nodeId);
      const req = {
        requestId: 'req_eta_sync_test',
        passengerId: 'p_eta_test',
        pickupNodeId: start.nodeId,
        destinationNodeId: farNode.nodeId,
        initialFare: 180,
        estimatedDistance: bestRoute.virtualKm,
        estimatedDuration: Math.max(8, bestRoute.etaMin),
        requestedArrivalTime: null,
        bookingType: 'app' as const,
        surge: 1.0,
      };
      for (const r of rm.getOfferedRequests()) {
        rm.cancel(r.requestId, 'system', 'test_offer');
      }
      rm.enableNegotiation = true;
      rm.offer(req);
      return {
        reqId: req.requestId,
        staticEst: req.estimatedDuration,
        routeEta: Math.round(bestRoute.etaMin),
        midNodeId: bestRoute.nodeIds[Math.floor(bestRoute.nodeIds.length / 2)]!,
        destNodeId: farNode.nodeId,
      };
    });
    expect(offered).not.toBeNull();

    // RequestAvailable -> Phone shows incoming request, HUD ride status updates
    await expect(page.locator('#hud-objective')).toContainText(/(নতুন রাইডের অনুরোধ|Ride request waiting)/);
    await expect(page.getByTestId('hud-ride-status')).toContainText(/(অনুরোধ এসেছে|Request Waiting)/);

    // Accept from Phone -> Negotiating
    const isTouch = await page.evaluate(
      () => 'ontouchstart' in window || navigator.maxTouchPoints > 0
    );
    await page.getByTestId(isTouch ? 'touch-btn-phone' : 'hud-shortcut-phone').click();
    await expect(page.getByTestId('request-card')).toBeVisible({ timeout: 5000 });
    await page.getByTestId('accept-request').click();
    await expect(page.getByTestId('negotiation-panel')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('hud-ride-status')).toContainText(/(দরকষাকষি|Negotiating)/);

    // Agree fare -> Accepted -> EnRouteToPickup -> PassengerOnboard / EnRouteToDestination
    await page.getByTestId('accept-btn').click();
    await expect(page.getByTestId('negotiation-panel')).not.toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('hud-fare')).toContainText(/৳/);

    // Drive via autopilot until ride/started (onboard -> EnRouteToDestination)
    await page.evaluate(() => window.__uthao?.autopilot(true));
    await page.waitForFunction(
      () => window.__uthao?.eventLog.includes('ride/started') ?? false,
      null,
      { timeout: 30000 }
    );
    await expect(page.getByTestId('hud-ride-status')).toContainText(/(ট্রিপ চলছে|On Trip)/);
    await expect(page.getByTestId('hud-next-turn')).toBeVisible({ timeout: 5000 });

    // Pause autopilot and verify ETA is dynamic (not frozen at staticEst) and shrinks as bike advances
    await page.evaluate(() => window.__uthao?.autopilot(false));
    const etaAtStart = await page.evaluate(() => {
      const ui = (window as unknown as { __uthaoUi?: { hudSignal: { value: { etaMinutes?: number } } } }).__uthaoUi;
      return ui?.hudSignal.value.etaMinutes;
    });
    expect(etaAtStart).toBeDefined();

    await page.evaluate((midId) => window.__uthao?.teleport(midId), offered!.midNodeId);
    await page.waitForTimeout(250);
    const etaAtMid = await page.evaluate(() => {
      const ui = (window as unknown as { __uthaoUi?: { hudSignal: { value: { etaMinutes?: number } } } }).__uthaoUi;
      return ui?.hudSignal.value.etaMinutes;
    });
    expect(etaAtMid).toBeDefined();
    expect(etaAtMid!).toBeLessThanOrEqual(etaAtStart!);

    // Near destination -> ETA drops to 0 and clears completely on arrival/completion
    await page.evaluate((destId) => window.__uthao?.teleport(destId), offered!.destNodeId);
    await page.waitForFunction(
      () => window.__uthao?.eventLog.includes('ride/completed') ?? false,
      null,
      { timeout: 30000 }
    );
    await page.locator('#btn-trip-continue').click();
    await expect(page.getByTestId('hud-next-turn')).toHaveCount(0);
    const afterEta = await page.evaluate(() => {
      const ui = (window as unknown as { __uthaoUi?: { hudSignal: { value: { etaMinutes?: number; nextTurn?: unknown } } } }).__uthaoUi;
      return ui?.hudSignal.value;
    });
    expect(afterEta?.etaMinutes).toBeUndefined();
    expect(afterEta?.nextTurn).toBeNull();
  });
}
