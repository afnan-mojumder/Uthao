import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { CityBuilder, cutoutBackdropGeometry } from '../../../src/render/CityBuilder';

describe('TerraPrinter Skyline Backdrop (CityBuilder)', () => {
  it('cuts out triangles whose centroids fall inside playable district bounds', () => {
    const geo = new THREE.BufferGeometry();
    // Triangle 0: inside playable bounds [0..600, 0..600] -> should be removed
    // Triangle 1: beyond playable bounds [800..820, -200..-180] -> should be kept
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

  it('adds zero physics colliders and supports low-quality visibility toggling', () => {
    const cb = new CityBuilder();
    expect(cb.colliders.length).toBe(0);
    expect(cb.staticBoxDescs.length).toBe(0);
    cb.setSkylineBackdropVisible(false);
    cb.setSkylineBackdropVisible(true);
    cb.dispose();
  });
});
