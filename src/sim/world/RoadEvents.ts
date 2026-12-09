import type { EventBus, GameEvents } from '../../core/events';
import type { RoadEvent, RoadSegment, WeatherKind } from '../../core/types';
import { Rng } from '../../core/rng';
import type { RoadNetwork } from '../road/RoadNetwork';

export type RoadEventKind =
  | 'construction'
  | 'stalled_vehicle'
  | 'market_congestion'
  | 'blocked_intersection'
  | 'diversion'
  | 'closure'
  | 'vip_protocol'
  | 'waterlogging'
  | 'eid_rush';

export interface ActiveRoadEvent extends RoadEvent {
  id: string;
  kind: RoadEventKind;
  segmentId: string;
  active: boolean;
  closesSegment: boolean;
  speedCapKmh?: number;
  congestionMultiplier?: number;
  hasWorkers?: boolean;
  diversionSegmentId?: string;
  startMinute: number;
  durationMinutes: number;
  remainingMinutes: number;
  title?: { bn: string; en: string };
}

export interface ScheduledRoadEvent {
  id?: string;
  kind: RoadEventKind;
  segmentId: string;
  startMinute: number;
  durationMinutes: number;
  closesSegment?: boolean;
  speedCapKmh?: number;
  congestionMultiplier?: number;
  hasWorkers?: boolean;
  diversionSegmentId?: string;
  title?: { bn: string; en: string };
}

const SLOWDOWN_KIND: RoadEventKind = 'stalled_vehicle';
const SLOWDOWN_TITLE = { bn: 'গাড়ি বিকল', en: 'Stalled Vehicle' };

export interface RoadEventManagerOptions {
  bus?: EventBus<GameEvents>;
  network?: RoadNetwork;
  seed?: number;
}

export class RoadEventManager {
  private readonly bus?: EventBus<GameEvents>;
  private network?: RoadNetwork;
  private readonly rng: Rng;
  private nextEventSeq = 0;
  version = 0;

  private activeEvents: Map<string, ActiveRoadEvent> = new Map();
  private scheduledEvents: ScheduledRoadEvent[] = [];
  private readonly expiredIdsScratch: string[] = [];
  private activeRouteProvider?: () => readonly string[] | null;

  constructor(opts: RoadEventManagerOptions = {}) {
    this.bus = opts.bus;
    this.network = opts.network;
    this.rng = new Rng(opts.seed ?? 54321);
  }

  /** Lets the manager see the route being ridden, so it can keep that route passable. */
  setActiveRouteProvider(fn: (() => readonly string[] | null) | undefined): void {
    this.activeRouteProvider = fn;
  }

  setNetwork(network: RoadNetwork): void {
    this.network = network;
  }

  /**
   * Adds an active road event directly and notifies listeners.
   */
  addEvent(
    eventDef: Omit<ActiveRoadEvent, 'active' | 'remainingMinutes'> & {
      active?: boolean;
      remainingMinutes?: number;
    }
  ): ActiveRoadEvent {
    const active = eventDef.active ?? true;
    const remaining = eventDef.remainingMinutes ?? eventDef.durationMinutes;

    const event: ActiveRoadEvent = {
      ...eventDef,
      active,
      remainingMinutes: remaining,
    };

    this.activeEvents.set(event.id, event);
    this.version++;

    if (this.bus) {
      this.bus.emit('world/roadEvent', {
        event: {
          id: event.id,
          kind: event.kind,
          segmentId: event.segmentId,
          active: event.active,
        },
      });
    }

    return event;
  }

  /**
   * Removes an event by ID.
   */
  removeEvent(id: string): boolean {
    const existing = this.activeEvents.get(id);
    if (!existing) return false;

    this.activeEvents.delete(id);
    this.version++;

    if (this.bus) {
      this.bus.emit('world/roadEvent', {
        event: {
          id: existing.id,
          kind: existing.kind,
          segmentId: existing.segmentId,
          active: false,
        },
      });
    }

    return true;
  }

  clearEvents(): void {
    this.activeEvents.clear();
    this.version++;
  }

  reset(): void {
    this.activeEvents.clear();
    this.scheduledEvents.length = 0;
    this.nextEventSeq = 0;
    this.version++;
  }

  setSeed(seed: number): void {
    this.rng.setState(seed);
  }

  /**
   * Closes a road segment completely for a duration.
   */
  closeSegment(
    segmentId: string,
    durationMinutes = 60,
    kind: RoadEventKind = 'closure',
    title?: { bn: string; en: string }
  ): ActiveRoadEvent {
    const id = `re_close_${++this.nextEventSeq}_${segmentId}`;
    return this.addEvent({
      id,
      kind,
      segmentId,
      closesSegment: true,
      startMinute: 0,
      durationMinutes,
      title: title ?? {
        bn: 'রাস্তা বন্ধ',
        en: 'Road Closed',
      },
    });
  }

  /**
   * Reopens a segment by removing all events closing it.
   */
  reopenSegment(segmentId: string): boolean {
    let removedAny = false;
    for (const [id, event] of this.activeEvents.entries()) {
      if (event.segmentId === segmentId && event.closesSegment) {
        this.removeEvent(id);
        removedAny = true;
      }
    }
    return removedAny;
  }

  /**
   * Returns an array of segment IDs that are currently closed to traffic.
   */
  getClosedSegmentIds(): string[] {
    const closed = new Set<string>();
    for (const event of this.activeEvents.values()) {
      if (event.active && event.closesSegment) {
        closed.add(event.segmentId);
      }
    }
    return Array.from(closed);
  }

  /**
   * Checks whether a specific segment is currently closed.
   */
  isSegmentClosed(segmentId: string): boolean {
    for (const event of this.activeEvents.values()) {
      if (event.segmentId === segmentId && event.active && event.closesSegment) {
        return true;
      }
    }
    return false;
  }

  /**
   * Gets all active road events.
   */
  getActiveEvents(): ActiveRoadEvent[] {
    return Array.from(this.activeEvents.values());
  }

  /** Zero-allocation lookup of the first active road event for HUD display. */
  getFirstActiveEvent(): ActiveRoadEvent | undefined {
    for (const event of this.activeEvents.values()) {
      if (event.active) return event;
    }
    return undefined;
  }

  getEventById(id: string): ActiveRoadEvent | undefined {
    return this.activeEvents.get(id);
  }

  hasActiveWorkerEventOnSegment(segmentId: string): boolean {
    for (const event of this.activeEvents.values()) {
      if (event.active && event.segmentId === segmentId && event.hasWorkers) {
        return true;
      }
    }
    return false;
  }

  /** Zero-allocation iteration over active road events for per-tick scanning. */
  forEachActiveEvent(cb: (event: ActiveRoadEvent) => void): void {
    for (const event of this.activeEvents.values()) {
      if (event.active) cb(event);
    }
  }

  /**
   * Gets active events for a specific segment.
   */
  getEventsForSegment(segmentId: string): ActiveRoadEvent[] {
    return Array.from(this.activeEvents.values()).filter(
      (e) => e.segmentId === segmentId && e.active
    );
  }

  /**
   * Returns the lowest active speed cap for a segment, or undefined if no cap exists.
   */
  getSpeedCap(segmentId: string): number | undefined {
    let minCap: number | undefined;
    for (const event of this.activeEvents.values()) {
      if (event.segmentId === segmentId && event.active && event.speedCapKmh !== undefined) {
        if (minCap === undefined || event.speedCapKmh < minCap) {
          minCap = event.speedCapKmh;
        }
      }
    }
    return minCap;
  }

  /**
   * Returns the combined congestion multiplier for a segment (1.0 = normal).
   */
  getCongestionMultiplier(segmentId: string): number {
    let multiplier = 1.0;
    for (const event of this.activeEvents.values()) {
      if (event.segmentId === segmentId && event.active && event.congestionMultiplier) {
        multiplier = Math.max(multiplier, event.congestionMultiplier);
      }
    }
    return multiplier;
  }

  /**
   * City-wide ride demand multiplier from active Dhaka events (e.g., Eid rush surge).
   */
  getDemandMultiplier(): number {
    let congestionCount = 0;
    for (const event of this.activeEvents.values()) {
      if (!event.active) continue;
      if (event.kind === 'eid_rush') return 1.35;
      if (event.kind === 'waterlogging' || event.kind === 'market_congestion') {
        congestionCount++;
      }
    }
    return congestionCount >= 2 ? 1.15 : 1.0;
  }

  /**
   * Schedules a road event to activate at a future game minute.
   */
  scheduleEvent(event: ScheduledRoadEvent): void {
    const id = event.id ?? `re_sched_${++this.nextEventSeq}_${event.segmentId}`;
    this.scheduledEvents.push({ ...event, id });
  }

  /**
   * Advances active and scheduled road events by dtMinutes without per-frame heap allocations.
   */
  tick(dtMinutes: number, currentMinute?: number): void {
    // 1. Check scheduled events if currentMinute is provided
    if (currentMinute !== undefined && this.scheduledEvents.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.scheduledEvents.length; i++) {
        const sched = this.scheduledEvents[i]!;
        const isTime =
          currentMinute >= sched.startMinute &&
          currentMinute < sched.startMinute + sched.durationMinutes;

        if (isTime) {
          // A scheduled closure obeys the same rule as a random one: it never cuts the only route.
          const seg = sched.closesSegment ? this.network?.getSegment(sched.segmentId) : undefined;
          const cuts = seg ? this.blockWouldBeUnfair(seg) : false;
          // A block downgraded to a slowdown must read as a slowdown, never as "closed".
          const reads = cuts && sched.kind !== 'construction';
          this.addEvent({
            id: sched.id!,
            kind: reads ? SLOWDOWN_KIND : sched.kind,
            segmentId: sched.segmentId,
            closesSegment: (sched.closesSegment ?? false) && !cuts,
            speedCapKmh: cuts ? (sched.speedCapKmh ?? 12) : sched.speedCapKmh,
            congestionMultiplier: cuts ? (sched.congestionMultiplier ?? 2.0) : sched.congestionMultiplier,
            hasWorkers: sched.hasWorkers,
            diversionSegmentId: sched.diversionSegmentId,
            startMinute: sched.startMinute,
            durationMinutes: sched.durationMinutes,
            remainingMinutes: sched.durationMinutes - (currentMinute - sched.startMinute),
            title: reads ? SLOWDOWN_TITLE : sched.title,
          });
        } else if (currentMinute < sched.startMinute) {
          this.scheduledEvents[writeIdx++] = sched;
        }
      }
      this.scheduledEvents.length = writeIdx;
    }

    // 2. Decrement remaining minutes on active events
    if (this.activeEvents.size === 0) return;
    this.expiredIdsScratch.length = 0;
    for (const event of this.activeEvents.values()) {
      event.remainingMinutes -= dtMinutes;
      if (event.remainingMinutes <= 0) {
        this.expiredIdsScratch.push(event.id);
      }
    }

    for (let i = 0; i < this.expiredIdsScratch.length; i++) {
      this.removeEvent(this.expiredIdsScratch[i]!);
    }
  }

  /** A full block is unfair when it cuts the only route, or stacks a second hard block on the active route. */
  private blockWouldBeUnfair(seg: RoadSegment): boolean {
    return this.closureWouldCutRoute(seg) || this.blockWouldStackOnActiveRoute(seg);
  }

  private blockWouldStackOnActiveRoute(seg: RoadSegment): boolean {
    const route = this.activeRouteProvider?.();
    if (!route || !route.includes(seg.segmentId)) return false;
    for (const event of this.activeEvents.values()) {
      if (
        event.active &&
        event.closesSegment &&
        event.segmentId !== seg.segmentId &&
        route.includes(event.segmentId)
      ) {
        return true;
      }
    }
    return false;
  }

  /** True when closing `seg` would leave its two ends without another motorcycle route. */
  private closureWouldCutRoute(seg: RoadSegment): boolean {
    if (!this.network) return false;
    const opts = { mode: 'motorcycle' as const, roadEvents: this, avoid: [seg.segmentId] };
    const fwd = this.network.route(seg.startNodeId, seg.endNodeId, opts);
    const rev = seg.oneWay ? fwd : this.network.route(seg.endNodeId, seg.startNodeId, opts);
    return !fwd || !rev;
  }

  private hasEventOnSegment(segmentId: string): boolean {
    for (const event of this.activeEvents.values()) {
      if (event.active && event.segmentId === segmentId) {
        return true;
      }
    }
    return false;
  }

  /**
   * Generates an authentic random Dhaka road event.
   */
  generateRandomEvent(currentMinute = 0, weather?: WeatherKind): ActiveRoadEvent | null {
    if (!this.network) return null;
    const segments = this.network.getAllSegments();
    if (segments.length === 0) return null;

    const kinds: RoadEventKind[] = [
      'construction',
      'stalled_vehicle',
      'market_congestion',
      'blocked_intersection',
      'diversion',
      'closure',
      'vip_protocol',
      'waterlogging',
      'eid_rush',
    ];
    if (weather === 'lightRain' || weather === 'heavyRain') {
      // Rain makes waterlogging much more likely on Dhaka streets.
      kinds.push('waterlogging', 'waterlogging', 'waterlogging');
    }

    let kind = this.rng.pick(kinds);
    let eligibleSegments: RoadSegment[];

    if (kind === 'market_congestion' || kind === 'eid_rush') {
      eligibleSegments = segments.filter((s) => s.roadType === 'market' && !this.hasEventOnSegment(s.segmentId));
      if (eligibleSegments.length === 0) {
        eligibleSegments = segments.filter((s) => !this.hasEventOnSegment(s.segmentId));
      }
    } else if (kind === 'waterlogging') {
      eligibleSegments = segments.filter(
        (s) =>
          (s.roadType === 'alley' || s.roadType === 'service' || s.roadType === 'market') &&
          !this.hasEventOnSegment(s.segmentId)
      );
      if (eligibleSegments.length === 0) {
        eligibleSegments = segments.filter((s) => !this.hasEventOnSegment(s.segmentId));
      }
    } else if (
      kind === 'diversion' ||
      kind === 'closure' ||
      kind === 'vip_protocol' ||
      kind === 'blocked_intersection'
    ) {
      eligibleSegments = segments.filter(
        (s) =>
          !s.tags.includes('arterial') &&
          (!s.divided || s.lanes <= 2) &&
          !this.hasEventOnSegment(s.segmentId)
      );
      if (eligibleSegments.length === 0) {
        eligibleSegments = segments.filter((s) => !this.hasEventOnSegment(s.segmentId));
      }
    } else {
      eligibleSegments = segments.filter((s) => !this.hasEventOnSegment(s.segmentId));
    }
    if (eligibleSegments.length === 0) {
      eligibleSegments = segments;
    }

    const seg = this.rng.pick(eligibleSegments);
    const id = `re_rand_${++this.nextEventSeq}_${seg.segmentId}`;

    let duration = this.rng.range(30, 180);

    let closesSegment = false;
    let speedCapKmh: number | undefined;
    let congestionMultiplier: number | undefined;
    let hasWorkers: boolean | undefined;
    let title: { bn: string; en: string };

    switch (kind) {
      case 'construction':
        closesSegment = this.rng.next() < 0.4;
        speedCapKmh = 20;
        hasWorkers = true;
        title = {
          bn: 'রাস্তার কাজ চলছে',
          en: 'Road Construction',
        };
        break;
      case 'stalled_vehicle':
        speedCapKmh = 15;
        congestionMultiplier = 1.8;
        title = {
          bn: 'গাড়ি বিকল',
          en: 'Stalled Vehicle',
        };
        break;
      case 'market_congestion':
        speedCapKmh = 10;
        congestionMultiplier = 2.5;
        title = {
          bn: 'বাজারের জ্যাম',
          en: 'Market Congestion',
        };
        break;
      case 'blocked_intersection':
        closesSegment = true;
        title = {
          bn: 'মোড় অবরুদ্ধ',
          en: 'Blocked Intersection',
        };
        break;
      case 'diversion':
        closesSegment = true;
        title = {
          bn: 'রোড ডাইভারশন',
          en: 'Traffic Diversion',
        };
        break;
      case 'vip_protocol':
        closesSegment = true;
        duration = this.rng.range(20, 45);
        title = {
          bn: 'ভিআইপি প্রোটোকল',
          en: 'VIP Protocol Closure',
        };
        break;
      case 'waterlogging':
        speedCapKmh = 12;
        congestionMultiplier = 2.2;
        duration = this.rng.range(45, 120);
        title = {
          bn: 'জলাবদ্ধতা',
          en: 'Waterlogging Detour',
        };
        break;
      case 'eid_rush':
        speedCapKmh = 15;
        congestionMultiplier = 2.8;
        duration = this.rng.range(60, 150);
        title = {
          bn: 'ঈদের ভিড়',
          en: 'Eid Rush Surge',
        };
        break;
      case 'closure':
      default:
        closesSegment = true;
        title = {
          bn: 'সাময়িক বন্ধ',
          en: 'Temporary Road Closure',
        };
        break;
    }

    // Never isolate nodes or block the only motorcycle route with a full closure
    if (closesSegment && this.blockWouldBeUnfair(seg)) {
      closesSegment = false;
      speedCapKmh = speedCapKmh ?? 12;
      congestionMultiplier = congestionMultiplier ?? 2.0;
      // Player-facing kind and title must describe a slowdown, not a closure.
      if (kind !== 'construction') {
        kind = SLOWDOWN_KIND;
        title = SLOWDOWN_TITLE;
      }
    }

    return this.addEvent({
      id,
      kind,
      segmentId: seg.segmentId,
      closesSegment,
      speedCapKmh,
      congestionMultiplier,
      hasWorkers,
      startMinute: currentMinute,
      durationMinutes: duration,
      title,
    });
  }
}
