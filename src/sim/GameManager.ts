import { EventBus, type GameEvents } from '../core/events';
import { GameClock, TIME_SCALE } from '../core/clock';
import { Rng } from '../core/rng';
import { WeatherSystem, type WeatherSystemState } from './world/WeatherSystem';
import {
  SIM_DT,
  MAX_FRAME_DT,
  MAX_SIM_STEPS_PER_FRAME,
  DISTANCE_SCALE,
} from '../config/constants';
import { BALANCE } from '../config/balance';
import type { Command, CommandResult } from '../core/commands';
import type {
  ActiveFollowUpState,
  DaySummary,
  KarmaEvent,
  MeterId,
  PlayerEconomy,
  RoadSegment,
  StoryState,
  WeatherKind,
  TransactionKind,
} from '../core/types';
import { EventDirector, type EventDirectorState } from './events/EventDirector';
import { EconomyManager } from './economy/EconomyManager';
import type { EncounterDef } from './schemas';
import type { EncounterContext, EncounterPhase } from './events/conditions';
import type { EffectContext } from './events/effects';
import type { RideManager, RideMetaSave } from './ride/RideManager';
import type { RoadNetwork } from './road/RoadNetwork';
import routeEncounters from '../../data/encounters/route.json';
import pickupEncounters from '../../data/encounters/pickup.json';
import paymentEncounters from '../../data/encounters/payment.json';
import bikeEncounters from '../../data/encounters/bike.json';
import crimeEncounters from '../../data/encounters/crime.json';
import passengerEncounters from '../../data/encounters/passenger.json';
import policeEncounters from '../../data/encounters/police.json';
import accidentEncounters from '../../data/encounters/accident.json';
import { ReputationSystem } from './reputation/ReputationSystem';
import { getBikeDef } from './economy/bikes';
import { DeliveryManager, type DeliverySnapshot } from './delivery/DeliveryManager';
import type { SafetyRecord, Transaction } from '../core/types';
import { RoadEventManager, type ActiveRoadEvent } from './world/RoadEvents';
import defaultUpgrades from '../../data/upgrades.json';
import type { RepairItem, UpgradeDef } from './economy/maintenance';
import { MissionManager, type MissionSaveState } from './mission/MissionManager';
import {
  evaluateEnding,
  getAvailableCareerChoices,
  type CareerChoice,
  type EndingEvaluationContext,
  type EndingResult,
} from './mission/endings';
import type { MissionDef, EndingDef } from './schemas';
import ch1Missions from '../../data/missions/ch1.json';
import ch2Missions from '../../data/missions/ch2.json';
import ch3Missions from '../../data/missions/ch3.json';
import ch4Missions from '../../data/missions/ch4.json';
import ch5Missions from '../../data/missions/ch5.json';
import ch6Missions from '../../data/missions/ch6.json';
import sideMissions from '../../data/missions/side.json';
import endingsData from '../../data/endings.json';

const DEFAULT_ENCOUNTERS: EncounterDef[] = [
  ...routeEncounters,
  ...pickupEncounters,
  ...paymentEncounters,
  ...bikeEncounters,
  ...passengerEncounters,
  ...crimeEncounters,
  ...policeEncounters,
  ...accidentEncounters,
] as EncounterDef[];

const DEFAULT_CAMPAIGN_MISSIONS: MissionDef[] = [
  ...ch1Missions,
  ...ch2Missions,
  ...ch3Missions,
  ...ch4Missions,
  ...ch5Missions,
  ...ch6Missions,
  ...sideMissions,
] as MissionDef[];

/** The mission where the player commits to a career; its flag ends the campaign. */
const CAREER_DECISION_MISSION = 'm6_decision';
const FINAL_DAY = 20;

export interface BikePoseSnapshot {
  x: number;
  y?: number;
  z: number;
  heading: number;
}

export interface EconomyMetaSnapshot {
  rentMissedCount: number;
  txSeq: number;
}

export interface GameData {
  districts?: unknown;
  archetypes?: unknown;
  encounters?: EncounterDef[];
  [key: string]: unknown;
}

export interface GameManagerOptions {
  seed: number;
  mode: 'career' | 'endless';
  data: GameData;
}

export interface SimSnapshot {
  seed: number;
  mode: 'career' | 'endless';
  ticks: number;
  paused: boolean;
  clock: {
    day: number;
    minutes: number;
    hhmm: string;
    isRushHour: boolean;
  };
  economy: PlayerEconomy;
  story: StoryState;
  weather: WeatherKind;
  waypointNodeId: string | null;
  reputation?: {
    rating: number;
    ratingsHistory?: number[];
    localTrust: number;
    safetyRecord: SafetyRecord;
    riskScore: number;
    promises: { kept: number; broken: number };
    meters?: Partial<Record<MeterId, number>>;
    karmaLog?: KarmaEvent[];
    passengerTrust?: Record<string, number>;
    offAppStrikes?: number;
    suspendedUntilDay?: number;
    wasWarned?: boolean;
    wasSuspended?: boolean;
    ratingSuspensionCleared?: boolean;
    karmaSeq?: number;
  };
  roadEvents?: ActiveRoadEvent[];
  /** T8.2 (additive): paid-trip record, so a reload can never pay a trip twice. */
  ledger?: Transaction[];
  settledRequests?: string[];
  requestSeq?: number;
  negotiationHistory?: number;
  /** The day-end step already ran today; a reload must not run it again (H-12). */
  shiftEnded?: boolean;
  todayRentPosted?: number;
  todayRentDebt?: number;
  todayRentAutoFlagged?: boolean;
  rentDelayedByCommand?: boolean;
  todayCompletedRides?: number;
  deliveries?: DeliverySnapshot;
  missions?: MissionSaveState;
  rideMeta?: RideMetaSave;
  economyMeta?: EconomyMetaSnapshot;
  eventDirectorState?: EventDirectorState;
  weatherState?: WeatherSystemState;
  bikePose?: BikePoseSnapshot;
  trip?: { requestId: string; resumeAs: 'cancelNoPenalty' } | null;
  activeFollowUp?: ActiveFollowUpState | null;
}

export class GameManager {
  seed: number;
  /** T7.4: mutable so `enterEndlessMode()` can convert a running career session
   * into a true endless one (no missions/endings) instead of only flipping a
   * UI screen signal. */
  mode: 'career' | 'endless';
  readonly data: GameData;

  readonly bus: EventBus<GameEvents>;
  readonly rng: Rng;
  readonly clock: GameClock;
  private policeRolls = 0;
  readonly weatherSystem: WeatherSystem;
  readonly economyManager: EconomyManager;
  readonly eventDirector: EventDirector;
  readonly reputationSystem: ReputationSystem;
  readonly roadEvents: RoadEventManager;
  readonly missionManager: MissionManager;
  readonly deliveryManager: DeliveryManager;

  /** T7.5: set by GameSession right after it constructs RideManager, so
   * effect handlers (e.g. `endTrip`) can reach the live ride state. Optional
   * because tests construct a bare GameManager with no ride loop. */
  rideManager?: RideManager;
  /** T8.3: set by GameSession. When present, buying fuel needs the bike at a
   * fuel station; without a session (bare GameManager) there is no position to gate on. */
  fuelStationNearby?: () => boolean;
  /** T8.4: set by GameSession. Charging at home or a tea stall needs the bike there. */
  phoneChargeNearby?: (location: 'home' | 'teaStall') => boolean;
  /** Provided by GameSession so encounter `spawnRequest` effects offer live rides. */
  spawnSpecialRequest?: (templateId: string) => void;
  /** Provided by GameSession so `{ type: 'recoverBike' }` resets the bike safely onto the road. */
  recoverBikeHandler?: () => boolean;
  /** Provided by GameSession so snapshots read and restore live bike coordinates and heading. */
  getBikePose?: () => BikePoseSnapshot;
  restoreBikePose?: (pose?: BikePoseSnapshot) => void;
  /** Provided by GameSession so snapshots read and restore active grounded follow-up objectives. */
  getActiveFollowUp?: () => ActiveFollowUpState | null;
  restoreActiveFollowUp?: (followUp?: ActiveFollowUpState | null) => void;
  onRouteEffect?: (
    action: 'avoid' | 'forceVia' | 'closeSegment',
    ref: string
  ) => void;
  onEncounterOptionChosen?: (info: {
    encounterId: string;
    choiceId: string;
    instanceId: string;
    anchorPlaceKey?: string;
    deferredWaitMin: number;
    deferredPhoneReward: { cash: number; trust: number } | null;
    deferredJobCash: number;
  }) => void;
  private savedBikePose?: BikePoseSnapshot;
  private savedRideMeta?: RideMetaSave;
  private savedTrip?: { requestId: string; resumeAs: 'cancelNoPenalty' } | null;
  private savedActiveFollowUp?: ActiveFollowUpState | null;
  private inDayTransition = false;
  private restoringSnapshot: boolean = false;
  get isRestoringSnapshot(): boolean {
    return this.restoringSnapshot;
  }
  /** Optional road segments registered by GameSession for monsoon flood accumulation. */
  private roadSegments?: readonly RoadSegment[];
  private readonly encounterCtxScratch: EncounterContext = {
    phase: 'roaming',
    minute: 420,
    day: 1,
    weather: 'clear',
    chapter: 1,
    flags: {},
    relationships: {},
    cash: 600,
    speedKmh: 0,
    bikeCondition: 80,
    segment: null,
    activeRequest: null,
    passenger: null,
  };

  setRoadSegments(segments: readonly RoadSegment[]): void {
    this.roadSegments = segments;
  }

  setRoadNetwork(network: RoadNetwork): void {
    this.roadSegments = network.getSegments();
    this.roadEvents.setNetwork(network);
  }

  paused: boolean = false;
  accumulator: number = 0;
  ticks: number = 0;

  weather: WeatherKind = 'clear';
  waypointNodeId: string | null = null;
  isNavigating: boolean = false;
  inFastForward: boolean = false;
  shiftEnded: boolean = false;
  /** Rent posted at this shift's end; a delay can move it to the next rent day. */
  todayRentPosted = 0;
  /** Portion of today's posted rent that overflowed into debt (reversible on delayRent). */
  todayRentDebt = 0;
  /** Whether today's endShift already flagged rentDelayedOnce / penalized char_ma. */
  todayRentAutoFlagged = false;
  /** Whether the player has already manually used their one delayRent allowance. */
  rentDelayedByCommand = false;
  private todayLivingExpenses: DaySummary['livingExpenses'] | null = null;
  private pendingM4PoliceDecision: boolean = false;
  private readonly kamalProxScratch = { atKamalBhai: false };
  homeNodeId: string = 'res_n2_0';
  playerNodeId: string = 'res_n2_0';
  atKamalBhai: boolean = false;
  playerDistFromHomeM: number = 0;
  todayCompletedRides: number = 0;
  /** T8.2: last used request sequence number (persisted). */
  requestSeq: number = 0;
  /** T8.5 H: -1..1 overcharge history across the career (negative = the rider overcharged passengers); fed to negotiation. */
  negotiationHistory: number = 0;
  todayStartRating: number = 5.0;
  todayRelationshipsStart: Record<string, number> = {};

  isNearKamalBhai(): boolean {
    return this.atKamalBhai || this.playerNodeId === 'poi_mirpara_garage';
  }

  /** Syncs player road node, virtual distance from home POI, and Kamal garage proximity. */
  syncPlayerLocation(nodeId: string, distFromHomeM: number, atKamalBhai: boolean): void {
    const prevNearKamal = this.isNearKamalBhai();
    this.playerNodeId = nodeId;
    this.playerDistFromHomeM = Number.isFinite(distFromHomeM) ? Math.max(0, distFromHomeM) : 0;
    this.atKamalBhai = atKamalBhai;
    const nextNearKamal = this.isNearKamalBhai();
    if (nextNearKamal !== prevNearKamal) {
      this.kamalProxScratch.atKamalBhai = nextNearKamal;
      this.bus.emit('player/kamalProximity', this.kamalProxScratch);
    }
  }

  isAtHome(): boolean {
    return this.playerDistFromHomeM <= BALANCE.PHONE.chargeRangeM * DISTANCE_SCALE;
  }

  economy: PlayerEconomy = {
    cash: 600,
    dailyRevenue: 0,
    dailyExpenses: 0,
    fuelLevel: BALANCE.FUEL.startL,
    motorcycleCondition: 80,
    appBalance: 0,
    debt: 0,
    reputation: 5.0,
    savings: 0,
    phoneBattery: 100,
  };

  story: StoryState = {
    currentChapter: 1,
    completedMissions: [],
    activeMissions: [],
    characterRelationships: {},
    promises: [],
    branchFlags: {},
    endingEligibility: {
      independent_rider: false,
      workshop_owner: false,
      trusted_local: false,
      fast_money: false,
      fresh_start: false,
    },
  };

  constructor(opts: GameManagerOptions) {
    this.seed = opts.seed;
    this.mode = opts.mode;
    this.data = opts.data;

    this.bus = new EventBus<GameEvents>();
    this.rng = new Rng(this.seed);
    this.clock = new GameClock(1, 7 * 60);
    this.weatherSystem = new WeatherSystem({
      initialWeather: this.weather,
      seed: this.seed,
      bus: this.bus,
      dynamic: true,
    });
    this.economyManager = new EconomyManager(this.bus, this.economy);
    this.reputationSystem = new ReputationSystem({
      bus: this.bus,
      clock: this.clock,
      initialRating: this.economy.reputation,
      initialLocalTrust: 30,
      initialRelationships: this.story.characterRelationships,
    });
    this.roadEvents = new RoadEventManager({
      bus: this.bus,
      seed: this.seed,
    });

    const encounterDefs = this.data?.encounters ?? DEFAULT_ENCOUNTERS;
    this.eventDirector = new EventDirector({
      definitions: encounterDefs,
      seed: this.seed,
      // Cards never freeze the sim: a card waits for a stopped bike and the
      // world keeps running behind it, so the driving keys stay live.
      pauseOnDecisions: false,
      globalCooldownMin: 25,
      maxRandomPerRide: 1,
      roamingTriggerChance: 0.15,
      onTripTriggerChance: 0.35,
      suppressIdleEncounters: true,
      contextProvider: () => this.buildDefaultEncounterContext('roaming', 0),
    });

    const missionDefs =
      this.mode === 'endless'
        ? []
        : ((this.data.missions as MissionDef[] | undefined) ?? DEFAULT_CAMPAIGN_MISSIONS);

    if (this.mode === 'endless') {
      this.story.currentChapter = 6;
      this.story.activeMissions = [];
      this.economyManager.fuelLevel = Math.max(this.economyManager.fuelLevel, 5.5);
      this.economyManager.motorcycleCondition = Math.max(this.economyManager.motorcycleCondition, 95);
      this.economy.fuelLevel = this.economyManager.fuelLevel;
      this.economy.motorcycleCondition = this.economyManager.motorcycleCondition;
    }
    const endingDefs =
      (this.data.endings as EndingDef[] | undefined) ?? endingsData;

    this.bus.on('day/started', () => {
      this.eventDirector.resetDaily();
      this.weatherSystem.onDayStarted(this.clock.day, this.story.currentChapter);
      this.weather = this.weatherSystem.weather;
    });

    this.missionManager = new MissionManager({
      bus: this.bus,
      missions: missionDefs,
      endings: endingDefs,
      storyState: this.story,
      reputationSystem: this.reputationSystem,
      getEffectContext: () => ({
        gameManager: this,
        economyManager: this.economyManager,
        rideManager: this.rideManager,
        eventBus: this.bus,
        spawnSpecialRequest: this.spawnSpecialRequest,
      }),
    });

    this.deliveryManager = new DeliveryManager({
      bus: this.bus,
      economyManager: this.economyManager,
    });

    this.bus.on('ending/reached', ({ endingId }) => {
      if (endingId in this.story.endingEligibility) {
        this.story.endingEligibility[endingId] = true;
      }
    });

    // The career decision is offered as its mission starts, with the real standing.
    this.bus.on('mission/activated', ({ missionId }) => {
      if (missionId === CAREER_DECISION_MISSION) {
        this.beginFinale();
      } else if (
        missionId === 'm4_home_safe' &&
        !this.story.branchFlags['m4_police_decision_made']
      ) {
        const started =
          !this.inDayTransition &&
          this.eventDirector.enabled &&
          this.eventDirector.activeEncounter === null
            ? this.eventDirector.forceStart(
              'enc_m4_police_decision',
              this.bus,
              this.buildDefaultEncounterContext('roaming', 0)
            )
            : null;
        this.pendingM4PoliceDecision = started === null;
      }
    });
    // Sync ReputationSystem / story flags onto story.branchFlags and trigger campaign completion.
    this.bus.on('story/flag', ({ key, value }) => {
      this.story.branchFlags[key] = value;
      if (key === 'campaign_completed' && value === true) this.reachFinalEnding();
    });

    this.bus.on('reputation/changed', () => {
      this.economy.reputation = this.reputationSystem.getAppRating();
      this.economyManager.reputation = this.economy.reputation;
    });

    this.bus.on('ride/accepted', () => {
      this.isNavigating = true;
    });

    this.bus.on('ride/completed', (ev) => {
      this.todayCompletedRides++;
      this.isNavigating = false;
      // A named passenger's trust follows how the trip went: a crash costs it, a well-rated reliable trip earns it.
      if (ev.passengerCharacterId) {
        const rating = ev.receipt.rating;
        const delta = ev.crashed ? -6 : rating !== null && rating >= 4 ? 2 : rating !== null && rating <= 2 ? -3 : 0;
        if (delta !== 0) this.reputationSystem.changePassengerTrust(ev.passengerCharacterId, delta);
      }
    });

    this.bus.on('ride/cancelled', ({ requestId }) => {
      const active = this.rideManager?.getActiveRequest?.() ?? null;
      if (!active || active.requestId === requestId) {
        this.isNavigating = false;
      }
    });

    this.bus.on('economy/transaction', () => {
      this.syncEconomy();
    });

    this.bus.on('bike/infraction', ({ kind }) => {
      const flags = this.story.branchFlags;
      flags['lastInfractionKind'] = kind;
      // Repeat offences raise severity (higher fines, no warnings) without making stops certain.
      const nowMin = this.clock.day * 1440 + this.clock.minutes;
      const lastAt = flags['policeOffenceAtMin'];
      const prior =
        typeof lastAt === 'number' && nowMin - lastAt < BALANCE.POLICE.repeatWindowMin
          ? Number(flags['policeOffenceCount'] ?? 0)
          : 0;
      flags['policeOffenceCount'] = prior + 1;
      flags['policeOffenceAtMin'] = nowMin;
      flags['policeRepeat'] = prior + 1 >= BALANCE.POLICE.repeatThreshold;
      if (this.isPoliceViolationArmed()) return; // already armed: keep earlier timestamp
      const chance = BALANCE.POLICE.stopChance[kind] ?? 0;
      const roll = this.rng.fork('policeStop', this.policeRolls++, this.clock.day, this.clock.minutes);
      if (roll.next() < chance) {
        flags['policeViolation'] = true;
        flags['policeViolationAtMin'] = this.clock.day * 1440 + this.clock.minutes;
      }
    });

    this.bus.on('encounter/started', ({ instance }) => {
      if (
        !this.inFastForward &&
        this.eventDirector.pauseOnDecisions &&
        instance.presentation !== 'inline'
      ) {
        this.paused = true;
      }
    });

    this.todayStartRating = this.reputationSystem.getAppRating();
    this.todayRelationshipsStart = this.reputationSystem.getAllRelationships();
  }

  private syncEconomy(): void {
    this.economy = this.economyManager.getSnapshot();
  }

  private buildDaySummary(): DaySummary {
    const currentRating = this.reputationSystem.getAppRating();
    const ratingDelta = Math.round((currentRating - this.todayStartRating) * 100) / 100;
    const relationshipsDelta: Record<string, number> = {};
    for (const [charId, rel] of Object.entries(this.reputationSystem.getAllRelationships())) {
      const start = this.todayRelationshipsStart[charId] ?? 0;
      if (rel !== start) {
        relationshipsDelta[charId] = rel - start;
      }
    }

    const living = this.todayLivingExpenses ?? {
      food: BALANCE.LIVING.foodPerDay,
      phoneData: BALANCE.LIVING.phoneDataPerDay,
      rent: this.todayRentPosted,
      family: this.clock.day === 3 ? BALANCE.LIVING.familyPaymentDay3 : 0,
      total:
        BALANCE.LIVING.foodPerDay +
        BALANCE.LIVING.phoneDataPerDay +
        this.todayRentPosted +
        (this.clock.day === 3 ? BALANCE.LIVING.familyPaymentDay3 : 0),
      rentDelayed: Boolean(this.story.branchFlags['rentDelayedOnce']),
      evictionWarning: Boolean(this.story.branchFlags['rentEvictionWarning']),
    };

    return {
      day: this.clock.day,
      revenue: this.economyManager.dailyRevenue,
      expenses: this.economyManager.dailyExpenses,
      net: this.economyManager.dailyRevenue - this.economyManager.dailyExpenses,
      ratingDelta,
      completedRides: this.todayCompletedRides,
      relationshipsDelta,
      breakdown: {
        food: living.food,
        phoneData: living.phoneData,
        rent: living.rent,
        family: living.family,
      },
      livingExpenses: { ...living },
      cash: this.economyManager.cash,
      savings: this.economyManager.savings,
      debt: this.economyManager.debt,
    };
  }

  private emitDaySummaryIfEnded(): void {
    if (!this.shiftEnded) return;
    this.bus.emit('day/ended', { day: this.clock.day, summary: this.buildDaySummary() });
  }

  private finalizeShiftEnd(): CommandResult {
    if (this.shiftEnded) {
      return { success: false, reason: 'Shift already ended' };
    }
    if (this.rideInProgress() && this.clock.minutes < 24 * 60) {
      return { success: false, reason: 'Finish the active ride first' };
    }

    // A negotiation is not a ride in progress, but it must not outlive the
    // shift: the trip would stay in `Negotiating` overnight and every later
    // accept would be refused. The passenger walks away instead.
    if (this.rideManager?.getTripState() === 'Negotiating') {
      this.rideManager.walkAwayNegotiation();
    }
    if (
      this.rideManager &&
      typeof this.rideManager.resetUnsettledToIdle === 'function' &&
      (this.rideInProgress() || this.rideManager.getActiveRequest?.() !== null)
    ) {
      this.rideManager.resetUnsettledToIdle('shift_ended');
    }
    this.deliveryManager.endShiftCleanup();

    // Commute home if > 1.5 km (1500m)
    if (this.playerDistFromHomeM > 1500) {
      const kmPerL = BALANCE.FUEL.kmPerL[this.economyManager.currentBikeId] ?? 40;
      const fuelNeeded = this.playerDistFromHomeM / 1000 / kmPerL;
      this.economyManager.consumeFuel(fuelNeeded);
      this.syncPlayerLocation(this.homeNodeId, 0, false);
    }

    // Post bike daily insurance if applicable
    const activeBike = getBikeDef(this.economyManager.currentBikeId);
    if (activeBike.dailyInsuranceCost > 0) {
      this.economyManager.post({
        id: `tx_insurance_${this.clock.day}_${Math.floor(this.clock.minutes)}`,
        day: this.clock.day,
        minute: this.clock.minutes,
        kind: 'maintenance',
        amount: -activeBike.dailyInsuranceCost,
      });
    }

    // Post living expenses
    const { rentDebtAdded, ...living } = this.economyManager.postDailyLivingExpenses(
      this.clock.day,
      this.clock.minutes
    );

    this.todayRentPosted = living.rent;
    this.todayRentDebt = rentDebtAdded;
    this.todayRentAutoFlagged = Boolean(living.rentDelayed);
    this.todayLivingExpenses = { ...living };

    if (living.rentDelayed) {
      this.story.branchFlags['rentDelayedOnce'] = true;
      this.reputationSystem.changeRelationship('char_ma', -10);
    }
    if (living.evictionWarning) {
      this.story.branchFlags['rentEvictionWarning'] = true;
      this.reputationSystem.changeRelationship('char_ma', -25);
    }

    this.syncEconomy();
    const summary = this.buildDaySummary();
    this.shiftEnded = true;
    this.bus.emit('day/ended', { day: this.clock.day, summary });
    return { success: true, data: summary };
  }

  /** T7.4: the real effect of "endless mode" — no missions to track or
   * endings to reach, chapter capped at the final one for district unlocks.
   * Mirrors what the constructor already does when booted with
   * `mode: 'endless'`, so starting endless from an existing career session
   * (main menu or post-ending) behaves the same as a fresh endless boot. */
  enterEndlessMode(): void {
    this.mode = 'endless';
    this.paused = false;
    this.pendingM4PoliceDecision = false;
    if (this.eventDirector.activeEncounter) {
      this.eventDirector.dismissActive('expired', this.bus);
    }
    this.missionManager.resetCareer();
    this.missionManager.missions.clear();
    this.story.activeMissions = [];
    this.story.currentChapter = 6;
    if (this.economyManager.fuelLevel < 2.5) {
      this.economyManager.fuelLevel = 5.5;
      this.economyManager.motorcycleCondition = Math.max(this.economyManager.motorcycleCondition, 95);
      this.economy.fuelLevel = this.economyManager.fuelLevel;
      this.economy.motorcycleCondition = this.economyManager.motorcycleCondition;
    }
  }

  /** Clock-driven side effects of `dt` real seconds: clock, weather, road events,
   * hour event, phone drain and the forced 23:00 shift end. Shared by `tick` and
   * waits (fuel rescue) so both are observed identically. */
  private advanceTime(dt: number): void {
    if (this.shiftEnded) return;
    const prevHour = Math.floor(this.clock.minutes / 60);
    this.clock.advance(dt);
    const currHour = Math.floor(this.clock.minutes / 60);

    const dtMinutes = (dt * TIME_SCALE) / 60;
    this.weatherSystem.update(
      dtMinutes,
      this.roadSegments,
      this.clock.day,
      this.clock.minutes,
      this.story.currentChapter
    );
    this.weather = this.weatherSystem.weather;
    this.roadEvents.tick(dtMinutes, this.clock.minutes);

    if (currHour !== prevHour) {
      this.bus.emit('clock/hour', { hour: currHour % 24 });
      if (this.roadEvents.getActiveEvents().length < 2 && this.rng.next() < 0.45) {
        this.roadEvents.generateRandomEvent(this.clock.minutes, this.weather);
      }
    }

    // Phone battery drain while navigating: 3% per game hour
    if (this.isNavigating) {
      this.economyManager.drainBattery((dtMinutes / 60) * 3);
      this.economy.phoneBattery = this.economyManager.phoneBattery;
    }

    // Forced shift end at 23:00 (1380 minutes). It waits for a ride in progress,
    // so that trip's money lands in the day's summary (until midnight).
    if (this.clock.minutes >= 23 * 60 && !this.shiftEnded && (!this.rideInProgress() || this.clock.minutes >= 24 * 60)) {
      this.dispatch({ type: 'endShift' });
    }
  }

  /** Advances game time by `minutes` through the same path as `tick`, in
   * one-minute chunks, without physics. Stops if the day rolls over (shift ended). */
  private waitGameMinutes(minutes: number): void {
    const day = this.clock.day;
    let left = minutes;
    while (left > 0 && this.clock.day === day) {
      const chunk = Math.min(1, left);
      this.advanceTime((chunk * 60) / TIME_SCALE);
      left -= chunk;
    }
  }

  private buildDefaultEncounterContext(
    phase: EncounterPhase,
    speedKmh: number
  ): EncounterContext {
    const ctx = this.encounterCtxScratch;
    ctx.phase = phase;
    ctx.minute = this.clock.minutes;
    ctx.day = this.clock.day;
    ctx.weather = this.weather;
    ctx.chapter = this.story.currentChapter;
    this.isPoliceViolationArmed();
    ctx.flags = this.story.branchFlags;
    ctx.relationships = this.reputationSystem.getRelationshipsView();
    ctx.cash = this.economyManager.cash;
    ctx.speedKmh = speedKmh;
    ctx.bikeCondition = this.economyManager.motorcycleCondition;
    ctx.segment = null;
    ctx.activeRequest = this.rideManager
      ? (this.rideManager.getActiveRequest?.() ?? null)
      : undefined;
    ctx.meters = this.reputationSystem.getMetersView();
    ctx.passenger = null;
    return ctx;
  }

  evaluateEncounters(ctx: EncounterContext): void {
    if (this.paused) {
      return;
    }
    // Never start an encounter during Completing or while resolving a fare dispute;
    // the fare negotiation is a modal of its own, so nothing may stack on it either.
    const tripState = this.rideManager?.getTripState?.();
    if (tripState === 'Completing' || tripState === 'Negotiating') {
      return;
    }
    // T7.1: ambient (roaming) encounters are suppressed while disabled (main
    // menu, tutorial, or `?encounters=0`) or while resolving a fare dispute.
    if (this.eventDirector.enabled && !this.rideManager?.getPendingDispute?.()) {
      if (this.pendingM4PoliceDecision) {
        if (
          this.story.branchFlags['m4_police_decision_made'] ||
          !this.missionManager.isMissionActive('m4_home_safe')
        ) {
          this.pendingM4PoliceDecision = false;
        } else if (ctx.phase === 'roaming' && this.eventDirector.activeEncounter === null) {
          const decisionEnc = this.eventDirector.forceStart('enc_m4_police_decision', this.bus, ctx);
          if (decisionEnc) {
            this.pendingM4PoliceDecision = false;
            if (this.eventDirector.pauseOnDecisions) {
              this.paused = true;
            }
            return;
          }
        }
      }
      const encounter = this.eventDirector.evaluate(ctx, this.bus);
      if (
        encounter &&
        this.eventDirector.pauseOnDecisions &&
        encounter.presentation !== 'inline'
      ) {
        this.paused = true;
      }
    }
  }

  tick(
    dt: number = SIM_DT,
    speedKmh: number = 0,
    phase: EncounterPhase = 'roaming',
    runEncounters: boolean = true
  ): void {
    if (this.paused) {
      return;
    }

    this.ticks++;

    this.advanceTime(dt);

    if (runEncounters) {
      this.evaluateEncounters(this.buildDefaultEncounterContext(phase, speedKmh));
    }
  }

  /** The real state the endings are judged on. */
  private endingContext(): EndingEvaluationContext {
    const rep = this.reputationSystem;
    return {
      day: this.clock.day,
      economy: this.economyManager.getSnapshot(),
      story: this.story,
      rating: rep.getAppRating(),
      localTrust: rep.getMeters().publicReputation,
      safetyRecord: rep.getSafetyRecord(),
      riskScore: rep.getRiskScore(),
      meters: rep.getMeters(),
      promises: rep.getPromisesRecord(),
      careerChoice: this.story.branchFlags.career_choice as CareerChoice | undefined,
      careerSavings: this.story.branchFlags.career_choice_savings as number | undefined,
      appSuspended: rep.isAppSuspended(this.clock.day) || this.story.branchFlags.appSuspended === true,
    };
  }

  /**
   * Day 20 finale: offers the career choices with the real standing; once the choice is made,
   * judges the ending. Never fires before the final day or in endless mode.
   */
  beginFinale(): void {
    if (this.mode === 'endless' || this.clock.day < FINAL_DAY) return;
    if (this.story.branchFlags['ch6_decision_made']) this.reachFinalEnding();
    else this.offerCareerDecision();
  }

  /** Shows the player's standing and the career options when the decision mission starts. */
  private offerCareerDecision(): void {
    if (this.mode === 'endless') return;
    const result = evaluateEnding(this.endingContext());
    const kamalRel = this.reputationSystem.getRelationship('char_kamal');
    const choices = getAvailableCareerChoices(this.economyManager.getSnapshot().savings, kamalRel);
    this.bus.emit('ending/reached', { endingId: result.endingId, result, choices });
  }

  /** Emits the final ending once the campaign's last flag is set. */
  private reachFinalEnding(): void {
    if (this.mode === 'endless') return;
    const result = evaluateEnding(this.endingContext());
    this.bus.emit('ending/reached', { endingId: result.endingId, result });
  }

  /** Evaluates the current campaign ending directly from live GameManager state. */
  evaluateCurrentEnding(): EndingResult {
    return evaluateEnding(this.endingContext());
  }

  /** A passenger has agreed to a trip and it is not yet settled: its money must
   * land before the shift ends. Offers and negotiations do not count. */
  private rideInProgress(): boolean {
    switch (this.rideManager?.getTripState()) {
      case 'Accepted':
      case 'EnRouteToPickup':
      case 'PassengerOnboard':
      case 'EnRouteToDestination':
      case 'Completing':
      case 'EmergencyInterrupted':
        return true;
      default:
        return false;
    }
  }

  dispatch(cmd: Command): CommandResult {
    switch (cmd.type) {
      case 'pause':
        this.paused = true;
        return { success: true };
      case 'resume':
        this.paused = false;
        return { success: true };
      case 'setWaypoint':
        this.waypointNodeId = cmd.nodeId;
        return { success: true };
      case 'recoverBike': {
        if (!this.recoverBikeHandler) {
          return { success: false, reason: 'No active bike session' };
        }
        return this.recoverBikeHandler()
          ? { success: true }
          : { success: false, reason: 'Recovery unavailable' };
      }
      case 'selectCareerChoice': {
        const kamalRel = this.reputationSystem.getRelationship('char_kamal');
        const opt = getAvailableCareerChoices(this.economy.savings, kamalRel).find(
          (o) => o.id === cmd.choice
        );
        if (!opt || !opt.available) {
          return { success: false, reason: opt?.disabledReason ?? 'Choice unavailable' };
        }
        // Record what the player had before paying, so the ending judges that (H-9).
        this.story.branchFlags.career_choice_savings = this.economy.savings;
        this.economyManager.spendSavings(opt.cost);
        this.syncEconomy();
        this.story.branchFlags.career_choice = cmd.choice;
        this.bus.emit('story/flag', { key: 'career_choice', value: cmd.choice });
        // The Chapter 6 mission waits on this flag, not on the choice id.
        this.bus.emit('story/flag', { key: 'ch6_decision_made', value: true });
        return { success: true };
      }
      case 'acceptDelivery': {
        if (this.rideInProgress()) {
          return { success: false, reason: 'Finish the active ride first' };
        }
        const id = 'deliveryId' in cmd ? cmd.deliveryId : cmd.jobId;
        return this.deliveryManager.accept(id, this.clock.minutes);
      }
      case 'pickupDelivery':
        return this.deliveryManager.pickup(cmd.deliveryId, this.clock.minutes);
      case 'completeDelivery': {
        const res = this.deliveryManager.complete(
          cmd.deliveryId,
          this.clock.minutes,
          this.clock.day
        );
        this.syncEconomy();
        return res;
      }
      case 'buyBike': {
        const atKamal = this.isNearKamalBhai();
        const kamalRel = this.reputationSystem.getRelationship('char_kamal');
        const res = this.economyManager.buyBike(
          cmd.bikeId,
          cmd.useTradeIn ?? true,
          atKamal,
          kamalRel,
          this.clock.day,
          this.clock.minutes
        );
        if (res.success) {
          this.story.branchFlags['boughtBike'] = true;
        }
        this.syncEconomy();
        return res;
      }
      case 'switchBike': {
        const res = this.economyManager.switchBike(cmd.bikeId);
        this.syncEconomy();
        return res;
      }
      case 'buyFuel':
      case 'refuelAtStation': {
        if (this.fuelStationNearby && !this.fuelStationNearby()) {
          return { success: false, reason: 'Not at a fuel station' };
        }
        const em = this.economyManager;
        // Never free and never negative: buy only what the cash covers.
        const affordable = Math.floor((em.cash / BALANCE.FUEL.pricePerL) * 100) / 100;
        const want = Math.min(Math.max(0, cmd.liters), affordable);
        const added = em.refuel(want, BALANCE.FUEL.pricePerL, this.clock.day, this.clock.minutes);
        this.syncEconomy();
        if (added <= 0) {
          return { success: false, reason: affordable <= 0 ? 'Insufficient funds' : 'Tank is full' };
        }
        return { success: true, data: { liters: added } };
      }
      case 'callFuelRescue': {
        const em = this.economyManager;
        if (em.fuelLevel >= BALANCE.FUEL.rescueBelowL) {
          return { success: false, reason: 'Tank is not empty' };
        }
        const res = em.callFriendForFuel(this.clock.day, this.clock.minutes);
        // The wait is real game time: someone has to bring the fuel.
        this.waitGameMinutes(res.timeCostMin);
        this.syncEconomy();
        return { success: true, data: res };
      }
      case 'repair': {
        const atKamal = this.isNearKamalBhai();
        const kamalRel = this.reputationSystem.getRelationship('char_kamal');
        const res = this.economyManager.repair(
          cmd.item as RepairItem,
          atKamal,
          kamalRel,
          this.clock.day,
          this.clock.minutes
        );
        this.syncEconomy();
        return res;
      }
      case 'buyUpgrade': {
        const upgrades = (this.data.upgrades as UpgradeDef[] | undefined) ?? (defaultUpgrades as UpgradeDef[]);
        const upgrade = upgrades.find((u) => u.id === cmd.upgradeId);
        if (!upgrade) {
          return { success: false, reason: `Unknown upgrade: ${cmd.upgradeId}` };
        }
        const atKamal = this.isNearKamalBhai();
        const kamalRel = this.reputationSystem.getRelationship('char_kamal');
        const res = this.economyManager.buyUpgrade(
          upgrade,
          atKamal,
          kamalRel,
          this.clock.day,
          this.clock.minutes
        );
        this.syncEconomy();
        return res;
      }
      case 'chooseEncounterOption': {
        const activeInst = this.eventDirector.activeEncounter;
        const encounterId = activeInst?.encounterId ?? '';
        const anchorPlaceKey = activeInst?.anchorPlaceKey;
        const shouldDeferRoamingJob =
          Boolean(this.onEncounterOptionChosen) &&
          !this.inFastForward &&
          !this.rideInProgress() &&
          (encounterId === 'enc_regular_direct_call' ||
            encounterId === 'enc_friend_package');
        const shouldDeferTime =
          Boolean(this.onEncounterOptionChosen) &&
          !this.inFastForward &&
          (encounterId === 'enc_late_passenger' ||
            encounterId === 'enc_wrong_pickup_pin' ||
            encounterId === 'enc_parent_child' ||
            encounterId === 'enc_alley_enter' ||
            encounterId === 'enc_extra_stop' ||
            encounterId === 'enc_wait_errand' ||
            encounterId === 'enc_no_change' ||
            (encounterId === 'enc_phone_left' && cmd.choiceId === 'return') ||
            (shouldDeferRoamingJob && encounterId === 'enc_friend_package'));
        const effectCtx: EffectContext = {
          gameManager: this,
          economyManager: this.economyManager,
          rideManager: this.rideManager,
          eventBus: this.bus,
          spawnSpecialRequest: this.spawnSpecialRequest,
          onRouteEffect: this.inFastForward ? undefined : this.onRouteEffect,
          deferTimeToWait: shouldDeferTime,
          deferPhoneReturn:
            Boolean(this.onEncounterOptionChosen) &&
            !this.inFastForward &&
            encounterId === 'enc_phone_left' &&
            cmd.choiceId === 'return',
          deferRoamingJob: shouldDeferRoamingJob,
        };
        const ok = this.eventDirector.chooseOption(
          cmd.instanceId,
          cmd.choiceId,
          effectCtx
        );
        if (ok && this.onEncounterOptionChosen) {
          this.onEncounterOptionChosen({
            encounterId,
            choiceId: cmd.choiceId,
            instanceId: cmd.instanceId,
            anchorPlaceKey,
            deferredWaitMin: effectCtx.deferredWaitMin ?? 0,
            deferredPhoneReward: effectCtx.deferredPhoneReward ?? null,
            deferredJobCash: effectCtx.deferredJobCash ?? 0,
          });
        }
        if (ok && this.paused && this.eventDirector.pauseOnDecisions) {
          this.paused = false;
        }
        return { success: ok };
      }
      case 'endShift': {
        if (this.clock.minutes < 12 * 60 && !this.shiftEnded) {
          return { success: false, reason: 'Shift cannot end before 12:00' };
        }
        return this.finalizeShiftEnd();
      }
      case 'endShiftEarly': {
        if (!this.shiftEnded && this.clock.minutes < 11 * 60 && !this.isAtHome()) {
          return {
            success: false,
            reason: 'Shift can only end early after 4 hours or at home',
          };
        }
        return this.finalizeShiftEnd();
      }
      case 'sleep': {
        if (!this.shiftEnded) {
          return { success: false, reason: 'End the shift before sleeping' };
        }
        this.deliveryManager.endShiftCleanup();
        this.clock.endShift();
        this.economyManager.resetDaily();
        this.economyManager.phoneBattery = 100;
        this.syncEconomy();
        this.shiftEnded = false;
        this.todayRentPosted = 0;
        this.todayRentDebt = 0;
        this.todayRentAutoFlagged = false;
        this.todayLivingExpenses = null;
        this.todayCompletedRides = 0;
        this.todayStartRating = this.reputationSystem.getAppRating();
        this.todayRelationshipsStart = this.reputationSystem.getAllRelationships();
        this.inDayTransition = true;
        try {
          this.bus.emit('day/started', { day: this.clock.day });
        } finally {
          this.inDayTransition = false;
        }
        return { success: true };
      }
      case 'chargePhone': {
        // T8.4: every charge needs you at a named place (checked against the bike's
        // position) and takes game time. No place, or no way to check it, means no charge.
        if (!cmd.location || !this.phoneChargeNearby || !this.phoneChargeNearby(cmd.location)) {
          return { success: false, reason: 'Not at a charging spot' };
        }
        const cost = cmd.cost ?? (cmd.location === 'home' ? 0 : 10);
        if (cost > this.economyManager.cash) {
          return { success: false, reason: 'Insufficient funds' };
        }
        this.economyManager.chargeBattery(100, cost, this.clock.day, this.clock.minutes);
        this.syncEconomy();
        this.waitGameMinutes(BALANCE.PHONE.chargeWaitMin[cmd.location]);
        return { success: true };
      }
      case 'depositSavings': {
        const res = this.economyManager.depositSavings(
          cmd.amount,
          this.clock.day,
          this.clock.minutes
        );
        this.syncEconomy();
        if (res.success) this.emitDaySummaryIfEnded();
        return { success: res.success, reason: res.reason, data: res };
      }
      case 'withdrawSavings': {
        const res = this.economyManager.withdrawSavings(
          cmd.amount,
          this.clock.day,
          this.clock.minutes
        );
        this.syncEconomy();
        if (res.success) this.emitDaySummaryIfEnded();
        return { success: res.success, reason: res.reason, data: res };
      }
      case 'repayDebt': {
        const res = this.economyManager.repayDebt(
          cmd.amount,
          this.clock.day,
          this.clock.minutes
        );
        this.syncEconomy();
        if (res.success) this.emitDaySummaryIfEnded();
        return { success: res.success, reason: res.reason, data: res };
      }
      case 'delayRent': {
        if (!BALANCE.LIVING.rentDueDays.includes(this.clock.day)) {
          return { success: false, reason: 'Rent is not due today' };
        }
        if (this.story.branchFlags['rentEvictionWarning']) {
          return { success: false, reason: 'Rent cannot be delayed after eviction warning' };
        }
        if (
          this.rentDelayedByCommand ||
          (this.story.branchFlags['rentDelayedOnce'] && !this.todayRentAutoFlagged)
        ) {
          return { success: false, reason: 'Rent was already delayed once' };
        }
        const delayedAmount = this.todayRentPosted;
        if (
          !this.economyManager.delayRent(
            delayedAmount,
            this.clock.day,
            this.clock.minutes,
            this.todayRentDebt,
            this.todayRentAutoFlagged
          )
        ) {
          return { success: false, reason: 'No rent to delay' };
        }
        if (!this.todayRentAutoFlagged) {
          this.reputationSystem.changeRelationship('char_ma', -10);
        }
        this.todayRentPosted = 0;
        this.todayRentDebt = 0;
        this.todayRentAutoFlagged = false;
        this.rentDelayedByCommand = true;
        this.story.branchFlags['rentDelayedOnce'] = true;
        if (this.todayLivingExpenses) {
          this.todayLivingExpenses = {
            ...this.todayLivingExpenses,
            rent: 0,
            total: Math.max(0, this.todayLivingExpenses.total - delayedAmount),
            rentDelayed: true,
          };
        }
        this.syncEconomy();
        this.emitDaySummaryIfEnded();
        return { success: true };
      }
      case 'askAdvance': {
        const granted = this.economyManager.askAdvance(cmd.from, cmd.amount, this.clock.day, this.clock.minutes);
        this.syncEconomy();
        if (!granted) {
          return { success: false, reason: 'Family cannot advance any more money' };
        }
        this.reputationSystem.changeRelationship(cmd.from, -5);
        this.emitDaySummaryIfEnded();
        return { success: true };
      }
      case 'payExpense': {
        const amount = cmd.amount ?? 100;
        if (!Number.isFinite(amount) || amount <= 0) {
          return { success: false, reason: 'Invalid amount' };
        }
        if (this.economyManager.cash < amount) {
          return { success: false, reason: 'Insufficient funds' };
        }
        const kind: TransactionKind =
          cmd.expenseId === 'family' || cmd.expenseId === 'rent' || cmd.expenseId === 'food' || cmd.expenseId === 'fuel'
            ? cmd.expenseId
            : 'family';
        this.economyManager.post({
          id: `tx_exp_${this.clock.day}_${Math.floor(this.clock.minutes)}_${cmd.expenseId}_${this.ticks}`,
          day: this.clock.day,
          minute: this.clock.minutes,
          kind,
          amount: -amount,
        });
        // Ma notices when the household is paid: more for a bigger share, never more than +5 at once.
        if (kind === 'family') {
          this.reputationSystem.changeRelationship('char_ma', Math.min(5, Math.ceil(amount / 200)));
        }
        this.syncEconomy();
        this.emitDaySummaryIfEnded();
        return { success: true };
      }
      default:
        return { success: true };
    }
  }

  snapshot(): SimSnapshot {
    const rideMeta: RideMetaSave = this.rideManager
      ? this.rideManager.exportMeta()
      : {
        offAppStrikes: this.reputationSystem.getOffAppStrikes(),
        appSuspendedUntilDay: this.reputationSystem.getAppSuspendedUntilDay(),
        directContacts: [...(this.savedRideMeta?.directContacts ?? [])],
        activeBikeId: this.savedRideMeta?.activeBikeId ?? this.economyManager.currentBikeId,
        hadUnsettledTrip: this.savedRideMeta?.hadUnsettledTrip ?? false,
      };
    const bikePose: BikePoseSnapshot = this.getBikePose
      ? this.getBikePose()
      : this.savedBikePose
        ? { ...this.savedBikePose }
        : { x: 0, y: 0, z: 0, heading: 0 };
    const eventDirectorState = this.eventDirector.exportState();
    eventDirectorState.pendingM4PoliceDecision = this.pendingM4PoliceDecision;
    const activeFollowUp = this.getActiveFollowUp
      ? this.getActiveFollowUp()
      : (this.savedActiveFollowUp ?? null);

    return {
      seed: this.seed,
      mode: this.mode,
      ticks: this.ticks,
      paused: this.paused,
      clock: {
        day: this.clock.day,
        minutes: this.clock.minutes,
        hhmm: this.clock.hhmm(),
        isRushHour: this.clock.isRushHour(),
      },
      economy: this.economyManager.getSnapshot(),
      story: {
        currentChapter: this.story.currentChapter,
        completedMissions: [...this.story.completedMissions],
        activeMissions: [...this.story.activeMissions],
        characterRelationships: this.reputationSystem.getAllRelationships(),
        promises: [...this.story.promises],
        branchFlags: { ...this.story.branchFlags },
        endingEligibility: { ...this.story.endingEligibility },
      },
      weather: this.weather,
      waypointNodeId: this.waypointNodeId,
      reputation: this.reputationSystem.snapshot(),
      roadEvents: this.roadEvents.getActiveEvents(),
      ledger: [...this.economyManager.getLedger()],
      settledRequests: this.economyManager.getSettledIds(),
      requestSeq: this.requestSeq,
      negotiationHistory: this.negotiationHistory,
      shiftEnded: this.shiftEnded,
      todayRentPosted: this.todayRentPosted,
      todayRentDebt: this.todayRentDebt,
      todayRentAutoFlagged: this.todayRentAutoFlagged,
      rentDelayedByCommand: this.rentDelayedByCommand,
      todayCompletedRides: this.todayCompletedRides,
      deliveries: this.deliveryManager.getSnapshot(),
      missions: this.missionManager.exportState(),
      rideMeta,
      economyMeta: this.economyManager.exportMeta(),
      eventDirectorState,
      weatherState: this.weatherSystem.exportState(),
      bikePose,
      trip: this.rideManager ? this.rideManager.getUnsettledTrip() : (this.savedTrip ?? null),
      ...(activeFollowUp ? { activeFollowUp: { ...activeFollowUp } } : {}),
    };
  }

  /** Returns a localized UI key if `endShiftEarly` is currently blocked, else `null`. */
  getEndShiftEarlyBlockedReasonKey(): string | null {
    if (this.shiftEnded) return 'pause.end_shift_blocked_ended';
    if (this.rideInProgress() && this.clock.minutes < 24 * 60) return 'pause.end_shift_blocked_ride';
    if (this.clock.minutes < 11 * 60 && !this.isAtHome()) return 'pause.end_shift_blocked_early';
    return null;
  }

  /** Resets career state cleanly through owning managers without bypassing EconomyManager or ReputationSystem. */
  resetCareerState(nextSeed?: number): void {
    if (nextSeed !== undefined && Number.isFinite(nextSeed)) {
      this.seed = (Math.floor(Math.abs(nextSeed)) >>> 0) || 1;
    }
    this.mode = 'career';
    this.paused = false;
    this.ticks = 0;
    this.accumulator = 0;
    this.waypointNodeId = null;
    this.rng.setState(this.seed);
    this.weatherSystem.setSeed(this.seed);
    this.roadEvents.setSeed(this.seed);
    this.eventDirector.setSeed(this.seed);
    this.clock.day = 1;
    this.clock.minutes = 7 * 60;
    this.economyManager.resetCareer();
    this.reputationSystem.resetCareer();
    this.economyManager.reputation = this.reputationSystem.getAppRating();
    this.syncEconomy();
    this.todayStartRating = this.reputationSystem.getAppRating();
    this.todayRelationshipsStart = this.reputationSystem.getAllRelationships();
    this.requestSeq = 0;
    this.negotiationHistory = 0;
    this.shiftEnded = false;
    this.todayCompletedRides = 0;
    this.todayRentPosted = 0;
    this.todayRentDebt = 0;
    this.todayRentAutoFlagged = false;
    this.rentDelayedByCommand = false;
    this.todayLivingExpenses = null;
    this.pendingM4PoliceDecision = false;
    this.savedBikePose = undefined;
    this.savedRideMeta = undefined;
    this.savedTrip = null;
    this.savedActiveFollowUp = null;
    this.isNavigating = false;
    this.deliveryManager.reset();
    this.eventDirector.resetCareer();
    this.weatherSystem.reset('clear');
    this.weather = 'clear';
    this.roadEvents.reset();
    this.story.currentChapter = 1;
    this.story.promises = [];
    this.story.branchFlags = {};
    this.story.completedMissions = [];
    this.story.activeMissions = [];
    this.story.endingEligibility = {
      independent_rider: false,
      workshop_owner: false,
      trusted_local: false,
      fast_money: false,
      fresh_start: false,
    };
    this.missionManager.setMissions(
      (this.data.missions as MissionDef[] | undefined) ?? DEFAULT_CAMPAIGN_MISSIONS
    );
    this.missionManager.resetCareer();
    this.missionManager.activateMission('m1_first_ride');
  }

  /** True while an armed police violation is live; clears it once it has expired. */
  isPoliceViolationArmed(): boolean {
    const flags = this.story.branchFlags;
    if (!flags['policeViolation']) return false;
    const at = flags['policeViolationAtMin'];
    if (
      typeof at === 'number' &&
      this.clock.day * 1440 + this.clock.minutes - at >= BALANCE.POLICE.violationExpiryMin
    ) {
      flags['policeViolation'] = false;
      delete flags['policeViolationAtMin'];
      return false;
    }
    return true;
  }

  applySnapshot(snap: SimSnapshot, rngState?: number): void {
    this.restoringSnapshot = true;
    try {
      if (Number.isFinite(snap.seed)) {
        this.seed = snap.seed;
      }
      this.mode = snap.mode;
      this.ticks = snap.ticks;
      this.paused = snap.paused;
      this.clock.day = snap.clock.day;
      this.clock.minutes = snap.clock.minutes;
      this.waypointNodeId = snap.waypointNodeId;

      this.weatherSystem.setSeed(this.seed);
      this.roadEvents.setSeed(this.seed);
      this.eventDirector.setSeed(this.seed);

      if (snap.weatherState) {
        this.weatherSystem.importState(snap.weatherState);
        this.weather = this.weatherSystem.weather;
      } else {
        this.weather = snap.weather;
        this.weatherSystem.restoreWeather(snap.weather);
      }

      if (snap.eventDirectorState) {
        this.eventDirector.importState(snap.eventDirectorState);
      } else {
        this.eventDirector.resetCareer();
      }

      if (rngState !== undefined) {
        this.rng.setState(rngState);
      }

      // Restore economy
      this.economyManager.restoreState(snap.economy);
      this.economyManager.restoreLedger(snap.ledger ?? [], snap.settledRequests ?? []);
      this.economyManager.importMeta(snap.economyMeta);
      this.syncEconomy();

      // Restore reputation BEFORE MissionManager so retro-checked relationship objectives
      // read the saved relationships rather than fresh boot defaults.
      this.reputationSystem.applySnapshot({
        ...(snap.reputation ?? {}),
        relationships: snap.story.characterRelationships,
        ...(!snap.reputation && snap.rideMeta
          ? {
            offAppStrikes: snap.rideMeta.offAppStrikes,
            suspendedUntilDay: snap.rideMeta.appSuspendedUntilDay,
          }
          : {}),
      });
      this.economy.reputation = this.reputationSystem.getAppRating();
      this.economyManager.reputation = this.economy.reputation;
      this.todayStartRating = this.reputationSystem.getAppRating();
      this.todayRelationshipsStart = this.reputationSystem.getAllRelationships();

      // Restore story (characterRelationships stays owned & mutated exclusively by ReputationSystem)
      this.story.currentChapter = snap.story.currentChapter;
      this.story.completedMissions = [...snap.story.completedMissions];
      this.story.activeMissions = [...snap.story.activeMissions];
      this.story.promises = [...snap.story.promises];
      this.story.branchFlags = { ...snap.story.branchFlags };
      this.story.endingEligibility = { ...snap.story.endingEligibility };

      if (this.mode === 'endless') {
        this.pendingM4PoliceDecision = false;
        this.missionManager.resetCareer();
        this.missionManager.missions.clear();
        this.story.activeMissions = [];
        this.story.currentChapter = 6;
      } else {
        this.missionManager.setMissions(
          (this.data.missions as MissionDef[] | undefined) ?? DEFAULT_CAMPAIGN_MISSIONS
        );
        this.missionManager.syncFromStoryState();
        if (snap.missions) {
          this.missionManager.importState({
            visitedDistricts: snap.missions.visitedDistricts,
            objectiveStates: snap.missions.objectiveStates,
            currentDay: snap.missions.currentDay,
          });
        }
        this.pendingM4PoliceDecision = Boolean(
          this.missionManager.isMissionActive('m4_home_safe') &&
          !this.story.branchFlags['m4_police_decision_made']
        );
      }

      this.requestSeq = snap.requestSeq ?? 0;
      this.negotiationHistory = snap.negotiationHistory ?? 0;
      this.shiftEnded = snap.shiftEnded ?? false;
      this.todayCompletedRides = snap.todayCompletedRides ?? 0;
      this.todayRentPosted = snap.todayRentPosted ?? 0;
      this.rentDelayedByCommand = snap.rentDelayedByCommand ?? false;
      this.todayRentDebt =
        snap.todayRentDebt ?? Math.min(this.economyManager.debt, this.todayRentPosted);
      this.todayRentAutoFlagged =
        snap.todayRentAutoFlagged ??
        Boolean(
          this.todayRentPosted > 0 &&
          this.story.branchFlags['rentDelayedOnce'] &&
          !this.rentDelayedByCommand
        );
      this.todayLivingExpenses = null;

      // Restore road events
      this.roadEvents.clearEvents();
      if (snap.roadEvents) {
        for (const ev of snap.roadEvents) {
          this.roadEvents.addEvent(ev);
        }
      }

      this.deliveryManager.restoreSnapshot(snap.deliveries);

      this.savedRideMeta = snap.rideMeta
        ? { ...snap.rideMeta, directContacts: [...snap.rideMeta.directContacts] }
        : undefined;
      this.savedBikePose = snap.bikePose ? { ...snap.bikePose } : undefined;
      this.savedTrip = snap.trip ? { ...snap.trip } : null;
      this.savedActiveFollowUp = snap.activeFollowUp ? { ...snap.activeFollowUp } : null;

      const unsettledFromSave = Boolean(snap.trip || snap.rideMeta?.hadUnsettledTrip);
      let cancelledLive = false;
      if (this.rideManager) {
        this.rideManager.importMeta(snap.rideMeta);
        cancelledLive = this.rideManager.resetUnsettledToIdle();
      }
      this.isNavigating = false;
      this.restoreBikePose?.(snap.bikePose);

      const unsettledTripCancelled = unsettledFromSave || cancelledLive;
      this.bus.emit('state/restored', {
        ...(unsettledTripCancelled ? { unsettledTripCancelled: true } : {}),
        ...(snap.trip?.requestId ? { cancelledRequestId: snap.trip.requestId } : {}),
      });
      this.restoreActiveFollowUp?.(this.savedActiveFollowUp);

      if (this.shiftEnded) {
        this.emitDaySummaryIfEnded();
      } else if (
        this.mode !== 'endless' &&
        this.missionManager.isMissionActive(CAREER_DECISION_MISSION) &&
        !this.story.branchFlags['ch6_decision_made']
      ) {
        this.beginFinale();
      }
    } finally {
      this.restoringSnapshot = false;
    }
  }
}

export function runFrame(gm: GameManager, realDt: number): number {
  if (gm.paused) {
    return 0;
  }
  const dt = Math.min(realDt, MAX_FRAME_DT);
  gm.accumulator += dt;
  let steps = 0;
  while (gm.accumulator >= SIM_DT && steps < MAX_SIM_STEPS_PER_FRAME) {
    gm.tick(SIM_DT);
    gm.accumulator -= SIM_DT;
    steps++;
  }
  if (gm.accumulator > SIM_DT * MAX_SIM_STEPS_PER_FRAME) {
    gm.accumulator = 0;
  }
  return steps;
}
