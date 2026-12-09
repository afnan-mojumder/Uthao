import { describe, it, expect } from 'vitest';
import { GameManager } from '../../../src/sim/GameManager';
import { GameSession } from '../../../src/sim/GameSession';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { PhysicsWorld } from '../../../src/physics/PhysicsWorld';
import { SIM_DT } from '../../../src/config/constants';
import { assessAccident } from '../../../src/sim/events/accidents';
import testloopData from '../../../data/districts/testloop.json';
import type { DistrictData } from '../../../src/sim/schemas';

function makeActiveRideSession(opts: { physics?: PhysicsWorld; seed?: number } = {}) {
  const road = RoadNetwork.fromDistricts([testloopData as DistrictData]);
  const gm = new GameManager({ seed: opts.seed ?? 19, mode: 'career', data: {} });
  gm.eventDirector.enabled = true;
  const session = new GameSession({
    gm,
    road,
    physics: opts.physics,
    autoRequests: false,
    negotiation: false,
  });

  const nodes = road.getAllNodes();
  const nPickup = nodes[0]!;
  const nDest = nodes[Math.min(2, nodes.length - 1)]!;
  session.requests.sampleRequest(8 * 60, 'clear', 'app');
  const req = {
    requestId: 'req_acc_test',
    passengerId: 'p_acc_test',
    pickupNodeId: nPickup.nodeId,
    destinationNodeId: nDest.nodeId,
    initialFare: 120,
    estimatedDistance: 1.5,
    estimatedDuration: 8,
    requestedArrivalTime: null,
    bookingType: 'app' as const,
    status: 'WaitingForPickup' as const,
    surge: 1.0,
  };
  session.ride.offer(req);
  session.ride.accept(req.requestId, nPickup.nodeId);
  session.bike.x = nPickup.x;
  session.bike.z = nPickup.z;
  session.bike.speed = 0;
  session.step({ throttle: 0, brake: 0, steer: 0 }, SIM_DT);
  expect(session.ride.getTripState()).toBe('EnRouteToDestination');

  return { gm, session };
}

describe('Accidents & Passenger Safety (P4.5 / T10.4)', () => {
  it('derives fair responsibility: low when NPC hits stopped bike, high on static/reckless crash', () => {
    const npcHitsStopped = assessAccident(
      {
        severity: 'crash',
        relSpeedKmh: 38,
        otherKind: 'traffic',
        otherParty: true,
        bikeSpeedKmh: 0,
        otherSpeedKmh: 38,
      },
      {
        bikeSpeedKmh: 0,
        otherSpeedKmh: 38,
        hasPassenger: true,
        wet: false,
        bikeCondition: 90,
      }
    );
    expect(npcHitsStopped.otherParty).toBe(true);
    expect(npcHitsStopped.responsibility).toBeLessThanOrEqual(0.2);

    const staticCrash = assessAccident(
      {
        severity: 'crash',
        relSpeedKmh: 45,
        otherKind: 'static',
        otherParty: false,
        bikeSpeedKmh: 45,
        otherSpeedKmh: 0,
      },
      {
        bikeSpeedKmh: 45,
        hasPassenger: false,
        wet: false,
        bikeCondition: 90,
      }
    );
    expect(staticCrash.otherParty).toBe(false);
    expect(staticCrash.responsibility).toBeGreaterThanOrEqual(0.7);
    expect(staticCrash.severity).toBe('serious');
    expect(staticCrash.riderInjury).toBe(2);
  });

  it('populates otherParty and impact speeds from PhysicsWorld when NPC traffic hits stopped player', async () => {
    const physics = await PhysicsWorld.create();
    const { gm, session } = makeActiveRideSession({ physics });
    session.bike.x = 0;
    session.bike.z = 0;
    session.bike.heading = 0;
    session.bike.speed = 0;

    const collisions: Array<{
      severity: string;
      relSpeedKmh: number;
      otherKind?: string;
      otherParty?: boolean;
      bikeSpeedKmh?: number;
      otherSpeedKmh?: number;
    }> = [];
    gm.bus.on('bike/collision', (ev) => collisions.push(ev));

    const npcCar = {
      id: 'npc_rear_ender',
      kind: 'car' as const,
      laneId: 'manual_lane',
      distAlongLane: 0,
      speed: 40 / 3.6,
      x: 0,
      z: -3.2,
      heading: 0,
      length: 4.5,
      width: 1.8,
      desiredSpeed: 40 / 3.6,
      lod: 'near' as const,
    };
    session.traffic.agents.set(npcCar.id, npcCar);

    for (let i = 0; i < 15 && collisions.length === 0; i++) {
      npcCar.z += npcCar.speed * SIM_DT;
      session.step({ throttle: 0, brake: 0, steer: 0 }, SIM_DT);
    }

    expect(collisions).toHaveLength(1);
    const ev = collisions[0]!;
    expect(ev.otherKind).toBe('traffic');
    expect(ev.otherParty).toBe(true);
    expect(ev.bikeSpeedKmh).toBeLessThanOrEqual(1);
    expect(ev.otherSpeedKmh).toBeGreaterThan(30);

    const report = assessAccident(ev as never, {
      bikeSpeedKmh: ev.bikeSpeedKmh ?? 0,
      otherSpeedKmh: ev.otherSpeedKmh,
      hasPassenger: true,
      wet: false,
      bikeCondition: 90,
    });
    expect(report.responsibility).toBeLessThanOrEqual(0.2);
  });

  it('low-speed bumps resume cleanly without interrupting the ride', () => {
    const { gm, session } = makeActiveRideSession();
    const started: string[] = [];
    gm.bus.on('encounter/started', ({ instance }) => started.push(instance.encounterId));

    gm.bus.emit('bike/collision', {
      severity: 'bump',
      relSpeedKmh: 12,
      otherKind: 'traffic',
      otherParty: true,
    });

    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
    expect(started).toEqual([]);
  });

  it('high-speed crash into another vehicle (rider at fault) interrupts, charges compensation, and resumes via resumeTrip()', () => {
    const { gm, session } = makeActiveRideSession();
    gm.economyManager.cash = 1000;
    gm.economy.cash = 1000;

    const txs: Array<{ kind: string; amount: number }> = [];
    gm.bus.on('economy/transaction', ({ tx }) => txs.push({ kind: tx.kind, amount: tx.amount }));

    // Moderate high-speed crash into another vehicle (32 km/h -> moderate severity, rider at fault)
    gm.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 32,
      otherKind: 'traffic',
      otherParty: true,
      bikeSpeedKmh: 32,
      otherSpeedKmh: 0,
    });

    expect(session.ride.getTripState()).toBe('EmergencyInterrupted');
    const enc = gm.eventDirector.activeEncounter;
    expect(enc?.encounterId).toBe('enc_accident_aftermath');

    const res = gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: enc!.id,
      choiceId: 'check_and_settle',
    });
    expect(res.success).toBe(true);
    expect(txs.some((t) => t.kind === 'compensation' && t.amount < 0)).toBe(true);
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
  });

  it('serious injury crash charges medical and cancels/fails the trip instead of resuming', () => {
    const { gm, session } = makeActiveRideSession();
    gm.economyManager.cash = 1000;
    gm.economy.cash = 1000;

    const txs: Array<{ kind: string; amount: number }> = [];
    gm.bus.on('economy/transaction', ({ tx }) => txs.push({ kind: tx.kind, amount: tx.amount }));

    // Serious crash (>= 50 km/h -> serious injury)
    gm.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 55,
      otherKind: 'traffic',
      otherParty: true,
      bikeSpeedKmh: 55,
      otherSpeedKmh: 0,
    });

    expect(session.ride.getTripState()).toBe('EmergencyInterrupted');
    const enc = gm.eventDirector.activeEncounter;
    expect(enc?.encounterId).toBe('enc_accident_aftermath');
    expect(enc!.choices.some((c) => c.id === 'call_medical')).toBe(true);

    const res = gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: enc!.id,
      choiceId: 'call_medical',
    });
    expect(res.success).toBe(true);
    expect(txs.some((t) => t.kind === 'medical' && t.amount < 0)).toBe(true);
    expect(['Cancelled', 'Failed', 'Idle']).toContain(session.ride.getTripState());
    expect(session.ride.getActiveRequest()).toBeNull();
  });

  it('never leaves RideManager stuck in EmergencyInterrupted when accident encounter fails to start or on day/ended / state/restored', () => {
    // 1. Moderate crash when another encounter is already active (forceStart returns null)
    const { gm, session } = makeActiveRideSession();
    gm.eventDirector.forceStart('enc_friend_package', gm.bus);
    expect(gm.eventDirector.activeEncounter).not.toBeNull();

    gm.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 32,
      otherKind: 'static',
      otherParty: false,
      bikeSpeedKmh: 32,
      otherSpeedKmh: 0,
    });
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');

    // 2. Moderate crash when eventDirector is disabled
    gm.eventDirector.activeEncounter = null;
    gm.eventDirector.activeEncounterDef = null;
    gm.eventDirector.enabled = false;
    gm.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 32,
      otherKind: 'traffic',
      otherParty: true,
      bikeSpeedKmh: 32,
      otherSpeedKmh: 0,
    });
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');

    // 3. Serious crash when forceStart fails (disabled / cooldown) -> charges medical & cancels cleanly
    const txs: Array<{ kind: string; amount: number }> = [];
    gm.bus.on('economy/transaction', ({ tx }) => txs.push({ kind: tx.kind, amount: tx.amount }));
    gm.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 55,
      otherKind: 'static',
      otherParty: false,
      bikeSpeedKmh: 55,
      otherSpeedKmh: 0,
    });
    expect(txs.some((t) => t.kind === 'medical' && t.amount < 0)).toBe(true);
    expect(session.ride.getTripState()).not.toBe('EmergencyInterrupted');
    expect(['Cancelled', 'Failed', 'Idle']).toContain(session.ride.getTripState());

    // 4. state/restored & day/ended never leave RideManager stranded in EmergencyInterrupted
    const { gm: gm2, session: s2 } = makeActiveRideSession({ seed: 29 });
    gm2.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 32,
      otherKind: 'static',
      otherParty: false,
      bikeSpeedKmh: 32,
      otherSpeedKmh: 0,
    });
    expect(s2.ride.getTripState()).toBe('EmergencyInterrupted');
    gm2.bus.emit('state/restored', {});
    expect(s2.ride.getTripState()).not.toBe('EmergencyInterrupted');

    const { gm: gm3, session: s3 } = makeActiveRideSession({ seed: 31 });
    gm3.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 32,
      otherKind: 'static',
      otherParty: false,
      bikeSpeedKmh: 32,
      otherSpeedKmh: 0,
    });
    expect(s3.ride.getTripState()).toBe('EmergencyInterrupted');
    gm3.bus.emit('day/ended', { day: 1, summary: {} as never });
    expect(s3.ride.getTripState()).not.toBe('EmergencyInterrupted');
  });

  it('keeps trip in EmergencyInterrupted when a second non-serious collision happens while enc_accident_aftermath is active', () => {
    const { gm, session } = makeActiveRideSession({ seed: 37 });
    gm.economyManager.cash = 1000;
    gm.economy.cash = 1000;

    // First moderate crash opens enc_accident_aftermath -> EmergencyInterrupted
    gm.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 32,
      otherKind: 'traffic',
      otherParty: true,
      bikeSpeedKmh: 32,
      otherSpeedKmh: 0,
    });
    expect(session.ride.getTripState()).toBe('EmergencyInterrupted');
    const enc = gm.eventDirector.activeEncounter;
    expect(enc?.encounterId).toBe('enc_accident_aftermath');

    // Second moderate/traffic crash while enc_accident_aftermath is still open
    gm.bus.emit('bike/collision', {
      severity: 'crash',
      relSpeedKmh: 28,
      otherKind: 'traffic',
      otherParty: true,
      bikeSpeedKmh: 0,
      otherSpeedKmh: 28,
    });

    // Must remain EmergencyInterrupted until enc_accident_aftermath is resolved
    expect(session.ride.getTripState()).toBe('EmergencyInterrupted');
    expect(gm.eventDirector.activeEncounter?.id).toBe(enc!.id);

    const res = gm.dispatch({
      type: 'chooseEncounterOption',
      instanceId: enc!.id,
      choiceId: 'check_and_settle',
    });
    expect(res.success).toBe(true);
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
  });

  it('bump at low speed is minor, offers a quick recovery and the trip can resume', () => {
    const minor = assessAccident(
      { severity: 'bump', relSpeedKmh: 12, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 12, otherSpeedKmh: 0 },
      { bikeSpeedKmh: 12, hasPassenger: true, wet: false, bikeCondition: 90 }
    );
    expect(minor.severity).toBe('minor');
    expect(minor.riderInjury).toBe(0);
    expect(minor.passengerInjury).toBe(0);

    const { gm, session } = makeActiveRideSession();
    gm.bus.emit('bike/collision', { severity: 'bump', relSpeedKmh: 12, otherKind: 'traffic', otherParty: true });
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
    expect(gm.eventDirector.activeEncounter).toBeNull();
    expect(gm.dispatch({ type: 'recoverBike' }).success).toBe(true);
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
  });

  it('a high-speed crash stops the bike, shows status and interrupts the trip', () => {
    const { gm, session } = makeActiveRideSession();
    session.bike.speed = 9;
    gm.bus.emit('bike/collision', {
      severity: 'crash', relSpeedKmh: 32, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 32, otherSpeedKmh: 0,
    });
    expect(session.ride.getTripState()).toBe('EmergencyInterrupted');
    // status: the card is open on the real encounter and the flags it reads are set
    expect(gm.eventDirector.activeEncounter?.encounterId).toBe('enc_accident_aftermath');
    expect(gm.story.branchFlags['accidentSeverity']).toBe('moderate');
    // the bike is stopped at the moment of impact (MASTER 13 step 1)
    expect(session.bike.speed).toBe(0);
  });

  it('an NPC-fault collision gives low responsibility and no compensation demand', () => {
    const { gm, session } = makeActiveRideSession();
    gm.economyManager.cash = 1000;
    gm.economy.cash = 1000;
    gm.bus.emit('bike/collision', {
      severity: 'crash', relSpeedKmh: 38, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 0, otherSpeedKmh: 38,
    });
    expect(gm.story.branchFlags['accidentResponsibility'] as number).toBeLessThanOrEqual(0.2);
    const enc = gm.eventDirector.activeEncounter;
    expect(enc?.encounterId).toBe('enc_accident_npc_fault');
    const ids = enc!.choices.map((c) => c.id);
    expect(ids).not.toContain('check_and_settle');
    expect(ids).not.toContain('flee_scene');
    const txs: string[] = [];
    gm.bus.on('economy/transaction', ({ tx }) => txs.push(tx.kind));
    gm.dispatch({ type: 'chooseEncounterOption', instanceId: enc!.id, choiceId: 'exchange_details' });
    expect(txs).not.toContain('compensation');
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
  });

  it('responsibility follows speed over the limit, a recent infraction, wet road, worn brakes; never random', () => {
    const ev = { severity: 'crash' as const, relSpeedKmh: 30, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 20, otherSpeedKmh: 30 };
    const base = { bikeSpeedKmh: 20, otherSpeedKmh: 30, hasPassenger: false, wet: false, bikeCondition: 90 };
    const r0 = assessAccident(ev, base).responsibility;
    expect(assessAccident(ev, base).responsibility).toBe(r0);
    expect(assessAccident(ev, { ...base, speedLimitKmh: 5 }).responsibility).toBeGreaterThan(r0);
    expect(assessAccident(ev, { ...base, recentInfraction: true }).responsibility).toBeGreaterThan(r0);
    expect(assessAccident(ev, { ...base, brakeCondition: 10 }).responsibility).toBeGreaterThan(r0);
    expect(assessAccident(ev, { ...base, wet: true }).responsibility).toBeLessThan(r0);
  });

  it('taking responsibility costs money but reduces reputation loss vs. leaving', () => {
    const run = (choiceId: string) => {
      const { gm } = makeActiveRideSession();
      gm.economyManager.cash = 1000;
      gm.economy.cash = 1000;
      gm.bus.emit('bike/collision', {
        severity: 'crash', relSpeedKmh: 32, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 32, otherSpeedKmh: 0,
      });
      const enc = gm.eventDirector.activeEncounter!;
      const before = gm.reputationSystem.getMeter('publicReputation');
      const cash = gm.economyManager.cash;
      expect(gm.dispatch({ type: 'chooseEncounterOption', instanceId: enc.id, choiceId }).success).toBe(true);
      return {
        repDelta: gm.reputationSystem.getMeter('publicReputation') - before,
        spent: cash - gm.economyManager.cash,
      };
    };
    const settle = run('check_and_settle');
    const flee = run('flee_scene');
    expect(settle.spent).toBe(300);
    expect(flee.spent).toBe(0);
    expect(settle.repDelta).toBeGreaterThan(flee.repDelta);
    expect(flee.repDelta).toBeLessThan(0);
  });

  it('medical and compensation post ledger rows and appear on the receipt', () => {
    // compensation: tagged to the trip, then folded into the receipt when the trip completes
    const { gm, session } = makeActiveRideSession();
    gm.economyManager.cash = 1000;
    gm.economy.cash = 1000;
    gm.bus.emit('bike/collision', {
      severity: 'crash', relSpeedKmh: 32, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 32, otherSpeedKmh: 0,
    });
    const enc = gm.eventDirector.activeEncounter!;
    gm.dispatch({ type: 'chooseEncounterOption', instanceId: enc.id, choiceId: 'check_and_settle' });
    const rows = gm.economyManager.ledgerFor('req_acc_test');
    expect(rows.some((t) => t.kind === 'compensation' && t.amount === -300)).toBe(true);

    let receipt: { compensation: number; net: number; fuelCost: number } | null = null;
    gm.bus.on('ride/completed', (e) => (receipt = e.receipt));
    const destId = session.ride.getActiveRequest()!.destinationNodeId;
    const dest = session.road.getNode(destId)!;
    session.bike.x = dest.x;
    session.bike.z = dest.z;
    session.bike.speed = 0;
    for (let i = 0; i < 400 && !receipt; i++) session.step({ throttle: 0, brake: 1, steer: 0 }, SIM_DT);
    expect(receipt).not.toBeNull();
    const r = receipt!;
    expect(r.compensation).toBe(300);
    const sum = gm.economyManager.ledgerFor('req_acc_test').reduce((a, t) => a + t.amount, 0);
    expect(r.net + r.fuelCost).toBe(sum);

    // medical: serious crash, posted against the trip it ended
    const b = makeActiveRideSession({ seed: 41 });
    b.gm.economyManager.cash = 1000;
    b.gm.economy.cash = 1000;
    b.gm.bus.emit('bike/collision', {
      severity: 'crash', relSpeedKmh: 55, otherKind: 'static', otherParty: false, bikeSpeedKmh: 55, otherSpeedKmh: 0,
    });
    b.gm.dispatch({
      type: 'chooseEncounterOption', instanceId: b.gm.eventDirector.activeEncounter!.id, choiceId: 'call_medical',
    });
    expect(
      b.gm.economyManager.ledgerFor('req_acc_test').some((t) => t.kind === 'medical' && t.amount === -250)
    ).toBe(true);
  });

  it('serious injury cancels or fails the trip; never continues as if nothing happened', () => {
    for (const choiceId of ['call_medical', 'wait_for_help']) {
      const { gm, session } = makeActiveRideSession();
      gm.economyManager.cash = 1000;
      gm.economy.cash = 1000;
      gm.bus.emit('bike/collision', {
        severity: 'crash', relSpeedKmh: 55, otherKind: 'static', otherParty: false, bikeSpeedKmh: 55, otherSpeedKmh: 0,
      });
      expect(session.ride.getTripState()).toBe('EmergencyInterrupted');
      gm.dispatch({ type: 'chooseEncounterOption', instanceId: gm.eventDirector.activeEncounter!.id, choiceId });
      expect(['Cancelled', 'Failed', 'Idle']).toContain(session.ride.getTripState());
      expect(session.ride.getActiveRequest()).toBeNull();
    }
  });

  it('a bad accident leaves a recovery path', () => {
    // broke rider: medical is not offered (cannot be paid), yet the card still resolves
    const { gm, session } = makeActiveRideSession();
    gm.economyManager.cash = 100;
    gm.economy.cash = 100;
    gm.bus.emit('bike/collision', {
      severity: 'crash', relSpeedKmh: 55, otherKind: 'static', otherParty: false, bikeSpeedKmh: 55, otherSpeedKmh: 0,
    });
    const enc = gm.eventDirector.activeEncounter!;
    expect(enc.choices.length).toBeGreaterThan(0);
    expect(enc.choices.some((c) => c.id === 'call_medical')).toBe(false);
    gm.dispatch({ type: 'chooseEncounterOption', instanceId: enc.id, choiceId: enc.choices[0]!.id });
    expect(session.ride.getActiveRequest()).toBeNull();
    expect(gm.eventDirector.activeEncounter).toBeNull();
    // the bike can be put back on the road and the rider is free to take the next ride
    expect(gm.dispatch({ type: 'recoverBike' }).success).toBe(true);
    expect(['Idle', 'Cancelled', 'Failed']).toContain(session.ride.getTripState());
  });

  it('serious crash cards never offer a continue-style choice; a free honest exit cancels the trip', () => {
    const cases: Array<[string, boolean, number, string[]]> = [
      ['enc_accident_solo', false, 55, ['check_self_continue']],
      ['enc_accident_npc_fault', true, 0, ['exchange_details']],
      ['enc_accident_aftermath', true, 55, ['apologize_and_continue', 'check_and_settle']],
    ];
    for (const [encId, otherParty, bikeKmh, banned] of cases) {
      const { gm, session } = makeActiveRideSession();
      gm.economyManager.cash = 0; // broke: the exit must be free
      gm.economy.cash = 0;
      gm.bus.emit('bike/collision', {
        severity: 'crash',
        relSpeedKmh: 55,
        otherKind: otherParty ? 'traffic' : 'static',
        otherParty,
        bikeSpeedKmh: bikeKmh,
        otherSpeedKmh: bikeKmh === 0 ? 55 : 0,
      });
      const enc = gm.eventDirector.activeEncounter!;
      expect(enc.encounterId).toBe(encId);
      const ids = enc.choices.map((c) => c.id);
      for (const b of banned) expect(ids).not.toContain(b);
      const exit = enc.choices.find((c) => c.id === 'wait_for_help');
      expect(exit).toBeDefined();
      expect(exit!.costHint ?? 0).toBe(0);
      expect(exit!.labelKey).toBe('encounter.accident.choice.wait_help');
      gm.dispatch({ type: 'chooseEncounterOption', instanceId: enc.id, choiceId: 'wait_for_help' });
      expect(session.ride.getActiveRequest()).toBeNull();
    }
  });

  it('auto medical with too little cash says how much went on debt; with enough it is the plain toast', () => {
    const run = (cash: number) => {
      const { gm } = makeActiveRideSession();
      gm.economyManager.cash = cash;
      gm.economy.cash = cash;
      gm.eventDirector.forceStart('enc_friend_package', gm.bus);
      const lines: Array<{ lineKey: string; params?: Record<string, string | number> }> = [];
      gm.bus.on('ui/dialogue', (ev) => lines.push({ lineKey: ev.lineKey, params: ev.params }));
      gm.bus.emit('bike/collision', {
        severity: 'crash', relSpeedKmh: 55, otherKind: 'static', otherParty: false, bikeSpeedKmh: 55, otherSpeedKmh: 0,
      });
      return { lines, gm };
    };
    const poor = run(100);
    const last = poor.lines[poor.lines.length - 1]!;
    expect(last.lineKey).toBe('toast.accident.medicalDebt');
    expect(last.params).toEqual({ cash: 100, debt: 150 });
    expect(poor.gm.economyManager.debt).toBeGreaterThanOrEqual(150);
    const rich = run(400);
    expect(rich.lines[rich.lines.length - 1]!.lineKey).toBe('toast.accident.medicalAuto');
  });

  it('a trip cancelled after an accident surfaces the medical and compensation paid, from the ledger', () => {
    const costs = (choiceId: string, bikeKmh: number) => {
      const { gm } = makeActiveRideSession();
      gm.economyManager.cash = 1000;
      gm.economy.cash = 1000;
      const seen: Array<Record<string, string | number>> = [];
      gm.bus.on('ui/dialogue', (ev) => {
        if (ev.lineKey === 'toast.accident.tripCosts') seen.push(ev.params!);
      });
      gm.bus.emit('bike/collision', {
        severity: 'crash', relSpeedKmh: 55, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: bikeKmh, otherSpeedKmh: 0,
      });
      gm.dispatch({ type: 'chooseEncounterOption', instanceId: gm.eventDirector.activeEncounter!.id, choiceId });
      const rows = gm.economyManager.ledgerFor('req_acc_test');
      const sum = (k: string) => rows.filter((t) => t.kind === k).reduce((a, t) => a - t.amount, 0);
      return { seen, medical: sum('medical'), compensation: sum('compensation') };
    };
    const settle = costs('check_and_settle_serious', 55);
    expect(settle.compensation).toBe(300);
    expect(settle.seen).toEqual([{ medical: settle.medical, compensation: 300 }]);
    const med = costs('call_medical', 55);
    expect(med.medical).toBe(250);
    expect(med.seen).toEqual([{ medical: 250, compensation: med.compensation }]);
  });

  it('a later non-accident cancel does not claim the accident ended the trip', () => {
    const { gm, session } = makeActiveRideSession();
    gm.economyManager.cash = 1000;
    gm.economy.cash = 1000;
    gm.bus.emit('bike/collision', {
      severity: 'crash', relSpeedKmh: 32, otherKind: 'traffic', otherParty: true, bikeSpeedKmh: 32, otherSpeedKmh: 0,
    });
    gm.dispatch({
      type: 'chooseEncounterOption', instanceId: gm.eventDirector.activeEncounter!.id, choiceId: 'check_and_settle',
    });
    expect(session.ride.getTripState()).toBe('EnRouteToDestination');
    const keys: string[] = [];
    gm.bus.on('ui/dialogue', (ev) => keys.push(ev.lineKey));
    session.ride.cancel('req_acc_test', 'rider', 'wait_cancelled');
    expect(keys).not.toContain('toast.accident.tripCosts');
  });
});
