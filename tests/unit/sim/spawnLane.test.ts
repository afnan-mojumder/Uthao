import { describe, it, expect } from 'vitest';
import { GameManager } from '../../../src/sim/GameManager';
import { GameSession } from '../../../src/sim/GameSession';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { SignalController } from '../../../src/sim/traffic/signals';
import { detectViolations } from '../../../src/sim/events/violations';
import { angleDiff } from '../../../src/core/math';
import type { BikeInfractionKind } from '../../../src/core/types';
import type { DistrictData } from '../../../src/sim/schemas';

function seg(over: Record<string, unknown>) {
  return {
    segmentId: 's_ab',
    startNodeId: 'a',
    endNodeId: 'b',
    width: 8,
    surfaceCondition: 0.9,
    trafficDensity: 0,
    speedLimit: 40,
    turnRestrictions: [],
    motorcycleAccessible: true,
    pedestrianDensity: 0.3,
    riskLevel: 0.1,
    oneWay: false,
    divided: false,
    lanes: 2,
    roadType: 'main',
    floodSensitivity: 0.1,
    pickupPractical: true,
    district: 'spawn',
    tags: [],
    ...over,
  };
}

function makeSession(homeNodeId: string, over: Record<string, unknown> = {}, bx = 100) {
  const district = {
    districtId: 'spawn',
    name: { bn: 'স্পন', en: 'Spawn' },
    nodes: [
      { nodeId: 'a', x: 0, z: 0, kind: 'junction' },
      { nodeId: 'b', x: bx, z: 0, kind: 'junction' },
    ],
    segments: [seg(over)],
    pois: [],
    lots: [],
  } as unknown as DistrictData;
  const road = RoadNetwork.fromDistricts([district]);
  const gm = new GameManager({ seed: 3, mode: 'career', data: {} });
  gm.homeNodeId = homeNodeId;
  const session = new GameSession({ gm, road, autoRequests: false });
  session.spawnAtHome();
  return session;
}

/** Signed lateral offset from the a-b centreline (z=0), positive = left of the bike's heading. */
function leftOffset(s: GameSession): number {
  return s.bike.z * -Math.sin(s.bike.heading);
}

describe('spawnAtHome lane + runway', () => {
  it.each([
    ['a', 0, Math.PI / 2],
    ['b', 100, -Math.PI / 2],
  ])('undivided two-way, home %s: left lane, 8 m off node, faces far end', (home, nodeX, heading) => {
    const s = makeSession(home);
    expect(Math.abs(angleDiff(s.bike.heading, heading))).toBeLessThan(1e-6);
    expect(leftOffset(s)).toBeGreaterThanOrEqual(1.2);
    expect(Math.abs(s.bike.x - nodeX)).toBeGreaterThanOrEqual(8 - 1e-6);

    s.bike.speed = 5;
    const out: BikeInfractionKind[] = [];
    detectViolations(
      s.bike,
      s.road.segmentAt(s.bike.x, s.bike.z),
      new SignalController([], 30),
      out,
      { get: (id: string) => s.road.getNode(id) }
    );
    expect(out).not.toContain('wrongWay');
  });

  it('short segment: bike sits at the midpoint', () => {
    const s = makeSession('a', {}, 12);
    expect(s.bike.x).toBeCloseTo(6, 5);
  });

  it('one-way keeps the centreline', () => {
    const s = makeSession('a', { oneWay: true });
    expect(s.bike.z).toBeCloseTo(0, 6);
  });

  it('divided keeps its carriageway offset (>= 1.5 m)', () => {
    const s = makeSession('a', { divided: true });
    expect(Math.abs(s.bike.z)).toBeGreaterThanOrEqual(1.5);
  });
});
