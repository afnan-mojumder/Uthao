// Road chaining, Gaussian smoothing, width taper, and bridge-end blending adapted from OSDS helper/road-grade.mjs (MIT).
import type { RoadSegment } from '../core/types';
import { getRoadWidth } from '../sim/road/RoadNetwork';
import type { RoadNodeLike } from './roadMesh';

export interface ChainPart {
  segment: RoadSegment;
  startNodeId: string;
  endNodeId: string;
  reversed: boolean;
  offsetM: number;
  lengthM: number;
  width: number;
}

export interface RoadChain {
  id: string;
  parts: ChainPart[];
  totalLengthM: number;
  startNodeId: string;
  endNodeId: string;
  isClosedLoop: boolean;
}

export interface RoadStation {
  s: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  width: number;
}

export const CHAIN_SAMPLE_STEP_M = 2;
export const CHAIN_GAUSSIAN_SIGMA_M = 6;
export const CHAIN_WIDTH_TAPER_HALF_M = 10; // 20 m total linear taper across width changes
export const FLYOVER_FIX_SPAN_M = 30;

/**
 * Gaussian-weighted local linear regression at station `s`.
 * Adapted from OSDS `gaussianLinear` in helper/road-grade.mjs.
 */
export function gaussianLinear(
  S: ArrayLike<number>,
  Z: ArrayLike<number>,
  s: number,
  sigma = CHAIN_GAUSSIAN_SIGMA_M
): number {
  const win = 3 * sigma;
  let sw = 0;
  let swx = 0;
  let swy = 0;
  let swxx = 0;
  let swxy = 0;

  let lo = 0;
  let hi = S.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (S[mid]! < s - win) lo = mid + 1;
    else hi = mid;
  }

  for (let i = lo; i < S.length && S[i]! <= s + win; i++) {
    const zVal = Z[i]!;
    if (!Number.isFinite(zVal)) continue;
    const x = S[i]! - s;
    const w = Math.exp((-0.5 * x * x) / (sigma * sigma));
    sw += w;
    swx += w * x;
    swy += w * zVal;
    swxx += w * x * x;
    swxy += w * x * zVal;
  }

  if (sw <= 1e-9) return NaN;
  const det = sw * swxx - swx * swx;
  if (det <= 1e-9 * Math.max(sw * swxx, 1e-12)) return swy / sw;
  return (swy - (swx * (sw * swxy - swx * swy)) / det) / sw;
}

/**
 * Computes paved width at station `s` with a linear 20 m taper (`taperHalfM = 10` m each side)
 * across joints where consecutive segments have different widths.
 * Adapted from OSDS `widthAlong` in helper/road-grade.mjs.
 */
export function widthAtStation(
  parts: readonly ChainPart[],
  s: number,
  taperHalfM = CHAIN_WIDTH_TAPER_HALF_M
): number {
  if (parts.length === 0) return 0;
  const firstW = parts[0]!.width;
  if (parts.every((p) => p.width === firstW)) return firstW;

  let sum = 0;
  let totalWeight = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const overlap =
      Math.min(s + taperHalfM, p.offsetM + p.lengthM) - Math.max(s - taperHalfM, p.offsetM);
    if (overlap > 0) {
      sum += overlap * p.width;
      totalWeight += overlap;
    }
  }
  if (totalWeight > 0) return sum / totalWeight;
  return s <= 0 ? firstW : parts[parts.length - 1]!.width;
}

/**
 * Joins district road segments end-to-end through degree-2 nodes that share the
 * same `roadType` and `district`, stopping at junctions (degree >= 3), dead ends,
 * district borders, and `roadType` changes.
 * Adapted from OSDS `chainPieces` in helper/road-grade.mjs.
 */
export function buildRoadChains(
  segments: readonly RoadSegment[],
  nodeMap: ReadonlyMap<string, RoadNodeLike>
): RoadChain[] {
  const incident = new Map<string, RoadSegment[]>();
  const validSegs: RoadSegment[] = [];
  const segLengths = new Map<RoadSegment, number>();

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const sNode = nodeMap.get(seg.startNodeId);
    const eNode = nodeMap.get(seg.endNodeId);
    if (!sNode || !eNode) continue;
    const len = Math.hypot(eNode.x - sNode.x, eNode.z - sNode.z);
    if (len < 0.1) continue;
    validSegs.push(seg);
    segLengths.set(seg, len);

    let a = incident.get(seg.startNodeId);
    if (!a) {
      a = [];
      incident.set(seg.startNodeId, a);
    }
    a.push(seg);
    if (seg.endNodeId !== seg.startNodeId) {
      let b = incident.get(seg.endNodeId);
      if (!b) {
        b = [];
        incident.set(seg.endNodeId, b);
      }
      b.push(seg);
    }
  }

  const canJoinAt = (nodeId: string, curSeg: RoadSegment): RoadSegment | null => {
    const list = incident.get(nodeId);
    if (!list || list.length !== 2) return null;
    const other = list[0] === curSeg ? list[1]! : list[0]!;
    if (other === curSeg) return null;
    if (other.roadType !== curSeg.roadType) return null;
    if (other.district !== curSeg.district) return null;
    return other;
  };

  const used = new Set<RoadSegment>();
  const chains: RoadChain[] = [];

  const walkChain = (startSeg: RoadSegment, startAtStartNode: boolean, isClosedLoop: boolean): void => {
    const parts: ChainPart[] = [];
    let curSeg: RoadSegment | null = startSeg;
    let curNodeId = startAtStartNode ? startSeg.startNodeId : startSeg.endNodeId;
    let offsetM = 0;

    while (curSeg && !used.has(curSeg)) {
      used.add(curSeg);
      const reversed = curSeg.endNodeId === curNodeId;
      const nextNodeId = reversed ? curSeg.startNodeId : curSeg.endNodeId;
      const lengthM = segLengths.get(curSeg) ?? 0;
      parts.push({
        segment: curSeg,
        startNodeId: curNodeId,
        endNodeId: nextNodeId,
        reversed,
        offsetM,
        lengthM,
        width: getRoadWidth(curSeg),
      });
      offsetM += lengthM;
      curNodeId = nextNodeId;
      curSeg = canJoinAt(curNodeId, curSeg);
    }

    if (parts.length > 0) {
      chains.push({
        id: parts[0]!.segment.segmentId,
        parts,
        totalLengthM: offsetM,
        startNodeId: parts[0]!.startNodeId,
        endNodeId: parts[parts.length - 1]!.endNodeId,
        isClosedLoop,
      });
    }
  };

  // First pass: walk open chains starting from endpoints that do NOT join
  for (let i = 0; i < validSegs.length; i++) {
    const seg = validSegs[i]!;
    if (used.has(seg)) continue;
    if (canJoinAt(seg.startNodeId, seg) === null) {
      walkChain(seg, true, false);
    } else if (canJoinAt(seg.endNodeId, seg) === null) {
      walkChain(seg, false, false);
    }
  }

  // Second pass: walk any remaining closed degree-2 loops
  for (let i = 0; i < validSegs.length; i++) {
    const seg = validSegs[i]!;
    if (!used.has(seg)) {
      walkChain(seg, true, true);
    }
  }

  return chains;
}

/**
 * Samples stations every `stepM` along a `RoadChain` and smooths heading tangents
 * using a Gaussian local linear fit (`sigmaM = 6` m), plus linear width taper.
 * Adapted from OSDS `chainProfile` in helper/road-grade.mjs.
 */
export function sampleChainStations(
  chain: RoadChain,
  nodeMap: ReadonlyMap<string, RoadNodeLike>,
  stepM = CHAIN_SAMPLE_STEP_M,
  sigmaM = CHAIN_GAUSSIAN_SIGMA_M,
  taperHalfM = CHAIN_WIDTH_TAPER_HALF_M
): RoadStation[] {
  const raw: { s: number; x: number; y: number; z: number; width: number }[] = [];

  for (let pIdx = 0; pIdx < chain.parts.length; pIdx++) {
    const part = chain.parts[pIdx]!;
    const a = nodeMap.get(part.startNodeId);
    const b = nodeMap.get(part.endNodeId);
    if (!a || !b) continue;
    const ay = a.y ?? 0;
    const by = b.y ?? 0;

    const isLastPart = pIdx === chain.parts.length - 1;
    for (let l = 0; l < part.lengthM - 1e-4; l += stepM) {
      const t = l / part.lengthM;
      const s = part.offsetM + l;
      raw.push({
        s,
        x: a.x + (b.x - a.x) * t,
        y: ay + (by - ay) * t,
        z: a.z + (b.z - a.z) * t,
        width: widthAtStation(chain.parts, s, taperHalfM),
      });
    }
    if (isLastPart) {
      const sEnd = part.offsetM + part.lengthM;
      raw.push({
        s: sEnd,
        x: b.x,
        y: by,
        z: b.z,
        width: widthAtStation(chain.parts, sEnd, taperHalfM),
      });
    }
  }

  if (raw.length < 2) return [];

  const n = raw.length;
  const S = new Float64Array(n);
  const rawTx = new Float64Array(n);
  const rawTz = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    S[i] = raw[i]!.s;
    const k = Math.max(0, i - 1);
    const j = Math.min(n - 1, i + 1);
    const dx = raw[j]!.x - raw[k]!.x;
    const dz = raw[j]!.z - raw[k]!.z;
    const len = Math.hypot(dx, dz) || 1;
    rawTx[i] = dx / len;
    rawTz[i] = dz / len;
  }

  const stations: RoadStation[] = [];
  for (let i = 0; i < n; i++) {
    const r = raw[i]!;
    const stx = gaussianLinear(S, rawTx, r.s, sigmaM);
    const stz = gaussianLinear(S, rawTz, r.s, sigmaM);
    const txRaw = Number.isFinite(stx) ? stx : rawTx[i]!;
    const tzRaw = Number.isFinite(stz) ? stz : rawTz[i]!;
    const len = Math.hypot(txRaw, tzRaw) || 1;
    const tx = txRaw / len;
    const tz = tzRaw / len;
    stations.push({
      s: r.s,
      x: r.x,
      y: r.y,
      z: r.z,
      tx,
      tz,
      nx: -tz,
      nz: tx,
      width: r.width,
    });
  }

  return stations;
}

/**
 * Smooth C1 blend near a bridge/flyover deck end over `FLYOVER_FIX_SPAN_M = 30` m
 * (and a gentle 10 m ease-in from ground level when length allows).
 * Adapted from OSDS `fixAt` in helper/road-grade.mjs.
 */
export function blendFlyoverHeight(
  s: number,
  totalLengthM: number,
  startDeckY: number | null,
  endDeckY: number | null,
  spanM = FLYOVER_FIX_SPAN_M
): number {
  if (totalLengthM <= 0) return startDeckY ?? 0;
  const clampedS = Math.max(0, Math.min(totalLengthM, s));
  if (startDeckY !== null && endDeckY !== null) {
    return startDeckY + (endDeckY - startDeckY) * (clampedS / totalLengthM);
  }

  const deckY = endDeckY ?? startDeckY ?? 0;
  const distFromGround = endDeckY !== null ? clampedS : totalLengthM - clampedS;
  const topSpan = Math.min(spanM, totalLengthM * 0.6);
  const bottomSpan = Math.min(10, Math.max(0, totalLengthM - topSpan) * 0.5);
  const effectiveLen = Math.max(1e-6, totalLengthM - 0.5 * topSpan - 0.5 * bottomSpan);
  const slope = deckY / effectiveLen;

  if (distFromGround < bottomSpan && bottomSpan > 0) {
    const u = distFromGround / bottomSpan;
    return 0.5 * slope * bottomSpan * u * u;
  }
  const linearEnd = totalLengthM - topSpan;
  if (distFromGround <= linearEnd) {
    return slope * (distFromGround - 0.5 * bottomSpan);
  }
  const u = (distFromGround - linearEnd) / topSpan;
  const yJoin = slope * (linearEnd - 0.5 * bottomSpan);
  return yJoin + slope * topSpan * (u - 0.5 * u * u);
}
