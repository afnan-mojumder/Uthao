import { describe, it, expect } from 'vitest';
import { EventBus, type GameEvents } from '../../../src/core/events';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { RideManager } from '../../../src/sim/ride/RideManager';
import { passengerStatusOf } from '../../../src/sim/ride/tripFsm';
import { EconomyManager } from '../../../src/sim/economy/EconomyManager';
import { ReputationSystem } from '../../../src/sim/reputation/ReputationSystem';
import { BALANCE } from '../../../src/config/balance';
import type { DistrictData } from '../../../src/sim/schemas';
import testloopData from '../../../data/districts/testloop.json';

function makeEnv(opts: { archetype?: 'unreliable' | 'commuter'; reliability?: number } = {}) {
  const bus = new EventBus<GameEvents>();
  const road = RoadNetwork.fromDistricts([testloopData as unknown as DistrictData]);
  const economy = new EconomyManager(bus);
  const reputation = new ReputationSystem({ bus });
  const ride = new RideManager({
    bus,
    roadNetwork: road,
    economy,
    reputation,
    archetypeOf: () => opts.archetype ?? 'commuter',
    paymentReliabilityOf: () => opts.reliability ?? 1,
  });
  ride.enableNegotiation = false;
  return { bus, road, economy, reputation, ride };
}

describe('T9.45 Disputed status & Off-app non-payment / dispute effects', () => {
  it('keeps passenger status as Disputed after settling a dispute until next ride', () => {
    const { ride, reputation, economy } = makeEnv({ archetype: 'unreliable', reliability: 0 });
    const nodes = ride.roadNetwork.getAllNodes();

    let disputedReqId = '';
    for (let i = 0; i < 40; i++) {
      const id = `disp_${i}`;
      ride.resetCareer();
      ride.offer({
        requestId: id,
        passengerId: 'p_test',
        pickupNodeId: nodes[0]!.nodeId,
        destinationNodeId: nodes[1]!.nodeId,
        bookingType: 'app',
        initialFare: 120,
        estimatedDistance: 0.4,
        estimatedDuration: 2,
        requestedArrivalTime: null,
        surge: 1,
      });
      ride.accept(id);
      ride.update({ x: nodes[0]!.x, z: nodes[0]!.z, speed: 0 }, 0.1);
      ride.update({ x: nodes[1]!.x, z: nodes[1]!.z, speed: 0 }, 0.1);
      if (ride.getTripState() === 'Completing') {
        disputedReqId = id;
        break;
      }
    }
    expect(disputedReqId).not.toBe('');
    expect(passengerStatusOf(ride.getTripState(), ride.getOutcome() ?? undefined)).toBe('Disputed');
    const standingAfterDispute = reputation.getMeters().platformStanding;
    expect(standingAfterDispute).toBeLessThan(80);

    const receipt = ride.resolveDispute('reportSupport');
    expect(receipt).not.toBeNull();
    expect(ride.getTripState()).toBe('Idle');
    expect(passengerStatusOf(ride.getTripState(), ride.getOutcome() ?? undefined)).toBe('Disputed');
    expect(reputation.getMeters().platformStanding).toBe(
      standingAfterDispute + BALANCE.DISPUTE.disputeReportStandingDelta
    );
    expect(economy.getLedger().length).toBeGreaterThan(0);

    // Next ride clears Disputed outcome
    ride.offer({
      requestId: 'next_ride',
      passengerId: 'p_test',
      pickupNodeId: nodes[0]!.nodeId,
      destinationNodeId: nodes[1]!.nodeId,
      bookingType: 'app',
      initialFare: 100,
      estimatedDistance: 0.4,
      estimatedDuration: 2,
      requestedArrivalTime: null,
      surge: 1,
    });
    ride.accept('next_ride');
    expect(passengerStatusOf(ride.getTripState(), ride.getOutcome() ?? undefined)).not.toBe('Disputed');
  });

  it('applies money penalty and reputation loss on off-app non-payment', () => {
    const { bus, ride, reputation, economy } = makeEnv({ archetype: 'commuter', reliability: 0 });
    const nodes = ride.roadNetwork.getAllNodes();
    const startCash = economy.cash;
    const settled: Array<{ consequences: string[]; penalties: number }> = [];
    bus.on('ride/settled', ({ receipt }) => {
      settled.push({ consequences: receipt.consequences, penalties: receipt.penalties });
    });

    let unpaidDone = false;
    for (let i = 0; i < 40; i++) {
      const id = `off_${i}`;
      ride.resetCareer();
      const beforeCash = economy.cash;
      const beforePub = reputation.getMeters().publicReputation;
      const beforeInt = reputation.getMeters().riderIntegrity;
      ride.offer({
        requestId: id,
        passengerId: 'p_test',
        pickupNodeId: nodes[0]!.nodeId,
        destinationNodeId: nodes[1]!.nodeId,
        bookingType: 'offApp',
        initialFare: 100,
        estimatedDistance: 0.4,
        estimatedDuration: 2,
        requestedArrivalTime: null,
        surge: 1,
      });
      ride.accept(id);
      ride.update({ x: nodes[0]!.x, z: nodes[0]!.z, speed: 0 }, 0.1);
      ride.update({ x: nodes[1]!.x, z: nodes[1]!.z, speed: 0 }, 0.1);
      const last = settled[settled.length - 1];
      if (last?.consequences.includes('trip.consequence.offAppUnpaid')) {
        unpaidDone = true;
        expect(last.penalties).toBe(BALANCE.OFF_APP.nonPayPenaltyTk);
        expect(economy.cash).toBe(beforeCash - BALANCE.OFF_APP.nonPayPenaltyTk);
        expect(reputation.getMeters().publicReputation).toBe(
          beforePub + BALANCE.OFF_APP.nonPayPublicRepDelta
        );
        expect(reputation.getMeters().riderIntegrity).toBe(
          beforeInt + BALANCE.OFF_APP.nonPayRiderIntegrityDelta
        );
        break;
      }
    }
    expect(unpaidDone).toBe(true);
    expect(startCash).toBeGreaterThan(0);
  });
});
