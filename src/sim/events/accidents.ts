import type { GameEvents } from '../../core/events';
import { clamp } from '../../core/math';

export type BikeCollisionEvent = GameEvents['bike/collision'];

export interface AccidentContext {
  id?: string;
  bikeSpeedKmh: number;
  otherSpeedKmh?: number;
  hasPassenger: boolean;
  wet: boolean;
  bikeCondition: number; // 0..100
  pedestrianDensity?: number; // 0..1
  witnesses?: number;
  speeding?: boolean;
  wrongWay?: boolean;
  /** Posted limit on the road where it happened; speeding is derived from it when `speeding` is unset. */
  speedLimitKmh?: number;
  /** A traffic infraction was recorded in the 5 s before the impact. */
  recentInfraction?: boolean;
  /** Brake condition 0..100; worn brakes add to the rider's share. */
  brakeCondition?: number;
}

/** At or above this share the rider owes the other party compensation (MASTER §13). */
export const ACCIDENT_FAULT_THRESHOLD = 0.4;

export interface AccidentReport {
  id: string;
  severity: 'minor' | 'moderate' | 'serious';
  riderInjury: 0 | 1 | 2;
  passengerInjury: 0 | 1 | 2;
  bikeDamage: number;
  otherParty: boolean;
  responsibility: number; // 0..1
  witnesses: number;
  wet: boolean;
}

/**
 * Assesses collision severity, rider/passenger injury, bike damage, and fair
 * responsibility per MASTER §13 so stopped/low-fault riders are not blamed
 * arbitrarily when NPC traffic hits them.
 */
export function assessAccident(
  ev: BikeCollisionEvent,
  ctx: AccidentContext
): AccidentReport {
  const otherParty = Boolean(ev.otherParty ?? ev.otherKind === 'traffic');
  const wet = Boolean(ctx.wet);
  const witnesses =
    ctx.witnesses !== undefined
      ? Math.max(0, Math.round(ctx.witnesses))
      : Math.round(clamp(ctx.pedestrianDensity ?? 0.3, 0, 1) * 5);

  const relSpeed = Math.max(0, ev.relSpeedKmh);
  const bikeSpeed = Math.max(0, ev.bikeSpeedKmh ?? ctx.bikeSpeedKmh);
  const otherSpeed = Math.max(
    0,
    ev.otherSpeedKmh ?? ctx.otherSpeedKmh ?? (otherParty ? Math.max(0, relSpeed - bikeSpeed) : 0)
  );

  let severity: AccidentReport['severity'];
  let riderInjury: 0 | 1 | 2;
  let passengerInjury: 0 | 1 | 2;
  let bikeDamage: number;

  if (ev.severity === 'scuff' || (ev.severity === 'bump' && relSpeed < 20)) {
    severity = 'minor';
    riderInjury = 0;
    passengerInjury = 0;
    bikeDamage = ev.severity === 'scuff' ? 2 : Math.round(clamp(relSpeed * 0.4, 3, 10));
  } else if (
    ev.severity === 'bump' ||
    (ev.severity === 'crash' && relSpeed < 40 && !(wet && relSpeed >= 32))
  ) {
    severity = 'moderate';
    riderInjury = 1;
    passengerInjury = ctx.hasPassenger ? 1 : 0;
    bikeDamage = Math.round(clamp(relSpeed * 0.5, 10, 25));
  } else {
    severity = 'serious';
    riderInjury = relSpeed >= 45 || (wet && relSpeed >= 36) ? 2 : 1;
    passengerInjury = ctx.hasPassenger ? (relSpeed >= 40 ? 2 : 1) : 0;
    bikeDamage = Math.round(clamp(relSpeed * 0.75, 25, 55));
  }

  const speeding =
    ctx.speeding ?? (ctx.speedLimitKmh !== undefined && bikeSpeed > ctx.speedLimitKmh + 8);
  const wornBrakes = (ctx.brakeCondition ?? 100) < 30;
  let responsibility: number;
  if (otherParty) {
    if (bikeSpeed <= 2 && !ctx.wrongWay) {
      // NPC drove into a stopped bike: very low player fault.
      responsibility = 0.1;
    } else {
      const baseShare = bikeSpeed / Math.max(1, bikeSpeed + otherSpeed);
      let adj = baseShare;
      if (speeding) adj += 0.2;
      if (ctx.wrongWay) adj += 0.2;
      if (ctx.recentInfraction) adj += 0.15;
      if (wornBrakes) adj += 0.1;
      if (wet) adj -= 0.1;
      responsibility = Math.round(clamp(adj, 0.1, 1.0) * 100) / 100;
    }
  } else {
    let staticFault = 0.85;
    if (wet) staticFault -= 0.1;
    if (ctx.bikeCondition < 30) staticFault -= 0.1;
    if (speeding) staticFault += 0.1;
    if (ctx.recentInfraction) staticFault += 0.05;
    if (wornBrakes) staticFault += 0.05;
    responsibility = Math.round(clamp(staticFault, 0.5, 1.0) * 100) / 100;
  }

  return {
    id:
      ctx.id ??
      `acc_${severity}_${otherParty ? 'traffic' : 'static'}_${Math.round(relSpeed)}`,
    severity,
    riderInjury,
    passengerInjury,
    bikeDamage,
    otherParty,
    responsibility,
    witnesses,
    wet,
  };
}
