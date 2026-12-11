import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BuildingLot } from '../sim/schemas';
import type { SignageAtlas } from './signage';
import { assetManager } from './assets';
import {
  getFacadeTexture,
  getWindowEmissiveTexture,
  scaleBoxUvs,
  FACADE_TILE_U_M,
  FACADE_TILE_V_M,
} from './textures';

export interface BuildingsBuildResult {
  group: THREE.Group;
  colliders: THREE.Object3D[];
  buildingCount: number;
}

const FACADE_COLORS = [
  0xd4c2a5, // Warm sand / buff
  0xb25e43, // Terracotta / brick
  0x8ba888, // Sage green
  0x7fa9a8, // Faded teal
  0xdec078, // Pale ochre
  0xa0a5a8, // Weathered concrete
  0xc5b9ab, // Dusty beige
];

const COMMERCIAL_GLB_IDS = [
  'building_commercial_a',
  'building_commercial_b',
  'building_commercial_c',
  'building_commercial_d',
] as const;

const TOWER_GLB_IDS = [
  'building_commercial_tower',
  'building_commercial_highrise',
] as const;

const RESIDENTIAL_GLB_IDS = [
  'building_residential_a',
  'building_residential_b',
  'building_residential_c',
  'building_residential_d',
] as const;

function sharedMat<T extends THREE.Material>(mat: T): T {
  mat.userData.shared = true;
  return mat;
}

function applyVertexColor(geo: THREE.BufferGeometry, colorHex: number): void {
  const pos = geo.getAttribute('position');
  if (!pos) return;
  const c = new THREE.Color(colorHex);
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

interface BoxSpec {
  sx: number;
  sy: number;
  sz: number;
  tx: number;
  ty: number;
  tz: number;
}

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_POS = UNIT_BOX.getAttribute('position').array as Float32Array;
const UNIT_NORM = UNIT_BOX.getAttribute('normal').array as Float32Array;
const UNIT_UV = UNIT_BOX.getAttribute('uv').array as Float32Array;
const UNIT_IDX = UNIT_BOX.getIndex()!.array as Uint16Array;

function buildMergedBoxes(boxes: BoxSpec[], colorHex?: number): THREE.BufferGeometry {
  const n = boxes.length;
  const vCount = n * 24;
  const iCount = n * 36;
  const pos = new Float32Array(vCount * 3);
  const norm = new Float32Array(vCount * 3);
  const uv = new Float32Array(vCount * 2);
  const idx = new Uint16Array(iCount);
  let colors: Float32Array | null = null;
  let cr = 0, cg = 0, cb = 0;
  if (colorHex !== undefined) {
    colors = new Float32Array(vCount * 3);
    const c = new THREE.Color(colorHex);
    cr = c.r; cg = c.g; cb = c.b;
  }

  for (let b = 0; b < n; b++) {
    const { sx, sy, sz, tx, ty, tz } = boxes[b]!;
    const vBase = b * 24;
    const pBase = vBase * 3;
    const uBase = vBase * 2;
    for (let v = 0; v < 24; v++) {
      const i3 = v * 3;
      const o3 = pBase + i3;
      pos[o3] = UNIT_POS[i3]! * sx + tx;
      pos[o3 + 1] = UNIT_POS[i3 + 1]! * sy + ty;
      pos[o3 + 2] = UNIT_POS[i3 + 2]! * sz + tz;
      norm[o3] = UNIT_NORM[i3]!;
      norm[o3 + 1] = UNIT_NORM[i3 + 1]!;
      norm[o3 + 2] = UNIT_NORM[i3 + 2]!;
      if (colors) {
        colors[o3] = cr;
        colors[o3 + 1] = cg;
        colors[o3 + 2] = cb;
      }
      const i2 = v * 2;
      const o2 = uBase + i2;
      uv[o2] = UNIT_UV[i2]!;
      uv[o2 + 1] = UNIT_UV[i2 + 1]!;
    }
    const iBase = b * 36;
    for (let k = 0; k < 36; k++) {
      idx[iBase + k] = UNIT_IDX[k]! + vBase;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (colors) geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

export class BuildingBuilder {
  private signageAtlas?: SignageAtlas;

  // Shared reusable materials (tagged userData.shared = true so district unload never disposes them)
  private facadeMat: THREE.MeshStandardMaterial;
  private windowMat: THREE.MeshStandardMaterial;
  private detailMat: THREE.MeshStandardMaterial;
  private colliderMat: THREE.MeshBasicMaterial;
  private canonicalPackMaterials: Map<string, THREE.Material>;

  constructor(
    signageAtlas?: SignageAtlas,
    canonicalPackMaterials?: Map<string, THREE.Material>
  ) {
    this.signageAtlas = signageAtlas;
    this.canonicalPackMaterials = canonicalPackMaterials ?? new Map<string, THREE.Material>();

    const facadeTex = getFacadeTexture();
    this.facadeMat = sharedMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        ...(facadeTex ? { map: facadeTex } : {}),
        roughness: 0.85,
        metalness: 0.05,
      })
    );

    const winEmissiveTex = getWindowEmissiveTexture();
    this.windowMat = sharedMat(
      new THREE.MeshStandardMaterial({
        color: 0x1f2937, // Tinted glass
        roughness: 0.15,
        metalness: 0.75,
        emissive: 0xffd27d,
        ...(winEmissiveTex ? { emissiveMap: winEmissiveTex } : {}),
        emissiveIntensity: 0,
      })
    );

    this.detailMat = sharedMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.65,
        metalness: 0.25,
      })
    );

    this.colliderMat = sharedMat(new THREE.MeshBasicMaterial({ visible: false }));
  }

  dispose(): void {
    this.facadeMat.dispose();
    this.windowMat.dispose();
    this.detailMat.dispose();
    this.colliderMat.dispose();
  }

  /** Controls warm lit window intensity at dusk/night (0 = off, 1 = full night). */
  setNightGlow(glow01: number): void {
    this.windowMat.emissiveIntensity = Math.max(0, Math.min(1, glow01)) * 1.2;
  }

  private resolvePackMaterial(
    modelId: string,
    rawMaterial: THREE.Material | THREE.Material[]
  ): THREE.Material | THREE.Material[] {
    if (Array.isArray(rawMaterial)) {
      for (const m of rawMaterial) m.userData.shared = true;
      return rawMaterial;
    }
    rawMaterial.userData.shared = true;

    const entry = assetManager.getEntry(modelId);
    const stdMat = rawMaterial as THREE.MeshStandardMaterial;
    if (entry?.pack && rawMaterial.name === 'colormap' && stdMat.map) {
      const key = `${entry.pack}|${stdMat.map.image ? 'tex' : 'notex'}`;
      const existing = this.canonicalPackMaterials.get(key);
      if (existing) {
        return existing;
      }
      this.canonicalPackMaterials.set(key, rawMaterial);
    }
    return rawMaterial;
  }

  private pickModelId(lot: BuildingLot, hash: number): string | null {
    if (lot.zone === 'commercial' || lot.zone === 'civic') {
      if (lot.width >= 13 && lot.depth >= 12 && hash % 4 === 0) {
        return TOWER_GLB_IDS[hash % TOWER_GLB_IDS.length]!;
      }
      return COMMERCIAL_GLB_IDS[hash % COMMERCIAL_GLB_IDS.length]!;
    }
    if (lot.zone === 'residential') {
      return RESIDENTIAL_GLB_IDS[hash % RESIDENTIAL_GLB_IDS.length]!;
    }
    if (lot.zone === 'market' && hash % 3 === 1) {
      return COMMERCIAL_GLB_IDS[hash % COMMERCIAL_GLB_IDS.length]!;
    }
    return null;
  }

  build(lots: BuildingLot[]): BuildingsBuildResult {
    const group = new THREE.Group();
    group.name = 'district_buildings';
    const colliders: THREE.Object3D[] = [];

    const signKeys = this.signageAtlas?.signKeys ?? [];
    let signIndex = 0;

    for (let i = 0; i < lots.length; i++) {
      const lot = lots[i]!;
      const buildingGroup = new THREE.Group();
      buildingGroup.position.set(lot.x, 0, lot.z);
      // lot.facingHeading already rotates local +Z toward the adjacent street
      buildingGroup.rotation.y = lot.facingHeading;

      const hash = Math.abs(Math.floor(lot.x * 13 + lot.z * 7));
      const storeys = 4 + (hash % 5);
      const storeyHeight = 3.2;
      const totalHeight = storeys * storeyHeight;
      const width = lot.width * 0.94;
      const depth = lot.depth * 0.94;

      let colliderHeight = totalHeight;
      let builtWithGlb = false;

      // Blend ~50% Kenney GLB commercial/suburban buildings (on odd indices when preloaded)
      // with Dhaka modular apartment blocks
      if (i % 2 === 1) {
        const modelId = this.pickModelId(lot, hash + i);
        const proto = modelId ? assetManager.getInstancedPrototype(modelId) : null;
        if (modelId && proto) {
          proto.geometry.userData.shared = true;
          if (!proto.geometry.boundingBox) {
            proto.geometry.computeBoundingBox();
          }
          const bb = proto.geometry.boundingBox!;
          const protoW = Math.max(bb.max.x - bb.min.x, 0.5);
          const protoH = Math.max(bb.max.y - bb.min.y, 0.5);
          const protoD = Math.max(bb.max.z - bb.min.z, 0.5);

          const fitXZ = Math.min(width / protoW, depth / protoD);
          const fitY = Math.min(Math.max(fitXZ, 0.85), Math.max(fitXZ * 1.15, totalHeight / protoH));
          const mat = this.resolvePackMaterial(modelId, proto.material);
          const glbMesh = new THREE.Mesh(proto.geometry, mat);
          glbMesh.name = `kenney_building_${modelId}`;
          // Kenney building GLBs have their front entrance along -Z; flip PI so front faces +Z (road)
          glbMesh.rotation.y = Math.PI;
          glbMesh.scale.set(fitXZ, fitY, fitXZ);
          glbMesh.position.y = -bb.min.y * fitY;
          // GLB buildings stay receiveShadow-only so each unique GLB material does not
          // add an extra shadow-pass draw call inside the near-shadow ring.
          glbMesh.castShadow = false;
          glbMesh.receiveShadow = true;
          buildingGroup.add(glbMesh);

          const scaledH = protoH * fitY;
          const scaledD = protoD * fitXZ;
          colliderHeight = scaledH;

          // Add Bengali/English Dhaka shop signboard on commercial & market GLBs facing the street
          if (
            (lot.zone === 'commercial' || lot.zone === 'market') &&
            this.signageAtlas &&
            signKeys.length > 0
          ) {
            const signKey = signKeys[signIndex % signKeys.length]!;
            signIndex++;
            const signMesh = this.signageAtlas.createSignboardMesh(
              signKey,
              Math.min(width * 0.65, 4.2),
              0.75,
              0.08
            );
            signMesh.castShadow = false;
            signMesh.position.set(0, 2.8, scaledD / 2 + 0.08);
            buildingGroup.add(signMesh);
          }

          builtWithGlb = true;
        }
      }

      if (!builtWithGlb) {
        const colorHex = FACADE_COLORS[(i + Math.floor(Math.abs(lot.x))) % FACADE_COLORS.length]!;

        // 1. Main building block with world-meter UV scaling and vertex tint color
        const mainGeo = new THREE.BoxGeometry(width, totalHeight, depth);
        scaleBoxUvs(mainGeo, width, totalHeight, depth, FACADE_TILE_U_M, FACADE_TILE_V_M);
        applyVertexColor(mainGeo, colorHex);
        const mainMesh = new THREE.Mesh(mainGeo, this.facadeMat);
        mainMesh.position.y = totalHeight / 2;
        mainMesh.castShadow = true;
        mainMesh.receiveShadow = true;
        buildingGroup.add(mainMesh);

        // Collect sub-boxes for fast direct-buffer merging by material
        const parapetBoxes: BoxSpec[] = [];
        const tankGeos: THREE.BufferGeometry[] = [];
        const grillBoxes: BoxSpec[] = [];
        const winBoxes: BoxSpec[] = [];
        const shutterBoxes: BoxSpec[] = [];

        // 2. Rooftop parapet walls
        const parapetHeight = 0.8;
        parapetBoxes.push({ sx: width + 0.1, sy: parapetHeight, sz: depth + 0.1, tx: 0, ty: totalHeight + parapetHeight / 2, tz: 0 });

        // 3. Rooftop water tanks (1 or 2 Gazi tanks per building)
        const numTanks = 1 + (i % 2);
        for (let t = 0; t < numTanks; t++) {
          const tankGeo = new THREE.CylinderGeometry(0.65, 0.65, 1.3, 12);
          const offsetX = (t === 0 ? -1 : 1) * (width * 0.22);
          const offsetZ = (t % 2 === 0 ? -1 : 1) * (depth * 0.2);
          tankGeo.translate(offsetX, totalHeight + 0.65 + parapetHeight, offsetZ);
          tankGeos.push(tankGeo);
        }

        // 4. Balconies with metal security grills & side-wall windows (storeys 2 to top)
        const facadeVariant = hash % 3;
        const balconyWidth = facadeVariant === 1 ? width * 0.52 : width * 0.35;
        const balconyDepth = 0.9;
        const balconyHeight = 0.2;
        const sideWinDepth = Math.min(2.4, depth * 0.28);

        for (let s = 1; s < storeys; s++) {
          const floorY = s * storeyHeight;

          if (facadeVariant === 1) {
            parapetBoxes.push({ sx: balconyWidth, sy: balconyHeight, sz: balconyDepth, tx: 0, ty: floorY, tz: depth / 2 + balconyDepth / 2 });
            grillBoxes.push({ sx: balconyWidth, sy: 0.9, sz: 0.05, tx: 0, ty: floorY + 0.5, tz: depth / 2 + balconyDepth });
            winBoxes.push({ sx: balconyWidth * 0.85, sy: 1.4, sz: 0.05, tx: 0, ty: floorY + 1.2, tz: depth / 2 + 0.02 });
          } else {
            parapetBoxes.push({ sx: balconyWidth, sy: balconyHeight, sz: balconyDepth, tx: -width * 0.25, ty: floorY, tz: depth / 2 + balconyDepth / 2 });
            parapetBoxes.push({ sx: balconyWidth, sy: balconyHeight, sz: balconyDepth, tx: width * 0.25, ty: floorY, tz: depth / 2 + balconyDepth / 2 });
            grillBoxes.push({ sx: balconyWidth, sy: 0.9, sz: 0.05, tx: -width * 0.25, ty: floorY + 0.5, tz: depth / 2 + balconyDepth });
            grillBoxes.push({ sx: balconyWidth, sy: 0.9, sz: 0.05, tx: width * 0.25, ty: floorY + 0.5, tz: depth / 2 + balconyDepth });
            winBoxes.push({ sx: balconyWidth * 0.8, sy: 1.4, sz: 0.05, tx: -width * 0.25, ty: floorY + 1.2, tz: depth / 2 + 0.02 });
            winBoxes.push({ sx: balconyWidth * 0.8, sy: 1.4, sz: 0.05, tx: width * 0.25, ty: floorY + 1.2, tz: depth / 2 + 0.02 });
          }

          // Side elevation windows (±X) so corner views never see blank walls
          for (const xSide of [-1, 1] as const) {
            winBoxes.push({ sx: 0.05, sy: 1.35, sz: sideWinDepth, tx: xSide * (width / 2 + 0.02), ty: floorY + 1.2, tz: 0 });
          }
        }

        // 5. Ground-floor shops for commercial/market zones or select lots
        if (lot.zone === 'commercial' || lot.zone === 'market' || i % 2 === 0) {
          const shopWidth = width * 0.42;
          const shutterHeight = 2.4;

          shutterBoxes.push({ sx: shopWidth, sy: shutterHeight, sz: 0.1, tx: -width * 0.25, ty: shutterHeight / 2, tz: depth / 2 + 0.05 });
          shutterBoxes.push({ sx: shopWidth, sy: shutterHeight, sz: 0.1, tx: width * 0.25, ty: shutterHeight / 2, tz: depth / 2 + 0.05 });

          if (this.signageAtlas && signKeys.length > 0) {
            const signKey = signKeys[signIndex % signKeys.length]!;
            signIndex++;
            const signMesh = this.signageAtlas.createSignboardMesh(
              signKey,
              shopWidth * 1.1,
              0.75,
              0.08
            );
            signMesh.castShadow = false;
            signMesh.position.set(
              -width * 0.25,
              shutterHeight + 0.42,
              depth / 2 + 0.12
            );
            buildingGroup.add(signMesh);
          }
        }

        const addBoxMesh = (
          boxes: BoxSpec[],
          mat: THREE.Material,
          colorHex?: number
        ) => {
          if (boxes.length === 0) return;
          const mesh = new THREE.Mesh(buildMergedBoxes(boxes, colorHex), mat);
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          buildingGroup.add(mesh);
        };

        const addMergedMesh = (
          geos: THREE.BufferGeometry[],
          mat: THREE.Material,
          colorHex?: number
        ) => {
          if (geos.length === 0) return;
          const merged = geos.length === 1 ? geos[0]! : mergeGeometries(geos, false);
          if (geos.length > 1) {
            for (const g of geos) g.dispose();
          }
          if (merged) {
            if (colorHex !== undefined) {
              applyVertexColor(merged, colorHex);
            }
            const mesh = new THREE.Mesh(merged, mat);
            mesh.castShadow = false;
            mesh.receiveShadow = true;
            buildingGroup.add(mesh);
          }
        };

        addBoxMesh(parapetBoxes, this.detailMat, 0x64748b);
        addMergedMesh(tankGeos, this.detailMat, 0x14532d);
        addBoxMesh(grillBoxes, this.detailMat, 0x111827);
        addBoxMesh(winBoxes, this.windowMat);
        addBoxMesh(shutterBoxes, this.detailMat, 0x334155);
      }

      group.add(buildingGroup);

      // Collider for physics and camera anti-clip
      const colliderGeo = new THREE.BoxGeometry(width, colliderHeight, depth);
      const colliderMesh = new THREE.Mesh(colliderGeo, this.colliderMat);
      colliderMesh.position.set(lot.x, colliderHeight / 2, lot.z);
      colliderMesh.rotation.y = lot.facingHeading;
      colliders.push(colliderMesh);
    }

    return {
      group,
      colliders,
      buildingCount: lots.length,
    };
  }
}
