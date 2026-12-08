import { describe, it, expect } from 'vitest';
import { GameManager } from '../../../src/sim/GameManager';
import type { BikeInfractionKind } from '../../../src/core/types';

function armRate(kind: BikeInfractionKind, n = 1000): number {
  const gm = new GameManager({ seed: 7, mode: 'career', data: {} });
  let armed = 0;
  for (let i = 0; i < n; i++) {
    gm.story.branchFlags['policeViolation'] = false;
    gm.clock.minutes += 0.5;
    gm.bus.emit('bike/infraction', { kind, segmentId: 's' });
    if (gm.story.branchFlags['policeViolation']) armed++;
  }
  return armed / n;
}

function armedGm(): GameManager {
  for (let seed = 1; seed < 200; seed++) {
    const gm = new GameManager({ seed, mode: 'career', data: {} });
    gm.bus.emit('bike/infraction', { kind: 'redLight', segmentId: 's' });
    if (gm.story.branchFlags['policeViolation']) return gm;
  }
  throw new Error('could not arm');
}

describe('police stop arming', () => {
  it('arms by kind with the configured probability', () => {
    expect(Math.abs(armRate('speeding') - 0.25)).toBeLessThan(0.05);
    expect(Math.abs(armRate('wrongWay') - 0.5)).toBeLessThan(0.05);
    expect(Math.abs(armRate('redLight') - 0.6)).toBeLessThan(0.05);
  });

  it('is deterministic for a given seed', () => {
    expect(armRate('wrongWay', 200)).toBe(armRate('wrongWay', 200));
  });

  it('expires after 45 game minutes, not before', () => {
    const gm = armedGm();
    gm.clock.minutes += 44;
    expect(gm.isPoliceViolationArmed()).toBe(true);
    gm.clock.minutes += 1;
    expect(gm.isPoliceViolationArmed()).toBe(false);
    expect(gm.story.branchFlags['policeViolation']).toBe(false);
    expect(gm.story.branchFlags['policeViolationAtMin']).toBeUndefined();
  });

  it('a second infraction while armed keeps the original timestamp', () => {
    const gm = armedGm();
    const at = gm.story.branchFlags['policeViolationAtMin'];
    gm.clock.minutes += 30;
    for (let i = 0; i < 20; i++) gm.bus.emit('bike/infraction', { kind: 'redLight', segmentId: 's' });
    expect(gm.story.branchFlags['policeViolationAtMin']).toBe(at);
  });

  it('an infraction after an expired, uncleared violation can arm a fresh one', () => {
    // Arrange: armed, then 50 minutes pass with nothing reading the flag
    const gm = armedGm();
    const first = gm.story.branchFlags['policeViolationAtMin'] as number;
    gm.clock.minutes += 50;

    // Act: red lights until one arms (60% each)
    for (let i = 0; i < 20 && gm.story.branchFlags['policeViolationAtMin'] === first; i++) {
      gm.bus.emit('bike/infraction', { kind: 'redLight', segmentId: 's' });
    }

    // Assert: a new timestamp, not the stale one
    expect(gm.story.branchFlags['policeViolationAtMin']).toBeGreaterThan(first);
  });

  it('armed flag and timestamp survive snapshot round-trip', () => {
    const gm = armedGm();
    const snap = JSON.parse(JSON.stringify(gm.snapshot()));
    const gm2 = new GameManager({ seed: 99, mode: 'career', data: {} });
    gm2.applySnapshot(snap);
    expect(gm2.story.branchFlags['policeViolation']).toBe(true);
    expect(gm2.story.branchFlags['policeViolationAtMin']).toBe(
      gm.story.branchFlags['policeViolationAtMin']
    );
  });
});
