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

function makeEnv() {
  const bus = new EventBus<GameEvents>();
  const road = RoadNetwork.fromDistricts([testloopData as unknown as DistrictData]);
  const economy = new EconomyManager(bus);
  const reputation = new ReputationSystem(bus);
  const ride = new RideManager({ bus, roadNetwork: road, economy, reputation });
  ride.enableNegotiation = false;
  return { bus, road, economy, reputation, ride };
}

describe('T9.45 Disputed status & Off-app non-payment / dispute effects', () => {
  it('keeps passenger status as Disputed after settling a dispute until next ride', () => {
    const { ride, reputation, economy } = makeEnv();
    ride.archetypeOf = () => 'unreliable';
    ride.paymentReliabilityOf = () => 0; // high dispute chance
    const nodes = ride.roadNetwork.getAllNodes();

    // Find a deterministic requestId that triggers dispute
    let disputedReqId = '';
    for (let i = 0; i < 40; i++) {
      const id = `disp_${i}`;
      ride.resetCareer();
      ride.offer({
        requestId: id,
        pickupNodeId: nodes[0]!.nodeId,
        destinationNodeId: nodes[1]!.nodeId,
        bookingType: 'app',
        baseFare: 120,
        initialFare: 120,
        estimatedDistance: 0.4,
        estimatedDuration: 2,
        passengerPatience: 100,
        expiresAt: 9999,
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
    expect(passengerStatusOf(ride.getTripState(), ride.getOutcome())).toBe('Disputed');
    const standingAfterDispute = reputation.getMeters().platformStanding;
    expect(standingAfterDispute).toBeLessThan(80);

    const receipt = ride.resolveDispute('report');
    expect(receipt).not.toBeNull();
    expect(ride.getTripState()).toBe('Idle');
    expect(passengerStatusOf(ride.getTripState(), ride.getOutcome())).toBe('Disputed');
    expect(reputation.getMeters().platformStanding).toBe(
      standingAfterDispute + BALANCE.DISPUTE.disputeReportStandingDelta
    );
    expect(economy.ledger.length).toBeGreaterThan(0);

    // Next ride clears Disputed outcome
    ride.offer({
      requestId: 'next_ride',
      pickupNodeId: nodes[0]!.nodeId,
      destinationNodeId: nodes[1]!.nodeId,
      bookingType: 'app',
      baseFare: 100,
      initialFare: 100,
      estimatedDistance: 0.4,
      estimatedDuration: 2,
      passengerPatience: 100,
      expiresAt: 9999,
    });
    ride.accept('next_ride');
    expect(passengerStatusOf(ride.getTripState(), ride.getOutcome())).not.toBe('Disputed');
  });

  it('applies money penalty and reputation loss on off-app non-payment', () => {
    const { bus, ride, reputation, economy } = makeEnv();
    ride.archetypeOf = () => 'commuter'; // never disputes
    ride.paymentReliabilityOf = () => 0; // max off-app non-pay chance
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
        pickupNodeId: nodes[0]!.nodeId,
        destinationNodeId: nodes[1]!.nodeId,
        bookingType: 'offApp',
        baseFare: 100,
        initialFare: 100,
        estimatedDistance: 0.4,
        estimatedDuration: 2,
        passengerPatience: 100,
        expiresAt: 9999,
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
