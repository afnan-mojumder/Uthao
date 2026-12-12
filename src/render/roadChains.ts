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

export interface AlignedRibbonStation {
  s: number;
  y: number;
  cx: number;
  cz: number;
  lx: number;
  lz: number;
  rx: number;
  rz: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  width: number;
}

const COS_2_DEG = Math.cos((2 * Math.PI) / 180);
const COS_60_DEG = Math.cos((60 * Math.PI) / 180);

/**
 * Builds road ribbon stations placed strictly on the real segment lines.
 * - Merges collinear straight runs (heading change <= 2 deg and constant width).
 * - Joins bends <= 60 deg with a clamped mitre; bends > 60 deg with a bevel.
 * - Preserves 20 m linear width tapers across width changes.
 */
export function buildAlignedChainStations(
  chain: RoadChain,
  nodeMap: ReadonlyMap<string, RoadNodeLike>,
  taperHalfM = CHAIN_WIDTH_TAPER_HALF_M
): AlignedRibbonStation[] {
  if (chain.parts.length === 0) return [];

  interface PartGeom {
    part: ChainPart;
    ax: number;
    ay: number;
    az: number;
    bx: number;
    by: number;
    bz: number;
    tx: number;
    tz: number;
    nx: number;
    nz: number;
  }

  const geoms: PartGeom[] = [];
  for (const part of chain.parts) {
    const a = nodeMap.get(part.startNodeId);
    const b = nodeMap.get(part.endNodeId);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const tx = dx / len;
    const tz = dz / len;
    geoms.push({
      part,
      ax: a.x,
      ay: a.y ?? 0,
      az: a.z,
      bx: b.x,
      by: b.y ?? 0,
      bz: b.z,
      tx,
      tz,
      nx: -tz,
      nz: tx,
    });
  }
  if (geoms.length === 0) return [];

  const stations: AlignedRibbonStation[] = [];
  const pushStraight = (g: PartGeom, localS: number): void => {
    const t = g.part.lengthM > 0 ? Math.max(0, Math.min(1, localS / g.part.lengthM)) : 0;
    const s = g.part.offsetM + localS;
    const cx = g.ax + (g.bx - g.ax) * t;
    const y = g.ay + (g.by - g.ay) * t;
    const cz = g.az + (g.bz - g.az) * t;
    const w = widthAtStation(chain.parts, s, taperHalfM);
    const hw = w * 0.5;
    stations.push({
      s,
      y,
      cx,
      cz,
      lx: cx - g.nx * hw,
      lz: cz - g.nz * hw,
      rx: cx + g.nx * hw,
      rz: cz + g.nz * hw,
      tx: g.tx,
      tz: g.tz,
      nx: g.nx,
      nz: g.nz,
      width: w,
    });
  };

  // Start endpoint
  pushStraight(geoms[0]!, 0);

  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i]!;
    // Emit width taper stations if width differs at start or end of this part
    const prev = i > 0 ? geoms[i - 1]! : null;
    const next = i + 1 < geoms.length ? geoms[i + 1]! : null;
    const taperPoints: number[] = [];
    if (prev && prev.part.width !== g.part.width && g.part.lengthM > 0.2) {
      const sTap = Math.min(taperHalfM, g.part.lengthM - 0.1);
      if (sTap > 0.1) taperPoints.push(sTap);
    }
    if (next && next.part.width !== g.part.width && g.part.lengthM > 0.2) {
      const sTap = Math.max(0.1, g.part.lengthM - taperHalfM);
      if (sTap > 0.1 && (taperPoints.length === 0 || sTap > taperPoints[0]! + 0.1)) {
        taperPoints.push(sTap);
      }
    }
    for (const sTap of taperPoints) {
      pushStraight(g, sTap);
    }

    if (!next) {
      // End endpoint
      pushStraight(g, g.part.lengthM);
      break;
    }

    const dot = g.tx * next.tx + g.tz * next.tz;
    const widthChanges = g.part.width !== next.part.width;
    // Merge straight runs where heading changes <= 2 deg and width is constant
    if (dot >= COS_2_DEG && !widthChanges) {
      continue;
    }

    const sJoint = g.part.offsetM + g.part.lengthM;
    const w = widthAtStation(chain.parts, sJoint, taperHalfM);
    const hw = w * 0.5;
    const jx = g.bx;
    const jy = g.by;
    const jz = g.bz;

    if (dot >= COS_60_DEG) {
      // Mitre join (clamped mitre length <= 2.0)
      const denom = Math.max(0.25, 1 + dot);
      let mx = (g.nx + next.nx) / denom;
      let mz = (g.nz + next.nz) / denom;
      const mLen = Math.hypot(mx, mz);
      if (mLen > 2.0) {
        mx = (mx / mLen) * 2.0;
        mz = (mz / mLen) * 2.0;
      }
      const avgTx = g.tx + next.tx;
      const avgTz = g.tz + next.tz;
      const avgLen = Math.hypot(avgTx, avgTz) || 1;
      const tx = avgTx / avgLen;
      const tz = avgTz / avgLen;
      stations.push({
        s: sJoint,
        y: jy,
        cx: jx,
        cz: jz,
        lx: jx - mx * hw,
        lz: jz - mz * hw,
        rx: jx + mx * hw,
        rz: jz + mz * hw,
        tx,
        tz,
        nx: -tz,
        nz: tx,
        width: w,
      });
    } else {
      // Bevel join for sharp bends (> 60 deg): clamp inner side to mitre, bevel outer side
      const cross = g.tx * next.tz - g.tz * next.tx; // >0: right turn (inner is +1), <0: left turn (inner is -1)
      const denom = Math.max(0.25, 1 + dot);
      let mx = (g.nx + next.nx) / denom;
      let mz = (g.nz + next.nz) / denom;
      const mLen = Math.hypot(mx, mz);
      if (mLen > 2.0) {
        mx = (mx / mLen) * 2.0;
        mz = (mz / mLen) * 2.0;
      }
      const innerLx = cross < 0 ? jx - mx * hw : jx - g.nx * hw;
      const innerLz = cross < 0 ? jz - mz * hw : jz - g.nz * hw;
      const innerRx = cross > 0 ? jx + mx * hw : jx + g.nx * hw;
      const innerRz = cross > 0 ? jz + mz * hw : jz + g.nz * hw;
      stations.push({
        s: sJoint,
        y: jy,
        cx: jx,
        cz: jz,
        lx: innerLx,
        lz: innerLz,
        rx: innerRx,
        rz: innerRz,
        tx: g.tx,
        tz: g.tz,
        nx: g.nx,
        nz: g.nz,
        width: w,
      });
      const outLx = cross < 0 ? jx - mx * hw : jx - next.nx * hw;
      const outLz = cross < 0 ? jz - mz * hw : jz - next.nz * hw;
      const outRx = cross > 0 ? jx + mx * hw : jx + next.nx * hw;
      const outRz = cross > 0 ? jz + mz * hw : jz + next.nz * hw;
      stations.push({
        s: sJoint,
        y: jy,
        cx: jx,
        cz: jz,
        lx: outLx,
        lz: outLz,
        rx: outRx,
        rz: outRz,
        tx: next.tx,
        tz: next.tz,
        nx: next.nx,
        nz: next.nz,
        width: w,
      });
    }
  }

  return stations;
}
