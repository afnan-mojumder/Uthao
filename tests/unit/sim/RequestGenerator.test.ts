import { describe, it, expect } from 'vitest';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { RequestGenerator } from '../../../src/sim/ride/RequestGenerator';
import { Rng } from '../../../src/core/rng';
import { generateProfile, getArchetypeDefinition } from '../../../src/sim/passenger/profiles';
import type { ArchetypeId } from '../../../src/core/types';
import type { DistrictData } from '../../../src/sim/schemas';
import testloopData from '../../../data/districts/testloop.json';

describe('RequestGenerator', () => {
  const roadNetwork = RoadNetwork.fromDistricts([testloopData as DistrictData]);

  it('generator never emits unroutable request (10k samples)', () => {
    const rng = new Rng(12345);
    const generator = new RequestGenerator(roadNetwork, rng);

    for (let i = 0; i < 10000; i++) {
      const res = generator.sampleRequest(540, 'clear');
      expect(res).not.toBeNull();
      if (!res) continue;

      const { request } = res;
      expect(request.pickupNodeId).not.toBe(request.destinationNodeId);

      const route = roadNetwork.route(
        request.pickupNodeId,
        request.destinationNodeId,
        { mode: 'motorcycle' }
      );

      expect(route).not.toBeNull();
      expect(route!.nodeIds.length).toBeGreaterThanOrEqual(2);
      expect(route!.nodeIds[0]).toBe(request.pickupNodeId);
      expect(route!.nodeIds[route!.nodeIds.length - 1]).toBe(
        request.destinationNodeId
      );
    }
  });

  it('request ids are req_<day>_<seq> and never repeat from a persisted seq', () => {
    let seq = 41;
    const generator = new RequestGenerator(roadNetwork, new Rng(5), {
      dayProvider: () => 3,
      seqProvider: () => ++seq,
    });
    const a = generator.sampleRequest(540, 'clear')!.request.requestId;
    const b = generator.sampleRequest(540, 'clear')!.request.requestId;
    expect(a).toBe('req_3_42');
    expect(b).toBe('req_3_43');
  });

  it('rush hour produces more requests than midday (seeded)', () => {
    const seed = 999;
    const rngRush = new Rng(seed);
    const generatorRush = new RequestGenerator(roadNetwork, rngRush, {
      baseArrivalRatePerMinute: 0.5,
    });

    const rngMidday = new Rng(seed);
    const generatorMidday = new RequestGenerator(roadNetwork, rngMidday, {
      baseArrivalRatePerMinute: 0.5,
    });

    let rushRequestsCount = 0;
    let middayRequestsCount = 0;
    const ticks = 120; // 2 hours of simulated 1-minute steps
    const dtMin = 1.0;

    for (let t = 0; t < ticks; t++) {
      // 9:00 AM (540 min)
      const reqsRush = generatorRush.tick(dtMin, 540 + t, 'clear');
      rushRequestsCount += reqsRush.length;

      // 1:00 PM (780 min)
      const reqsMidday = generatorMidday.tick(dtMin, 780 + t, 'clear');
      middayRequestsCount += reqsMidday.length;
    }

    console.log(
      `Rush hour requests: ${rushRequestsCount}, Midday requests: ${middayRequestsCount}`
    );
    expect(rushRequestsCount).toBeGreaterThan(middayRequestsCount);
    // Demand multiplier is 2.5 vs 1.0, so rush should be roughly ~2.5x midday
    expect(rushRequestsCount).toBeGreaterThan(middayRequestsCount * 1.5);
  });

  it('generateProfile samples within archetypes.json ranges', () => {
    const rng = new Rng(42);
    const archetypes: ArchetypeId[] = [
      'bargainer',
      'commuter',
      'careful',
      'regular',
      'risky',
    ];

    for (const arch of archetypes) {
      const def = getArchetypeDefinition(arch);

      for (let i = 0; i < 50; i++) {
        const p = generateProfile(arch, rng);
        expect(p.archetype).toBe(arch);
        expect(p.budget).toBeGreaterThanOrEqual(def.budgetFactor[0]);
        expect(p.budget).toBeLessThanOrEqual(def.budgetFactor[1]);

        expect(p.patience).toBeGreaterThanOrEqual(def.patience[0]);
        expect(p.patience).toBeLessThanOrEqual(def.patience[1]);

        expect(p.urgency).toBeGreaterThanOrEqual(def.urgency[0]);
        expect(p.urgency).toBeLessThanOrEqual(def.urgency[1]);

        expect(p.bargainingTendency).toBeGreaterThanOrEqual(
          def.bargainingTendency[0]
        );
        expect(p.bargainingTendency).toBeLessThanOrEqual(
          def.bargainingTendency[1]
        );

        expect(p.safetySensitivity).toBeGreaterThanOrEqual(
          def.safetySensitivity[0]
        );
        expect(p.safetySensitivity).toBeLessThanOrEqual(
          def.safetySensitivity[1]
        );

        expect(p.trustInRider).toBeGreaterThanOrEqual(def.trustInRider[0]);
        expect(p.trustInRider).toBeLessThanOrEqual(def.trustInRider[1]);

        expect(p.localKnowledge).toBeGreaterThanOrEqual(def.localKnowledge[0]);
        expect(p.localKnowledge).toBeLessThanOrEqual(def.localKnowledge[1]);

        expect(p.paymentReliability).toBeGreaterThanOrEqual(
          def.paymentReliability[0]
        );
        expect(p.paymentReliability).toBeLessThanOrEqual(
          def.paymentReliability[1]
        );

        expect(p.personalBias).toBeGreaterThanOrEqual(-0.1);
        expect(p.personalBias).toBeLessThanOrEqual(0.1);
      }
    }
  });

  it('street hail produces nearby pickup within 40m of player', () => {
    const rng = new Rng(777);
    const generator = new RequestGenerator(roadNetwork, rng);

    // Player at (5, 5), close to N1 (0, 0)
    const playerPose = { x: 5, z: 5 };
    const hail = generator.sampleStreetHail(playerPose, 540, 'clear');

    expect(hail).not.toBeNull();
    if (hail) {
      expect(hail.request.bookingType).toBe('street');
      const pickupNode = roadNetwork.getNode(hail.request.pickupNodeId);
      expect(pickupNode).toBeDefined();
      const dist = Math.hypot(
        playerPose.x - pickupNode!.x,
        playerPose.z - pickupNode!.z
      );
      expect(dist).toBeLessThanOrEqual(40);
    }
  });

  it('T12.2: tags isAlley from alley roadType/tags and isNight with midnight wraparound across sampleRequest and sampleRecurringRequest', () => {
    const customDistrict: DistrictData = {
      districtId: 'mirpara',
      name: { bn: 'মিরপাড়া', en: 'Mirpara' },
      nodes: [
        { nodeId: 'M1', x: 0, z: 0, kind: 'junction' },
        { nodeId: 'M2', x: 100, z: 0, kind: 'junction' },
        { nodeId: 'A1', x: 100, z: 80, kind: 'junction' },
        { nodeId: 'A2', x: 0, z: 80, kind: 'junction' },
      ],
      segments: [
        {
          segmentId: 'SEG_MAIN',
          startNodeId: 'M1',
          endNodeId: 'M2',
          width: 10,
          surfaceCondition: 1.0,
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
          tags: [],
        },
        {
          segmentId: 'SEG_ALLEY_TYPE',
          startNodeId: 'M2',
          endNodeId: 'A1',
          width: 4,
          surfaceCondition: 0.8,
          trafficDensity: 0.1,
          speedLimit: 20,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0.4,
          riskLevel: 0.4,
          oneWay: false,
          divided: false,
          lanes: 1,
          roadType: 'alley',
          floodSensitivity: 0.2,
          pickupPractical: true,
          district: 'mirpara',
          tags: [],
        },
        {
          segmentId: 'SEG_ALLEY_TAG',
          startNodeId: 'M1',
          endNodeId: 'A2',
          width: 5,
          surfaceCondition: 0.8,
          trafficDensity: 0.1,
          speedLimit: 25,
          turnRestrictions: [],
          motorcycleAccessible: true,
          pedestrianDensity: 0.3,
          riskLevel: 0.3,
          oneWay: false,
          divided: false,
          lanes: 1,
          roadType: 'residential',
          floodSensitivity: 0.2,
          pickupPractical: true,
          district: 'mirpara',
          tags: ['alley'],
        },
      ],
      pois: [],
      lots: [],
    };
    const net = RoadNetwork.fromDistricts([customDistrict]);
    const generator = new RequestGenerator(net, new Rng(101));

    // Late night boundary & midnight wraparound: 22:30 and 02:00 -> isNight true; 14:00 and 21:59 -> undefined
    expect(generator.sampleRequest(22 * 60 + 30, 'clear')?.request.isNight).toBe(true);
    expect(generator.sampleRequest(2 * 60, 'clear')?.request.isNight).toBe(true);
    expect(generator.sampleRequest(14 * 60, 'clear')?.request.isNight).toBeUndefined();
    expect(generator.sampleRequest(21 * 60 + 59, 'clear')?.request.isNight).toBeUndefined();
    expect(generator.sampleRequest(5 * 60, 'clear')?.request.isNight).toBeUndefined();

    // Alley detection: forced pickup at A1 (roadType: 'alley') and A2 (tags: ['alley'])
    expect(generator.sampleRequest(14 * 60, 'clear', 'app', 'A1')?.request.isAlley).toBe(true);
    expect(generator.sampleRequest(14 * 60, 'clear', 'app', 'A2')?.request.isAlley).toBe(true);

    // Main-only network has isAlley undefined
    const mainGen = new RequestGenerator(roadNetwork, new Rng(102));
    expect(mainGen.sampleRequest(14 * 60, 'clear')?.request.isAlley).toBeUndefined();

    // Recurring direct booking propagates isAlley and isNight
    const recurringNight = generator.sampleRecurringRequest(
      23 * 60 + 15,
      'clear',
      'char_nabila',
      'direct',
      true
    );
    expect(recurringNight).not.toBeNull();
    expect(recurringNight!.request.isNight).toBe(true);

    const recurringDay = mainGen.sampleRecurringRequest(
      14 * 60,
      'clear',
      'char_nabila',
      'direct',
      true
    );
    expect(recurringDay).not.toBeNull();
    expect(recurringDay!.request.isNight).toBeUndefined();
    expect(recurringDay!.request.isAlley).toBeUndefined();
  });
});
