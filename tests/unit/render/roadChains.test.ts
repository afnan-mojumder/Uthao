import { describe, it, expect } from 'vitest';
import type { RoadNode, RoadSegment } from '../../../src/core/types';
import {
  buildRoadChains,
  sampleChainStations,
  widthAtStation,
  blendFlyoverHeight,
} from '../../../src/render/roadChains';

function makeSeg(
  id: string,
  startNodeId: string,
  endNodeId: string,
  opts: Partial<RoadSegment> = {}
): RoadSegment {
  return {
    segmentId: id,
    startNodeId,
    endNodeId,
    width: 8,
    surfaceCondition: 0.85,
    trafficDensity: 0.4,
    speedLimit: 30,
    turnRestrictions: [],
    motorcycleAccessible: true,
    pedestrianDensity: 0.2,
    riskLevel: 0.1,
    oneWay: false,
    divided: false,
    lanes: 2,
    roadType: 'residential',
    floodSensitivity: 0.2,
    pickupPractical: true,
    district: 'mirpara',
    tags: ['osm'],
    ...opts,
  };
}

describe('OSDS-style roadChains (T9.41)', () => {
  it('chains through degree-2 nodes of same roadType and district, stopping at junctions, roadType changes, and borders', () => {
    const nodes = new Map([
      ['n0', { x: 0, z: 0 }],
      ['n1', { x: 20, z: 0 }],
      ['n2', { x: 35, z: 15 }], // 45 deg bend (degree 2)
      ['n3', { x: 55, z: 15 }], // junction (degree 3)
      ['n4', { x: 55, z: 35 }],
      ['n5', { x: 75, z: 15 }], // roadType changes after n3
      ['n6', { x: 95, z: 15 }], // district border after n6
      ['n7', { x: 115, z: 15 }],
    ]);

    const segs: RoadSegment[] = [
      makeSeg('s0', 'n0', 'n1'),
      makeSeg('s1', 'n1', 'n2'),
      makeSeg('s2', 'n2', 'n3'),
      makeSeg('s_branch', 'n3', 'n4'),
      makeSeg('s3', 'n3', 'n5', { roadType: 'main' }),
      makeSeg('s4', 'n5', 'n6', { roadType: 'main', district: 'mirpara' }),
      makeSeg('s5', 'n6', 'n7', { roadType: 'main', district: 'fulgate' }),
    ];

    const chains = buildRoadChains(segs, nodes);
    // s0+s1+s2 form 1 chain; s_branch is 1; s3+s4 form 1 (stops at n6 border); s5 is 1
    expect(chains.length).toBe(4);
    const mainChain = chains.find((c) => c.parts.length === 3)!;
    expect(mainChain.parts.map((p) => p.segment.segmentId)).toEqual(['s0', 's1', 's2']);
    expect(mainChain.endNodeId).toBe('n3');

    const borderChain = chains.find((c) => c.parts.some((p) => p.segment.segmentId === 's3'))!;
    expect(borderChain.parts.map((p) => p.segment.segmentId)).toEqual(['s3', 's4']);
    expect(borderChain.endNodeId).toBe('n6');
  });

  it('samples stations every 2 m and keeps heading jumps <= 15 deg across sharp bends', () => {
    const nodes = new Map([
      ['a', { x: 0, z: 0 }],
      ['b', { x: 30, z: 0 }],
      ['c', { x: 30, z: 30 }], // 90 deg sharp bend
    ]);
    const segs = [makeSeg('s0', 'a', 'b'), makeSeg('s1', 'b', 'c')];
    const [chain] = buildRoadChains(segs, nodes);
    expect(chain).toBeDefined();

    const stations = sampleChainStations(chain!, nodes, 2, 6);
    expect(stations.length).toBeGreaterThanOrEqual(30);
    expect(stations[0]!.s).toBe(0);
    expect(stations[stations.length - 1]!.s).toBeCloseTo(60, 4);

    // Consecutive station spacing <= 2 m
    for (let i = 1; i < stations.length; i++) {
      const ds = stations[i]!.s - stations[i - 1]!.s;
      expect(ds).toBeGreaterThan(0);
      expect(ds).toBeLessThanOrEqual(2.01);

      const dot = stations[i - 1]!.tx * stations[i]!.tx + stations[i - 1]!.tz * stations[i]!.tz;
      const angleDeg = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      expect(angleDeg).toBeLessThanOrEqual(15);
    }
  });

  it('tapers width linearly over 20 m across a width change', () => {
    const nodes = new Map([
      ['a', { x: 0, z: 0 }],
      ['b', { x: 30, z: 0 }],
      ['c', { x: 60, z: 0 }],
    ]);
    const segs = [
      makeSeg('s0', 'a', 'b', { width: 6 }),
      makeSeg('s1', 'b', 'c', { width: 12 }),
    ];
    const [chain] = buildRoadChains(segs, nodes);
    expect(widthAtStation(chain!.parts, 10)).toBeCloseTo(6, 5);
    expect(widthAtStation(chain!.parts, 20)).toBeCloseTo(6, 5);
    expect(widthAtStation(chain!.parts, 30)).toBeCloseTo(9, 5); // midpoint of 6 -> 12
    expect(widthAtStation(chain!.parts, 40)).toBeCloseTo(12, 5);
    expect(widthAtStation(chain!.parts, 50)).toBeCloseTo(12, 5);
  });

  it('blends flyover ramp height smoothly into deck without step', () => {
    const len = 120;
    const deckY = 6;
    expect(blendFlyoverHeight(0, len, null, deckY)).toBeCloseTo(0, 5);
    expect(blendFlyoverHeight(len, len, null, deckY)).toBeCloseTo(deckY, 5);
    const prev = blendFlyoverHeight(len - 2, len, null, deckY);
    const grade = (deckY - prev) / 2;
    expect(grade).toBeLessThanOrEqual(0.06);
  });

  it('mohakhal flyover ramps have grade <= 6% and no height step', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const mohakhal = JSON.parse(
      fs.readFileSync(path.resolve('data/districts/mohakhal.json'), 'utf8')
    ) as {
      nodes: Array<{ nodeId: string; x: number; y?: number; z: number }>;
      segments: Array<{ segmentId: string; startNodeId: string; endNodeId: string; tags?: string[] }>;
    };
    const nodeMap = new Map(mohakhal.nodes.map((n) => [n.nodeId, n]));
    const rampSegs = mohakhal.segments.filter((s) => s.tags?.includes('ramp'));
    expect(rampSegs.length).toBeGreaterThanOrEqual(12);
    for (const seg of rampSegs) {
      const a = nodeMap.get(seg.startNodeId)!;
      const b = nodeMap.get(seg.endNodeId)!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const grade = Math.abs((b.y ?? 0) - (a.y ?? 0)) / len;
      expect(grade).toBeLessThanOrEqual(0.0605);
    }
  });

  it('keeps visual-kerb-to-collider gap <= 0.15m across all 574 chained bends in all 7 districts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const THREE = await import('three');
    const { RoadMeshBuilder, getRoadWidth, kerbEndTrim } = await import('../../../src/render/roadMesh');
    const districts = ['mirpara', 'fulgate', 'dhanbagh', 'mohakhal', 'gulbari', 'puranpara', 'motinagar'];
    const COS_5 = Math.cos((5 * Math.PI) / 180);

    let overallMaxGap = 0;
    let worstSpot = '';
    let totalBendsChecked = 0;

    for (const dId of districts) {
      const d = JSON.parse(fs.readFileSync(path.resolve(`data/districts/${dId}.json`), 'utf8'));
      const nodeMap = new Map<string, RoadNode>(d.nodes.map((n: RoadNode) => [n.nodeId, n]));

      // Find all chained degree-2 bends (> 5 deg, same roadType)
      const incident = new Map<string, RoadSegment[]>();
      for (const s of d.segments as RoadSegment[]) {
        if (s.roadType === 'flyover') continue;
        if (!incident.has(s.startNodeId)) incident.set(s.startNodeId, []);
        if (!incident.has(s.endNodeId)) incident.set(s.endNodeId, []);
        incident.get(s.startNodeId)!.push(s);
        incident.get(s.endNodeId)!.push(s);
      }

      const bendNodes: RoadNode[] = [];
      for (const [nid, segs] of incident) {
        if (segs.length !== 2) continue;
        const s0 = segs[0]!;
        const s1 = segs[1]!;
        if (s0.roadType !== s1.roadType || s0.district !== s1.district) continue;
        const center = nodeMap.get(nid)!;
        const other0 = nodeMap.get(s0.startNodeId === nid ? s0.endNodeId : s0.startNodeId)!;
        const other1 = nodeMap.get(s1.startNodeId === nid ? s1.endNodeId : s1.startNodeId)!;
        const v0x = center.x - other0.x;
        const v0z = center.z - other0.z;
        const v1x = other1.x - center.x;
        const v1z = other1.z - center.z;
        const l0 = Math.hypot(v0x, v0z);
        const l1 = Math.hypot(v1x, v1z);
        if (l0 < 0.1 || l1 < 0.1) continue;
        const dot = (v0x * v1x + v0z * v1z) / (l0 * l1);
        if (dot < COS_5) bendNodes.push(center);
      }
      totalBendsChecked += bendNodes.length;

      const builder = new RoadMeshBuilder();
      const res = builder.buildSegments(d.segments, nodeMap, dId);
      const boxes: Array<{ cx: number; cz: number; ux: number; uz: number; vx: number; vz: number; hx: number; hz: number }> = [];
      for (const seg of d.segments as RoadSegment[]) {
        const sN = nodeMap.get(seg.startNodeId)!;
        const eN = nodeMap.get(seg.endNodeId)!;
        const dx = eN.x - sN.x;
        const dz = eN.z - sN.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.1) continue;
        const ux = dx / len;
        const uz = dz / len;
        const nx = -uz;
        const nz = ux;
        const w = getRoadWidth(seg);
        for (const side of [-1, 1] as const) {
          const ts = kerbEndTrim(seg, true, d.segments, nodeMap, side);
          const te = kerbEndTrim(seg, false, d.segments, nodeMap, side);
          const kl = len - ts - te;
          if (kl <= 0.2) continue;
          const mid = (len + ts - te) / 2;
          boxes.push({
            cx: sN.x + ux * mid + side * nx * (w / 2 + 0.14),
            cz: sN.z + uz * mid + side * nz * (w / 2 + 0.14),
            ux,
            uz,
            vx: -uz,
            vz: ux,
            hx: kl / 2,
            hz: 0.14,
          });
        }
      }

      res.group.updateMatrixWorld(true);
      const v = new THREE.Vector3();
      for (const obj of res.colliders) {
        if (obj.name !== 'kerb') continue;
        const mesh = obj as unknown as {
          matrixWorld: import('three').Matrix4;
          geometry?: { attributes?: { position?: import('three').BufferAttribute } };
        };
        const pos = mesh.geometry?.attributes?.position;
        if (!pos) continue;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          if (v.y < 0.05 || v.y > 0.3) continue; // kerb vertices only
          let nearBend: RoadNode | null = null;
          for (const bn of bendNodes) {
            if (Math.hypot(v.x - bn.x, v.z - bn.z) <= 15) {
              nearBend = bn;
              break;
            }
          }
          if (!nearBend) continue;
          let best = Infinity;
          for (const b of boxes) {
            const rx = v.x - b.cx;
            const rz = v.z - b.cz;
            const pu = Math.abs(rx * b.ux + rz * b.uz) - b.hx;
            const pv = Math.abs(rx * b.vx + rz * b.vz) - b.hz;
            const dBox = Math.hypot(Math.max(pu, 0), Math.max(pv, 0));
            if (dBox < best) best = dBox;
          }
          if (best > overallMaxGap) {
            overallMaxGap = best;
            worstSpot = `${dId}:${nearBend.nodeId}`;
          }
        }
      }
    }

    console.log(`ALL_BENDS_KERB_GAP checked=${totalBendsChecked}, maxGap=${overallMaxGap.toFixed(4)}m at ${worstSpot}`);
    expect(totalBendsChecked).toBeGreaterThanOrEqual(570);
    expect(overallMaxGap).toBeLessThanOrEqual(0.15);
  });

  it('preserves exact counts of utility poles, wires, potholes/puddles, and speed bumps across all 7 districts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { RoadMeshBuilder, kerbEndTrim } = await import('../../../src/render/roadMesh');
    const districts = ['mirpara', 'fulgate', 'dhanbagh', 'mohakhal', 'gulbari', 'puranpara', 'motinagar'];

    let totalPoles = 0;
    let totalWires = 0;
    let totalPuddles = 0;
    let totalBumps = 0;
    let expectedPoles = 0;
    let expectedWires = 0;
    let expectedPuddles = 0;
    let expectedBumps = 0;

    for (const dId of districts) {
      const d = JSON.parse(fs.readFileSync(path.resolve(`data/districts/${dId}.json`), 'utf8'));
      const nodeMap = new Map<string, RoadNode>(d.nodes.map((n: RoadNode) => [n.nodeId, n]));
      const builder = new RoadMeshBuilder();
      const res = builder.buildSegments(d.segments, nodeMap, dId);

      for (const obj of res.group.children) {
        if (obj.name === 'utility_poles') totalPoles++;
        else if (obj.name === 'utility_wires') totalWires++;
        else if (obj.name === 'puddles') totalPuddles++;
        else if (obj.name === 'speed_bump') totalBumps++;
      }

      // Compute exact unchained (main) counts from segment definitions
      for (const seg of d.segments as RoadSegment[]) {
        const sN = nodeMap.get(seg.startNodeId);
        const eN = nodeMap.get(seg.endNodeId);
        if (!sN || !eN) continue;
        const horizLen = Math.hypot(eN.x - sN.x, eN.z - sN.z);
        if (horizLen < 0.1) continue;
        const isElevated = seg.roadType === 'flyover' || (sN.y ?? 0) > 0.1 || (eN.y ?? 0) > 0.1;
        if (isElevated) continue;

        if (seg.roadType === 'main' || seg.roadType === 'market') {
          const st = kerbEndTrim(seg, true, d.segments, nodeMap, -1);
          const et = kerbEndTrim(seg, false, d.segments, nodeMap, -1);
          const kl = horizLen - st - et;
          if (kl > 24 && Math.floor(kl / 32) >= 2) {
            expectedPoles++;
            expectedWires++;
          }
        }
        if (seg.surfaceCondition < 0.9) expectedPuddles++;
        if (seg.tags && (seg.tags.includes('speed_bump') || seg.tags.includes('school'))) expectedBumps++;
      }
    }

    console.log(
      `STREET_DETAILS poles=${totalPoles}/${expectedPoles} wires=${totalWires}/${expectedWires} puddles=${totalPuddles}/${expectedPuddles} bumps=${totalBumps}/${expectedBumps}`
    );
    expect(totalPoles).toBe(expectedPoles);
    expect(totalWires).toBe(expectedWires);
    expect(totalPuddles).toBe(expectedPuddles);
    expect(totalBumps).toBe(expectedBumps);
  });
});
