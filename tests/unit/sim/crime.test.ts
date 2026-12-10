import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import crimeEncounters from '../../../data/encounters/crime.json';
import mirparaData from '../../../data/districts/mirpara.json';
import {
  sampleCrimeOutcome,
  calculateSegmentEncounterProbability,
  resolveFlee,
  resolveRobbery,
  isSuspiciousRequest,
  getTimeMultiplier,
} from '../../../src/sim/events/flee';
import { evaluateCondition } from '../../../src/sim/events/conditions';
import { applyEffects, type EffectContext } from '../../../src/sim/events/effects';
import { EventDirector } from '../../../src/sim/events/EventDirector';
import { GameManager } from '../../../src/sim/GameManager';
import { EventBus, type GameEvents } from '../../../src/core/events';
import { EconomyManager } from '../../../src/sim/economy/EconomyManager';
import { Rng } from '../../../src/core/rng';
import { GameSession } from '../../../src/sim/GameSession';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { SIM_DT } from '../../../src/config/constants';
import type { RoadSegment, PlayerEconomy } from '../../../src/core/types';
import type { EncounterContext } from '../../../src/sim/events/conditions';
import type { DistrictData, EncounterDef } from '../../../src/sim/schemas';


interface LiveAlleyOpts {
  risk: number;
  minute: number;
  runSec?: number;
  bikeX?: number;
  deadEnd?: boolean;
  trust?: number;
  turnBackAfterCue?: boolean;
  condition?: number;
  seed?: number;
}

/** Drives a real GameSession (T10.1 path) down a main road into an alley. */
function liveAlley(o: LiveAlleyOpts) {
  const seg = (id: string, a: string, b: string, roadType: RoadSegment['roadType'], risk: number, tags: string[]): RoadSegment => ({
    segmentId: id, startNodeId: a, endNodeId: b, width: 6, surfaceCondition: 0.8,
    trafficDensity: 0.1, speedLimit: 30, turnRestrictions: [], motorcycleAccessible: true,
    pedestrianDensity: 0.4, riskLevel: risk, oneWay: false, divided: false, lanes: 1,
    roadType, floodSensitivity: 0.1, pickupPractical: true, district: 'puranpara', tags,
  });
  const district: DistrictData = {
    districtId: 'puranpara', name: { bn: 'পুরানপাড়া', en: 'Puranpara' },
    nodes: [
      { nodeId: 'n_a', x: 0, z: 0, kind: 'junction' },
      { nodeId: 'n_b', x: 200, z: 0, kind: 'junction' },
      { nodeId: 'n_c', x: 400, z: 0, kind: 'junction' },
      { nodeId: 'n_d', x: 600, z: 0, kind: 'junction' },
    ],
    segments: [
      seg('seg_main', 'n_a', 'n_b', 'main', 0.1, []),
      seg('seg_alley', 'n_b', 'n_c', 'alley', o.risk, o.deadEnd ? ['alley', 'deadend'] : ['alley']),
      seg('seg_end', 'n_c', 'n_d', 'residential', 0.1, []),
    ],
    pois: [], lots: [],
  } as DistrictData;
  const def = (crimeEncounters as unknown as EncounterDef[]).find((d) => d.id === 'enc_dark_alley_blockage')!;
  const gm = new GameManager({ seed: o.seed ?? 17, mode: 'career', data: { encounters: [def] } });
  if (o.condition !== undefined) {
    gm.economyManager.motorcycleCondition = o.condition;
    gm.economy.motorcycleCondition = o.condition;
  }
  gm.eventDirector.enabled = true;
  const session = new GameSession({
    gm, road: RoadNetwork.fromDistricts([district]), autoRequests: false, negotiation: false,
  });
  gm.clock.minutes = o.minute;
  const sample = session.requests.sampleRequest(gm.clock.minutes, 'clear', 'app')!;
  sample.request.pickupNodeId = 'n_a';
  sample.request.destinationNodeId = 'n_d';
  session.ride.offer(sample.request);
  session.ride.accept(sample.request.requestId);
  session.bike.x = 0; session.bike.z = 0; session.bike.speed = 0;
  session.step({ throttle: 0, brake: 0, steer: 0 }, SIM_DT); // board
  if (o.trust !== undefined) {
    const id = sample.request.characterId ?? sample.request.passengerId;
    const cur = gm.reputationSystem.getPassengerTrust(id);
    gm.reputationSystem.changePassengerTrust(id, o.trust - cur);
  }
  session.bike.x = o.bikeX ?? 300; session.bike.z = 0; session.bike.speed = 0;

  let simT = 0;
  let cueAtSec: number | null = null;
  let startedAtSec: number | null = null;
  let cleared = false;
  let choices: string[] = [];
  let complyRiskKey: string | undefined;
  let fleeRiskKey: string | undefined;
  gm.bus.on('encounter/cue', () => { cueAtSec ??= simT; });
  gm.bus.on('encounter/cueCleared', () => { cleared = true; });
  gm.bus.on('encounter/started', ({ instance }) => {
    startedAtSec ??= simT;
    choices = instance.choices.map((c) => c.id);
    complyRiskKey = instance.choices.find((c) => c.id === 'comply')?.riskKey;
    fleeRiskKey = instance.choices.find((c) => c.id === 'try_flee')?.riskKey;
  });
  const ticks = Math.ceil((o.runSec ?? 5) / SIM_DT);
  let turned = false;
  for (let i = 0; i < ticks && startedAtSec === null; i++) {
    session.step({ throttle: 0, brake: 0, steer: 0 }, SIM_DT);
    simT += SIM_DT;
    if (o.turnBackAfterCue && cueAtSec !== null && !turned) {
      session.bike.x = 100; // back out onto the main road
      turned = true;
    }
  }
  return {
    cueFor: gm.eventDirector.pendingCue?.encounterId ?? (cueAtSec !== null ? 'enc_dark_alley_blockage' : null),
    cueAtSec, startedAtSec, cleared, choices, complyRiskKey, fleeRiskKey, gm,
    passengerId: sample.request.characterId ?? sample.request.passengerId,
  };
}

describe('Crime and Suspicious-Pickup System (T4.6)', () => {
  it('most risky-archetype rides are harmless (≥ 55% over 1k)', () => {
    const rng = new Rng(42);
    const n = 1000;
    let harmlessCount = 0;
    let suspiciousCount = 0;
    let dangerousCount = 0;

    for (let i = 0; i < n; i++) {
      const outcome = sampleCrimeOutcome(rng);
      if (outcome === 'harmless') harmlessCount++;
      else if (outcome === 'suspicious') suspiciousCount++;
      else if (outcome === 'dangerous') dangerousCount++;
    }

    const harmlessRatio = harmlessCount / n;
    // Expected split: 60% harmless, 30% suspicious, 10% dangerous
    expect(harmlessRatio).toBeGreaterThanOrEqual(0.55);
    expect(harmlessRatio).toBeCloseTo(0.6, 1);
    expect(suspiciousCount / n).toBeCloseTo(0.3, 1);
    expect(dangerousCount / n).toBeCloseTo(0.1, 1);
  });

  it('turn-around always offered before dangerous segment', () => {
    // 1. Check all static crime encounter definitions
    for (const enc of crimeEncounters) {
      const choiceIds = enc.choices.map((c) => c.id);
      expect(choiceIds).toContain('turn_around');

      // The game never offers a "fight" option
      for (const choice of enc.choices) {
        expect(choice.id.toLowerCase()).not.toContain('fight');
        expect(choice.labelKey.toLowerCase()).not.toContain('fight');
      }
    }

    // 2. Live card: even boxed in with no trust, no witnesses and no escape path, turning back is offered
    const live = liveAlley({ risk: 0.9, minute: 23 * 60 + 30, runSec: 25, trust: 0, deadEnd: true });
    expect(live.choices).toContain('turn_around');
    expect(live.choices.some((id) => id.toLowerCase().includes('fight'))).toBe(false);
  });

  it('robbery never touches savings', () => {
    const initialEconomy: PlayerEconomy = {
      cash: 1000,
      dailyRevenue: 0,
      dailyExpenses: 0,
      fuelLevel: 5.0,
      motorcycleCondition: 80,
      appBalance: 15000,
      debt: 0,
      reputation: 5.0,
      savings: 25000,
      phoneBattery: 100,
    };

    const bus = new EventBus<GameEvents>();
    const economyManager = new EconomyManager(bus, initialEconomy);

    const rng = new Rng(777);
    const robbery = resolveRobbery(economyManager.cash, rng);

    // Loses 40-70% of cash-on-hand
    expect(robbery.cashLost).toBeGreaterThanOrEqual(1000 * 0.4);
    expect(robbery.cashLost).toBeLessThanOrEqual(1000 * 0.7);
    expect(robbery.remainingCash).toBe(1000 - robbery.cashLost);

    // Apply robbery loss through official economy transaction
    economyManager.post({
      id: 'tx_robbery_test',
      day: 1,
      minute: 1300,
      kind: 'robbery',
      amount: -robbery.cashLost,
    });

    // Cash decreased
    expect(economyManager.cash).toBe(robbery.remainingCash);

    // Savings and appBalance are strictly untouched
    expect(initialEconomy.savings).toBe(25000);
    expect(initialEconomy.appBalance).toBe(15000);
  });

  it('encounter rate scales with riskLevel × night', () => {
    // 1. Scaling with riskLevel at same time
    const dayMinute = 12 * 60; // 12:00 midday (timeMult = 1.0)
    const pLowRisk = calculateSegmentEncounterProbability({
      riskLevel: 0.2,
      minute: dayMinute,
    });
    const pHighRisk = calculateSegmentEncounterProbability({
      riskLevel: 0.8,
      minute: dayMinute,
    });

    // 0.8 / 0.2 = 4x
    expect(pHighRisk / pLowRisk).toBeCloseTo(4.0, 5);

    // 2. Scaling with time of day (day vs night vs lateNight)
    const nightMinute = 20 * 60; // 20:00 (timeMult = 1.5)
    const lateNightMinute = 2 * 60; // 02:00 (timeMult = 2.0)

    expect(getTimeMultiplier(dayMinute)).toBe(1.0);
    expect(getTimeMultiplier(nightMinute)).toBe(1.5);
    expect(getTimeMultiplier(lateNightMinute)).toBe(2.0);

    const pDay = calculateSegmentEncounterProbability({
      riskLevel: 0.5,
      minute: dayMinute,
    });
    const pNight = calculateSegmentEncounterProbability({
      riskLevel: 0.5,
      minute: nightMinute,
    });
    const pLateNight = calculateSegmentEncounterProbability({
      riskLevel: 0.5,
      minute: lateNightMinute,
    });

    expect(pNight / pDay).toBeCloseTo(1.5, 5);
    expect(pLateNight / pDay).toBeCloseTo(2.0, 5);

    // Combined scaling: riskLevel * night
    // risk 0.8 at late night vs risk 0.2 at day:
    // (0.8 * 2.0) / (0.2 * 1.0) = 1.6 / 0.2 = 8.0x
    const pCombined = calculateSegmentEncounterProbability({
      riskLevel: 0.8,
      minute: lateNightMinute,
    });
    expect(pCombined / pLowRisk).toBeCloseTo(8.0, 5);
  });

  it('flee resolution: speed > 15 km/h and condition > 50 gives 80% success, else 40%', () => {
    // Fast and good condition
    const resGood = resolveFlee({
      speedKmh: 25,
      bikeCondition: 80,
    });
    expect(resGood.probability).toBe(0.8);

    // Slow and good condition
    const resSlow = resolveFlee({
      speedKmh: 10,
      bikeCondition: 80,
    });
    expect(resSlow.probability).toBe(0.4);

    // Fast and poor condition
    const resPoor = resolveFlee({
      speedKmh: 25,
      bikeCondition: 30,
    });
    expect(resPoor.probability).toBe(0.4);

    // Statistical check over 1,000 trials
    const rng = new Rng(101);
    let successCountGood = 0;
    let successCountBad = 0;
    for (let i = 0; i < 1000; i++) {
      if (resolveFlee({ speedKmh: 20, bikeCondition: 70, rng }).success) {
        successCountGood++;
      }
      if (resolveFlee({ speedKmh: 5, bikeCondition: 40, rng }).success) {
        successCountBad++;
      }
    }
    expect(successCountGood / 1000).toBeCloseTo(0.8, 1);
    expect(successCountBad / 1000).toBeCloseTo(0.4, 1);
  });

  it('suspicious request cues detection per GDD §8', () => {
    // 1. Fare >= 1.6x fair fare
    expect(
      isSuspiciousRequest({
        initialFare: 160,
        fairFare: 100,
        minute: 12 * 60,
      })
    ).toBe(true);

    expect(
      isSuspiciousRequest({
        initialFare: 120,
        fairFare: 100,
        minute: 12 * 60,
      })
    ).toBe(false);

    // 2. Pickup on deadEnd alley after 21:00 (1260 min)
    expect(
      isSuspiciousRequest({
        initialFare: 80,
        fairFare: 80,
        minute: 22 * 60, // 22:00
        isDeadEnd: true,
      })
    ).toBe(true);

    expect(
      isSuspiciousRequest({
        initialFare: 80,
        fairFare: 80,
        minute: 22 * 60,
        roadType: 'alley',
      })
    ).toBe(true);

    // Same alley during midday (12:00) is not inherently suspicious
    expect(
      isSuspiciousRequest({
        initialFare: 80,
        fairFare: 80,
        minute: 12 * 60,
        roadType: 'alley',
      })
    ).toBe(false);
  });

  it('fires only from mission, location, time and risk flags', () => {
    // Mirpara's real alleys plus synthetic Ch1 alleys at risk 0.15-0.49, which
    // pass the night/risk triggers and are blocked only by the Ch1 safety rule.
    const base = (mirparaData as DistrictData).segments.filter((s) => s.roadType === 'alley');
    const ch1Alleys = [
      ...base,
      ...[0.15, 0.3, 0.49].map((riskLevel, i) => ({ ...base[0]!, segmentId: `ch1_risky_${i}`, riskLevel })),
    ];
    expect(ch1Alleys.length).toBeGreaterThan(0);

    const director = new EventDirector({
      definitions: crimeEncounters as unknown as EncounterDef[],
      seed: 2026,
    });
    let robberyCount = 0;
    for (let i = 0; i < 5000; i++) {
      const seg = ch1Alleys[i % ch1Alleys.length]!;
      const minute = 20 * 60 + (i % 240);
      const ctx: EncounterContext = {
        phase: i % 2 === 0 ? 'onTrip' : 'roaming',
        minute,
        day: 1 + Math.floor(i / 240),
        weather: 'clear',
        chapter: 1,
        flags: {},
        relationships: {},
        cash: 600,
        speedKmh: 0,
        bikeCondition: 85,
        segment: seg,
      };
      const evalInst = director.evaluate(ctx);
      // a severe encounter stages a cue first, so a staged cue is a robbery too
      if (director.pendingCue) {
        robberyCount++;
        director.pendingCue = null;
      }
      if (
        evalInst &&
        (evalInst.encounterId === 'enc_dark_alley_blockage' ||
          evalInst.encounterId === 'enc_robbery_attempt')
      ) {
        robberyCount++;
      }

      director.activeEncounter = null;
      director.activeEncounterDef = null;
    }

    expect(robberyCount).toBe(0);

    // The same live session path does stage the cue when every flag lines up,
    // so the zero above is gating and not a dead harness.
    expect(liveAlley({ risk: 0.8, minute: 21 * 60 }).cueFor).toBe('enc_dark_alley_blockage');
    // Ch1 safety holds in a live session at risk 0.15-0.49 but not at >= 0.5.
    expect(liveAlley({ risk: 0.3, minute: 21 * 60, runSec: 25 }).cueFor).toBeNull();
    expect(liveAlley({ risk: 0.49, minute: 21 * 60, runSec: 25 }).startedAtSec).toBeNull();
    expect(liveAlley({ risk: 0.5, minute: 21 * 60 }).cueFor).toBe('enc_dark_alley_blockage');
    // ...and nothing on a quiet alley, by day, or on a main road.
    expect(liveAlley({ risk: 0.1, minute: 21 * 60 }).cueFor).toBeNull();
    expect(liveAlley({ risk: 0.8, minute: 12 * 60 }).cueFor).toBeNull();
    expect(liveAlley({ risk: 0.8, minute: 21 * 60, bikeX: 100 }).cueFor).toBeNull();
  });

  it('cue precedes the event, and turning back avoids it', () => {
    // Ignoring the cue: cue first, event at least 10 sim seconds later.
    const stay = liveAlley({ risk: 0.8, minute: 21 * 60, runSec: 25 });
    expect(stay.cueFor).toBe('enc_dark_alley_blockage');
    expect(stay.startedAtSec).not.toBeNull();
    expect(stay.startedAtSec! - stay.cueAtSec!).toBeGreaterThanOrEqual(10);

    // Turning back out onto the main road during the cue window: no robbery.
    const back = liveAlley({ risk: 0.8, minute: 21 * 60, runSec: 25, turnBackAfterCue: true });
    expect(back.cueFor).toBe('enc_dark_alley_blockage');
    expect(back.cleared).toBe(true);
    expect(back.startedAtSec).toBeNull();
  });

  it('no escape path removes the leave option or makes it costly', () => {
    const open = liveAlley({ risk: 0.8, minute: 21 * 60, runSec: 25, trust: 20 });
    const dead = liveAlley({ risk: 0.8, minute: 21 * 60, runSec: 25, trust: 20, deadEnd: true });
    const ids = (r: { choices: string[] }) => r.choices;
    expect(ids(open)).toContain('try_flee');
    // Dead end: the flee choice is gone, not offered as a free option...
    expect(ids(dead)).not.toContain('try_flee');
    // ...and the honest exits remain: turn back, or hand over cash with its cost shown.
    expect(ids(dead)).toContain('turn_around');
    expect(ids(dead)).toContain('comply');
    expect(dead.complyRiskKey).toBe('encounter.crime.risk.comply');
    // Where fleeing is offered, its risk is shown up front.
    expect(open.fleeRiskKey).toBe('encounter.crime.risk.flee');
  });

  it('dark-alley robbery choices depend on hasEscapePath, witnesses, passengerTrust, and meterMax', () => {
    const darkSeg: RoadSegment = {
      segmentId: 'seg_dark_alley',
      startNodeId: 'N1',
      endNodeId: 'N2',
      width: 4,
      surfaceCondition: 0.5,
      trafficDensity: 0.1,
      speedLimit: 20,
      turnRestrictions: [],
      motorcycleAccessible: true,
      pedestrianDensity: 0,
      riskLevel: 0.9,
      oneWay: false,
      divided: false,
      lanes: 1,
      roadType: 'alley',
      floodSensitivity: 0.1,
      pickupPractical: true,
      district: 'puranpara',
      tags: ['alley', 'dark'],
    };

    const director = new EventDirector({
      definitions: crimeEncounters as unknown as EncounterDef[],
      seed: 42,
    });

    // Dead-end, no witnesses, low passenger trust -> no try_flee, no call_help, no protect
    const blockedInst = director.forceStart('enc_dark_alley_blockage', undefined, {
      phase: 'onTrip',
      minute: 22 * 60,
      day: 6,
      weather: 'clear',
      chapter: 3,
      flags: {},
      relationships: {},
      cash: 500,
      speedKmh: 0,
      bikeCondition: 80,
      segment: darkSeg,
      hasEscapePath: false,
      witnesses: 0,
      passenger: { id: 'p1', trust: 20, mood: 0.6 },
    });
    expect(blockedInst).not.toBeNull();
    const blockedIds = blockedInst!.choices.map((c) => c.id);
    expect(blockedIds).not.toContain('try_flee');
    expect(blockedIds).not.toContain('call_help');
    expect(blockedIds).not.toContain('protect');
    expect(blockedIds).toContain('comply');
    director.activeEncounter = null;
    director.activeEncounterDef = null;

    // Escape path + witnesses + high passenger trust -> all contextual options offered
    const openInst = director.forceStart('enc_dark_alley_blockage', undefined, {
      phase: 'onTrip',
      minute: 22 * 60,
      day: 6,
      weather: 'clear',
      chapter: 3,
      flags: {},
      relationships: {},
      cash: 500,
      speedKmh: 0,
      bikeCondition: 80,
      segment: darkSeg,
      hasEscapePath: true,
      witnesses: 3,
      passenger: { id: 'p1', trust: 70, mood: 0.8 },
    });
    expect(openInst).not.toBeNull();
    const openIds = openInst!.choices.map((c) => c.id);
    expect(openIds).toContain('try_flee');
    expect(openIds).toContain('call_help');
    expect(openIds).toContain('protect');

    // Condition helpers directly verify passengerTrustMin, witnessesMin, hasEscapePath, meterMax
    expect(
      evaluateCondition(
        {
          hasEscapePath: true,
          witnessesMin: 2,
          passengerTrustMin: 50,
          meterMax: { criminalExposure: 25 },
        } as never,
        {
          phase: 'onTrip',
          minute: 1300,
          day: 5,
          weather: 'clear',
          chapter: 3,
          flags: {},
          relationships: {},
          cash: 500,
          speedKmh: 0,
          bikeCondition: 80,
          hasEscapePath: true,
          witnesses: 2,
          meters: { criminalExposure: 20 },
          passenger: { id: 'p1', trust: 60, mood: 0.7 },
        } as never
      )
    ).toBe(true);

    expect(
      evaluateCondition(
        { meterMax: { criminalExposure: 10 } } as never,
        {
          phase: 'onTrip',
          minute: 1300,
          day: 5,
          weather: 'clear',
          chapter: 3,
          flags: {},
          relationships: {},
          cash: 500,
          speedKmh: 0,
          bikeCondition: 80,
          meters: { criminalExposure: 25 },
        } as never
      )
    ).toBe(false);
  });

  it('cooperating reduces harm, loses cash and creates no reputation penalty', () => {
    const gmComply = new GameManager({
      seed: 31,
      mode: 'career',
      data: { encounters: crimeEncounters } as never,
    });
    gmComply.economyManager.cash = 1000;
    gmComply.economy.cash = 1000;
    gmComply.economyManager.savings = 5000;
    const txs: Array<{ kind: string; amount: number }> = [];
    gmComply.bus.on('economy/transaction', ({ tx }) => txs.push({ kind: tx.kind, amount: tx.amount }));

    const bikeBefore = gmComply.economyManager.motorcycleCondition;
    const repBefore = gmComply.reputationSystem.getMeters().publicReputation;
    const integrityBefore = gmComply.reputationSystem.getMeters().riderIntegrity;
    const standingBefore = gmComply.reputationSystem.getMeters().platformStanding;
    const ratingBefore = gmComply.reputationSystem.getAppRating();

    const instComply = gmComply.eventDirector.forceStart('enc_dark_alley_blockage', gmComply.bus);
    expect(instComply).not.toBeNull();
    gmComply.dispatch({
      type: 'chooseEncounterOption',
      instanceId: instComply!.id,
      choiceId: 'comply',
    });

    expect(gmComply.economyManager.cash).toBeLessThan(1000);
    expect(gmComply.economyManager.cash).toBeGreaterThanOrEqual(300);
    expect(gmComply.economyManager.savings).toBe(5000);
    expect(txs.some((t) => t.kind === 'robbery' && t.amount < 0)).toBe(true);
    expect(gmComply.reputationSystem.getMeters().publicReputation).toBe(repBefore);
    expect(gmComply.reputationSystem.getMeters().riderIntegrity).toBe(integrityBefore);
    expect(gmComply.reputationSystem.getMeters().platformStanding).toBe(standingBefore);
    expect(gmComply.reputationSystem.getAppRating()).toBe(ratingBefore);
    // reduces harm: no bike damage, whereas the failed-flee outcome damages the bike
    expect(gmComply.economyManager.motorcycleCondition).toBe(bikeBefore);
    const fleeDef = (crimeEncounters as unknown as EncounterDef[])
      .find((d) => d.id === 'enc_dark_alley_blockage')!
      .choices.find((c) => c.id === 'try_flee')!;
    const caught = JSON.stringify(fleeDef.effects);
    expect(caught).toContain('"type":"injury"');
    // the cost is stated up front and the result text is shown
    const complyDef = (crimeEncounters as unknown as EncounterDef[])
      .find((d) => d.id === 'enc_dark_alley_blockage')!
      .choices.find((c) => c.id === 'comply')!;
    expect(complyDef.riskKey).toBe('encounter.crime.risk.comply');
  });

  it('protecting a trusted passenger raises their trust and public reputation', () => {
    // Live session path, so the trust effect resolves the real passenger of the ride.
    const live = liveAlley({ risk: 0.8, minute: 21 * 60, runSec: 25, trust: 75 });
    const gm = live.gm;
    const inst = gm.eventDirector.activeEncounter;
    expect(inst).not.toBeNull();
    expect(inst!.choices.map((c) => c.id)).toContain('protect');
    const pub0 = gm.reputationSystem.getMeters().publicReputation;
    const int0 = gm.reputationSystem.getMeters().riderIntegrity;
    const trust0 = gm.reputationSystem.getPassengerTrust(live.passengerId);
    gm.dispatch({ type: 'chooseEncounterOption', instanceId: inst!.id, choiceId: 'protect' });
    expect(gm.reputationSystem.getMeters().publicReputation).toBeGreaterThan(pub0);
    expect(gm.reputationSystem.getMeters().riderIntegrity).toBeGreaterThan(int0);
    expect(gm.reputationSystem.getPassengerTrust(live.passengerId)).toBeGreaterThan(trust0);
  });

  it('shown flee odds match the real resolution: a worn bike escapes less often', () => {
    const rate = (condition: number) => {
      let ok = 0;
      let n = 0;
      for (let seed = 1; seed <= 150; seed++) {
        const live = liveAlley({ risk: 0.8, minute: 21 * 60, runSec: 25, seed, condition });
        const inst = live.gm.eventDirector.activeEncounter;
        if (!inst) continue; // card not up yet for this seed; only started cards are sampled
        n++;
        live.gm.dispatch({ type: 'chooseEncounterOption', instanceId: inst.id, choiceId: 'try_flee' });
        if (live.gm.story.branchFlags['escapedRobbery']) ok++;
      }
      expect(n).toBeGreaterThan(100);
      return ok / n;
    };
    const good = rate(80);
    const worn = rate(30);
    expect(good).toBeGreaterThan(0.68); // text says about 80%
    expect(good).toBeLessThan(0.92);
    expect(worn).toBeGreaterThan(0.28); // text says about 40%
    expect(worn).toBeLessThan(0.52);
    const en = JSON.parse(readFileSync('data/dialogue/en/encounters.json', 'utf8'));
    expect(en['encounter.crime.risk.flee']).toContain('80%');
    expect(en['encounter.crime.risk.flee']).toContain('40%');
  }, 60000);

  it('witnesses or a report can open a later investigation flag', () => {
    const gm = new GameManager({ seed: 33, mode: 'career', data: { encounters: crimeEncounters } as never });
    const inst = gm.eventDirector.forceStart('enc_dark_alley_blockage', gm.bus, {
      phase: 'onTrip', minute: 22 * 60, day: 5, weather: 'clear', chapter: 3, flags: {},
      relationships: {}, cash: 800, speedKmh: 0, bikeCondition: 80,
      hasEscapePath: true, witnesses: 2, passenger: { id: 'p', trust: 20, mood: 0.5 },
    } as never);
    expect(inst!.choices.map((c) => c.id)).toContain('call_help');
    expect(gm.story.branchFlags['robberyReported']).toBeUndefined();
    gm.dispatch({ type: 'chooseEncounterOption', instanceId: inst!.id, choiceId: 'call_help' });
    expect(gm.story.branchFlags['robberyReported']).toBe(true);

    // With nobody around there is nobody to call and no report is possible.
    const gm2 = new GameManager({ seed: 34, mode: 'career', data: { encounters: crimeEncounters } as never });
    const lonely = gm2.eventDirector.forceStart('enc_dark_alley_blockage', gm2.bus, {
      phase: 'onTrip', minute: 22 * 60, day: 5, weather: 'clear', chapter: 3, flags: {},
      relationships: {}, cash: 800, speedKmh: 0, bikeCondition: 80,
      hasEscapePath: true, witnesses: 0, passenger: { id: 'p', trust: 20, mood: 0.5 },
    } as never);
    expect(lonely!.choices.map((c) => c.id)).not.toContain('call_help');
  });

  it('try_flee on enc_dark_alley_blockage has no dead zone at bikeCondition = 50, 50.005, or 50.01', () => {
    const runCond = (bikeCondition: number) => {
      let escaped = 0;
      const total = 200;
      for (let seed = 1; seed <= total; seed++) {
        const gm = new GameManager({
          seed,
          mode: 'career',
          data: { encounters: crimeEncounters } as never,
        });
        gm.economyManager.cash = 500;
        gm.economy.cash = 500;
        gm.economyManager.motorcycleCondition = bikeCondition;
        gm.economy.motorcycleCondition = bikeCondition;
        const resolvedLines: Array<string | undefined> = [];
        gm.bus.on('encounter/resolved', (ev) => resolvedLines.push(ev.outcomeLineKey));
        const inst = gm.eventDirector.forceStart('enc_dark_alley_blockage', gm.bus, {
          phase: 'onTrip',
          minute: 22 * 60,
          day: 5,
          weather: 'clear',
          chapter: 3,
          flags: {},
          relationships: {},
          cash: 500,
          speedKmh: 20,
          bikeCondition,
          hasEscapePath: true,
          witnesses: 0,
        } as never);
        expect(inst).not.toBeNull();
        gm.dispatch({
          type: 'chooseEncounterOption',
          instanceId: inst!.id,
          choiceId: 'try_flee',
        });
        // Every roll must resolve to either escaped or robbed (never a silent no-op).
        expect(resolvedLines[0]).toMatch(/^encounter\.crime\.outcome\.flee_(escaped|caught)$/);
        expect(
          Boolean(gm.story.branchFlags['escapedRobbery']) ||
            Boolean(gm.story.branchFlags['robbed'])
        ).toBe(true);
        if (gm.story.branchFlags['escapedRobbery']) escaped++;
      }
      return escaped / total;
    };

    const at50 = runCond(50);
    const at50_005 = runCond(50.005);
    const at50_01 = runCond(50.01);

    // 50 is worn (<= 50 -> ~40% escape); 50.005 and 50.01 are good (> 50 -> ~80% escape)
    expect(at50).toBeGreaterThan(0.28);
    expect(at50).toBeLessThan(0.52);
    expect(at50_005).toBeGreaterThan(0.68);
    expect(at50_005).toBeLessThan(0.92);
    expect(at50_01).toBeGreaterThan(0.68);
    expect(at50_01).toBeLessThan(0.92);
  });

  it('enc_robbery_attempt try_flee gates odds by bikeCondition (80% above 50, 40% at or below 50)', () => {
    const rate = (bikeCondition: number) => {
      let escaped = 0;
      const total = 200;
      for (let seed = 1; seed <= total; seed++) {
        const gm = new GameManager({
          seed,
          mode: 'career',
          data: { encounters: crimeEncounters } as never,
        });
        gm.economyManager.cash = 500;
        gm.economy.cash = 500;
        gm.economyManager.motorcycleCondition = bikeCondition;
        gm.economy.motorcycleCondition = bikeCondition;
        const inst = gm.eventDirector.forceStart('enc_robbery_attempt', gm.bus, {
          phase: 'roaming',
          minute: 23 * 60,
          day: 5,
          weather: 'clear',
          chapter: 3,
          flags: {},
          relationships: {},
          cash: 500,
          speedKmh: 20,
          bikeCondition,
          hasEscapePath: true,
          witnesses: 0,
        } as never);
        expect(inst).not.toBeNull();
        gm.dispatch({
          type: 'chooseEncounterOption',
          instanceId: inst!.id,
          choiceId: 'try_flee',
        });
        if (gm.story.branchFlags['escapedRobbery']) escaped++;
      }
      return escaped / total;
    };

    const good = rate(80);
    const worn = rate(30);
    expect(good).toBeGreaterThan(0.68);
    expect(good).toBeLessThan(0.92);
    expect(worn).toBeGreaterThan(0.28);
    expect(worn).toBeLessThan(0.52);
  });

  it('applyEffects warns and falls back instead of silently no-oping when an outcome table has a predicate gap', () => {
    const gm = new GameManager({ seed: 7, mode: 'career', data: {} });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const ctx: EffectContext = {
        gameManager: gm,
        economyManager: gm.economyManager,
        eventBus: gm.bus,
        encounterContext: {
          phase: 'onTrip',
          minute: 600,
          day: 1,
          weather: 'clear',
          chapter: 1,
          flags: {},
          relationships: {},
          cash: 500,
          speedKmh: 0,
          bikeCondition: 50.005,
        },
      };
      applyEffects(
        [
          {
            type: 'outcome',
            table: [
              {
                weight: 100,
                requires: { bikeConditionMin: 50.01 },
                lineKey: 'encounter.crime.outcome.flee_escaped',
                effects: [{ type: 'flag', key: 'escapedRobbery', value: true }],
              },
              {
                weight: 100,
                requires: { bikeConditionMax: 50 },
                lineKey: 'encounter.crime.outcome.flee_caught',
                effects: [{ type: 'flag', key: 'robbed', value: true }],
              },
            ],
          },
        ],
        ctx
      );
      expect(warnSpy).toHaveBeenCalled();
      expect(ctx.outcomeLineKey).toBeDefined();
      expect(
        Boolean(gm.story.branchFlags['escapedRobbery']) ||
          Boolean(gm.story.branchFlags['robbed'])
      ).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
