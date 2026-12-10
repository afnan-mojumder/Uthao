import { describe, it, expect, vi } from 'vitest';
import { EventDirector } from '../../../src/sim/events/EventDirector';
import { GameManager } from '../../../src/sim/GameManager';
import { EconomyManager } from '../../../src/sim/economy/EconomyManager';
import { evaluateCondition, type EncounterContext } from '../../../src/sim/events/conditions';
import { applyEffects, type EffectContext } from '../../../src/sim/events/effects';
import type { EncounterDef } from '../../../src/sim/schemas';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { RequestGenerator } from '../../../src/sim/ride/RequestGenerator';
import { Rng } from '../../../src/core/rng';
import { startNegotiation, respond } from '../../../src/sim/negotiation/NegotiationSystem';
import type { DistrictData } from '../../../src/sim/schemas';
import testloopData from '../../../data/districts/testloop.json';
import enUi from '../../../data/dialogue/en/ui.json';
import bnUi from '../../../data/dialogue/bn/ui.json';
import enEnc from '../../../data/dialogue/en/encounters.json';
import bnEnc from '../../../data/dialogue/bn/encounters.json';
import enHud from '../../../data/dialogue/en/hud.json';
import bnHud from '../../../data/dialogue/bn/hud.json';
import type { PassengerProfile, RideRequest } from '../../../src/core/types';
import type { RoadSegment, RoadType } from '../../../src/core/types';

import routeEncounters from '../../../data/encounters/route.json';
import pickupEncounters from '../../../data/encounters/pickup.json';
import bikeEncounters from '../../../data/encounters/bike.json';
import paymentEncounters from '../../../data/encounters/payment.json';
import passengerEncounters from '../../../data/encounters/passenger.json';
import policeEncounters from '../../../data/encounters/police.json';
import accidentEncounters from '../../../data/encounters/accident.json';

describe('T4.5 Remaining Signature Situations', () => {
  const allEncounters: EncounterDef[] = [
    ...(routeEncounters as EncounterDef[]),
    ...(pickupEncounters as EncounterDef[]),
    ...(bikeEncounters as EncounterDef[]),
    ...(paymentEncounters as EncounterDef[]),
    ...(passengerEncounters as EncounterDef[]),
    ...(policeEncounters as unknown as EncounterDef[]),
    ...(accidentEncounters as unknown as EncounterDef[]),
  ];

  function createTestSetup(definitions: EncounterDef[]) {
    const gm = new GameManager({ seed: 100, mode: 'career', data: { encounters: [] } });
    // T7.5: share gm's own bus so ReputationSystem (constructed inside gm)
    // actually reacts to 'relationship'/'rating' effects applied below,
    // matching how GameManager.dispatch wires effectCtx for real.
    const bus = gm.bus;
    const economyManager = new EconomyManager(bus, { cash: 1000 });
    gm.economy.cash = economyManager.cash;
    gm.economy.motorcycleCondition = economyManager.motorcycleCondition;

    const director = new EventDirector({ definitions, seed: 100 });
    const avoidSegments = new Set<string>();
    const forceViaNodes: string[] = [];

    const effectCtx: EffectContext = {
      gameManager: gm,
      economyManager,
      eventBus: bus,
      avoidSegments,
      forceViaNodes,
      activePassenger: {
        trust: 50,
        mood: 0.8,
      },
    };

    return { bus, gm, economyManager, director, effectCtx, avoidSegments, forceViaNodes };
  }

  function createMockSegment(overrides: Partial<RoadSegment> = {}): RoadSegment {
    return {
      segmentId: 'seg_mock',
      startNodeId: 'node_1',
      endNodeId: 'node_2',
      width: 6,
      surfaceCondition: 1,
      trafficDensity: 0.3,
      speedLimit: 40,
      turnRestrictions: [],
      motorcycleAccessible: true,
      pedestrianDensity: 0.2,
      riskLevel: 0.1,
      oneWay: false,
      divided: false,
      lanes: 1,
      roadType: 'main',
      floodSensitivity: 0,
      pickupPractical: true,
      district: 'mirpara',
      tags: ['main'],
      ...overrides,
    };
  }

  function createMatchingContext(enc: EncounterDef): EncounterContext {
    const trig = enc.trigger;
    const phase = trig.phase ?? 'onTrip';
    const weather = trig.weather ? trig.weather[0]! : 'clear';
    const tags = trig.tags ? [...trig.tags] : ['main'];
    const roadType = (trig.roadType ? trig.roadType[0]! : 'main') as RoadType;

    const segment = createMockSegment({
      roadType,
      tags,
    });

    const flags: Record<string, boolean | number | string> = {};
    if (trig.flags) {
      Object.assign(flags, trig.flags);
    }
    if (trig.custom) {
      flags[trig.custom] = true;
    }

    const minute = trig.hours ? trig.hours[0] * 60 + 1 : 540;

    return {
      phase,
      minute,
      day: 1,
      weather,
      chapter: Array.isArray(trig.chapter) ? trig.chapter[0] : (trig.chapter ?? 1),
      flags,
      relationships: trig.minRelationship ? { ...trig.minRelationship } : {},
      cash: trig.minCash ?? 500,
      speedKmh: 5, // low speed so card can appear if pauseOnDecisions is checked
      bikeCondition: trig.bikeConditionMax ?? 80,
      segment,
      activeRequest: {
        requestId: 'req_test',
        passengerId: 'p_test',
        pickupNodeId: 'node_1',
        destinationNodeId: 'node_2',
        initialFare: trig.minFare ?? 100,
        estimatedDistance: 2.0,
        estimatedDuration: 10,
        requestedArrivalTime: null,
        bookingType: 'app',
        surge: 1.0,
      },
      tripState: phase === 'onTrip' || phase === 'dropOff' ? 'EnRouteToDestination' : 'EnRouteToPickup',
      passenger: {
        id: 'p_test',
        trust: trig.minTrust ?? 50,
        mood: trig.minMood ?? 0.8,
        localKnowledge: trig.passengerLocalKnowledgeMin ?? 0.8,
        paymentReliability: trig.passengerPaymentReliabilityMax ?? 0.5,
      },
    };
  }

  it('contains all 13 signature situation encounters from GDD §7', () => {
    const expectedIds = [
      'enc_market_detour',
      'enc_uturn_problem',
      'enc_alley_enter',
      'enc_puncture',
      'enc_no_change',
      'enc_off_app',
      'enc_sudden_rain',
      'enc_extra_stop',
      'enc_parent_child',
      'enc_urgent_exam',
      'enc_wrong_pickup_pin',
      'enc_vendor_discount',
      'enc_phone_left',
      'enc_police_checkpoint',
      'enc_police_signal_stop',
      'enc_accident_aftermath',
      'enc_bus_block',
      'enc_regular_direct_call',
      'enc_friend_package',
      'enc_wait_errand',
    ];

    for (const id of expectedIds) {
      const found = allEncounters.find((e) => e.id === id);
      expect(found, `Encounter ${id} must exist`).toBeDefined();
      expect(found!.choices.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('eligible only under its trigger (table-driven test over all encounters)', () => {
    for (const enc of allEncounters) {
      const matchingCtx = createMatchingContext(enc);
      expect(
        evaluateCondition(enc.trigger, matchingCtx),
        `Encounter ${enc.id} should evaluate true under matching trigger`
      ).toBe(true);

      // Create non-matching context by altering phase or weather
      const nonMatchingCtx: EncounterContext = {
        ...matchingCtx,
        phase: matchingCtx.phase === 'roaming' ? 'onTrip' : 'roaming',
      };

      if (enc.trigger.phase) {
        expect(
          evaluateCondition(enc.trigger, nonMatchingCtx),
          `Encounter ${enc.id} should evaluate false under mismatched phase`
        ).toBe(false);
      }
    }
  });

  it('each choice applies its effects (table-driven test over all choices in JSON)', () => {
    for (const enc of allEncounters) {
      for (const choice of enc.choices) {
        const { gm, economyManager, effectCtx, avoidSegments, forceViaNodes, bus } =
          createTestSetup([enc]);

        const startCash = economyManager.cash;
        const startDayMinutes = gm.clock.minutes;
        const startCondition = economyManager.motorcycleCondition;
        const startRelationships = gm.reputationSystem.getAllRelationships();
        const startMeters = gm.reputationSystem.getMeters();

        // A choice may set several flags, so every emitted flag is kept.
        const flagsEmitted: { key: string; value: unknown }[] = [];
        bus.on('story/flag', (ev) => {
          flagsEmitted.push(ev);
        });

        applyEffects(choice.effects, effectCtx);

        for (const eff of choice.effects) {
          switch (eff.type) {
            case 'money':
              expect(economyManager.cash).toBe(startCash + eff.amount);
              break;
            case 'time':
              if (eff.min > 0) {
                expect(gm.clock.minutes).toBeGreaterThan(startDayMinutes);
              } else if (eff.min < 0) {
                expect(gm.clock.minutes).toBe(startDayMinutes);
              }
              break;
            case 'mood':
              expect(effectCtx.activePassenger!.mood).toBeGreaterThanOrEqual(0);
              expect(effectCtx.activePassenger!.mood).toBeLessThanOrEqual(1);
              break;
            case 'trust':
              expect(effectCtx.activePassenger!.trust).toBeGreaterThanOrEqual(0);
              expect(effectCtx.activePassenger!.trust).toBeLessThanOrEqual(100);
              break;
            case 'flag':
              expect(gm.story.branchFlags[eff.key]).toBe(eff.value);
              expect(flagsEmitted).toContainEqual({ key: eff.key, value: eff.value });
              break;
            case 'relationship':
              expect(gm.story.characterRelationships[eff.characterId]).toBe(
                (startRelationships[eff.characterId] ?? 0) + eff.delta
              );
              break;
            case 'meter': {
              const after = gm.reputationSystem.getMeters()[eff.meter];
              expect(after).toBeGreaterThanOrEqual(0);
              expect(after).toBeLessThanOrEqual(100);
              if (eff.delta > 0) expect(after).toBeGreaterThanOrEqual(startMeters[eff.meter]);
              if (eff.delta < 0) expect(after).toBeLessThanOrEqual(startMeters[eff.meter]);
              break;
            }
            case 'route':
              if (eff.action === 'avoid') {
                expect(avoidSegments.has(eff.ref)).toBe(true);
              } else if (eff.action === 'forceVia') {
                expect(forceViaNodes).toContain(eff.ref);
              }
              break;
            case 'injury':
              expect(economyManager.motorcycleCondition).toBeLessThan(startCondition);
              break;
            case 'endTrip':
              // Verified through ride/cancelled emission or effect execution
              break;
          }
        }
      }
    }
  });

  it('7.4 "অ্যাপের বাইরে যাইবেন?" choices: accept (off-app flag), stay_app, negotiate', () => {
    const enc = allEncounters.find((e) => e.id === 'enc_off_app')!;
    expect(enc).toBeDefined();

    const { gm, economyManager, effectCtx } = createTestSetup([enc]);

    // Choice 1: accept
    const acceptChoice = enc.choices.find((c) => c.id === 'accept')!;
    applyEffects(acceptChoice.effects, effectCtx);
    expect(gm.story.branchFlags['ride_off_app']).toBe(true);
    expect(economyManager.cash).toBe(1080); // +80

    // Choice 3: negotiate
    const negChoice = enc.choices.find((c) => c.id === 'negotiate')!;
    applyEffects(negChoice.effects, effectCtx);
    expect(gm.story.branchFlags['off_app_negotiated']).toBe(true);
    expect(economyManager.cash).toBe(1190); // +110
  });

  it('7.5 Sudden rain choices: cautious, shelter, push_fast with injury', () => {
    const enc = allEncounters.find((e) => e.id === 'enc_sudden_rain')!;
    expect(enc).toBeDefined();

    const { economyManager, effectCtx } = createTestSetup([enc]);
    const pushChoice = enc.choices.find((c) => c.id === 'push_fast')!;

    const condBefore = economyManager.motorcycleCondition;
    applyEffects(pushChoice.effects, effectCtx);
    expect(economyManager.motorcycleCondition).toBe(condBefore - 10);
    expect(economyManager.cash).toBe(1030); // tip +30
  });

  it('phone left behind choice: return (localTrust & rating bonus) vs keep (flag & risk)', () => {
    const enc = allEncounters.find((e) => e.id === 'enc_phone_left')!;
    expect(enc).toBeDefined();

    const { gm, economyManager, effectCtx, bus } = createTestSetup([enc]);
    const repSpy = vi.fn();
    bus.on('reputation/changed', repSpy);

    const integrity0 = gm.reputationSystem.getMeters().riderIntegrity;

    // Return choice
    const returnChoice = enc.choices.find((c) => c.id === 'return')!;
    applyEffects(returnChoice.effects, effectCtx);
    expect(economyManager.cash).toBe(1100); // 1000 + 100 reward
    expect(repSpy).toHaveBeenCalledWith({ delta: { localTrust: 10 } });
    expect(gm.reputationSystem.getMeters().riderIntegrity).toBeGreaterThan(integrity0);

    // Keep choice: adds cash but hurts riderIntegrity and raises criminalExposure & evidenceExposure
    const integrityBeforeKeep = gm.reputationSystem.getMeters().riderIntegrity;
    const criminalBeforeKeep = gm.reputationSystem.getMeters().criminalExposure;
    const evidenceBeforeKeep = gm.reputationSystem.getMeters().evidenceExposure;
    const keepChoice = enc.choices.find((c) => c.id === 'keep')!;
    applyEffects(keepChoice.effects, effectCtx);
    expect(gm.story.branchFlags['kept_lost_phone']).toBe(true);
    expect(economyManager.cash).toBe(2600); // 1100 + 1500
    expect(gm.reputationSystem.getMeters().riderIntegrity).toBeLessThan(integrityBeforeKeep - 10);
    expect(gm.reputationSystem.getMeters().criminalExposure).toBeGreaterThan(criminalBeforeKeep);
    expect(gm.reputationSystem.getMeters().evidenceExposure).toBeGreaterThan(evidenceBeforeKeep);
    expect(gm.reputationSystem.getKarmaLog().some((e) => e.reasonKey === 'karma.phone_kept')).toBe(true);
  });

  it('vendor discount choices model genuine karma/cost trade-offs and meter effect updates KarmaLog', () => {
    const vendor = allEncounters.find((e) => e.id === 'enc_vendor_discount')!;
    expect(vendor).toBeDefined();

    const { gm, economyManager, effectCtx } = createTestSetup([vendor]);
    const integrity0 = gm.reputationSystem.getMeters().riderIntegrity;
    const public0 = gm.reputationSystem.getMeters().publicReputation;
    const bablu0 = gm.reputationSystem.getRelationship('char_bablu');

    const grant = vendor.choices.find((c) => c.id === 'grant')!;
    applyEffects(grant.effects, effectCtx);
    expect(economyManager.cash).toBe(980); // costs money upfront
    expect(gm.reputationSystem.getMeters().riderIntegrity).toBeGreaterThan(integrity0);
    expect(gm.reputationSystem.getMeters().publicReputation).toBeGreaterThan(public0);
    expect(gm.reputationSystem.getRelationship('char_bablu')).toBeGreaterThan(bablu0);
    expect(gm.reputationSystem.getKarmaLog().some((e) => e.meter === 'riderIntegrity')).toBe(true);
  });
  describe('T13.3 exploitation and help as real choices', () => {
    const profile = (o: Partial<PassengerProfile>): PassengerProfile => ({
      passengerId: 'p1', archetype: 'commuter', budget: 1, patience: 0.9, urgency: 0.5,
      bargainingTendency: 0.5, safetySensitivity: 0.5, trustInRider: 0.5, localKnowledge: 0.15,
      paymentReliability: 0.9, relationshipLevel: 0, nameKey: 'name.test',
      traits: { luggage: false, child: false, walkTolerance: 0.5 }, personalBias: 0, ...o,
    });
    const request = (id: string): RideRequest => ({
      requestId: id, passengerId: 'p1', pickupNodeId: 'n1', destinationNodeId: 'n2',
      initialFare: 80, estimatedDistance: 3, estimatedDuration: 10, requestedArrivalTime: null,
      bookingType: 'app', surge: 1,
    });

    it('misleading can raise a single fare but drops integrity and may trigger complaint or refusal', () => {
      let raised = 0;
      let complaints = 0;
      let refusals = 0;
      const integrity = (arch: PassengerProfile['archetype'], seed: number) => {
        const s = startNegotiation(request(`r_${arch}_${seed}`), profile({ archetype: arch }), {
          traffic: 0.3, day: 1, walkM: 0, rng: new Rng(seed),
        });
        const r = respond(s, { kind: 'misleadDistance' });
        return { s, r, d: r.karmaEffects?.find((e) => e.meter === 'riderIntegrity')?.delta ?? 0 };
      };
      for (let seed = 1; seed <= 120; seed++) {
        const { s, r, d } = integrity('commuter', seed);
        expect(d).toBeLessThan(0);
        if (r.outcome?.kind === 'accepted' && r.outcome.fare > s.currentPassengerOffer) raised++;
        if (r.complaint) complaints++;
        if (r.outcome?.kind === 'walkedAway' || r.outcome?.kind === 'rejected') refusals++;
      }
      expect(raised).toBeGreaterThan(0);
      expect(complaints + refusals).toBeGreaterThan(0);
      for (const arch of ['urgent', 'traveler', 'family'] as const) {
        expect(integrity(arch, 1).d).toBeLessThan(integrity('commuter', 1).d);
      }
    });

    it('a recurring passenger you overcharged stops direct-booking, and says why', () => {
      const net = RoadNetwork.fromDistricts([testloopData as DistrictData]);
      const gm = new GameManager({ seed: 7, mode: 'career', data: { encounters: [] } });
      const rep = gm.reputationSystem;
      rep.setRelationship('char_tanvir', 30);
      rep.setPassengerTrust('char_tanvir', 50);
      const gen = new RequestGenerator(net, new Rng(1), { reputationSystem: rep });
      const lines: string[] = [];
      gm.bus.on('ui/dialogue', (e) => lines.push(e.lineKey));
      expect(gen.canEmitRecurringRequest('char_tanvir', 540)).toBe(true);

      rep.changePassengerTrust('char_tanvir', -30); // overcharge fallout: 50 -> 20

      expect(gen.canEmitRecurringRequest('char_tanvir', 540)).toBe(false);
      expect(lines).toContain('toast.passenger.stopped_booking');
      expect((enHud as Record<string, string>)['toast.passenger.stopped_booking']).toBeTruthy();
      expect((bnHud as Record<string, string>)['toast.passenger.stopped_booking']).toBeTruthy();
    });

    it('helping costs time or money, shown up front, and raises trust and repeat business', () => {
      const helps: [string, string, string][] = [
        ['enc_no_change', 'waive', 'ui'],
        ['enc_no_change', 'wait', 'ui'],
        ['enc_extra_stop', 'agree', 'enc'],
        ['enc_wait_errand', 'free', 'enc'],
      ];
      for (const [eid, cid, file] of helps) {
        const choice = allEncounters.find((e) => e.id === eid)!.choices.find((c) => c.id === cid)!;
        const money = choice.effects.find((e) => e.type === 'money' && e.amount < 0);
        const time = choice.effects.find((e) => e.type === 'time' && e.min > 0);
        expect(money || time, `${eid}/${cid} has a cost`).toBeTruthy();
        const dicts =
          file === 'ui' ? [enUi, bnUi] : [enEnc, bnEnc];
        for (const [d, digits] of [[dicts[0], false], [dicts[1], true]] as const) {
          const label = (d as Record<string, string>)[choice.labelKey];
          if (money && 'amount' in money) {
            expect(choice.costHint, `${eid}/${cid} costHint`).toBe(Math.abs(money.amount));
          } else if (time && 'min' in time) {
            const n = digits ? String(time.min).replace(/\d/g, (x) => '০১২৩৪৫৬৭৮৯'[+x]!) : String(time.min);
            expect(label, `${eid}/${cid} label shows minutes`).toContain(n);
          }
        }
        expect(choice.effects.some((e) => e.type === 'trust' && e.delta > 0)).toBe(true);
      }
      // Trust gained brings a regular back to direct-booking.
      const { gm, effectCtx } = createTestSetup([]);
      gm.reputationSystem.setRelationship('char_tanvir', 30);
      gm.reputationSystem.setPassengerTrust('char_tanvir', 23);
      const net = RoadNetwork.fromDistricts([testloopData as DistrictData]);
      const gen = new RequestGenerator(net, new Rng(1), { reputationSystem: gm.reputationSystem });
      expect(gen.canEmitRecurringRequest('char_tanvir', 540)).toBe(false);
      const waive = allEncounters.find((e) => e.id === 'enc_no_change')!.choices[0]!;
      applyEffects(waive.effects, {
        ...effectCtx,
        rideManager: { getActiveRequest: () => ({ characterId: 'char_tanvir', passengerId: 'p' }) },
      } as unknown as EffectContext);
      expect(gm.reputationSystem.getPassengerTrust('char_tanvir')).toBeGreaterThanOrEqual(25);
      expect(gen.canEmitRecurringRequest('char_tanvir', 540)).toBe(true);
    });

    it('the stopped-booking toast fires only for passengers who could have direct-booked', () => {
      const gm = new GameManager({ seed: 7, mode: 'career', data: { encounters: [] } });
      const rep = gm.reputationSystem;
      const lines: string[] = [];
      gm.bus.on('ui/dialogue', (e) => lines.push(e.lineKey));
      rep.setRelationship('char_rahim', 5); // below the direct-booking relationship gate
      rep.setPassengerTrust('char_rahim', 50);
      rep.changePassengerTrust('char_rahim', -30);
      expect(lines).not.toContain('toast.passenger.stopped_booking');
      rep.setRelationship('char_tanvir', 30);
      rep.setPassengerTrust('char_tanvir', 50);
      rep.changePassengerTrust('char_tanvir', -30);
      expect(lines.filter((l) => l === 'toast.passenger.stopped_booking')).toHaveLength(1);
    });
  });
});
