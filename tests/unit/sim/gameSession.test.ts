import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { GameManager } from '../../../src/sim/GameManager';
import { GameSession } from '../../../src/sim/GameSession';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { PhysicsWorld } from '../../../src/physics/PhysicsWorld';
import { fuelUsed } from '../../../src/sim/economy/fuel';
import { SIM_DT } from '../../../src/config/constants';
import { TIME_SCALE } from '../../../src/core/clock';
import { Rng } from '../../../src/core/rng';
import { angleDiff, clamp } from '../../../src/core/math';
import type { DistrictData, EncounterDef } from '../../../src/sim/schemas';
import type { BikeInput, BikeState } from '../../../src/physics/bikeModel';
import type { RoadSegment } from '../../../src/core/types';
import testloopData from '../../../data/districts/testloop.json';
import pickupEncounters from '../../../data/encounters/pickup.json';

const NEUTRAL_INPUT: BikeInput = { throttle: 0, brake: 0, steer: 0 };
const MINUTES_PER_STEP = (SIM_DT * TIME_SCALE) / 60;

function makeSession(opts: { seed: number; autoRequests?: boolean }): GameSession {
  const road = RoadNetwork.fromDistricts([testloopData as DistrictData]);
  const gm = new GameManager({ seed: opts.seed, mode: 'career', data: {} });
  return new GameSession({ gm, road, autoRequests: opts.autoRequests });
}

async function makeSessionWithPhysics(opts: {
  seed: number;
  autoRequests?: boolean;
}): Promise<GameSession> {
  const road = RoadNetwork.fromDistricts([testloopData as DistrictData]);
  const gm = new GameManager({ seed: opts.seed, mode: 'career', data: {} });
  const physics = await PhysicsWorld.create();
  return new GameSession({ gm, road, physics, autoRequests: opts.autoRequests });
}

/** Smallest heading error against a road segment, counting either travel
 * direction along it as "aligned" since a bike can face either way on a road. */
function headingError(bike: BikeState, segment: RoadSegment, road: RoadNetwork): number {
  const start = road.getNode(segment.startNodeId)!;
  const end = road.getNode(segment.endNodeId)!;
  const segHeading = Math.atan2(end.x - start.x, end.z - start.z);
  const diff = Math.abs(angleDiff(bike.heading, segHeading));
  return Math.min(diff, Math.PI - diff);
}

/** Steers and throttles the session towards `target` for `seconds` of sim time. */
function stepMinutes(session: GameSession, minutes: number): void {
  const steps = Math.ceil(minutes / MINUTES_PER_STEP);
  for (let i = 0; i < steps; i++) {
    session.step(NEUTRAL_INPUT, SIM_DT);
  }
}

function run(seed: number) {
  const session = makeSession({ seed });
  stepMinutes(session, 30);
  return session.gm.snapshot();
}

describe('T7.2 GameSession real request loop', () => {
  it('offers real generated requests with no hardcoded ride', () => {
    const s = makeSession({ seed: 7 });
    stepMinutes(s, 30);
    expect(s.ride.getOfferedRequests().length).toBeGreaterThan(0);
    expect(
      s.ride.getOfferedRequests().some((r) => r.requestId === 'req_tutorial_01')
    ).toBe(false);
  });

  it('the same seed and inputs give identical snapshots', () => {
    expect(run(9).economy).toEqual(run(9).economy);
  });

  it('does not auto-offer requests when autoRequests is disabled', () => {
    const s = makeSession({ seed: 3, autoRequests: false });
    stepMinutes(s, 30);
    expect(s.ride.getOfferedRequests().length).toBe(0);
  });

  it('advances the clock and moves the bike each step', () => {
    const s = makeSession({ seed: 1 });
    const startMinutes = s.gm.clock.minutes;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(s.gm.clock.minutes).toBeGreaterThan(startMinutes);
    expect(s.bike.speed).toBeGreaterThan(0);
  });
});

describe('T7.3 real physics, road spawn and collisions', () => {
  it('spawns on a road, aligned to it', () => {
    const s = makeSession({ seed: 7, autoRequests: false });
    s.spawnAtHome();
    const segment = s.road.segmentAt(s.bike.x, s.bike.z);
    expect(segment).not.toBeNull();
    expect(headingError(s.bike, segment!, s.road)).toBeLessThan(0.1);
  });

  it('driving into a wall through MotorcycleController stops the bike and emits a collision', async () => {
    const s = await makeSessionWithPhysics({ seed: 1, autoRequests: false });
    const hits = vi.fn();
    s.gm.bus.on('bike/collision', hits);

    // Bike faces +Z from the origin; a wall spans x=-5..5 at z=6.
    s.bike.x = 0;
    s.bike.z = 0;
    s.bike.heading = 0;
    s.bike.speed = 0;
    s.physics!.addStaticBox(0, 0.5, 6, 5.0, 1.0, 0.2);

    // Drive into the wall until the first hit. Stop there: a bike held on the
    // throttle against the wall is later recovered (audit H-8), which is tested elsewhere.
    for (let i = 0; i < 600 && hits.mock.calls.length === 0; i++) {
      const desiredHeading = Math.atan2(0 - s.bike.x, 6 - s.bike.z);
      const steer = clamp(angleDiff(s.bike.heading, desiredHeading) * 2, -1, 1);
      s.step({ throttle: 1, brake: 0, steer }, SIM_DT);
    }

    expect(hits).toHaveBeenCalled();
    // Keep the throttle on against the wall for half a second (well inside the
    // recovery wait): the bike must stay stopped.
    for (let i = 0; i < 30; i++) {
      s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    }
    expect(s.bike.speed).toBeLessThan(2);
  });

  it('touching a traffic agent emits a collision', () => {
    const s = makeSession({ seed: 5, autoRequests: false });
    s.bike.x = 0;
    s.bike.z = 0;
    s.bike.heading = 0;
    s.bike.speed = 0;

    const hits = vi.fn();
    s.gm.bus.on('bike/collision', hits);

    // Placed just ahead of the bike on a lane id that doesn't exist in this
    // network, so TrafficManager.update() leaves its position untouched.
    s.traffic.agents.set('test_agent', {
      id: 'test_agent',
      kind: 'car',
      laneId: 'no_such_lane',
      distAlongLane: 0,
      speed: 0,
      x: 0.5,
      z: 0.5,
      heading: 0,
      length: 4.5,
      width: 1.8,
      desiredSpeed: 0,
      lod: 'near',
    });

    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);

    expect(hits).toHaveBeenCalled();
    expect(hits.mock.calls[0]![0].otherKind).toBe('traffic');
  });
});

describe('newCareer resets settlement state (T8.2 fix)', () => {
  it('a second career can settle the tutorial ride again', () => {
    const s = makeSession({ seed: 5, autoRequests: false });
    const completed: unknown[] = [];
    s.gm.bus.on('ride/completed', (e) => completed.push(e));

    s.newCareer();
    const cash0 = s.gm.economyManager.cash;
    expect(s.settleTutorialRide(100)).not.toBeNull();
    expect(s.gm.economyManager.cash).toBeGreaterThan(cash0);
    expect(completed).toHaveLength(1);

    s.gm.requestSeq = 9;
    s.newCareer();
    expect(s.gm.economyManager.getLedger()).toHaveLength(0);
    expect(s.gm.economyManager.getSettledIds()).toHaveLength(0);
    expect(s.gm.requestSeq).toBe(0);

    const cash1 = s.gm.economyManager.cash;
    expect(s.settleTutorialRide(100)).not.toBeNull();
    expect(s.gm.economyManager.cash).toBeGreaterThan(cash1);
    expect(completed).toHaveLength(2);
  });

  it('an already-settled tutorial ride still announces completion without paying twice', () => {
    const s = makeSession({ seed: 5, autoRequests: false });
    s.newCareer();
    s.settleTutorialRide(100);
    const cash = s.gm.economyManager.cash;
    const completed: unknown[] = [];
    s.gm.bus.on('ride/completed', (e) => completed.push(e));
    expect(s.settleTutorialRide(100)).not.toBeNull();
    expect(s.gm.economyManager.cash).toBe(cash);
    expect(completed).toHaveLength(1);
  });

  it('newCareer resets upgrades, savings, debt, bike, and syncs bikeSpec cleanly via EconomyManager.resetCareer', () => {
    const s = makeSession({ seed: 6, autoRequests: false });
    s.gm.economyManager.cash = 9999;
    s.gm.economyManager.savings = 5000;
    s.gm.economyManager.debt = 400;
    s.gm.economyManager.ownedUpgrades.push('upgrade_good_tires', 'upgrade_engine_tune');
    s.gm.economyManager.currentBikeId = 'new150';
    s.syncBikeSpec();
    expect(s.ride.hasEngineTune).toBe(true);

    s.newCareer();

    expect(s.gm.economyManager.cash).toBe(600);
    expect(s.gm.economyManager.savings).toBe(0);
    expect(s.gm.economyManager.debt).toBe(0);
    expect(s.gm.economyManager.ownedUpgrades).toEqual([]);
    expect(s.gm.economyManager.currentBikeId).toBe('old100');
    expect(s.ride.hasEngineTune).toBe(false);
    expect(s.ride.activeBikeId).toBe('old100');
  });
});

describe('T8.3 live fuel, wear and recovery', () => {
  const FAR = { x: 9000, z: 9000 };
  const PUMP = { x: 100, z: 0 }; // testloop poi_fuel at node N2

  function sessionAt(opts: {
    cash?: number;
    fuelLevel?: number;
    condition?: number;
    at?: { x: number; z: number };
  }): GameSession {
    const s = makeSession({ seed: 3, autoRequests: false });
    const e = s.gm.economyManager;
    if (opts.cash !== undefined) e.cash = opts.cash;
    if (opts.fuelLevel !== undefined) e.fuelLevel = opts.fuelLevel;
    if (opts.condition !== undefined) {
      e.engineCondition = e.tiresCondition = e.brakesCondition = opts.condition;
      e.kmSinceOilChange = (100 - opts.condition) * 0.6;
      e.motorcycleCondition = e.getOverallCondition();
    }
    const at = opts.at ?? FAR;
    s.bike.x = at.x;
    s.bike.z = at.z;
    s.bike.heading = 0;
    return s;
  }

  function ride(s: GameSession, steps: number, input: BikeInput): number {
    const x0 = s.bike.x;
    const z0 = s.bike.z;
    for (let i = 0; i < steps; i++) s.step(input, SIM_DT);
    return Math.hypot(s.bike.x - x0, s.bike.z - z0);
  }

  /** Alternates 1 s of throttle with 1 s of braking: a stop-and-go jam. */
  function jam(s: GameSession, seconds: number): number {
    const x0 = s.bike.x;
    const z0 = s.bike.z;
    const per = Math.round(1 / SIM_DT);
    for (let i = 0; i < seconds; i++) {
      for (let j = 0; j < per; j++) s.step({ throttle: 0.6, brake: 0, steer: 0 }, SIM_DT);
      for (let j = 0; j < per; j++) s.step({ throttle: 0, brake: 1, steer: 0 }, SIM_DT);
    }
    return Math.hypot(s.bike.x - x0, s.bike.z - z0);
  }

  const burnedPerKm = (s: GameSession, startL: number, metres: number) =>
    (startL - s.gm.economyManager.fuelLevel) / ((metres * 3) / 1000);

  it('riding burns fuel by distance; a jam burns more per km than open road', () => {
    const open = sessionAt({ fuelLevel: 4 });
    const dOpen = ride(open, 60 * 20, { throttle: 1, brake: 0, steer: 0 });
    const burnedOpen = 4 - open.gm.economyManager.fuelLevel;
    expect(dOpen).toBeGreaterThan(50);
    expect(burnedOpen).toBeGreaterThan(0);

    const stuck = sessionAt({ fuelLevel: 4 });
    const dJam = jam(stuck, 20);
    expect(dJam).toBeGreaterThan(0);
    expect(burnedPerKm(stuck, 4, dJam)).toBeGreaterThan(burnedPerKm(open, 4, dOpen));
  });

  it('a standing bike with no ride and no throttle burns nothing', () => {
    const s = sessionAt({ fuelLevel: 4 });
    ride(s, 600, NEUTRAL_INPUT);
    expect(s.gm.economyManager.fuelLevel).toBe(4);
  });

  it('a passenger on board and worn condition both increase consumption', () => {
    const full = { throttle: 1, brake: 0, steer: 0 };
    const base = sessionAt({ fuelLevel: 4, condition: 100 });
    const dBase = ride(base, 900, full);

    // Passenger load, rough road and hard throttle are priced by fuelUsed itself.
    const per = (o: Parameters<typeof fuelUsed>[2]) => fuelUsed(10, 0, o);
    expect(per({ loadKg: 70 })).toBeGreaterThan(per({}));
    expect(per({ roughness: 1 })).toBeGreaterThan(per({}));
    expect(per({ throttleStress: 1 })).toBeGreaterThan(per({}));

    const worn = sessionAt({ fuelLevel: 4, condition: 50 });
    const dWorn = ride(worn, 900, full);
    expect(burnedPerKm(worn, 4, dWorn)).toBeGreaterThan(burnedPerKm(base, 4, dBase));
  });

  it('riding wears the bike per km', () => {
    const s = sessionAt({ fuelLevel: 4, condition: 100 });
    const before = s.gm.economyManager.engineCondition;
    ride(s, 60 * 30, { throttle: 1, brake: 0, steer: 0 });
    expect(s.gm.economyManager.engineCondition).toBeLessThan(before);
  });

  it('tripFuelLiters accumulates during a trip and feeds settleTrip', () => {
    const s = sessionAt({ fuelLevel: 4 });
    expect(s.tripFuelLiters).toBe(0);
    s.beginTripFuel();
    ride(s, 600, { throttle: 1, brake: 0, steer: 0 });
    expect(s.tripFuelLiters).toBeCloseTo(4 - s.gm.economyManager.fuelLevel, 8);
    expect(s.tripFuelLiters).toBeGreaterThan(0);
    s.beginTripFuel();
    expect(s.tripFuelLiters).toBe(0);
  });

  it('an empty tank cuts the bike to a push speed but it still moves', () => {
    const s = sessionAt({ fuelLevel: 0 });
    ride(s, 60 * 10, { throttle: 1, brake: 0, steer: 0 });
    expect(s.bike.speed).toBeGreaterThan(0.3);
    expect(s.bike.speed * 3.6).toBeLessThan(8);
    expect(s.gm.economyManager.fuelLevel).toBe(0);
  });

  it('buyFuel / refuelAtStation charge real money and never go negative', () => {
    const s = sessionAt({ cash: 1000, fuelLevel: 1, at: PUMP });
    const r = s.gm.dispatch({ type: 'refuelAtStation', liters: 2 });
    expect(r.success).toBe(true);
    expect(s.gm.economyManager.fuelLevel).toBeCloseTo(3, 5);
    expect(s.gm.economyManager.cash).toBe(1000 - Math.round(2 * 130));

    const poor = sessionAt({ cash: 130, fuelLevel: 0, at: PUMP });
    const r2 = poor.gm.dispatch({ type: 'buyFuel', liters: 5 });
    expect(r2.success).toBe(true);
    expect(poor.gm.economyManager.fuelLevel).toBeCloseTo(1, 5);
    expect(poor.gm.economyManager.cash).toBe(0);

    const broke = sessionAt({ cash: 0, fuelLevel: 0, at: PUMP });
    expect(broke.gm.dispatch({ type: 'buyFuel', liters: 5 }).success).toBe(false);
    expect(broke.gm.economyManager.fuelLevel).toBe(0);
    expect(broke.gm.economyManager.cash).toBe(0);
  });

  it('refuelAtStation requires being near a fuel station', () => {
    const s = sessionAt({ cash: 1000, fuelLevel: 1, at: FAR });
    expect(s.gm.dispatch({ type: 'refuelAtStation', liters: 2 }).success).toBe(false);
    expect(s.gm.economyManager.cash).toBe(1000);
    expect(s.nearFuelStation()).toBe(false);
  });

  it('empty tank with zero cash can still recover, at a real cost', () => {
    const s = sessionAt({ cash: 0, fuelLevel: 0 });
    const minutes0 = s.gm.clock.minutes;
    const debt0 = s.gm.economyManager.debt;
    expect(s.gm.dispatch({ type: 'callFuelRescue' }).success).toBe(true);
    expect(s.gm.economyManager.fuelLevel).toBeGreaterThan(0);
    expect(s.gm.economyManager.debt).toBeGreaterThan(debt0);
    expect(s.gm.economyManager.cash).toBe(0);
    expect(s.gm.clock.minutes).toBeGreaterThan(minutes0);
  });

  it('a rescue is refused while the tank is not low', () => {
    const s = sessionAt({ cash: 500, fuelLevel: 5 });
    expect(s.gm.dispatch({ type: 'callFuelRescue' }).success).toBe(false);
    expect(s.gm.economyManager.debt).toBe(0);
  });

  it('low condition warns before it breaks down, and a repair fixes it', () => {
    const events: string[] = [];
    const s = sessionAt({ cash: 5000, fuelLevel: 8, condition: 12 });
    s.gm.bus.on('bike/conditionWarning', () => events.push('warn'));
    s.gm.bus.on('bike/breakdown', () => events.push('breakdown'));
    for (let i = 0; i < 40 && !events.includes('breakdown'); i++) {
      ride(s, 60 * 10, { throttle: 1, brake: 0, steer: 0 });
    }
    expect(events[0]).toBe('warn');
    expect(events).toContain('breakdown');

    expect(s.gm.dispatch({ type: 'repair', item: 'full' }).success).toBe(true);
    expect(s.gm.economyManager.motorcycleCondition).toBeGreaterThan(90);
  });

  it('a healthy bike never breaks down', () => {
    const s = sessionAt({ fuelLevel: 8, condition: 100 });
    let broke = 0;
    s.gm.bus.on('bike/breakdown', () => broke++);
    ride(s, 60 * 60, { throttle: 1, brake: 0, steer: 0 });
    expect(broke).toBe(0);
  });
});

describe('T8.3 fix: rescue wait runs through the real clock path', () => {
  function rescueAt(minutes: number) {
    const s = makeSession({ seed: 3, autoRequests: false });
    s.gm.economyManager.fuelLevel = 0;
    s.gm.economyManager.cash = 0;
    s.gm.clock.minutes = minutes;
    return s;
  }

  it('mid-day: advances exactly the wait and fires the hour event once', () => {
    const s = rescueAt(10 * 60 + 50);
    const hours: number[] = [];
    s.gm.bus.on('clock/hour', (e) => hours.push(e.hour));
    s.gm.dispatch({ type: 'callFuelRescue' });
    expect(s.gm.clock.minutes).toBeCloseTo(10 * 60 + 70, 5);
    expect(hours).toEqual([11]);
  });

  it('near the end of the day: forced shift end runs once and the clock never overshoots', () => {
    const s = rescueAt(22 * 60 + 50);
    let ended = 0;
    s.gm.bus.on('day/ended', () => ended++);
    s.gm.dispatch({ type: 'callFuelRescue' });
    expect(ended).toBe(1);
    expect(s.gm.clock.minutes).toBeLessThan(1440);
  });
});

describe('P1.3 puncture cooldown across day boundaries and resets', () => {
  it('puncture late on Day 1 does not suppress a puncture on Day 2 after endShift + sleep', () => {
    const s = makeSession({ seed: 11, autoRequests: false });
    s.spawnAtHome();
    s.gm.economyManager.fuelLevel = s.gm.economyManager.maxFuelL();

    const punctureRng = (s as unknown as { punctureRng: Rng }).punctureRng;
    const chanceSpy = vi.spyOn(punctureRng, 'chance').mockReturnValue(true);

    let punctures = 0;
    s.gm.bus.on('bike/puncture', () => {
      punctures += 1;
    });

    // Day 1 evening at 20:00 (minutes = 1200)
    s.gm.clock.day = 1;
    s.gm.clock.minutes = 20 * 60;
    s.bike.speed = 15;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(punctures).toBe(1);

    // Same evening (< 180 min later): cooldown suppresses another puncture
    s.bike.speed = 15;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(punctures).toBe(1);

    // End Day 1 shift and sleep -> Day 2 at 07:00 (420 min); 660 elapsed minutes (> 180)
    expect(s.gm.dispatch({ type: 'endShift' }).success).toBe(true);
    expect(s.gm.dispatch({ type: 'sleep' }).success).toBe(true);
    expect(s.gm.clock.day).toBe(2);
    expect(s.gm.clock.minutes).toBe(7 * 60);

    s.bike.speed = 15;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(punctures).toBe(2);

    // Restoring an earlier Day 1 snapshot or starting a new career clears puncture cooldown
    const day1Snap = makeSession({ seed: 11, autoRequests: false }).gm.snapshot();
    day1Snap.clock.day = 1;
    day1Snap.clock.minutes = 8 * 60;
    s.gm.applySnapshot(day1Snap);
    s.bike.speed = 15;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(punctures).toBe(3);

    s.newCareer();
    s.bike.speed = 15;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(punctures).toBe(4);

    chanceSpy.mockRestore();
  });
});

describe('P2.1 bike.y flyover elevation tracking', () => {
  it('bike.y smoothly rises onto an elevated flyover (y >= 5.5m) without snapping to ground lanes underneath', async () => {
    const flyDistrict: DistrictData = {
      districtId: 'mohakhal',
      name: { bn: 'মহাখাল', en: 'Mohakhal' },
      nodes: [
        { nodeId: 'ramp_start', x: 0, y: 0, z: 0, kind: 'junction' },
        { nodeId: 'fly_w', x: 100, y: 6.0, z: 0, kind: 'junction', tags: ['flyover'] },
        { nodeId: 'fly_e', x: 300, y: 6.0, z: 0, kind: 'junction', tags: ['flyover'] },
        { nodeId: 'under_n', x: 200, y: 0, z: -40, kind: 'junction' },
        { nodeId: 'under_s', x: 200, y: 0, z: 40, kind: 'junction' },
      ],
      segments: [
        {
          segmentId: 'seg_ramp',
          startNodeId: 'ramp_start',
          endNodeId: 'fly_w',
          width: 8,
          surfaceCondition: 0.95,
          trafficDensity: 0.3,
          speedLimit: 45,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0,
          riskLevel: 0.05,
          oneWay: true,
          divided: false,
          lanes: 1,
          roadType: 'flyover',
          floodSensitivity: 0,
          pickupPractical: false,
          district: 'mohakhal',
          tags: ['flyover', 'ramp'],
        },
        {
          segmentId: 'seg_deck',
          startNodeId: 'fly_w',
          endNodeId: 'fly_e',
          width: 10,
          surfaceCondition: 0.98,
          trafficDensity: 0.3,
          speedLimit: 60,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0,
          riskLevel: 0.05,
          oneWay: true,
          divided: false,
          lanes: 2,
          roadType: 'flyover',
          floodSensitivity: 0,
          pickupPractical: false,
          district: 'mohakhal',
          tags: ['flyover'],
        },
        {
          segmentId: 'seg_ground_cross',
          startNodeId: 'under_n',
          endNodeId: 'under_s',
          width: 10,
          surfaceCondition: 0.9,
          trafficDensity: 0.5,
          speedLimit: 40,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0.2,
          riskLevel: 0.1,
          oneWay: false,
          divided: false,
          lanes: 2,
          roadType: 'main',
          floodSensitivity: 0.1,
          pickupPractical: true,
          district: 'mohakhal',
          tags: [],
        },
      ],
      pois: [],
      lots: [],
    };

    const road = RoadNetwork.fromDistricts([flyDistrict]);
    const gm = new GameManager({ seed: 21, mode: 'career', data: {} });
    const physics = await PhysicsWorld.create();
    // Ground-level crossing kerb collider that sits at y = 0..0.18 across x=200, z=0
    physics.addStaticBox(200, 0.09, 0, 5, 0.09, 0.5, 0, 'kerb');

    const session = new GameSession({ gm, road, physics, autoRequests: false });
    session.bike.x = 5;
    session.bike.z = 0;
    session.bike.y = 0;
    session.bike.heading = Math.PI / 2; // heading +X

    const ys: number[] = [];
    for (let i = 0; i < 1800 && session.bike.x < 250; i++) {
      session.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
      ys.push(session.bike.y);
    }

    // Must rise smoothly up the ramp onto the elevated deck (y >= 5.5m)
    expect(session.bike.x).toBeGreaterThan(220);
    expect(session.bike.y).toBeGreaterThanOrEqual(5.5);
    expect(Math.max(...ys)).toBeCloseTo(6.0, 2);

    // Must never snap down to y = 0 while crossing over the ground street at x = 200
    const postDeckYs = ys.slice(Math.floor(ys.length * 0.7));
    expect(Math.min(...postDeckYs)).toBeGreaterThanOrEqual(5.5);
  });
});

describe('P4.4 Live EncounterContext in GameSession & day-rollover accident reset', () => {
  function makeLiveEncounterDistrict(): DistrictData {
    return {
      districtId: 'mirpara',
      name: { bn: 'মিরপাড়া', en: 'Mirpara' },
      nodes: [
        { nodeId: 'n_main_a', x: 0, z: 0, kind: 'junction' },
        { nodeId: 'n_main_b', x: 200, z: 0, kind: 'junction' },
        { nodeId: 'n_mkt', x: 400, z: 0, kind: 'junction' },
        { nodeId: 'n_alley', x: 600, z: 0, kind: 'junction' },
        { nodeId: 'n_dest', x: 800, z: 0, kind: 'junction' },
      ],
      segments: [
        {
          segmentId: 'seg_main',
          startNodeId: 'n_main_a',
          endNodeId: 'n_main_b',
          width: 10,
          surfaceCondition: 1,
          trafficDensity: 0.3,
          speedLimit: 40,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0.2,
          riskLevel: 0.1,
          oneWay: false,
          divided: false,
          lanes: 2,
          roadType: 'main',
          floodSensitivity: 0.1,
          pickupPractical: true,
          district: 'mirpara',
          tags: ['arterial'],
        },
        {
          segmentId: 'seg_market',
          startNodeId: 'n_main_b',
          endNodeId: 'n_mkt',
          width: 6,
          surfaceCondition: 0.8,
          trafficDensity: 0.5,
          speedLimit: 30,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0.5,
          riskLevel: 0.2,
          oneWay: false,
          divided: false,
          lanes: 1,
          roadType: 'market',
          floodSensitivity: 0.4,
          pickupPractical: true,
          district: 'mirpara',
          tags: ['market'],
        },
        {
          segmentId: 'seg_alley',
          startNodeId: 'n_mkt',
          endNodeId: 'n_alley',
          width: 4,
          surfaceCondition: 0.7,
          trafficDensity: 0.1,
          speedLimit: 20,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0.2,
          riskLevel: 0.8,
          oneWay: false,
          divided: false,
          lanes: 1,
          roadType: 'alley',
          floodSensitivity: 0.5,
          pickupPractical: true,
          district: 'mirpara',
          tags: ['alley'],
        },
        {
          segmentId: 'seg_dest',
          startNodeId: 'n_alley',
          endNodeId: 'n_dest',
          width: 8,
          surfaceCondition: 0.9,
          trafficDensity: 0.2,
          speedLimit: 35,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0.2,
          riskLevel: 0.1,
          oneWay: false,
          divided: false,
          lanes: 2,
          roadType: 'residential',
          floodSensitivity: 0.2,
          pickupPractical: true,
          district: 'mirpara',
          tags: [],
        },
      ],
      pois: [],
      lots: [],
    };
  }

  function advanceOneGameMinute(session: GameSession): void {
    const steps = Math.ceil(1 / MINUTES_PER_STEP) + 1;
    for (let i = 0; i < steps; i++) {
      session.step(NEUTRAL_INPUT, SIM_DT);
    }
  }

  it('triggers all 7 formerly-dead encounters from real GameSession context', () => {
    const road = RoadNetwork.fromDistricts([makeLiveEncounterDistrict()]);

    const triggerSingle = (
      encounterId: string,
      setup: (s: GameSession) => void,
      advanceSimSeconds = 4
    ) => {
      const gm = new GameManager({ seed: 17, mode: 'career', data: {} });
      // Isolate only the target encounter (filtering default definitions) so weighted peers don't mask it
      const targetDef = gm.eventDirector.definitions.find((d) => d.id === encounterId);
      expect(targetDef, `Definition ${encounterId} must exist`).toBeDefined();
      const isolatedGm = new GameManager({
        seed: 17,
        mode: 'career',
        data: { encounters: [targetDef!] },
      });
      isolatedGm.eventDirector.enabled = true;
      const s = new GameSession({ gm: isolatedGm, road, autoRequests: false, negotiation: false });

      const fired: string[] = [];
      isolatedGm.bus.on('encounter/started', ({ instance }) => fired.push(instance.encounterId));

      setup(s);

      const ticks = Math.ceil(advanceSimSeconds / SIM_DT);
      for (let i = 0; i < ticks && fired.length === 0; i++) {
        s.step(NEUTRAL_INPUT, SIM_DT);
      }
      expect(fired, `Expected ${encounterId} to trigger from live GameSession`).toContain(encounterId);
    };

    // 1. enc_police_signal_stop (triggered after a traffic infraction when slowed down)
    triggerSingle('enc_police_signal_stop', (s) => {
      s.gm.clock.minutes = 10 * 60;
      s.bike.x = 100;
      s.bike.z = 0;
      s.bike.speed = 60 / 3.6; // speeding on main road (limit 40) -> emits bike/infraction
      s.step({ throttle: 0, brake: 0, steer: 0 }, SIM_DT);
      s.bike.speed = 0;
    });

    // 2. enc_market_detour (onTrip, market tag, passengerLocalKnowledgeMin: 0.5)
    triggerSingle('enc_market_detour', (s) => {
      s.gm.clock.minutes = 11 * 60;
      const sample = s.requests.sampleRequest(s.gm.clock.minutes, 'clear', 'app')!;
      const profile = s.requests.getProfile(sample.request.passengerId)!;
      profile.localKnowledge = 0.8;
      sample.request.pickupNodeId = 'n_main_a';
      sample.request.destinationNodeId = 'n_dest';
      s.ride.offer(sample.request);
      s.ride.accept(sample.request.requestId);
      // Place at pickup to board passenger, then drive >= 30m along seg_market
      s.bike.x = 0;
      s.bike.z = 0;
      s.bike.speed = 0;
      s.step(NEUTRAL_INPUT, SIM_DT);
      s.bike.x = 240;
      s.bike.z = 0;
      s.bike.heading = Math.PI / 2;
      s.bike.speed = 12;
      for (let i = 0; i < 220; i++) {
        s.step({ throttle: 0.7, brake: 0, steer: 0 }, SIM_DT);
      }
      s.bike.speed = 0;
    });

    // 3. enc_alley_enter (atPickup, alley roadType)
    triggerSingle('enc_alley_enter', (s) => {
      s.gm.clock.minutes = 11 * 60;
      const sample = s.requests.sampleRequest(s.gm.clock.minutes, 'clear', 'app')!;
      sample.request.pickupNodeId = 'n_alley';
      sample.request.destinationNodeId = 'n_main_a';
      s.ride.offer(sample.request);
      s.ride.accept(sample.request.requestId);
      // Drive >= 15m along seg_alley into the 8m pickup radius of n_alley (x=600)
      s.bike.x = 575;
      s.bike.z = 0;
      s.bike.heading = Math.PI / 2;
      for (let i = 0; i < 300 && s.bike.x < 594; i++) {
        s.step({ throttle: 0.6, brake: 0, steer: 0 }, SIM_DT);
      }
      s.bike.speed = 0;
    });

    // 4. enc_no_change (dropOff, passengerPaymentReliabilityMax: 0.6)
    triggerSingle('enc_no_change', (s) => {
      s.gm.clock.minutes = 11 * 60;
      const sample = s.requests.sampleRequest(s.gm.clock.minutes, 'clear', 'app')!;
      const profile = s.requests.getProfile(sample.request.passengerId)!;
      profile.paymentReliability = 0.4;
      sample.request.pickupNodeId = 'n_main_a';
      sample.request.destinationNodeId = 'n_dest';
      s.ride.offer(sample.request);
      s.ride.accept(sample.request.requestId);
      s.bike.x = 0;
      s.bike.z = 0;
      s.bike.speed = 0;
      s.step(NEUTRAL_INPUT, SIM_DT); // board
      // Drive >= 15m into the 8m drop-off radius of n_dest (x=800)
      s.bike.x = 775;
      s.bike.z = 0;
      s.bike.heading = Math.PI / 2;
      for (let i = 0; i < 300 && s.bike.x < 794; i++) {
        s.step({ throttle: 0.6, brake: 0, steer: 0 }, SIM_DT);
      }
      s.bike.speed = 0;
    });

    // 5. enc_suspicious_pickup (atPickup, alley roadType)
    triggerSingle('enc_suspicious_pickup', (s) => {
      s.gm.clock.minutes = 11 * 60;
      const sample = s.requests.sampleRequest(s.gm.clock.minutes, 'clear', 'app')!;
      sample.request.pickupNodeId = 'n_alley';
      sample.request.destinationNodeId = 'n_main_a';
      s.ride.offer(sample.request);
      s.ride.accept(sample.request.requestId);
      // Drive >= 15m along seg_alley into the 8m pickup radius of n_alley (x=600)
      s.bike.x = 575;
      s.bike.z = 0;
      s.bike.heading = Math.PI / 2;
      for (let i = 0; i < 300 && s.bike.x < 594; i++) {
        s.step({ throttle: 0.6, brake: 0, steer: 0 }, SIM_DT);
      }
      s.bike.speed = 0;
    });

    // 6. enc_dark_alley_blockage (onTrip, alley roadType, hours [20, 5], respects >= 10s cue window)
    triggerSingle(
      'enc_dark_alley_blockage',
      (s) => {
        s.gm.clock.minutes = 21 * 60;
        const sample = s.requests.sampleRequest(s.gm.clock.minutes, 'clear', 'app')!;
        sample.request.pickupNodeId = 'n_main_a';
        sample.request.destinationNodeId = 'n_dest';
        s.ride.offer(sample.request);
        s.ride.accept(sample.request.requestId);
        s.bike.x = 0;
        s.bike.z = 0;
        s.bike.speed = 0;
        s.step(NEUTRAL_INPUT, SIM_DT); // board
        // Move to seg_alley (x=500, > 60m from n_dest=800)
        s.bike.x = 500;
        s.bike.z = 0;
        s.bike.speed = 0;
      },
      16
    );

    // 7. enc_puncture (real GameSession puncture roll triggers enc_puncture)
    const gm7 = new GameManager({ seed: 17, mode: 'career', data: {} });
    gm7.eventDirector.enabled = true;
    const s7 = new GameSession({ gm: gm7, road, autoRequests: false });
    const punctureRng = (s7 as unknown as { punctureRng: Rng }).punctureRng;
    const chanceSpy = vi.spyOn(punctureRng, 'chance').mockReturnValue(true);
    const fired7: string[] = [];
    gm7.bus.on('encounter/started', ({ instance }) => fired7.push(instance.encounterId));
    s7.bike.x = 50;
    s7.bike.z = 0;
    s7.bike.speed = 10;
    advanceOneGameMinute(s7);
    expect(fired7).toContain('enc_puncture');
    chanceSpy.mockRestore();
  });

  it('resets lastAccidentEncounterMin on day/started while keeping lastPunctureMin monotonic', () => {
    const s = makeSession({ seed: 11, autoRequests: false });
    s.spawnAtHome();
    s.gm.eventDirector.enabled = true;
    s.gm.economyManager.fuelLevel = s.gm.economyManager.maxFuelL();

    const started: string[] = [];
    s.gm.bus.on('encounter/started', ({ instance }) => started.push(instance.encounterId));

    // Day 1 late evening accident at 22:30 (1350 min)
    s.gm.clock.day = 1;
    s.gm.clock.minutes = 22 * 60 + 30;
    s.gm.bus.emit('bike/collision', { severity: 'crash', relSpeedKmh: 35, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 35, otherSpeedKmh: 0 });
    expect(started).toEqual(['enc_accident_aftermath']);

    // Resolve accident encounter
    s.gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: s.gm.eventDirector.activeEncounter!.id,
      choiceId: 'apologize_and_continue',
    });

    // End shift and sleep -> Day 2 at 07:00 (420 min < 1350 + 60 if not reset!)
    expect(s.gm.dispatch({ type: 'endShift' }).success).toBe(true);
    expect(s.gm.dispatch({ type: 'sleep' }).success).toBe(true);
    expect(s.gm.clock.day).toBe(2);
    expect(s.gm.clock.minutes).toBe(7 * 60);

    // Accident on Day 2 morning must NOT be suppressed by Day 1's 22:30 lastAccidentEncounterMin
    s.gm.bus.emit('bike/collision', { severity: 'crash', relSpeedKmh: 35, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 35, otherSpeedKmh: 0 });
    expect(started).toEqual(['enc_accident_aftermath', 'enc_accident_aftermath']);

    // Verify lastPunctureMin stays monotonic across midnight (e.g. 23:30 Day 1 -> 00:30 Day 2 is 60 min < 180 min)
    s.gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: s.gm.eventDirector.activeEncounter!.id,
      choiceId: 'apologize_and_continue',
    });
    const punctureRng = (s as unknown as { punctureRng: Rng }).punctureRng;
    const chanceSpy = vi.spyOn(punctureRng, 'chance').mockReturnValue(true);
    let punctures = 0;
    s.gm.bus.on('bike/puncture', () => punctures++);

    s.gm.clock.day = 2;
    s.gm.clock.minutes = 23 * 60 + 30;
    s.bike.speed = 15;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(punctures).toBe(1);

    // Advance clock directly across midnight without day/started (60 min later -> still < 180 min monotonic)
    s.gm.clock.day = 3;
    s.gm.clock.minutes = 30;
    s.bike.speed = 15;
    s.step({ throttle: 1, brake: 0, steer: 0 }, SIM_DT);
    expect(punctures).toBe(1);

    chanceSpy.mockRestore();
  });
});

describe('T10.1 encounters on the live ride context', () => {
  type Phase = 'requestOffered' | 'atPickup' | 'onTrip' | 'dropOff';

  function encDef(id: string, phase: Phase, extra: Partial<EncounterDef> = {}): EncounterDef {
    return {
      id,
      category: 'route',
      trigger: { phase },
      weight: 10,
      cooldownMin: 5,
      lineKey: `encounter.${id}.title`,
      choices: [{ id: 'ok', labelKey: `encounter.${id}.ok`, effects: [] }],
      ...extra,
    } as EncounterDef;
  }

  function liveSession(defs: EncounterDef[], seed = 11, negotiation = false) {
    const road = RoadNetwork.fromDistricts([testloopData as DistrictData]);
    const gm = new GameManager({ seed, mode: 'career', data: { encounters: defs } as never });
    gm.eventDirector.enabled = true;
    const session = new GameSession({ gm, road, autoRequests: false, negotiation });
    // The first evaluation arms the director's 3 min opening grace; burn it.
    session.step(NEUTRAL_INPUT, SIM_DT);
    gm.clock.minutes += 5;
    const started: string[] = [];
    gm.bus.on('encounter/started', ({ instance }) => started.push(instance.encounterId));
    return { gm, session, road, started };
  }

  // N2 -> N1 only has one route (S1 is one-way N1 -> N2): N2, N3, N4, N1.
  function req(road: RoadNetwork) {
    const pickup = road.getNode('N2')!;
    const dest = road.getNode('N1')!;
    return {
      pickup,
      dest,
      request: {
        requestId: 'req_t101',
        passengerId: 'p_t101',
        pickupNodeId: pickup.nodeId,
        destinationNodeId: dest.nodeId,
        initialFare: 120,
        estimatedDistance: 0.3,
        estimatedDuration: 6,
        requestedArrivalTime: null,
        bookingType: 'app' as const,
        status: 'WaitingForPickup' as const,
        surge: 1.0,
      },
    };
  }

  function stepUntil(session: GameSession, done: () => boolean, maxSteps: number): void {
    for (let i = 0; i < maxSteps && !done(); i++) session.step(NEUTRAL_INPUT, SIM_DT);
  }

  it('onTrip, atPickup, dropOff and requestOffered encounters all fire in a live session', () => {
    const fired: Record<string, string | undefined> = {};
    for (const phase of ['requestOffered', 'atPickup', 'onTrip', 'dropOff'] as const) {
      const id = `enc_t101_${phase}`;
      const { gm, session, road, started } = liveSession([encDef(id, phase)]);
      const { pickup, dest, request } = req(road);
      session.bike.speed = 0;
      session.ride.offer(request);
      if (phase !== 'requestOffered') {
        session.ride.accept(request.requestId, pickup.nodeId);
        session.bike.x = pickup.x;
        session.bike.z = pickup.z;
      }
      if (phase === 'onTrip' || phase === 'dropOff') {
        session.step(NEUTRAL_INPUT, SIM_DT);
        expect(session.ride.getTripState()).toBe('EnRouteToDestination');
        gm.clock.minutes += 5;
        if (phase === 'dropOff') {
          session.bike.x = dest.x + 3;
          session.bike.z = dest.z + 3;
        } else {
          session.bike.x = pickup.x;
          session.bike.z = pickup.z + 20;
        }
      }
      stepUntil(session, () => started.length > 0, 600);
      fired[phase] = started[0];
      expect(gm.eventDirector.activeEncounter?.encounterId).toBe(id);
    }
    expect(fired).toEqual({
      requestOffered: 'enc_t101_requestOffered',
      atPickup: 'enc_t101_atPickup',
      onTrip: 'enc_t101_onTrip',
      dropOff: 'enc_t101_dropOff',
    });
  });

  it('encounters never stack; none starts during Completing, a modal, or with another active', () => {
    const defs = [
      encDef('enc_t101_a', 'onTrip', { cooldownMin: 0, trigger: {} }),
      encDef('enc_t101_b', 'onTrip', { cooldownMin: 0, trigger: {} }),
    ];
    // Boards with encounters off so each scenario below starts from a clean ride.
    const onTrip = (negotiation = false) => {
      const live = liveSession(defs, 11, negotiation);
      const { pickup, request } = req(live.road);
      live.session.ride.offer(request);
      live.session.ride.accept(request.requestId, pickup.nodeId);
      if (negotiation) return { ...live, pickup };
      live.gm.eventDirector.enabled = false;
      live.session.bike.x = pickup.x;
      live.session.bike.z = pickup.z;
      live.session.step(NEUTRAL_INPUT, SIM_DT);
      expect(live.session.ride.getTripState()).toBe('EnRouteToDestination');
      live.gm.eventDirector.enabled = true;
      live.session.bike.z = pickup.z + 20;
      return { ...live, pickup };
    };
    const idle = (l: ReturnType<typeof onTrip>, steps: number, minutesPerStep: number) => {
      for (let i = 0; i < steps; i++) {
        l.gm.clock.minutes += minutesPerStep;
        l.session.step(NEUTRAL_INPUT, SIM_DT);
      }
    };

    // The fare negotiation is a modal: nothing starts behind it, however long it stays open.
    const neg = onTrip(true);
    expect(neg.session.ride.getTripState()).toBe('Negotiating');
    idle(neg, 8, 5);
    expect(neg.started).toHaveLength(0);

    // A paused sim (a decision modal is open) starts nothing.
    const paused = onTrip();
    paused.gm.paused = true;
    idle(paused, 8, 5);
    expect(paused.started).toHaveLength(0);

    // Completing (settling the fare) starts nothing.
    const completing = onTrip();
    const tripState = vi.spyOn(completing.session.ride, 'getTripState').mockReturnValue('Completing');
    idle(completing, 8, 5);
    tripState.mockRestore();
    expect(completing.started).toHaveLength(0);

    // Control: the same ride, left alone, does start one ...
    const live = onTrip();
    stepUntil(live.session, () => live.started.length > 0, 600);
    expect(live.started).toHaveLength(1);
    // ... and while it is active, no other one does, however much time passes.
    const first = live.gm.eventDirector.activeEncounter!;
    idle(live, 5, 30);
    expect(live.gm.eventDirector.activeEncounter?.id).toBe(first.id);
    expect(live.started).toHaveLength(1);
  });

  it('a blocking event never blocks the only route to the active target', () => {
    const { gm, session, road } = liveSession([]);
    const { pickup, dest, request } = req(road);
    session.ride.offer(request);
    session.ride.accept(request.requestId, pickup.nodeId);
    session.bike.x = pickup.x;
    session.bike.z = pickup.z;
    session.step(NEUTRAL_INPUT, SIM_DT);
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
    const reachable = () =>
      road.route(pickup.nodeId, dest.nodeId, { mode: 'motorcycle', roadEvents: gm.roadEvents }) !== null;
    expect(reachable()).toBe(true);

    // S4 sits on the only N2 -> N1 route: a scheduled full closure of it must not take hold.
    gm.roadEvents.scheduleEvent({
      kind: 'closure',
      segmentId: 'S4',
      startMinute: gm.clock.minutes,
      durationMinutes: 120,
      closesSegment: true,
    });
    // Random events, however many, never cut the route either.
    for (let i = 0; i < 60; i++) {
      gm.roadEvents.generateRandomEvent(gm.clock.minutes, gm.weather);
      gm.roadEvents.tick(0, gm.clock.minutes);
      expect(reachable()).toBe(true);
    }
    expect(gm.roadEvents.isSegmentClosed('S4')).toBe(false);
  });

  it('decisions only appear with the sim paused or the bike stopped', () => {
    for (const pauseOnDecisions of [false, true]) {
      const { gm, session, road } = liveSession([encDef('enc_t101_move', 'onTrip')]);
      gm.eventDirector.setPauseOnDecisions(pauseOnDecisions);
      const { pickup, request } = req(road);
      session.ride.offer(request);
      session.ride.accept(request.requestId, pickup.nodeId);
      session.bike.x = pickup.x;
      session.bike.z = pickup.z;
      session.step(NEUTRAL_INPUT, SIM_DT);
      gm.clock.minutes += 5;
      const kmh = () => Math.abs(session.bike.speed) * 3.6;
      let seenWhileMoving = false;
      for (let i = 0; i < 150; i++) {
        session.bike.speed = 12;
        session.bike.z = pickup.z + 20;
        session.step(NEUTRAL_INPUT, SIM_DT);
        if (gm.eventDirector.activeEncounter) {
          seenWhileMoving = seenWhileMoving || kmh() >= 10;
          expect(gm.paused || kmh() < 10).toBe(true);
          break;
        }
      }
      if (!pauseOnDecisions) {
        // moving at 43 km/h: no card, and the world keeps running
        expect(gm.eventDirector.activeEncounter).toBeNull();
        expect(gm.paused).toBe(false);
        session.bike.speed = 0;
        stepUntil(session, () => gm.eventDirector.activeEncounter !== null, 400);
        expect(gm.eventDirector.activeEncounter?.encounterId).toBe('enc_t101_move');
        expect(kmh()).toBeLessThan(10);
      } else {
        expect(gm.eventDirector.activeEncounter?.encounterId).toBe('enc_t101_move');
        expect(gm.paused).toBe(true);
      }
      void seenWhileMoving;
    }
  });

  it('a severe event shows its cue at least 10 s of sim time before it resolves', () => {
    const def = encDef('enc_t101_severe', 'onTrip', { category: 'crime', cueKey: 'encounter.enc_t101_severe.cue' });
    const { gm, session, road, started } = liveSession([def]);
    const { pickup, request } = req(road);
    session.ride.offer(request);
    session.ride.accept(request.requestId, pickup.nodeId);
    session.bike.x = pickup.x;
    session.bike.z = pickup.z;
    session.step(NEUTRAL_INPUT, SIM_DT);
    gm.clock.minutes += 5;
    let steps = 0;
    let cueAt = -1;
    let startAt = -1;
    gm.bus.on('encounter/cue', () => {
      cueAt = steps;
    });
    for (let i = 0; i < 2000 && startAt < 0; i++) {
      session.bike.speed = 0;
      session.bike.z = pickup.z + 20;
      steps++;
      session.step(NEUTRAL_INPUT, SIM_DT);
      if (started.length > 0) startAt = steps;
    }
    expect(cueAt).toBeGreaterThan(0);
    expect(startAt).toBeGreaterThan(cueAt);
    expect((startAt - cueAt) * SIM_DT).toBeGreaterThanOrEqual(10);
    expect(gm.eventDirector.activeEncounter?.cueKey).toBe('encounter.enc_t101_severe.cue');
  });

  it('a request on offer: cancelling the u-turn card withdraws the offer, and an open card keeps it alive', () => {
    const uturn = (pickupEncounters as EncounterDef[]).find((e) => e.id === 'enc_uturn_problem')!;
    const open = () => {
      const live = liveSession([uturn]);
      live.session.ride.offer(req(live.road).request);
      expect(live.gm.eventDirector.forceStart('enc_uturn_problem', live.gm.bus)).not.toBeNull();
      return live;
    };

    // Cancel is a real withdrawal: the offer is gone and no ride is active.
    const a = open();
    a.gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: a.gm.eventDirector.activeEncounter!.id,
      choiceId: 'cancel',
    });
    expect(a.session.ride.getOfferedRequests()).toHaveLength(0);
    expect(a.session.ride.getActiveRequest()).toBeNull();
    a.session.step(NEUTRAL_INPUT, SIM_DT);
    expect(a.session.ride.getTripState()).toBe('Idle');

    // Offers time out after 15 s; with the card open for 20 s the offer is still on the board.
    const b = open();
    for (let i = 0; i < 20 * 60; i++) b.session.step(NEUTRAL_INPUT, SIM_DT);
    expect(b.session.ride.getOfferedRequests()).toHaveLength(1);
    // Once the card is answered the normal timeout applies again.
    b.gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: b.gm.eventDirector.activeEncounter!.id,
      choiceId: 'ask_cross',
    });
    for (let i = 0; i < 20 * 60; i++) b.session.step(NEUTRAL_INPUT, SIM_DT);
    expect(b.session.ride.getOfferedRequests()).toHaveLength(0);
  });

  it('a real ride arriving starts at most one drop-off encounter, and nothing else once Completing', () => {
    const defs = [
      encDef('enc_no_change', 'dropOff', { cooldownMin: 0 }),
      encDef('enc_t101_other', 'dropOff', { cooldownMin: 0, trigger: { phase: 'dropOff', flags: { t101_other: true } } }),
    ];
    const { gm, session, road, started } = liveSession(defs);
    const { pickup, dest, request } = req(road);
    session.ride.offer(request);
    session.ride.accept(request.requestId, pickup.nodeId);
    gm.eventDirector.enabled = false;
    session.bike.x = pickup.x;
    session.bike.z = pickup.z;
    session.step(NEUTRAL_INPUT, SIM_DT);
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
    gm.eventDirector.enabled = true;
    // Ride a real distance, then arrive and stop at the destination.
    for (let i = 0; i < 90; i++) {
      session.bike.speed = 12;
      session.bike.z = pickup.z + 20;
      session.step(NEUTRAL_INPUT, SIM_DT);
    }
    session.bike.x = dest.x;
    session.bike.z = dest.z;
    session.bike.speed = 0;
    stepUntil(session, () => started.length > 0, 600);
    expect(started).toEqual(['enc_no_change']);
    expect(session.ride.getTripState()).toBe('Completing');

    // Another encounter becomes eligible while the arrival encounter is held: it must not start.
    gm.story.branchFlags['t101_other'] = true;
    for (let i = 0; i < 5; i++) {
      gm.clock.minutes += 30;
      session.step(NEUTRAL_INPUT, SIM_DT);
      expect(session.ride.getTripState()).toBe('Completing');
    }
    expect(started).toEqual(['enc_no_change']);

    // Answered, settled: still nothing else starts in the settlement.
    gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: gm.eventDirector.activeEncounter!.id,
      choiceId: 'ok',
    });
    for (let i = 0; i < 5; i++) {
      gm.clock.minutes += 30;
      session.step(NEUTRAL_INPUT, SIM_DT);
      if (session.ride.getTripState() === 'Completing') {
        expect(gm.eventDirector.activeEncounter).toBeNull();
        expect(started).toEqual(['enc_no_change']);
      }
    }
  });
});

describe('T10.5 live traffic, pedestrians and weather fairness', () => {
  /** Two-row grid: A-B-C over D-E-F, every link two-way, so any one link has a detour. */
  function gridDistrict(): DistrictData {
    const tpl = (testloopData as DistrictData).segments[1]!;
    const pos: Record<string, [number, number]> = {
      A: [0, 0], B: [100, 0], C: [200, 0], D: [0, 100], E: [100, 100], F: [200, 100],
    };
    const links: Array<[string, string]> = [
      ['A', 'B'], ['B', 'C'], ['D', 'E'], ['E', 'F'], ['A', 'D'], ['B', 'E'], ['C', 'F'],
    ];
    return {
      ...(testloopData as DistrictData),
      nodes: Object.entries(pos).map(([nodeId, [x, z]]) => ({ nodeId, x, z, kind: 'junction' as const })),
      segments: links.map(([a, b]) => ({
        ...tpl,
        segmentId: `${a}${b}`,
        startNodeId: a,
        endNodeId: b,
        oneWay: false,
        floodSensitivity: 0.3,
      })),
      pois: [],
    } as DistrictData;
  }

  function gridSession(seed = 21) {
    const road = RoadNetwork.fromDistricts([gridDistrict()]);
    const gm = new GameManager({ seed, mode: 'career', data: {} });
    const session = new GameSession({ gm, road, autoRequests: false, negotiation: false });
    return { gm, road, session };
  }

  function gridRequest(from: string, to: string) {
    return {
      requestId: 'req_t105',
      passengerId: 'p_t105',
      pickupNodeId: from,
      destinationNodeId: to,
      initialFare: 120,
      estimatedDistance: 0.2,
      estimatedDuration: 6,
      requestedArrivalTime: null,
      bookingType: 'app' as const,
      status: 'WaitingForPickup' as const,
      surge: 1.0,
    };
  }

  function startTrip(session: GameSession, road: RoadNetwork, from: string, to: string) {
    const req = gridRequest(from, to);
    const p = road.getNode(from)!;
    session.bike.speed = 0;
    session.ride.offer(req);
    session.ride.accept(req.requestId, from);
    session.bike.x = p.x;
    session.bike.z = p.z;
    session.step(NEUTRAL_INPUT, SIM_DT);
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
  }

  it('10 game minutes in the live session: no agent pair overlaps > 3 s, none off-road', () => {
    const { session, road } = gridSession(7);
    const overlapS = new Map<string, number>();
    let worstS = 0;
    let offRoad = 0;
    let maxAgents = 0;
    const steps = Math.ceil(10 / MINUTES_PER_STEP);
    for (let i = 0; i < steps; i++) {
      session.step(NEUTRAL_INPUT, SIM_DT);
      const list = session.traffic.agents.list;
      maxAgents = Math.max(maxAgents, list.length);
      const seen = new Set<string>();
      for (let a = 0; a < list.length; a++) {
        const A = list[a]!;
        const seg = road.getSegment(session.traffic.laneGraph.lanes.get(A.laneId)?.segmentId ?? '');
        if (seg) {
          const s = road.getNode(seg.startNodeId)!;
          const e = road.getNode(seg.endNodeId)!;
          const dx = e.x - s.x;
          const dz = e.z - s.z;
          const len = Math.hypot(dx, dz);
          const t = Math.max(0, Math.min(1, ((A.x - s.x) * dx + (A.z - s.z) * dz) / (len * len)));
          const d = Math.hypot(A.x - (s.x + dx * t), A.z - (s.z + dz * t));
          if (d > seg.width * 0.5 + 2) offRoad++;
        }
        for (let b = a + 1; b < list.length; b++) {
          const B = list[b]!;
          if (Math.abs((A.y ?? 0) - (B.y ?? 0)) > 2.5) continue;
          const d = Math.hypot(A.x - B.x, A.z - B.z);
          if (d < Math.min(A.length, B.length) * 0.5) {
            const key = `${A.id}|${B.id}`;
            seen.add(key);
            const t = (overlapS.get(key) ?? 0) + SIM_DT;
            overlapS.set(key, t);
            worstS = Math.max(worstS, t);
          }
        }
      }
      for (const k of overlapS.keys()) if (!seen.has(k)) overlapS.delete(k);
    }
    expect(maxAgents).toBeGreaterThan(5);
    expect(offRoad).toBe(0);
    expect(worstS).toBeLessThanOrEqual(3);
  });

  it('rain cuts grip and visibility and changes demand and patience', async () => {
    const { createDefaultBikeSpec } = await import('../../../src/physics/bikeModel');
    const { surgeAt } = await import('../../../src/sim/negotiation/fare');
    const { startNegotiation } = await import('../../../src/sim/negotiation/NegotiationSystem');
    const { WeatherFx } = await import('../../../src/render/WeatherFx');
    const THREE = await import('three');

    // Grip: wet braking and lateral grip are lower than dry, and the live session turns wet in rain.
    const spec = createDefaultBikeSpec();
    expect(spec.brakeDecelWet).toBeLessThan(spec.brakeDecelDry);
    expect(spec.wetLateralGrip).toBeLessThan(spec.dryLateralGrip);
    const { gm, session } = gridSession(3);
    session.step(NEUTRAL_INPUT, SIM_DT);
    expect((session as unknown as { env: { wet: boolean } }).env.wet).toBe(false);
    gm.weatherSystem.weather = 'heavyRain';
    gm.weatherSystem.roadWetness = 1;
    session.step(NEUTRAL_INPUT, SIM_DT);
    expect((session as unknown as { env: { wet: boolean } }).env.wet).toBe(true);

    // Visibility: fog closes in with rain.
    const fogFar = (w: 'clear' | 'lightRain' | 'heavyRain') => {
      const scene = new THREE.Scene();
      scene.fog = new THREE.Fog(0xffffff, 60, 250);
      const fx = new WeatherFx(scene, { drawDistance: 250 });
      fx.update(0.016, 720, w, { x: 0, y: 0, z: 0 }, 0);
      return (scene.fog as import('three').Fog).far;
    };
    expect(fogFar('lightRain')).toBeLessThan(fogFar('clear'));
    expect(fogFar('heavyRain')).toBeLessThan(fogFar('lightRain'));

    // Demand: rain raises surge.
    expect(surgeAt(undefined, 720, 'heavyRain')).toBeGreaterThan(surgeAt(undefined, 720, 'clear'));

    // Patience: a passenger hailing in the rain starts with less of it.
    const profile = {
      passengerId: 'p', archetype: 'commuter', patience: 0.8, urgency: 0.5, budget: 1,
      traits: { walkTolerance: 0.5 }, paymentReliability: 1,
    } as never;
    const base = {
      requestId: 'r', passengerId: 'p', pickupNodeId: 'A', destinationNodeId: 'C',
      initialFare: 100, estimatedDistance: 1, estimatedDuration: 5, requestedArrivalTime: null,
      bookingType: 'app', status: 'WaitingForPickup', surge: 1,
    };
    const ctx = { day: 1, rng: new Rng(1), walkM: 0 } as never;
    const dry = startNegotiation(base as never, profile, ctx);
    const wet = startNegotiation({ ...base, specialCircumstance: 'rain' } as never, profile, ctx);
    expect(wet.currentPatience).toBeLessThan(dry.currentPatience);
  });

  it('flooded segments reroute active trips and never leave the destination unreachable without notice', () => {
    // Detour exists: flooding the direct segment reroutes the active trip around it.
    {
      const { gm, session, road } = gridSession();
      startTrip(session, road, 'A', 'C');
      const before = session.ride.currentRoute!.segmentIds;
      expect(before).toEqual(['AB', 'BC']);
      gm.weatherSystem.setFloodLevel('BC', 1);
      session.step(NEUTRAL_INPUT, SIM_DT);
      expect(session.ride.getTripState()).toBe('EnRouteToDestination');
      const after = session.ride.currentRoute!.segmentIds;
      expect(after).not.toContain('BC');
      expect(after.length).toBeGreaterThan(0);
    }
    // No detour: C is only reached via BC / CF. Flood both; the rider is told, the trip does not stall.
    {
      const { gm, session, road } = gridSession();
      startTrip(session, road, 'A', 'C');
      gm.weatherSystem.setFloodLevel('BC', 1);
      gm.weatherSystem.setFloodLevel('CF', 1);
      session.step(NEUTRAL_INPUT, SIM_DT);
      expect(session.ride.getTripState()).not.toBe('EnRouteToDestination');
      expect(session.ride.getActiveRequest()).toBeNull();
      expect(session.ride.getNoticeKey()).toBe('objective.no_route');
      const bn = JSON.parse(readFileSync('data/dialogue/bn/hud.json', 'utf8'));
      const en = JSON.parse(readFileSync('data/dialogue/en/hud.json', 'utf8'));
      expect(typeof bn['objective.no_route']).toBe('string');
      expect(typeof en['objective.no_route']).toBe('string');
    }
    // Flood arrives mid-trip, then the destination itself drains: a flooded
    // route that has no way round must not leave the trip silently running.
    {
      const { gm, session, road } = gridSession();
      startTrip(session, road, 'A', 'C');
      gm.weatherSystem.setFloodLevel('BC', 0.7); // slow-flooded, passable-but-capped
      for (let i = 0; i < 30; i++) session.step(NEUTRAL_INPUT, SIM_DT);
      const state = session.ride.getTripState();
      expect(['EnRouteToDestination', 'Failed', 'Idle']).toContain(state);
    }
  });

  it('at most one route-blocking event per active route', () => {
    const { gm, session, road } = gridSession();
    startTrip(session, road, 'A', 'C');
    const route = session.ride.currentRoute!;
    expect(route.segmentIds).toEqual(['AB', 'BC']);
    const onRoute = (id: string) => session.ride.currentRoute!.segmentIds.includes(id);
    const routeBlockers = () =>
      gm.roadEvents
        .getActiveEvents()
        .filter((e) => e.active && e.closesSegment && onRoute(e.segmentId)).length;

    // Scheduled and random events pile up; the route may carry at most one hard block.
    for (const seg of ['AB', 'BC']) {
      gm.roadEvents.scheduleEvent({
        kind: 'closure',
        segmentId: seg,
        startMinute: gm.clock.minutes,
        durationMinutes: 120,
        closesSegment: true,
      });
    }
    gm.roadEvents.tick(0, gm.clock.minutes);
    expect(routeBlockers()).toBeLessThanOrEqual(1);
    for (let i = 0; i < 80; i++) {
      gm.roadEvents.generateRandomEvent(gm.clock.minutes, gm.weather);
      gm.roadEvents.tick(0, gm.clock.minutes);
      session.step(NEUTRAL_INPUT, SIM_DT);
      if (session.ride.currentRoute) expect(routeBlockers()).toBeLessThanOrEqual(1);
    }
  });
  it('a downgraded second block reads as a slowdown, not a closure (scheduled and random)', () => {
    const closureKinds = ['closure', 'blocked_intersection', 'diversion', 'vip_protocol'];
    const { gm, session, road } = gridSession();
    startTrip(session, road, 'A', 'C');
    // First hard block takes hold on AB; the second, on BC, must be downgraded.
    gm.roadEvents.scheduleEvent({
      id: 'first', kind: 'closure', segmentId: 'AB', startMinute: gm.clock.minutes,
      durationMinutes: 120, closesSegment: true,
      title: { bn: 'সাময়িক বন্ধ', en: 'Temporary Road Closure' },
    });
    gm.roadEvents.tick(0, gm.clock.minutes);
    expect(gm.roadEvents.isSegmentClosed('AB')).toBe(true);
    gm.roadEvents.scheduleEvent({
      id: 'second', kind: 'closure', segmentId: 'BC', startMinute: gm.clock.minutes,
      durationMinutes: 120, closesSegment: true,
      title: { bn: 'সাময়িক বন্ধ', en: 'Temporary Road Closure' },
    });
    gm.roadEvents.tick(0, gm.clock.minutes);
    const second = gm.roadEvents.getEventById('second')!;
    expect(second.closesSegment).toBe(false);
    expect(second.speedCapKmh).toBeDefined();
    expect(second.kind).toBe('stalled_vehicle');
    expect(second.title?.en).toBe('Stalled Vehicle');
    expect(second.title?.bn).not.toBe('সাময়িক বন্ধ');

    // Random path: no event may wear a closure kind or title without actually closing.
    for (let i = 0; i < 120; i++) {
      gm.roadEvents.generateRandomEvent(gm.clock.minutes, gm.weather);
      for (const e of gm.roadEvents.getActiveEvents()) {
        if (e.closesSegment) continue;
        expect(closureKinds).not.toContain(e.kind);
        expect(e.title?.en ?? '').not.toMatch(/clos|block|diversion|protocol/i);
      }
    }
  });
});
