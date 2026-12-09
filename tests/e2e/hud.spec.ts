import { test, expect } from '@playwright/test';

test('T2.8 Rider HUD & Minimap e2e verification @dev-only', async ({ page }) => {
  await page.goto('/?debug=1&district=testloop');
  await page.waitForSelector('#game-canvas');

  // Verify standard riding HUD elements are rendered
  const hud = page.locator('#hud');
  await expect(hud).toBeVisible();

  // Verify Minimap 2D canvas is attached and visible
  const minimapCanvas = page.locator('#minimap-canvas');
  await expect(minimapCanvas).toBeVisible();

  // Verify speedometer, objective, fare, gear, district, date/time, condition, ride status, and fuel bar
  const speed = page.locator('#hud-speed');
  await expect(speed).toBeVisible();
  const objective = page.locator('#hud-objective');
  await expect(objective).toBeVisible();
  await expect(page.locator('[data-testid="hud-objective-pill"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-fare"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-district"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-district"]')).not.toHaveText('');
  await expect(page.locator('[data-testid="hud-datetime"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-ride-status"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-condition-bar"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-gear"]')).toHaveText(/G[1-5১-৫]/);
  const fuelBar = page.locator('[data-testid="hud-fuel-bar"]');
  await expect(fuelBar).toBeVisible();

  // Verify earnings badge, passenger chip, and quick actions
  const earnings = page.locator('[data-testid="hud-earnings"]');
  await expect(earnings).toBeVisible();
  const passengerStatus = page.locator('[data-testid="hud-passenger-status"]');
  await expect(passengerStatus).toBeVisible();
  await expect(page.locator('[data-testid="hud-passenger-mood"]')).toBeVisible();
  const quickActions = page.locator('[data-testid="hud-quick-actions"]');
  await expect(quickActions).toBeVisible();
  await expect(page.locator('[data-testid="hud-btn-recover-bike"]')).toBeVisible();

  // Verify zero bounding-box overlap between core HUD pods and quick actions
  const overlaps = await page.evaluate(() => {
    const ids = [
      'hud-minimap-host',
      'hud-objective-pill',
      'hud-earnings',
      'hud-passenger-status',
      'hud-speed-pod',
      'hud-quick-actions',
    ];
    const boxes = ids
      .map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? { id, r } : null;
      })
      .filter((x): x is { id: string; r: DOMRect } => x !== null);
    const hits: string[] = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const inter =
          !(a.r.right <= b.r.left + 1 || b.r.right <= a.r.left + 1 || a.r.bottom <= b.r.top + 1 || b.r.bottom <= a.r.top + 1);
        if (inter) hits.push(`${a.id}<->${b.id}`);
      }
    }
    return hits;
  });
  expect(overlaps).toEqual([]);

  // Verify U-turn SVG icon and dialogue subtitle render cleanly
  await page.evaluate(() => {
    const ui = (window as unknown as { __uthaoUi?: { hudSignal: { value: Record<string, unknown> } } }).__uthaoUi;
    if (ui) {
      ui.hudSignal.value = {
        ...ui.hudSignal.value,
        nextTurn: { direction: 'uturn', text: 'Make a U-turn' },
        dialogueSubtitle: { speaker: 'character.nabila.name', text: 'Bhai, please take the U-turn.' },
        etaMinutes: 4,
      };
    }
  });
  await expect(page.locator('[data-testid="hud-turn-icon"][data-direction="uturn"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-next-turn"]')).toBeVisible();
  await expect(page.locator('[data-testid="hud-dialogue-subtitle"]')).toBeVisible();
  await expect(passengerStatus).toContainText(/(মিনিট|মি\.|min)/i);

  // Toggle camera mode to first-person view
  await page.evaluate(() => {
    window.__uthao?.toggleCamera();
  });

  // Verify HUD collapses into complete handlebar instrument pod in first-person mode
  const collapsedPod = page.locator('[data-testid="hud-first-person"]');
  await expect(collapsedPod).toBeVisible({ timeout: 5000 });
  await expect(collapsedPod.locator('[data-testid="hud-district"]')).toBeVisible();
  await expect(collapsedPod.locator('[data-testid="hud-datetime"]')).toBeVisible();
  await expect(collapsedPod.locator('[data-testid="hud-ride-status"]')).toBeVisible();
  await expect(collapsedPod.locator('[data-testid="hud-condition-bar"]')).toBeVisible();
  await expect(collapsedPod.locator('[data-testid="hud-gear"]')).toHaveText(/G[1-5১-৫]/);
  await expect(collapsedPod.locator('[data-testid="hud-turn-icon"][data-direction="uturn"]')).toBeVisible();
  await expect(collapsedPod.locator('#hud-objective')).toBeVisible();

  // Toggle back to third-person chase camera
  await page.evaluate(() => {
    window.__uthao?.toggleCamera();
  });

  // Verify standard HUD returns
  await expect(page.locator('[data-testid="hud"]')).toBeVisible({ timeout: 5000 });
});

for (const vp of [
  { width: 1280, height: 720 },
  { width: 915, height: 412 },
]) {
  test(`T12.2 HUD buttons and phone completeness at ${vp.width}x${vp.height} @dev-only`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    await page.setViewportSize(vp);
    await page.goto('/?debug=1&district=testloop&encounters=0');
    await page.waitForSelector('#game-canvas');
    await expect(page.locator('#hud')).toBeVisible();

    // 1. Camera / Map / Phone buttons must all be visible and have a real effect
    const isTouch = await page.evaluate(
      () => 'ontouchstart' in window || navigator.maxTouchPoints > 0
    );
    const camBtn = page.getByTestId(isTouch ? 'touch-btn-camera' : 'hud-shortcut-camera');
    const mapBtn = page.getByTestId(isTouch ? 'touch-btn-map' : 'hud-shortcut-map');
    const phoneBtn = page.getByTestId(isTouch ? 'touch-btn-phone' : 'hud-shortcut-phone');
    await expect(camBtn).toBeVisible();
    await expect(mapBtn).toBeVisible();
    await expect(phoneBtn).toBeVisible();

    // Camera button switches to first-person HUD, and stays usable there to switch back
    await camBtn.click();
    await expect(page.getByTestId('hud-first-person')).toBeVisible({ timeout: 5000 });
    await expect(camBtn).toBeVisible();
    await camBtn.click();
    await expect(page.getByTestId('hud')).toBeVisible({ timeout: 5000 });

    // Map button opens map screen and closes back
    await mapBtn.click();
    await expect(page.getByTestId('map-screen')).toBeVisible({ timeout: 5000 });
    await page.getByTestId('map-close-btn').click();
    await expect(page.getByTestId('map-screen')).toHaveCount(0);

    // Other visible HUD shortcut buttons also have real effects
    await page.getByTestId(isTouch ? 'touch-btn-garage' : 'hud-shortcut-garage').click();
    await expect(page.getByTestId('garage-screen')).toBeVisible({ timeout: 5000 });
    await page.getByTestId('garage-exit-btn').click();
    await expect(page.getByTestId('garage-screen')).toHaveCount(0);

    await page.getByTestId(isTouch ? 'touch-btn-journal' : 'hud-shortcut-journal').click();
    const journalPanel = page.getByTestId('journal-panel');
    await expect(journalPanel).toBeVisible({ timeout: 5000 });
    await journalPanel.getByRole('button', { name: /(বন্ধ|Close)/ }).click();
    await expect(journalPanel).toHaveCount(0);

    await page.getByTestId(isTouch ? 'touch-btn-karma' : 'hud-shortcut-karma').click();
    const karmaPanel = page.getByTestId('karma-panel');
    await expect(karmaPanel).toBeVisible({ timeout: 5000 });
    await karmaPanel.getByRole('button', { name: /(বন্ধ|Close)/ }).click();
    await expect(karmaPanel).toHaveCount(0);

    // Recover bike button works without error
    await page.getByTestId('hud-btn-recover-bike').click();

    // 2. Verify zero overlap at this viewport
    const overlaps = await page.evaluate(() => {
      const ids = [
        'hud-minimap-host',
        'hud-objective-pill',
        'hud-earnings',
        'hud-passenger-status',
        'hud-speed-pod',
        'hud-quick-actions',
      ];
      const boxes = ids
        .map((id) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 ? { id, r } : null;
        })
        .filter((x): x is { id: string; r: DOMRect } => x !== null);
      const hits: string[] = [];
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const inter =
            !(a.r.right <= b.r.left + 1 || b.r.right <= a.r.left + 1 || a.r.bottom <= b.r.top + 1 || b.r.bottom <= a.r.top + 1);
          if (inter) hits.push(`${a.id}<->${b.id}`);
        }
      }
      return hits;
    });
    expect(overlaps).toEqual([]);

    // 3. Phone completeness: navigation turn synced, active ride chat, risks (off-app/alley/night),
    // trip history, earnings, and direct bookings
    await phoneBtn.click();
    const phoneModal = page.getByTestId('phone-modal');
    await expect(phoneModal).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('phone-navigation-bar')).toBeVisible();
    await expect(page.getByTestId('phone-quick-chat')).toBeVisible();
    await page.getByTestId('phone-quick-chat-on_way').click();
    await expect(page.getByTestId('phone-quick-chat-msg').first()).toBeVisible();

    // Check RequestCard risk badges (offApp + alley + night + surge)
    await page.evaluate(() => {
      const ui = (window as unknown as {
        __uthaoUi?: { phoneSignal: { value: Record<string, unknown> } };
      }).__uthaoUi;
      if (ui) {
        ui.phoneSignal.value = {
          ...ui.phoneSignal.value,
          incomingRequest: {
            requestId: 'req_risk_test',
            passengerId: 'p_risk',
            pickupNodeId: 'N1',
            destinationNodeId: 'N2',
            pickupPlaceKey: 'poi.mirpara.tea_stall',
            destinationPlaceKey: 'poi.mirpara.bazaar',
            initialFare: 160,
            estimatedDistance: 2.4,
            estimatedDuration: 9,
            requestedArrivalTime: null,
            bookingType: 'offApp',
            status: 'WaitingForPickup',
            surge: 1.4,
            isAlley: true,
            isNight: true,
          },
          timeoutRemaining: 12,
        };
      }
    });
    const riskBadges = page.getByTestId('request-risk-badges');
    await expect(riskBadges).toBeVisible();
    await expect(riskBadges).toContainText(/(অ্যাপ ছাড়া ঝুঁকি|Off-App Risk)/);
    await expect(riskBadges).toContainText(/(সরু গলি|Narrow Alley)/);
    await expect(riskBadges).toContainText(/(গভীর রাত|Late Night)/);

    // History and Earnings tabs
    await page.getByTestId('phone-tab-history').click();
    await expect(phoneModal).toContainText(/(ট্রিপ|Trip)/i);
    await page.getByTestId('phone-tab-earnings').click();
    await expect(page.getByTestId('phone-earnings-panel')).toBeVisible();

    // Direct booking while a ride is active shows an inline notice visibly inside Phone modal
    await page.evaluate(() => {
      const api = window.__uthao;
      if (api) {
        api.setTime('08:30');
        api.gm.reputationSystem.changeRelationship('char_nabila', 20);
      }
    });
    await page.getByTestId('phone-tab-contacts').click();
    const nabilaContact = page.getByTestId('contact-item-char_nabila');
    await expect(nabilaContact).toBeVisible();
    await nabilaContact.click();
    await page.getByTestId('call-contact-char_nabila').click();
    const phoneNotice = page.getByTestId('phone-notice-banner');
    await expect(phoneNotice).toBeVisible({ timeout: 5000 });
    await expect(phoneNotice).toContainText(/(আগের রাইড শেষ|Finish your active ride)/);

    // Direct booking from Contacts tab when idle opens direct booking offer
    await page.evaluate(() => {
      const api = window.__uthao;
      if (api) {
        const active = api.rideManager?.getActiveRequest();
        if (active) api.rideManager?.cancel(active.requestId, 'system', 'test_reset');
      }
    });
    await page.getByTestId('call-contact-char_nabila').click();
    await expect(page.getByTestId('request-card')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('request-card')).toContainText(/(0% Commission|০% কমিশন)/);

    await page.getByTestId('phone-close-btn').click();
    await expect(phoneModal).not.toBeVisible();
  });
}
