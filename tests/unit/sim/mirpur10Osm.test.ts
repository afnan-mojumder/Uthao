import { describe, it, expect } from 'vitest';
import mirpur10Data from '../../../data/osm/mirpur10.json';
import bnUi from '../../../data/dialogue/bn/ui.json';
import enUi from '../../../data/dialogue/en/ui.json';
import { DistrictSchema, type DistrictData } from '../../../src/sim/schemas';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';

function renderRoadWidth(seg: { divided: boolean; roadType: string }): number {
  if (seg.divided) return 14.0;
  switch (seg.roadType) {
    case 'flyover':
      return 12.0;
    case 'main':
      return 10.0;
    case 'residential':
    case 'service':
      return 8.0;
    case 'market':
      return 6.0;
    case 'alley':
      return 4.0;
    default:
      return 7.0;
  }
}

function obbOverlaps(
  ax: number,
  az: number,
  ahx: number,
  ahz: number,
  ayaw: number,
  bx: number,
  bz: number,
  bhx: number,
  bhz: number,
  byaw: number
): boolean {
  const aux = Math.cos(ayaw), auz = -Math.sin(ayaw), avx = Math.sin(ayaw), avz = Math.cos(ayaw);
  const bux = Math.cos(byaw), buz = -Math.sin(byaw), bvx = Math.sin(byaw), bvz = Math.cos(byaw);
  const dx = bx - ax;
  const dz = bz - az;
  const separated = (tx: number, tz: number) => {
    const dist = Math.abs(dx * tx + dz * tz);
    const rA = ahx * Math.abs(aux * tx + auz * tz) + ahz * Math.abs(avx * tx + avz * tz);
    const rB = bhx * Math.abs(bux * tx + buz * tz) + bhz * Math.abs(bvx * tx + bvz * tz);
    return dist >= rA + rB - 1e-4;
  };
  return !(
    separated(aux, auz) ||
    separated(avx, avz) ||
    separated(bux, buz) ||
    separated(bvx, bvz)
  );
}

describe('Mirpur-10 OSM dev test district', () => {
  it('validates against DistrictSchema and has >= 1 market road and 3-6 fictional POIs', () => {
    const parsed = DistrictSchema.parse(mirpur10Data);
    expect(parsed.districtId).toBe('mirpur10');

    const marketSegs = parsed.segments.filter((s) => s.roadType === 'market');
    expect(marketSegs.length).toBeGreaterThanOrEqual(1);

    expect(parsed.pois.length).toBeGreaterThanOrEqual(3);
    expect(parsed.pois.length).toBeLessThanOrEqual(6);

    const nodeIds = new Set(parsed.nodes.map((n) => n.nodeId));
    for (const poi of parsed.pois) {
      expect(nodeIds.has(poi.nodeId)).toBe(true);
      expect((bnUi as Record<string, string>)[poi.nameKey]).toBeTruthy();
      expect((enUi as Record<string, string>)[poi.nameKey]).toBeTruthy();
    }
  });

  it('has no building lot overlapping any road segment', () => {
    const parsed = DistrictSchema.parse(mirpur10Data);
    const nodeById = new Map(parsed.nodes.map((n) => [n.nodeId, n]));
    const roadObbs = parsed.segments.map((seg) => {
      const a = nodeById.get(seg.startNodeId)!;
      const b = nodeById.get(seg.endNodeId)!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      const yaw = Math.atan2(-dz, dx);
      return {
        cx: (a.x + b.x) / 2,
        cz: (a.z + b.z) / 2,
        halfX: len / 2,
        halfZ: renderRoadWidth(seg) / 2 + 0.6,
        yaw,
      };
    });

    for (const lot of parsed.lots) {
      for (const r of roadObbs) {
        const overlaps = obbOverlaps(
          lot.x,
          lot.z,
          lot.width / 2,
          lot.depth / 2,
          lot.facingHeading,
          r.cx,
          r.cz,
          r.halfX,
          r.halfZ,
          r.yaw
        );
        expect(overlaps).toBe(false);
      }
    }
  });

  it('connects all nodes in RoadNetwork so every road is drivable', () => {
    const parsed = DistrictSchema.parse(mirpur10Data);
    const net = RoadNetwork.fromDistricts([parsed as DistrictData]);
    expect(parsed.nodes.length).toBeGreaterThan(100);
    expect(parsed.segments.length).toBeGreaterThan(100);
    for (const seg of parsed.segments) {
      expect(seg.motorcycleAccessible).toBe(true);
    }
    for (const n of parsed.nodes) {
      expect(net.isMotorcycleNode(n.nodeId)).toBe(true);
    }
    // Verify routing works between POIs
    const firstPoi = parsed.pois[0]!;
    for (let i = 1; i < parsed.pois.length; i++) {
      const r = net.route(firstPoi.nodeId, parsed.pois[i]!.nodeId, { mode: 'motorcycle' });
      expect(r).not.toBeNull();
      expect(r!.nodeIds.length).toBeGreaterThan(0);
    }
  });
});
