import { describe, it, expect } from "vitest";
import { GameManager } from "../../../src/sim/GameManager";
import { GameSession } from "../../../src/sim/GameSession";
import { RoadNetwork } from "../../../src/sim/road/RoadNetwork";
import { SIM_DT } from "../../../src/config/constants";
import testloopData from "../../../data/districts/testloop.json";
import type { DistrictData } from "../../../src/sim/schemas";

function makeSession(seed = 19) {
  const road = RoadNetwork.fromDistricts([testloopData as DistrictData]);
  const gm = new GameManager({ seed, mode: "career", data: {} });
  gm.eventDirector.enabled = true;
  gm.economyManager.cash = 1000;
  gm.economy.cash = 1000;
  const session = new GameSession({
    gm,
    road,
    autoRequests: false,
    negotiation: false,
  });
  const nodes = road.getAllNodes();
  const pickup = nodes[0]!;
  const dest = nodes[Math.min(2, nodes.length - 1)]!;
  const req = {
    requestId: "req_acc_enc",
    passengerId: "p_acc_enc",
    pickupNodeId: pickup.nodeId,
    destinationNodeId: dest.nodeId,
    initialFare: 120,
    estimatedDistance: 1.5,
    estimatedDuration: 8,
    requestedArrivalTime: null,
    bookingType: "app" as const,
    surge: 1.0,
  };
  session.ride.offer(req);
  session.ride.accept(req.requestId, pickup.nodeId);
  session.bike.x = pickup.x;
  session.bike.z = pickup.z;
  session.bike.speed = 0;
  session.step({ throttle: 0, brake: 0, steer: 0 }, SIM_DT);
  expect(session.ride.getTripState()).toBe("EnRouteToDestination");
  return { gm, session };
}

const crash = (otherParty: boolean, kmh: number) => ({
  severity: "crash" as const,
  relSpeedKmh: kmh,
  otherKind: otherParty ? ("traffic" as const) : ("static" as const),
  otherParty,
  bikeSpeedKmh: kmh,
  otherSpeedKmh: 0,
});

describe("accident encounters", () => {
  it("solo crash starts enc_accident_solo with no compensation / flee choice", () => {
    const { gm } = makeSession();
    gm.bus.emit("bike/collision", crash(false, 32));
    const enc = gm.eventDirector.activeEncounter;
    expect(enc?.encounterId).toBe("enc_accident_solo");
    const ids = enc!.choices.map((c) => c.id);
    expect(ids).toContain("check_self_continue");
    expect(ids).not.toContain("check_and_settle");
    expect(ids).not.toContain("flee_scene");
  });

  it("crash with another party still starts enc_accident_aftermath", () => {
    const { gm } = makeSession();
    gm.bus.emit("bike/collision", crash(true, 32));
    expect(gm.eventDirector.activeEncounter?.encounterId).toBe(
      "enc_accident_aftermath",
    );
  });

  it("serious crash 10 game minutes after a previous accident card still gets a card", () => {
    const { gm, session } = makeSession();
    gm.bus.emit("bike/collision", crash(true, 32));
    const first = gm.eventDirector.activeEncounter!;
    gm.dispatch({
      type: "chooseEncounterOption",
      instanceId: first.id,
      choiceId: "apologize_and_continue",
    });
    expect(gm.eventDirector.activeEncounter).toBeNull();
    expect(session.ride.getTripState()).toBe("EnRouteToDestination");
    gm.clock.minutes += 10;
    gm.bus.emit("bike/collision", crash(false, 55));
    expect(gm.eventDirector.activeEncounter?.encounterId).toBe(
      "enc_accident_solo",
    );
  });

  it("serious crash with another encounter active charges medical and toasts the player", () => {
    const { gm, session } = makeSession();
    gm.eventDirector.forceStart("enc_friend_package", gm.bus);
    expect(gm.eventDirector.activeEncounter).not.toBeNull();
    const txs: Array<{ kind: string; amount: number }> = [];
    gm.bus.on("economy/transaction", ({ tx }) =>
      txs.push({ kind: tx.kind, amount: tx.amount }),
    );
    const lines: string[] = [];
    gm.bus.on("ui/dialogue", (ev) => lines.push(ev.lineKey));
    gm.bus.emit("bike/collision", crash(false, 55));
    expect(txs.some((t) => t.kind === "medical" && t.amount === -250)).toBe(
      true,
    );
    expect(lines).toContain("toast.accident.medicalAuto");
    expect(lines).not.toContain("toast.accident.tripCosts");
    expect(gm.story.branchFlags["accident"]).toBe(false);
    expect(session.ride.getActiveRequest()).toBeNull();
  });

  it("minor crash suppressed by 60-min cooldown clears branchFlags['accident'] to false", () => {
    const { gm } = makeSession();
    gm.bus.emit("bike/collision", crash(false, 32));
    const first = gm.eventDirector.activeEncounter!;
    gm.dispatch({
      type: "chooseEncounterOption",
      instanceId: first.id,
      choiceId: "check_self_continue",
    });
    expect(gm.story.branchFlags["accident"]).toBe(false);

    // Second minor crash within 60-min cooldown is suppressed
    gm.clock.minutes += 5;
    gm.bus.emit("bike/collision", crash(false, 32));
    expect(gm.eventDirector.activeEncounter).toBeNull();
    expect(gm.story.branchFlags["accident"]).toBe(false);
  });

  it("resolving enc_accident_solo resumes the trip (minor) or cancels it (serious)", () => {
    const a = makeSession();
    a.gm.bus.emit("bike/collision", crash(false, 32));
    expect(a.session.ride.getTripState()).toBe("EmergencyInterrupted");
    a.gm.dispatch({
      type: "chooseEncounterOption",
      instanceId: a.gm.eventDirector.activeEncounter!.id,
      choiceId: "check_self_continue",
    });
    expect(a.session.ride.getTripState()).toBe("EnRouteToDestination");
    expect(a.gm.story.branchFlags["accident"]).toBe(false);

    const b = makeSession(29);
    b.gm.bus.emit("bike/collision", crash(false, 55));
    expect(b.gm.eventDirector.activeEncounter?.encounterId).toBe(
      "enc_accident_solo",
    );
    b.gm.dispatch({
      type: "chooseEncounterOption",
      instanceId: b.gm.eventDirector.activeEncounter!.id,
      choiceId: "call_medical",
    });
    expect(b.session.ride.getActiveRequest()).toBeNull();
  });
});
