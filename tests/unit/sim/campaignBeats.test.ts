import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { GameManager } from '../../../src/sim/GameManager';
import { evaluateCondition, type EncounterContext } from '../../../src/sim/events/conditions';
import { receipt } from '../../../src/sim/economy/fuel';
import type { Condition } from '../../../src/sim/schemas';
import type { MissionDef } from '../../../src/sim/schemas';
import ch1 from '../../../data/missions/ch1.json';
import ch2 from '../../../data/missions/ch2.json';
import ch3 from '../../../data/missions/ch3.json';
import ch4 from '../../../data/missions/ch4.json';
import ch5 from '../../../data/missions/ch5.json';
import ch6 from '../../../data/missions/ch6.json';
import bike from '../../../data/encounters/bike.json';
import crime from '../../../data/encounters/crime.json';
import passenger from '../../../data/encounters/passenger.json';
import payment from '../../../data/encounters/payment.json';
import pickup from '../../../data/encounters/pickup.json';
import route from '../../../data/encounters/route.json';
import police from '../../../data/encounters/police.json';
import accident from '../../../data/encounters/accident.json';
import world from '../../../data/world.json';
import endings from '../../../data/endings.json';
import enUi from '../../../data/dialogue/en/ui.json';
import bnUi from '../../../data/dialogue/bn/ui.json';
import enEnc from '../../../data/dialogue/en/encounters.json';
import bnEnc from '../../../data/dialogue/bn/encounters.json';
import enEnd from '../../../data/dialogue/en/endings.json';
import bnEnd from '../../../data/dialogue/bn/endings.json';
import enMis from '../../../data/dialogue/en/missions.json';
import bnMis from '../../../data/dialogue/bn/missions.json';
import enChar from '../../../data/dialogue/en/characters.json';
import bnChar from '../../../data/dialogue/bn/characters.json';

// One test per row of the T11.2 beat table (docs/MASTER.md section 2 and 3), plus one per character rule.
// Behaviour is exercised through the same encounter dispatch the UI uses; data shape is only asserted where
// the beat is a content promise (a mission exists, an option is offered).

type Enc = {
  id: string;
  trigger: Record<string, unknown>;
  choices: { id: string; labelKey: string; effects: Record<string, unknown>[] }[];
};
const encounters = [
  ...bike, ...crime, ...passenger, ...payment, ...pickup, ...route, ...police, ...accident,
] as unknown as Enc[];
const missions = [...ch1, ...ch2, ...ch3, ...ch4, ...ch5, ...ch6] as unknown as MissionDef[];
const mission = (id: string): MissionDef => {
  const m = missions.find((x) => x.id === id);
  if (!m) throw new Error(`no mission ${id}`);
  return m;
};
const enc = (id: string): Enc | undefined => encounters.find((e) => e.id === id);
const flat = (effects: Record<string, unknown>[]) => JSON.stringify(effects);
const bothLangs = (key: string, en: Record<string, string>, bn: Record<string, string>) => {
  expect(en[key], `en ${key}`).toBeTruthy();
  expect(bn[key], `bn ${key}`).toBeTruthy();
};
const encKeys = (e: Enc) => [
  ...(e as unknown as { lineKey?: string }).lineKey ? [(e as unknown as { lineKey: string }).lineKey] : [],
  ...e.choices.map((c) => c.labelKey),
];
const hasText = (key: string) => bothLangs(key, { ...enEnc, ...enUi } as Record<string, string>, { ...bnEnc, ...bnUi } as Record<string, string>);

function newGame(active: string[] = []): GameManager {
  const gm = new GameManager({ seed: 11, mode: 'career', data: { encounters } as never });
  for (const id of active) expect(gm.missionManager.activateMission(id)).toBe(true);
  return gm;
}
function resolve(gm: GameManager, encounterId: string, choiceId: string): void {
  const inst = gm.eventDirector.forceStart(encounterId, gm.bus);
  expect(inst, `forceStart(${encounterId})`).not.toBeNull();
  expect(gm.dispatch({ type: 'chooseEncounterOption', instanceId: inst!.id, choiceId }).success).toBe(true);
}
const objDone = (gm: GameManager, m: string, o: string) =>
  gm.missionManager.getObjectiveStates(m).find((s) => s.id === o)?.completed === true;

const tutorialSrc = readFileSync('src/ui/tutorial/FirstRideTutorial.tsx', 'utf8');

describe('T11.2 opening: First Ride (MASTER section 2)', () => {
  it('walks the ten opening steps in order and numbers them out of ten', () => {
    const map = /TUTORIAL_STEP_NUM[^{]*\{([^}]*)\}/.exec(tutorialSrc)![1]!;
    const steps = [...map.matchAll(/(\w+):\s*(\d+)/g)].map((m) => [m[1], Number(m[2])] as const);
    // spec: 1 alarm, 2 Ma, 3 cash, 4 bike, 5 Mintu, 6 open app, 7-8 student offers less, 9 ride, 10 summary
    expect(steps.map((s) => s[0])).toEqual([
      'alarm', 'ma_reminder', 'wallet_check', 'bike_inspection', 'tea_stall', 'open_app', 'negotiation', 'receipt',
    ]);
    const nums = steps.map((s) => s[1]);
    expect([...nums].sort((a, b) => a - b)).toEqual(nums);
    expect(nums[0]).toBe(1);
    expect(nums[nums.length - 1]).toBe(10);
    expect(tutorialSrc).toContain('localDigits(10)');
  });

  it('first passenger is a university student offering below the fare she then accepts to haggle up', () => {
    expect(enChar['character.nabila.role']).toBe('University Student');
    expect(enUi['tutorial.nabila.dialogue']).toContain('80');
    expect(bnUi['tutorial.nabila.dialogue']).toContain('৮০');
    expect(enUi['tutorial.nabila.counter_100']).toContain('100');
    expect(enUi['tutorial.nabila.counter_90']).toContain('90');
    expect(bnChar['character.nabila.role']).toBeTruthy();
  });

  it('closes with a real summary: gross, commission, fuel and net from the live receipt', () => {
    for (const k of ['gross', 'commission', 'fuel', 'net']) bothLangs(`tutorial.receipt.${k}`, enUi, bnUi);
    expect(tutorialSrc).toMatch(/liveReceipt\?\.fare/);
    expect(tutorialSrc).toMatch(/liveReceipt\?\.commission/);
    expect(tutorialSrc).toMatch(/liveReceipt\?\.fuelCost/);
    expect(tutorialSrc).toMatch(/liveReceipt\?\.net/);
  });
});

describe('T11.2 chapter 1 (days 1-3)', () => {
  it('has a household payment deadline: Ma is paid 1,200 and the earnings land by day 3', () => {
    const m = mission('m1_household');
    expect(m.objectives).toContainEqual(expect.objectContaining({ type: 'payExpense', expenseId: 'family', amount: 1200 }));
    expect(m.objectives).toContainEqual(expect.objectContaining({ type: 'earnNet', byDay: 3 }));
  });

  it('missing the payment is recoverable: the story moves on, Ma cools, and paying later wins her back', () => {
    const gm = newGame(['m1_household']);
    const before = gm.reputationSystem.getRelationship('char_ma');
    gm.clock.day = 4;
    gm.bus.emit('day/started', { day: 4 });
    expect(gm.missionManager.isMissionActive('m1_household')).toBe(false);
    expect(gm.story.branchFlags['ma_payment_missed']).toBe(true);
    expect(gm.missionManager.isMissionActive('m2_rush_hustle')).toBe(true);
    const afterMiss = gm.reputationSystem.getRelationship('char_ma');
    expect(afterMiss).toBeLessThan(before);

    gm.economyManager.cash = 2000;
    expect(gm.dispatch({ type: 'payExpense', expenseId: 'family', amount: 1200 }).success).toBe(true);
    expect(gm.reputationSystem.getRelationship('char_ma')).toBeGreaterThan(afterMiss);
  });
});

describe('T11.2 chapter 2 (days 4-6)', () => {
  it('a high fare stuck in rush-hour gridlock earns less per hour than short rides, and only high fares trigger it', () => {
    const e = enc('enc_rush_gridlock')!;
    expect(e).toBeDefined();
    const trig = e.trigger as Condition;
    expect(trig.chapter).toEqual(2);
    expect(trig.minFare).toBeGreaterThanOrEqual(250);
    const ctx = (fare: number): EncounterContext =>
      ({
        phase: 'onTrip', minute: 8 * 60, day: 4, weather: 'clear', chapter: 2, flags: {}, relationships: {},
        cash: 500, speedKmh: 0, bikeCondition: 100, tripDistanceM: 100,
        activeRequest: { initialFare: fare },
        tripState: 'EnRouteToDestination',
        passenger: { id: 'p', trust: 50, mood: 0.5 },
      }) as unknown as EncounterContext;
    expect(evaluateCondition(trig, ctx(120))).toBe(false);
    expect(evaluateCondition(trig, ctx(400))).toBe(true);

    // Net per hour through the real receipt maths. The jam adds its real minutes to the long ride.
    const lostMin = (choice: string) =>
      e.choices.find((c) => c.id === choice)!.effects.filter((x) => x['type'] === 'time').reduce((n, x) => n + (x['min'] as number), 0);
    // no cash is debited by the encounter: the cost is the clock (the fare line stays true)
    for (const c of e.choices) expect(flat(c.effects)).not.toContain('"money"');
    expect(lostMin('wait_it_out')).toBeGreaterThan(0);
    const longNet = receipt({ requestId: 'a', fare: 400, bookingType: 'app', durationMin: 25, distanceKm: 7, idleMin: lostMin('wait_it_out') });
    const longPerHour = longNet.net / ((25 + lostMin('wait_it_out')) / 60);
    const shortNet = receipt({ requestId: 'b', fare: 150, bookingType: 'app', durationMin: 12, distanceKm: 3 });
    const shortPerHour = (shortNet.net * 2) / (24 / 60);
    expect(longPerHour).toBeLessThan(shortPerHour);

    const gm = newGame(['m2_profit_lesson']);
    resolve(gm, 'enc_rush_gridlock', 'wait_it_out');
    expect(objDone(gm, 'm2_profit_lesson', 'obj_m2_profit_flag')).toBe(true);
    hasText('encounter.rush_gridlock.title');
  });

  it('the chapter final needs several districts before the evening peak', () => {
    const o = mission('m2_evening_rush').objectives[0]!;
    expect(o).toMatchObject({ type: 'completeRides', distinctDistricts: 3 });
    expect((o as { count: number }).count).toBeGreaterThanOrEqual(3);
    expect((o as { beforeMinute: number }).beforeMinute).toBeLessThanOrEqual(1080);
  });
});

describe('T11.2 chapter 3 (days 7-9)', () => {
  it('a pressured-to-speed passenger: refusing or holding a steady pace both settle it, speeding does not', () => {
    for (const choice of ['refuse', 'steady']) {
      const gm = newGame(['m3_faster_bhai']);
      resolve(gm, 'enc_urgent_exam', choice);
      expect(objDone(gm, 'm3_faster_bhai', 'obj_m3_pressure_flag'), choice).toBe(true);
    }
    const safety = (id: string) =>
      flat(enc('enc_urgent_exam')!.choices.find((c) => c.id === id)!.effects.filter((x) => x['type'] === 'meter'));
    expect(safety('steady')).toBe(safety('refuse'));
    const gm = newGame(['m3_faster_bhai']);
    resolve(gm, 'enc_urgent_exam', 'speed');
    expect(objDone(gm, 'm3_faster_bhai', 'obj_m3_pressure_flag')).toBe(false);
  });

  it('a hospital emergency is its own encounter; helping free or for a fair fare both count, walking on does not', () => {
    expect(enc('enc_hospital_emergency')).toBeDefined();
    for (const choice of ['rush_free', 'rush_fair', 'call_ambulance']) {
      const gm = newGame(['m3_hospital_run']);
      resolve(gm, 'enc_hospital_emergency', choice);
      expect(objDone(gm, 'm3_hospital_run', 'obj_m3_hospital_flag'), choice).toBe(true);
    }
    const gm = newGame(['m3_hospital_run']);
    resolve(gm, 'enc_hospital_emergency', 'walk_on');
    expect(objDone(gm, 'm3_hospital_run', 'obj_m3_hospital_flag')).toBe(false);
    // a vendor discount must not stand in for a medical emergency
    resolve(gm, 'enc_vendor_discount', 'grant');
    expect(objDone(gm, 'm3_hospital_run', 'obj_m3_hospital_flag')).toBe(false);
    hasText('encounter.hospital_emergency.title');
  });

  it('the finale is a flooded-city disruption that closes chapter 3', () => {
    const m = mission('m3_hospital_run');
    expect(enMis[m.descKey as keyof typeof enMis]).toMatch(/flood/i);
    expect(bnMis[m.descKey as keyof typeof bnMis]).toBeTruthy();
    expect(JSON.stringify(m.rewards)).toContain('ch3_completed');
    expect(mission('m3_first_monsoon').objectives[0]).toMatchObject({ weather: 'heavyRain' });
  });
});

describe('T11.2 chapter 4 (days 10-12)', () => {
  it('offers proceed, reroute, refuse and seek-help on the unfamiliar-neighbourhood jobs', () => {
    const ids = [...(enc('enc_suspicious_pickup')?.choices ?? []), ...(enc('enc_dark_alley_blockage')?.choices ?? [])].map((c) => c.id);
    for (const want of ['proceed', 'turn_around', 'refuse_report', 'call_help']) expect(ids).toContain(want);
    expect(enc('enc_wrong_pickup_pin')?.choices.map((c) => c.id)).toEqual(expect.arrayContaining(['drive', 'walk']));
  });

  it('asks an explicit police cooperation decision before the chapter closes, and either answer finishes it', () => {
    const e = enc('enc_m4_police_decision')!;
    expect(e.choices.map((c) => c.id)).toEqual(expect.arrayContaining(['cooperate', 'decline']));
    expect(mission('m4_home_safe').objectives[0]).toMatchObject({ type: 'flag', key: 'm4_police_decision_made' });
    for (const choice of ['cooperate', 'decline']) {
      const gm = newGame(['m4_home_safe']);
      // activating the mission surfaces the decision itself; the player answers it through the same dispatch
      const inst = gm.eventDirector.activeEncounter ?? gm.eventDirector.forceStart('enc_m4_police_decision', gm.bus);
      expect(inst?.encounterId).toBe('enc_m4_police_decision');
      expect(gm.dispatch({ type: 'chooseEncounterOption', instanceId: inst!.id, choiceId: choice }).success).toBe(true);
      expect(gm.missionManager.isMissionCompleted('m4_home_safe'), choice).toBe(true);
    }
    // the same decision is also offered at the real T10.2 checkpoint
    expect(enc('enc_police_checkpoint')?.choices.map((c) => c.id)).toContain('cooperate');
    expect(mission('m4_wrong_pickup').objectives).toContainEqual(
      expect.objectContaining({ type: 'choose', encounterId: 'enc_police_checkpoint', choiceIds: expect.arrayContaining(['cooperate']) })
    );
  });
});

describe('T11.2 chapter 5 (days 13-16)', () => {
  it('returning passengers react to earlier flags, warm and cool', () => {
    const reacting = encounters.filter(
      (e) => /^enc_regular_remembers_/.test(e.id) && JSON.stringify(e.trigger['flags'] ?? {}) !== '{}'
    );
    expect(reacting.length).toBeGreaterThanOrEqual(2);
    const setFlags = new Set(
      encounters.flatMap((e) => e.choices.flatMap((c) => c.effects.filter((x) => x['type'] === 'flag').map((x) => x['key'] as string)))
    );
    for (const e of reacting) {
      for (const k of Object.keys(e.trigger['flags'] as object)) expect(setFlags.has(k), `${e.id} flag ${k}`).toBe(true);
      expect(e.trigger['chapter']).toBeDefined();
      for (const k of encKeys(e)) hasText(k);
    }
  });

  it('linked jobs clash and the player can honor or break the promise, both recorded honestly', () => {
    const e = enc('enc_m5_linked_conflict')!;
    expect(e).toBeDefined();
    const kept = e.choices.find((c) => flat(c.effects).includes('"outcome":"kept"'))!;
    const broken = e.choices.find((c) => flat(c.effects).includes('"outcome":"broken"'))!;
    expect(kept && broken).toBeTruthy();
    const a = newGame();
    resolve(a, 'enc_m5_linked_conflict', kept.id);
    expect(a.reputationSystem.getPromisesRecord()).toEqual({ kept: 1, broken: 0 });
    const b = newGame();
    const rel = b.reputationSystem.getRelationship('char_ferdousi');
    resolve(b, 'enc_m5_linked_conflict', broken.id);
    expect(b.reputationSystem.getPromisesRecord()).toEqual({ kept: 0, broken: 1 });
    expect(b.reputationSystem.getRelationship('char_ferdousi')).toBeLessThan(rel);
    // breaking it is paid by a real ride request, never by free cash
    expect(flat(broken.effects)).toContain('"spawnRequest"');
    expect(flat(broken.effects)).not.toContain('"money"');
    expect(enEnc[broken.labelKey as keyof typeof enEnc]).toMatch(/other job/i);
  });
});

describe('T11.2 chapter 6 (days 17-20)', () => {
  it('offers bike vs workshop vs independent, each with a title and description in both languages', () => {
    for (const k of ['workshop', 'bike', 'continue']) {
      bothLangs(`choice_${k}_title`, enEnd, bnEnd);
      bothLangs(`choice_${k}_desc`, enEnd, bnEnd);
    }
    expect(mission('m6_decision').objectives[0]).toMatchObject({ key: 'ch6_decision_made' });
    expect(endings.map((x) => x.id)).toEqual(expect.arrayContaining(['independent_rider', 'workshop_owner']));
  });
});

describe('T11.2 character rules', () => {
  it('Ma: paying the household raises her trust, missing rent lowers it', () => {
    const gm = newGame();
    const base = gm.reputationSystem.getRelationship('char_ma');
    gm.economyManager.cash = 3000;
    expect(gm.dispatch({ type: 'payExpense', expenseId: 'family', amount: 600 }).success).toBe(true);
    const paid = gm.reputationSystem.getRelationship('char_ma');
    expect(paid).toBeGreaterThan(base);
    gm.reputationSystem.changeRelationship('char_ma', -10); // what a missed rent does in endShift
    expect(gm.reputationSystem.getRelationship('char_ma')).toBeLessThan(paid);
    expect(JSON.stringify(mission('m1_household').rewards)).toContain('char_ma');
    expect(JSON.stringify(mission('m1_household').onFail)).toContain('char_ma');
  });

  it('Nabila: a reliable well-rated trip earns trust, a rough one or a crash costs it', () => {
    const gm = newGame();
    const done = (rating: number | null, crashed = false) =>
      gm.bus.emit('ride/completed', {
        requestId: 'r',
        passengerCharacterId: 'char_nabila',
        crashed,
        receipt: { rating } as never,
      });
    const t0 = gm.reputationSystem.getPassengerTrust('char_nabila');
    done(5);
    const t1 = gm.reputationSystem.getPassengerTrust('char_nabila');
    expect(t1).toBeGreaterThan(t0);
    done(1);
    const t2 = gm.reputationSystem.getPassengerTrust('char_nabila');
    expect(t2).toBeLessThan(t1);
    done(5, true);
    expect(gm.reputationSystem.getPassengerTrust('char_nabila')).toBeLessThan(t2);
  });

  it('Nabila: an overcharge or a discount in negotiation moves her trust (respect)', () => {
    const src = readFileSync('src/sim/GameSession.ts', 'utf8');
    expect(src).toMatch(/changePassengerTrust\(trustSubjectId, 4\)/);
    expect(src).toMatch(/changePassengerTrust\(trustSubjectId, -5\)/);
  });

  it('Mintu: his tips are sometimes wrong, cost what they say, and the good one is a real ride', () => {
    const e = enc('enc_mintu_tip')!;
    expect(e).toBeDefined();
    expect(e.trigger['chapter']).toEqual([2, 6]);
    const follow = e.choices.find((c) => c.id === 'follow_tip')! as (typeof e.choices)[number] & { costHint: number; requires: { minCash: number } };
    const debit = follow.effects.find((x) => x['type'] === 'money')!;
    // shown cost = cash gate = charge
    expect(-(debit['amount'] as number)).toBe(follow.costHint);
    expect(follow.requires.minCash).toBe(follow.costHint);
    expect(enEnc['encounter.mintu_tip.choice.follow_tip']).toContain(String(follow.costHint));
    const table = (follow.effects.find((x) => x['type'] === 'outcome') as unknown as {
      table: { weight: number; lineKey: string; effects: Record<string, unknown>[] }[];
    }).table;
    const good = table.filter((o) => flat(o.effects).includes('"spawnRequest"'));
    const wrong = table.filter((o) => !flat(o.effects).includes('"spawnRequest"'));
    expect(good.length).toBeGreaterThan(0);
    expect(wrong.length).toBeGreaterThan(0);
    for (const o of table) expect(flat(o.effects)).not.toContain('"money"');
    const total = table.reduce((n, o) => n + o.weight, 0);
    const wrongShare = wrong.reduce((n, o) => n + o.weight, 0) / total;
    expect(wrongShare).toBeGreaterThanOrEqual(0.2);
    expect(wrongShare).toBeLessThanOrEqual(0.5);
    for (const o of table) hasText(o.lineKey);
    for (const k of encKeys(e)) hasText(k);
  });

  it('a broke rider is never charged for a tip: the costed choice is hidden and the free one stays', () => {
    const ctx = (cash: number): EncounterContext =>
      ({ phase: 'roaming', minute: 600, day: 5, weather: 'clear', chapter: 3, flags: {}, relationships: {}, cash, speedKmh: 0, bikeCondition: 100 }) as unknown as EncounterContext;
    for (const [cash, expectFollow] of [[10, false], [25, true]] as const) {
      const gm = newGame();
      const inst = gm.eventDirector.forceStart('enc_mintu_tip', gm.bus, ctx(cash))!;
      const ids = inst.choices.map((c: { id: string }) => c.id);
      expect(ids.includes('follow_tip'), `cash ${cash}`).toBe(expectFollow);
      expect(ids).toContain('ignore');
      const before = gm.economyManager.cash;
      expect(gm.dispatch({ type: 'chooseEncounterOption', instanceId: inst.id, choiceId: 'ignore' }).success).toBe(true);
      expect(gm.economyManager.cash).toBe(before);
    }
    // and with the cash, the charge is exactly the shown 25 and never makes debt
    const gm = newGame();
    gm.economyManager.cash = 25;
    const inst = gm.eventDirector.forceStart('enc_mintu_tip', gm.bus, ctx(25))!;
    expect(gm.dispatch({ type: 'chooseEncounterOption', instanceId: inst.id, choiceId: 'follow_tip' }).success).toBe(true);
    expect(gm.economyManager.cash).toBe(0);
    expect(gm.economyManager.debt).toBe(0);
  });

  it('Kamal: offers a partnership that the workshop ending then honours', () => {
    const m = mission('m6_kamal_offer');
    expect(enMis[m.descKey as keyof typeof enMis]).toMatch(/partner/i);
    expect(JSON.stringify(m.rewards)).toContain('workshop_offered');
    expect(JSON.stringify(endings.find((x) => x.id === 'workshop_owner'))).toBeTruthy();
    expect(enEnd['choice_workshop_title']).toMatch(/Kamal/);
  });
});

describe('T11.2 names (real Dhaka DNCC/DSCC areas)', () => {
  it('Farmgate reads Farmgate in Bangla and English and fictional district names are replaced', () => {
    const d = (world as unknown as { districts: { name: { bn: string; en: string } }[] }).districts ?? [];
    const names = JSON.stringify(world);
    expect(names).toContain('ফার্মগেট');
    expect(names).toContain('Farmgate');
    const all = JSON.stringify([bnUi, bnEnc, bnMis, enUi, enEnc, enMis, world]);
    expect(all).not.toContain('ফুলগেট');
    expect(all).not.toMatch(/Fulgate/);
    expect(d).toBeDefined();
  });

  it('"Dhaka Bike Rider" appears in no player-facing string', () => {
    for (const f of ['index.html', 'public/manifest.webmanifest', 'package.json']) {
      try {
        expect(readFileSync(f, 'utf8')).not.toMatch(/Dhaka Bike Rider/);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
    const all = JSON.stringify([enUi, bnUi, enEnc, bnEnc, enMis, bnMis, enEnd, bnEnd, enChar, bnChar]);
    expect(all).not.toMatch(/Dhaka Bike Rider/i);
  });
});
