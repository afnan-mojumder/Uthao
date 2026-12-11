import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import worldData from '../../../data/world.json';
import {
  CityBuilder,
  cutoutBackdropGeometry,
  extractWorldPositionsGeometry,
} from '../../../src/render/CityBuilder';

let cachedDocPromise: ReturnType<NodeIO['read']> | null = null;
function getRealBackdropDoc() {
  if (!cachedDocPromise) {
    cachedDocPromise = (async () => {
      await MeshoptDecoder.ready;
      const io = new NodeIO()
        .registerExtensions([EXTMeshoptCompression])
        .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
      return io.read('public/models/dhaka_backdrop.glb');
    })();
  }
  return cachedDocPromise;
}

describe('TerraPrinter Skyline Backdrop (CityBuilder)', () => {
  beforeAll(async () => {
    await getRealBackdropDoc();
  });
  it('cuts out triangles whose centroids fall inside playable district bounds', () => {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array([
      100, 0, 100,
      110, 0, 100,
      105, 20, 110,

      800, 0, -200,
      820, 0, -200,
      810, 35, -180,
    ]);
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const cut = cutoutBackdropGeometry(geo, [{ minX: 0, minZ: 0, maxX: 600, maxZ: 600 }], 12);
    const outPos = cut.getAttribute('position');
    expect(outPos.count).toBe(3);
    expect(outPos.getX(0)).toBe(800);
  });

  it('de-normalizes quantized Int16 attributes + node matrixWorld into Float32 world geometry', () => {
    const src = new THREE.BufferGeometry();
    // Normalized Int16 in [-1, 1] -> [32767, 0, -32767]
    const int16 = new Int16Array([32767, 0, 0, 0, 32767, 0, 0, 0, -32767]);
    src.setAttribute('position', new THREE.BufferAttribute(int16, 3, true));

    const mat = new THREE.Matrix4().compose(
      new THREE.Vector3(1000, 0, -500),
      new THREE.Quaternion(),
      new THREE.Vector3(7000, 100, 7000)
    );

    const worldGeo = extractWorldPositionsGeometry(src, mat);
    const pos = worldGeo.getAttribute('position');
    expect(pos.array).toBeInstanceOf(Float32Array);
    expect(pos.getX(0)).toBeCloseTo(8000, -1);
    expect(pos.getY(1)).toBeCloseTo(100, 0);
    expect(pos.getZ(2)).toBeCloseTo(-7500, -1);
  });

  it('loads real public/models/dhaka_backdrop.glb, keeps > 5000 tris outside playable bounds, and 0 inside', async () => {
    const doc = await getRealBackdropDoc();
    const boundsList = worldData.districts.map((d) => d.bounds);
    const margin = 12;

    let remainingTris = 0;
    const buildingYs: number[] = [];
    const waterYs: number[] = [];

    for (const node of doc.getRoot().listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      const isWater = node.getName().toLowerCase().includes('water');
      const t = node.getTranslation();
      const r = node.getRotation();
      const s = node.getScale();
      const mat = new THREE.Matrix4().compose(
        new THREE.Vector3(t[0], t[1], t[2]),
        new THREE.Quaternion(r[0], r[1], r[2], r[3]),
        new THREE.Vector3(s[0], s[1], s[2])
      );

      for (const prim of mesh.listPrimitives()) {
        const posAcc = prim.getAttribute('POSITION');
        if (!posAcc) continue;
        const posArr = posAcc.getArray();
        if (!posArr) continue;
        const srcGeo = new THREE.BufferGeometry();
        srcGeo.setAttribute(
          'position',
          new THREE.BufferAttribute(posArr as unknown as THREE.TypedArray, 3, posAcc.getNormalized())
        );
        const idxArr = prim.getIndices()?.getArray();
        if (idxArr) {
          srcGeo.setIndex(new THREE.BufferAttribute(idxArr as unknown as THREE.TypedArray, 1));
        }

        const worldGeo = extractWorldPositionsGeometry(srcGeo, mat);
        const cutGeo = cutoutBackdropGeometry(worldGeo, boundsList, margin);
        const outPos = cutGeo.getAttribute('position');
        const tris = Math.floor(outPos.count / 3);
        remainingTris += tris;

        for (let i = 0; i < outPos.count; i++) {
          const y = outPos.getY(i);
          if (isWater) waterYs.push(y);
          else buildingYs.push(y);
        }

        let insideCount = 0;
        for (let i = 0; i < tris; i++) {
          const cx = (outPos.getX(i * 3) + outPos.getX(i * 3 + 1) + outPos.getX(i * 3 + 2)) / 3;
          const cz = (outPos.getZ(i * 3) + outPos.getZ(i * 3 + 1) + outPos.getZ(i * 3 + 2)) / 3;
          for (const b of boundsList) {
            if (
              cx >= b.minX - margin &&
              cx <= b.maxX + margin &&
              cz >= b.minZ - margin &&
              cz <= b.maxZ + margin
            ) {
              insideCount++;
            }
          }
        }
        expect(insideCount).toBe(0);
      }
    }

    expect(remainingTris).toBeGreaterThan(5000);

    buildingYs.sort((a, b) => a - b);
    const p5BuildingY = buildingYs[Math.floor(0.05 * (buildingYs.length - 1))] ?? 999;
    expect(p5BuildingY).toBeLessThan(2);

    const maxWaterY = waterYs.length > 0 ? Math.max(...waterYs) : 0;
    expect(maxWaterY).toBeLessThan(1);
  });

  it('adds zero physics colliders and supports low-quality visibility toggling', () => {
    const cb = new CityBuilder();
    expect(cb.colliders.length).toBe(0);
    expect(cb.staticBoxDescs.length).toBe(0);
    cb.setSkylineBackdropVisible(false);
    cb.setSkylineBackdropVisible(true);
    cb.dispose();
  });
});
