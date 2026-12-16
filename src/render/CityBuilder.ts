import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { DistrictId, RoadNode, RoadSegment } from '../core/types';
import type { DistrictData, WorldData } from '../sim/schemas';
import type { PhysicsWorld, StaticBoxHandle } from '../physics/PhysicsWorld';
import type { SignalController } from '../sim/traffic/signals';
import { SignageAtlas } from './signage';
import { RoadMeshBuilder, getRoadWidth, kerbEndTrim, type RoadSliceContext } from './roadMesh';
export { kerbEndTrim };
import { BuildingBuilder } from './buildings';
import { assetManager } from './assets';
import {
  createTeaStallMesh,
  createFuelCanopyMesh,
  createGarageShutterMesh,
  createFootbridgeMesh,
  createTrafficSignalPole,
  syncTrafficSignalVisual,
  createStreetlightFallback,
  createTreeFallback,
  type TrafficSignalVisual,
} from './props';
import {
  LodManager,
  distanceToDistrictBounds,
  districtsToLoad,
  districtsToUnload,
  createDistrictSilhouette,
  createWorldHorizonSkyline,
  disposeHierarchy,
  type DistrictBounds,
} from './lod';

export interface CityBuilderOptions {
  signageAtlas?: SignageAtlas;
  chunkSize?: number;
}

const _backdropNorm = new THREE.Vector3();
const _backdropNormalMatrix = new THREE.Matrix3();
const _backdropBaseBuildingColor = new THREE.Color(0x526071);
const _backdropBaseWaterColor = new THREE.Color(0x1e40af);

/**
 * Extracts a BufferGeometry's positions into a Float32BufferAttribute by reading via
 * `getX/getY/getZ` (which de-normalizes Int16 quantized glTF attributes) and applying
 * `matrixWorld`. Never mutates an Int16 attribute directly with `applyMatrix4`.
 */
export function extractWorldPositionsGeometry(
  srcGeo: THREE.BufferGeometry,
  matrixWorld: THREE.Matrix4
): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  const posAttr = srcGeo.getAttribute('position');
  if (!posAttr) return out;

  const count = posAttr.count;
  const worldPos = new Float32Array(count * 3);
  const e = matrixWorld.elements;
  const e0 = e[0], e1 = e[1], e2 = e[2];
  const e4 = e[4], e5 = e[5], e6 = e[6];
  const e8 = e[8], e9 = e[9], e10 = e[10];
  const e12 = e[12], e13 = e[13], e14 = e[14];
  const e3 = e[3], e7 = e[7], e11 = e[11], e15 = e[15];
  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const w = 1 / (e3 * x + e7 * y + e11 * z + e15);
    const o = i * 3;
    worldPos[o] = (e0 * x + e4 * y + e8 * z + e12) * w;
    worldPos[o + 1] = (e1 * x + e5 * y + e9 * z + e13) * w;
    worldPos[o + 2] = (e2 * x + e6 * y + e10 * z + e14) * w;
  }
  out.setAttribute('position', new THREE.Float32BufferAttribute(worldPos, 3));

  const normAttr = srcGeo.getAttribute('normal');
  if (normAttr) {
    _backdropNormalMatrix.getNormalMatrix(matrixWorld);
    const worldNorm = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      _backdropNorm
        .set(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i))
        .applyMatrix3(_backdropNormalMatrix)
        .normalize();
      worldNorm[i * 3] = _backdropNorm.x;
      worldNorm[i * 3 + 1] = _backdropNorm.y;
      worldNorm[i * 3 + 2] = _backdropNorm.z;
    }
    out.setAttribute('normal', new THREE.Float32BufferAttribute(worldNorm, 3));
  }

  const index = srcGeo.getIndex();
  if (index) {
    out.setIndex(index.clone());
  }
  return out;
}

/**
 * Cuts out any triangles from a skyline backdrop geometry whose XZ centroid
 * falls inside any playable district's bounds (plus `margin` metres), so the
 * distant TerraPrinter skyline never overlaps real playable roads.
 */
export function cutoutBackdropGeometry(
  geometry: THREE.BufferGeometry,
  boundsList: readonly DistrictBounds[],
  margin = 12
): THREE.BufferGeometry {
  if (boundsList.length === 0) return geometry;
  const posAttr = geometry.getAttribute('position');
  if (!posAttr) return geometry;

  const normAttr = geometry.getAttribute('normal');
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);

  const isInsidePlayable = (x: number, z: number): boolean => {
    for (let i = 0; i < boundsList.length; i++) {
      const b = boundsList[i]!;
      if (
        x >= b.minX - margin &&
        x <= b.maxX + margin &&
        z >= b.minZ - margin &&
        z <= b.maxZ + margin
      ) {
        return true;
      }
    }
    return false;
  };

  const keptPos = new Float32Array(triCount * 9);
  const keptNorm = new Float32Array(triCount * 9);
  let w = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    const x0 = posAttr.getX(i0), y0 = posAttr.getY(i0), z0 = posAttr.getZ(i0);
    const x1 = posAttr.getX(i1), y1 = posAttr.getY(i1), z1 = posAttr.getZ(i1);
    const x2 = posAttr.getX(i2), y2 = posAttr.getY(i2), z2 = posAttr.getZ(i2);

    const cx = (x0 + x1 + x2) / 3;
    const cz = (z0 + z1 + z2) / 3;
    if (isInsidePlayable(cx, cz)) continue;

    keptPos[w] = x0; keptPos[w + 1] = y0; keptPos[w + 2] = z0;
    keptPos[w + 3] = x1; keptPos[w + 4] = y1; keptPos[w + 5] = z1;
    keptPos[w + 6] = x2; keptPos[w + 7] = y2; keptPos[w + 8] = z2;
    if (normAttr) {
      keptNorm[w] = normAttr.getX(i0); keptNorm[w + 1] = normAttr.getY(i0); keptNorm[w + 2] = normAttr.getZ(i0);
      keptNorm[w + 3] = normAttr.getX(i1); keptNorm[w + 4] = normAttr.getY(i1); keptNorm[w + 5] = normAttr.getZ(i1);
      keptNorm[w + 6] = normAttr.getX(i2); keptNorm[w + 7] = normAttr.getY(i2); keptNorm[w + 8] = normAttr.getZ(i2);
    } else {
      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      keptNorm[w] = nx; keptNorm[w + 1] = ny; keptNorm[w + 2] = nz;
      keptNorm[w + 3] = nx; keptNorm[w + 4] = ny; keptNorm[w + 5] = nz;
      keptNorm[w + 6] = nx; keptNorm[w + 7] = ny; keptNorm[w + 8] = nz;
    }
    w += 9;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(keptPos.subarray(0, w), 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(keptNorm.subarray(0, w), 3));
  out.computeBoundingSphere();
  return out;
}

export interface StaticBoxDesc {
  x: number;
  y: number;
  z: number;
  halfX: number;
  halfY: number;
  halfZ: number;
  yaw: number;
}

interface PositionedObj {
  obj: THREE.Object3D;
  x: number;
  z: number;
}

const DEFAULT_QUADRANT_SIZE = 300;
const ROAD_SLICE_BATCH = 24;

interface BuildDistrictTask {
  districtId: DistrictId;
  district: DistrictData;
  physicsWorld?: PhysicsWorld;
  stage: 'roads' | 'lots' | 'lot_colliders' | 'kerb_colliders' | 'props' | 'finalize';
  roadSliceCtx?: RoadSliceContext;
  lotIndex: number;
  lotColliderIndex: number;
  kerbIndex: number;
  roadColliders: THREE.Object3D[];
  buildingColliders: THREE.Object3D[];
  roadMeshes: PositionedObj[];
  roadLines: PositionedObj[];
  buildingGroups: PositionedObj[];
  batchedPropGroups: PositionedObj[];
  chunkObjects: PositionedObj[];
  physicsColliders: StaticBoxHandle[];
  staticBoxDescs: StaticBoxDesc[];
  signalVisuals: TrafficSignalVisual[];
}

interface CachedBackdropEntry {
  name: string;
  isWater: boolean;
  geometry: THREE.BufferGeometry;
}

const skylineBackdropCache = new Map<string, Promise<CachedBackdropEntry[]>>();

export class CityBuilder {
  readonly signageAtlas: SignageAtlas;
  readonly roadBuilder: RoadMeshBuilder;
  readonly buildingBuilder: BuildingBuilder;
  readonly lodManager: LodManager;
  readonly root: THREE.Group;
  readonly roadGroup: THREE.Group;
  readonly silhouetteGroup: THREE.Group;
  readonly colliders: THREE.Object3D[] = [];
  readonly staticBoxDescs: StaticBoxDesc[] = [];

  readonly loadedDistricts: Set<DistrictId> = new Set();
  readonly districtChunkObjects: Map<DistrictId, PositionedObj[]> = new Map();
  readonly districtRoadGroups: Map<DistrictId, { bounds: DistrictBounds; group: THREE.Group }> = new Map();
  readonly districtColliders: Map<DistrictId, THREE.Object3D[]> = new Map();
  readonly districtPhysicsColliders: Map<DistrictId, StaticBoxHandle[]> = new Map();
  readonly districtStaticBoxDescs: Map<DistrictId, StaticBoxDesc[]> = new Map();
  readonly districtSignalVisuals: Map<DistrictId, TrafficSignalVisual[]> = new Map();
  readonly silhouettes: Map<DistrictId, THREE.Object3D> = new Map();
  readonly buildQueue: BuildDistrictTask[] = [];

  private readonly signalVisuals: TrafficSignalVisual[] = [];
  private readonly connectorObjects: PositionedObj[] = [];
  private readonly connectorColliders: THREE.Object3D[] = [];
  private readonly connectorPhysicsColliders: StaticBoxHandle[] = [];
  private readonly canonicalPropMaterials: Map<string, THREE.Material> = new Map();

  private worldData?: WorldData;
  private districtProvider?: (id: DistrictId) => DistrictData | undefined;
  private physicsWorld?: PhysicsWorld;
  private worldNodesMap: Map<string, RoadNode> = new Map();
  private allWorldSegments: RoadSegment[] = [];
  private horizonSkyline?: THREE.Object3D;
  private skylineBackdrop?: THREE.Object3D;
  private skylineBackdropVisible = true;
  private glbBuildingsBuilt = 0;
  private glbPropsBuilt = 0;

  getGlbStats(): { buildings: number; props: number } {
    return { buildings: this.glbBuildingsBuilt, props: this.glbPropsBuilt };
  }
  private backdropBuildingMat?: THREE.MeshLambertMaterial;
  private backdropWaterMat?: THREE.MeshLambertMaterial;

  constructor(opts: CityBuilderOptions = {}) {
    this.signageAtlas = opts.signageAtlas ?? new SignageAtlas();
    this.roadBuilder = new RoadMeshBuilder();
    this.buildingBuilder = new BuildingBuilder(this.signageAtlas, this.canonicalPropMaterials);
    this.lodManager = new LodManager(opts.chunkSize ?? DEFAULT_QUADRANT_SIZE);

    this.root = new THREE.Group();
    this.root.name = 'city_builder_root';

    this.silhouetteGroup = new THREE.Group();
    this.silhouetteGroup.name = 'city_silhouettes';
    this.root.add(this.silhouetteGroup);

    this.roadGroup = new THREE.Group();
    this.roadGroup.name = 'city_district_roads';
    this.root.add(this.roadGroup);

    this.root.add(this.lodManager.root);
  }

  /**
   * Initializes multi-district streaming across the 7 Dhaka districts.
   * Generates low-poly skyline silhouettes for all districts in the world,
   * builds world border connector roads + colliders, and kicks off streaming
   * around the initial player position.
   */
  initWorldStreaming(
    world: WorldData,
    districtProvider: (id: DistrictId) => DistrictData | undefined,
    physicsWorld?: PhysicsWorld,
    initialPos: { x: number; z: number } = { x: 300, z: 300 }
  ): void {
    this.worldData = world;
    this.districtProvider = districtProvider;
    this.physicsWorld = physicsWorld;
    this.worldNodesMap.clear();
    this.allWorldSegments = [];

    for (const dRef of world.districts) {
      const dId = dRef.districtId;
      const district = districtProvider(dId);
      if (district) {
        const sil = createDistrictSilhouette(district);
        sil.visible = true;
        this.silhouettes.set(dId, sil);
        this.silhouetteGroup.add(sil);

        for (const n of district.nodes) {
          this.worldNodesMap.set(n.nodeId, n);
        }
        this.allWorldSegments.push(...district.segments);
      }
    }

    if (world.connectors && world.connectors.length > 0) {
      this.allWorldSegments.push(...world.connectors);
      this.buildConnectors(world.connectors, this.worldNodesMap, physicsWorld, this.allWorldSegments);
    }

    if (this.horizonSkyline) {
      this.root.remove(this.horizonSkyline);
      disposeHierarchy(this.horizonSkyline);
    }
    this.horizonSkyline = createWorldHorizonSkyline(world);
    this.root.add(this.horizonSkyline);

    void this.loadSkylineBackdrop(world.districts.map((d) => d.bounds));

    // Trigger initial load around starting position with enough initial budget to prepare starting district
    this.update(initialPos, 250, 20);
  }

  /**
   * Toggles visibility of the distant TerraPrinter skyline backdrop (hidden on 'low' quality).
   */
  setSkylineBackdropVisible(visible: boolean): void {
    this.skylineBackdropVisible = visible;
    if (this.skylineBackdrop) {
      this.skylineBackdrop.visible = visible;
    }
  }

  /**
   * Updates the skyline backdrop's hazy tint to blend with the current sky horizon colour
   * and time of day (darker at night).
   */
  updateSkylineAtmosphere(horizonColor: THREE.Color, night01: number): void {
    if (this.backdropBuildingMat) {
      this.backdropBuildingMat.color
        .copy(_backdropBaseBuildingColor)
        .lerp(horizonColor, 0.55)
        .multiplyScalar(1 - night01 * 0.45);
    }
    if (this.backdropWaterMat) {
      this.backdropWaterMat.color
        .copy(_backdropBaseWaterColor)
        .lerp(horizonColor, 0.35)
        .multiplyScalar(1 - night01 * 0.5);
    }
  }

  /**
   * Returns whether the skyline backdrop is loaded, visible, and its live mesh/triangle counts.
   */
  getSkylineBackdropStats(): {
    loaded: boolean;
    visible: boolean;
    meshes: number;
    triangles: number;
  } {
    if (!this.skylineBackdrop) {
      return { loaded: false, visible: false, meshes: 0, triangles: 0 };
    }
    let meshes = 0;
    let triangles = 0;
    this.skylineBackdrop.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const geo = obj.geometry as THREE.BufferGeometry;
        const pos = geo.getAttribute('position');
        const idx = geo.getIndex();
        const tris = idx ? Math.floor(idx.count / 3) : pos ? Math.floor(pos.count / 3) : 0;
        if (tris > 0) {
          meshes++;
          triangles += tris;
        }
      }
    });
    return {
      loaded: true,
      visible: this.skylineBackdrop.visible,
      meshes,
      triangles,
    };
  }

  /**
   * Loads `/models/dhaka_backdrop.glb` as a distant low-detail skyline beyond playable districts.
   * De-normalizes quantized Int16 attributes into Float32 world space, cuts out playable district
   * bounds so it never overlaps real roads, and places meshes on layer 1 for the distant pass.
   */
  async loadSkylineBackdrop(cutoutBounds: readonly DistrictBounds[]): Promise<void> {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
    const loader = assetManager.getLoader();
    if (!loader) return;

    try {
      const cacheKey = cutoutBounds
        .map((b) => `${b.minX},${b.minZ},${b.maxX},${b.maxZ}`)
        .join('|');
      let pending = skylineBackdropCache.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          const gltf = await loader.loadAsync('/models/dhaka_backdrop.glb');
          gltf.scene.updateMatrixWorld(true);
          const entries: CachedBackdropEntry[] = [];
          gltf.scene.traverse((child) => {
            if (!(child instanceof THREE.Mesh)) return;
            const srcGeo = child.geometry as THREE.BufferGeometry;
            const worldGeo = extractWorldPositionsGeometry(srcGeo, child.matrixWorld);
            const cutGeo = cutoutBackdropGeometry(worldGeo, cutoutBounds, 12);
            srcGeo.dispose();
            if (cutGeo !== worldGeo) {
              worldGeo.dispose();
            }
            entries.push({
              name: child.name ? `backdrop_${child.name}` : 'backdrop_mesh',
              isWater: child.name.toLowerCase().includes('water'),
              geometry: cutGeo,
            });
          });
          return entries;
        })();
        skylineBackdropCache.set(cacheKey, pending);
      }

      const entries = await pending;

      const group = new THREE.Group();
      group.name = 'dhaka_skyline_backdrop';
      group.visible = this.skylineBackdropVisible;

      this.backdropBuildingMat = new THREE.MeshLambertMaterial({
        color: _backdropBaseBuildingColor.clone(),
        flatShading: true,
        fog: false,
      });
      this.backdropWaterMat = new THREE.MeshLambertMaterial({
        color: _backdropBaseWaterColor.clone(),
        flatShading: true,
        fog: false,
      });

      for (const entry of entries) {
        const mesh = new THREE.Mesh(
          entry.geometry.clone(),
          entry.isWater ? this.backdropWaterMat : this.backdropBuildingMat
        );
        mesh.name = entry.name;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;
        mesh.layers.set(1);
        group.add(mesh);
      }

      if (this.skylineBackdrop) {
        this.root.remove(this.skylineBackdrop);
        disposeHierarchy(this.skylineBackdrop);
      }
      this.skylineBackdrop = group;
      this.root.add(group);
    } catch {
      // Non-fatal fallback: procedural horizonSkyline remains active if GLB is unavailable
    }
  }

  /**
   * Builds 3D road meshes, kerbs, sidewalks, markings, and physics colliders
   * for cross-district world.connectors.
   */
  buildConnectors(
    connectors: readonly RoadSegment[],
    nodeMap: ReadonlyMap<string, RoadNode>,
    physicsWorld?: PhysicsWorld,
    trimContextSegments: readonly RoadSegment[] = connectors
  ): void {
    if (connectors.length === 0) return;

    const roadResult = this.roadBuilder.buildSegments(
      connectors,
      nodeMap,
      'world_connectors',
      trimContextSegments
    );

    const protectedGeos = new Set<THREE.BufferGeometry>();
    for (const col of roadResult.colliders) {
      this.colliders.push(col);
      this.connectorColliders.push(col);
      if (col instanceof THREE.Mesh) {
        const geo = col.geometry as THREE.BufferGeometry | undefined;
        if (geo) protectedGeos.add(geo);
      }
    }

    const meshes: PositionedObj[] = [];
    const lines: PositionedObj[] = [];
    for (const child of roadResult.group.children) {
      if (child instanceof THREE.LineSegments) {
        lines.push({ obj: child, x: child.position.x, z: child.position.z });
      } else {
        meshes.push({ obj: child, x: child.position.x, z: child.position.z });
      }
    }

    const batched = this.mergeRoadMeshes(meshes, protectedGeos, true);
    const mergedLines = this.mergeLineSegments(lines, true);
    for (const item of [...batched, ...mergedLines]) {
      this.lodManager.addObject(item.obj, item.x, item.z);
      this.connectorObjects.push(item);
    }

    if (physicsWorld) {
      for (const seg of connectors) {
        this.addSegmentKerbPhysicsColliders(
          seg,
          trimContextSegments,
          nodeMap,
          physicsWorld,
          this.connectorPhysicsColliders
        );
      }
    }
  }

  private addSegmentKerbPhysicsColliders(
    seg: RoadSegment,
    trimSegments: readonly RoadSegment[],
    nodeMap: ReadonlyMap<string, RoadNode>,
    physicsWorld: PhysicsWorld,
    outHandles: StaticBoxHandle[]
  ): void {
    const sNode = nodeMap.get(seg.startNodeId);
    const eNode = nodeMap.get(seg.endNodeId);
    if (!sNode || !eNode) return;

    const dx = eNode.x - sNode.x;
    const dz = eNode.z - sNode.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.1) return;

    const y1 = sNode.y ?? 0;
    const y2 = eNode.y ?? 0;
    if (Math.abs(y1 - y2) > 0.1) return; // Sloped ramps cannot use flat horizontal boxes
    const segY = (y1 + y2) * 0.5;
    const isElevated = seg.roadType === 'flyover' || segY > 0.5;

    const nx = -dz / len;
    const nz = dx / len;
    const width = getRoadWidth(seg);
    const rotY = Math.atan2(dx, dz);
    const kerbW = 0.28;
    const kerbH = isElevated ? 0.85 : 0.18;

    if (isElevated) {
      const midX = (sNode.x + eNode.x) * 0.5;
      const midZ = (sNode.z + eNode.z) * 0.5;
      for (const side of [-1, 1] as const) {
        outHandles.push(
          physicsWorld.addStaticBox(
            midX + side * nx * (width / 2 + kerbW / 2),
            segY + kerbH / 2,
            midZ + side * nz * (width / 2 + kerbW / 2),
            kerbW / 2,
            kerbH / 2,
            len / 2,
            rotY,
            'kerb'
          )
        );
      }
      return;
    }

    for (const side of [-1, 1] as const) {
      const trimS = kerbEndTrim(seg, true, trimSegments, nodeMap, side);
      const trimE = kerbEndTrim(seg, false, trimSegments, nodeMap, side);
      const kerbLen = len - trimS - trimE;
      if (kerbLen <= 0.2) continue;

      const mid = (len + trimS - trimE) / 2;
      const midX = sNode.x + (dx / len) * mid;
      const midZ = sNode.z + (dz / len) * mid;

      outHandles.push(
        physicsWorld.addStaticBox(
          midX + side * nx * (width / 2 + kerbW / 2),
          segY + kerbH / 2,
          midZ + side * nz * (width / 2 + kerbW / 2),
          kerbW / 2,
          kerbH / 2,
          kerbLen / 2,
          rotY,
          'kerb'
        )
      );
    }

    if (seg.divided && !seg.oneWay) {
      outHandles.push(
        physicsWorld.addStaticBox(
          (sNode.x + eNode.x) / 2,
          segY + 0.11,
          (sNode.z + eNode.z) / 2,
          0.45,
          0.11,
          len / 2,
          rotY,
          'median'
        )
      );
    }
  }

  private createTask(
    districtId: DistrictId,
    district: DistrictData,
    physicsWorld?: PhysicsWorld
  ): BuildDistrictTask {
    return {
      districtId,
      district,
      physicsWorld,
      stage: 'roads',
      lotIndex: 0,
      lotColliderIndex: 0,
      kerbIndex: 0,
      roadColliders: [],
      buildingColliders: [],
      roadMeshes: [],
      roadLines: [],
      buildingGroups: [],
      batchedPropGroups: [],
      chunkObjects: [],
      physicsColliders: [],
      staticBoxDescs: [],
      signalVisuals: [],
    };
  }

  private resolvePropMaterial(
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
      const existing = this.canonicalPropMaterials.get(key);
      if (existing) return existing;
      this.canonicalPropMaterials.set(key, rawMaterial);
    }
    return rawMaterial;
  }

  private createPropInstance(modelId: string, fallbackFn: () => THREE.Object3D): THREE.Object3D {
    const proto = assetManager.getInstancedPrototype(modelId);
    if (proto) {
      proto.geometry.userData.shared = true;
      const mat = this.resolvePropMaterial(modelId, proto.material);
      const mesh = new THREE.Mesh(proto.geometry, mat);
      mesh.name = `kenney_prop_${modelId}`;
      this.glbPropsBuilt++;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      return mesh;
    }
    return fallbackFn();
  }

  private buildDistrictProps(task: BuildDistrictTask): void {
    const district = task.district;
    const nodeMap =
      this.worldNodesMap.size > 0
        ? this.worldNodesMap
        : new Map(district.nodes.map((n) => [n.nodeId, n]));
    const trimContext =
      this.allWorldSegments.length > 0 ? this.allWorldSegments : district.segments;

    const lots = district.lots ?? [];
    const nearAnyLot = (px: number, pz: number, margin: number): boolean => {
      for (const l of lots) {
        const halfMax = Math.max(l.width, l.depth) * 0.5 + margin;
        if (Math.abs(px - l.x) < halfMax && Math.abs(pz - l.z) < halfMax) {
          return true;
        }
      }
      return false;
    };

    const nearAnyRoad = (px: number, pz: number, excludeSeg: RoadSegment | null, margin: number): boolean => {
      for (const seg of district.segments) {
        if (seg === excludeSeg || seg.roadType === 'flyover') continue;
        const a = nodeMap.get(seg.startNodeId);
        const b = nodeMap.get(seg.endNodeId);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len2 = dx * dx + dz * dz;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / len2)) : 0;
        const d = Math.hypot(px - (a.x + t * dx), pz - (a.z + t * dz));
        if (d < getRoadWidth(seg) / 2 + margin) return true;
      }
      return false;
    };

    // 1. Place 3D POI landmarks (teaStall, fuel, garage, footbridge)
    for (const poi of district.pois ?? []) {
      const node = nodeMap.get(poi.nodeId);
      if (!node) continue;

      const incidentSegs = district.segments.filter(
        (s) =>
          (s.startNodeId === poi.nodeId || s.endNodeId === poi.nodeId) &&
          s.roadType !== 'flyover'
      );
      if (incidentSegs.length === 0) continue;

      // Pick widest ground segment attached to this POI node
      let seg = incidentSegs[0]!;
      for (const s of incidentSegs) {
        if (getRoadWidth(s) > getRoadWidth(seg)) seg = s;
      }

      const farId = seg.startNodeId === poi.nodeId ? seg.endNodeId : seg.startNodeId;
      const farNode = nodeMap.get(farId);
      if (!farNode) continue;

      const dx = farNode.x - node.x;
      const dz = farNode.z - node.z;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 1) continue;

      const ux = dx / segLen;
      const uz = dz / segLen;
      const nx = -uz;
      const nz = ux;
      const roadW = getRoadWidth(seg);

      const pickClearSide = (
        along: number,
        lateral: number,
        lotMargin = 1.0,
        roadMargin = 1.5
      ): 1 | -1 => {
        const pxPos = node.x + ux * along + nx * lateral;
        const pzPos = node.z + uz * along + nz * lateral;
        if (!nearAnyRoad(pxPos, pzPos, seg, roadMargin) && !nearAnyLot(pxPos, pzPos, lotMargin)) {
          return 1;
        }
        const pxNeg = node.x + ux * along - nx * lateral;
        const pzNeg = node.z + uz * along - nz * lateral;
        if (!nearAnyRoad(pxNeg, pzNeg, seg, roadMargin) && !nearAnyLot(pxNeg, pzNeg, lotMargin)) {
          return -1;
        }
        if (!nearAnyRoad(pxNeg, pzNeg, seg, roadMargin)) return -1;
        return 1;
      };

      if (poi.kind === 'teaStall') {
        const along = Math.min(8, segLen * 0.25);
        const lateral = roadW / 2 + 2.3;
        const side = pickClearSide(along, lateral, 1.5);
        const mesh = createTeaStallMesh();
        mesh.name = `poi_teaStall_${poi.id}`;
        const px = node.x + ux * along + side * nx * lateral;
        const pz = node.z + uz * along + side * nz * lateral;
        mesh.position.set(px, 0, pz);
        mesh.rotation.y = Math.atan2(-side * nx, -side * nz);
        task.chunkObjects.push({ obj: mesh, x: px, z: pz });
      } else if (poi.kind === 'fuel') {
        const along = Math.min(12, segLen * 0.3);
        const lateral = roadW / 2 + 5.0;
        const side = pickClearSide(along, lateral, 3.5, 5.0);
        const mesh = createFuelCanopyMesh();
        mesh.name = `poi_fuel_${poi.id}`;
        const px = node.x + ux * along + side * nx * lateral;
        const pz = node.z + uz * along + side * nz * lateral;
        mesh.position.set(px, 0, pz);
        mesh.rotation.y = Math.atan2(ux, uz);
        task.chunkObjects.push({ obj: mesh, x: px, z: pz });
      } else if (poi.kind === 'garage') {
        const along = Math.min(10, segLen * 0.28);
        const lateral = roadW / 2 + 2.4;
        const side = pickClearSide(along, lateral, 1.5);
        const mesh = createGarageShutterMesh();
        mesh.name = `poi_garage_${poi.id}`;
        const px = node.x + ux * along + side * nx * lateral;
        const pz = node.z + uz * along + side * nz * lateral;
        mesh.position.set(px, 0, pz);
        mesh.rotation.y = Math.atan2(-side * nx, -side * nz);
        task.chunkObjects.push({ obj: mesh, x: px, z: pz });
      } else if (poi.kind === 'crossing') {
        const along = Math.min(10, segLen * 0.25);
        const mesh = createFootbridgeMesh(roadW + 2.8);
        mesh.name = `poi_footbridge_${poi.id}`;
        const px = node.x + ux * along;
        const pz = node.z + uz * along;
        mesh.position.set(px, 0, pz);
        mesh.rotation.y = Math.atan2(ux, uz);
        task.chunkObjects.push({ obj: mesh, x: px, z: pz });
      }
    }

    // 2. Place 3D traffic signal poles at signaled junctions (synced live to SignalController)
    for (const node of district.nodes) {
      if (!node.signal) continue;
      const nodeY = node.y ?? 0;
      const incSegs = district.segments.filter(
        (s) =>
          (s.startNodeId === node.nodeId || s.endNodeId === node.nodeId) &&
          s.roadType !== 'flyover'
      );
      let maxW = 10;
      for (const s of incSegs) {
        maxW = Math.max(maxW, getRoadWidth(s));
      }
      const corner = maxW / 2 + 1.1;

      // Approach 0: East-West traffic (pole on NW corner, cantilever overhanging +Z toward intersection)
      const ewSignal = createTrafficSignalPole(node.nodeId, 0);
      const ewX = node.x - corner;
      const ewZ = node.z - corner;
      ewSignal.group.position.set(ewX, nodeY, ewZ);
      ewSignal.group.rotation.y = -Math.PI / 2;
      task.chunkObjects.push({ obj: ewSignal.group, x: ewX, z: ewZ });
      task.signalVisuals.push(ewSignal);

      // Approach 1: North-South traffic (pole on SE corner, cantilever overhanging -X toward intersection)
      const nsSignal = createTrafficSignalPole(node.nodeId, 1);
      const nsX = node.x + corner;
      const nsZ = node.z + corner;
      nsSignal.group.position.set(nsX, nodeY, nsZ);
      nsSignal.group.rotation.y = Math.PI;
      task.chunkObjects.push({ obj: nsSignal.group, x: nsX, z: nsZ });
      task.signalVisuals.push(nsSignal);
    }

    // 3. Place roadside streetlights & trees along trimmed sidewalks (batched per chunk)
    for (let sIdx = 0; sIdx < district.segments.length; sIdx++) {
      const seg = district.segments[sIdx]!;
      if (seg.roadType === 'flyover' || seg.roadType === 'alley') continue;

      const sNode = nodeMap.get(seg.startNodeId);
      const eNode = nodeMap.get(seg.endNodeId);
      if (!sNode || !eNode) continue;
      if ((sNode.y ?? 0) > 0.5 || (eNode.y ?? 0) > 0.5) continue;

      const dx = eNode.x - sNode.x;
      const dz = eNode.z - sNode.z;
      const len = Math.hypot(dx, dz);
      if (len < 22) continue;

      const dirX = dx / len;
      const dirZ = dz / len;
      const nx = -dirZ;
      const nz = dirX;
      const roadW = getRoadWidth(seg);

      // Streetlamps on right (+1) sidewalk (and median on divided roads)
      const rightStart = kerbEndTrim(seg, true, trimContext, nodeMap, 1);
      const rightEnd = kerbEndTrim(seg, false, trimContext, nodeMap, 1);
      const rightKerbLen = len - rightStart - rightEnd;

      if (rightKerbLen > 16) {
        const lampStep = 38;
        const numLamps = Math.max(1, Math.floor(rightKerbLen / lampStep));
        const lampLat = roadW / 2 + 0.55;
        for (let i = 0; i < numLamps; i++) {
          const along = rightStart + ((i + 0.5) / numLamps) * rightKerbLen;
          const lx = sNode.x + dirX * along + nx * lampLat;
          const lz = sNode.z + dirZ * along + nz * lampLat;
          const lamp = this.createPropInstance('prop_streetlight', createStreetlightFallback);
          lamp.position.set(lx, 0, lz);
          lamp.rotation.y = Math.atan2(nx, nz);
          task.batchedPropGroups.push({ obj: lamp, x: lx, z: lz });
        }
      }

      // Roadside trees on residential / service / main / market sidewalks where clear of lots & junctions
      if (
        (seg.roadType === 'residential' ||
          seg.roadType === 'service' ||
          seg.roadType === 'main' ||
          seg.roadType === 'market') &&
        len > 30
      ) {
        for (const side of [-1, 1] as const) {
          const st = kerbEndTrim(seg, true, trimContext, nodeMap, side);
          const et = kerbEndTrim(seg, false, trimContext, nodeMap, side);
          const kLen = len - st - et;
          if (kLen < 22) continue;

          const treeStep = 26;
          const numTrees = Math.floor(kLen / treeStep);
          const treeLat = roadW / 2 + 2.05;
          for (let i = 0; i < numTrees; i++) {
            const along = st + ((i + 0.5) / numTrees) * kLen;
            const tx = sNode.x + dirX * along + side * nx * treeLat;
            const tz = sNode.z + dirZ * along + side * nz * treeLat;
            if (nearAnyLot(tx, tz, 0.8)) continue;
            const large = (sIdx + i + (side > 0 ? 1 : 0)) % 2 === 0;
            const treeId = large ? 'prop_tree_large' : 'prop_tree_small';
            const tree = this.createPropInstance(treeId, () => createTreeFallback(large));
            tree.position.set(tx, 0, tz);
            tree.rotation.y = ((sIdx * 37 + i * 19) % 628) / 100;
            task.batchedPropGroups.push({ obj: tree, x: tx, z: tz });
          }
        }
      }
    }
  }

  /**
   * Performs an incremental step of building a district.
   * Returns true when the task is completely finished.
   */
  private stepTask(task: BuildDistrictTask): boolean {
    if (task.stage === 'roads') {
      if (!task.roadSliceCtx) {
        let nodeMap: Map<string, RoadNode>;
        if (this.worldNodesMap.size > 0) {
          nodeMap = this.worldNodesMap;
        } else {
          nodeMap = new Map<string, RoadNode>();
          for (const node of task.district.nodes) {
            nodeMap.set(node.nodeId, node);
          }
        }
        const trimContext =
          this.allWorldSegments.length > 0 ? this.allWorldSegments : task.district.segments;
        task.roadSliceCtx = this.roadBuilder.createSliceContext(
          task.district.segments,
          nodeMap,
          trimContext
        );
      }

      const sliceObjs: THREE.Object3D[] = [];
      const finished = this.roadBuilder.stepSlice(
        task.roadSliceCtx,
        ROAD_SLICE_BATCH,
        sliceObjs,
        task.roadColliders
      );

      for (const child of sliceObjs) {
        if (child instanceof THREE.LineSegments) {
          task.roadLines.push({
            obj: child,
            x: child.position.x,
            z: child.position.z,
          });
        } else if (child.name === 'flyover_pillar') {
          // Keep flyover pillars individually named inside their chunk
          task.chunkObjects.push({
            obj: child,
            x: child.position.x,
            z: child.position.z,
          });
        } else {
          task.roadMeshes.push({
            obj: child,
            x: child.position.x,
            z: child.position.z,
          });
        }
      }

      if (finished) {
        task.stage = 'lots';
      }
      return false;
    }

    if (task.stage === 'lots') {
      const lots = task.district.lots ?? [];
      if (lots.length === 0 || task.lotIndex >= lots.length) {
        task.stage = 'lot_colliders';
        return false;
      }
      const batch = lots.slice(task.lotIndex, task.lotIndex + 24);
      const bResult = this.buildingBuilder.build(batch);
      task.buildingColliders.push(...bResult.colliders);
      for (const bGroup of bResult.group.children) {
        task.buildingGroups.push({
          obj: bGroup,
          x: bGroup.position.x,
          z: bGroup.position.z,
        });
      }
      task.lotIndex += batch.length;
      if (task.lotIndex >= lots.length) {
        task.stage = 'lot_colliders';
      }
      return false;
    }

    if (task.stage === 'lot_colliders') {
      const lots = task.district.lots ?? [];
      if (lots.length === 0 || task.lotColliderIndex >= lots.length) {
        task.stage = 'kerb_colliders';
        return false;
      }
      const batch = lots.slice(task.lotColliderIndex, task.lotColliderIndex + 40);
      for (const lot of batch) {
        const storeys = 4 + (Math.abs(Math.floor(lot.x * 13 + lot.z * 7)) % 5);
        const totalHeight = storeys * 3.2;
        const width = lot.width * 0.94;
        const depth = lot.depth * 0.94;

        const desc: StaticBoxDesc = {
          x: lot.x,
          y: totalHeight / 2,
          z: lot.z,
          halfX: width / 2,
          halfY: totalHeight / 2,
          halfZ: depth / 2,
          yaw: lot.facingHeading,
        };
        task.staticBoxDescs.push(desc);

        if (task.physicsWorld) {
          const col = task.physicsWorld.addStaticBox(
            desc.x,
            desc.y,
            desc.z,
            desc.halfX,
            desc.halfY,
            desc.halfZ,
            desc.yaw,
            'building'
          );
          task.physicsColliders.push(col);
        }
      }
      task.lotColliderIndex += batch.length;
      if (task.lotColliderIndex >= lots.length) {
        task.stage = 'kerb_colliders';
      }
      return false;
    }

    if (task.stage === 'kerb_colliders') {
      const segments = task.district.segments;
      if (segments.length === 0 || task.kerbIndex >= segments.length) {
        task.stage = 'props';
        return false;
      }
      const nodeMap =
        this.worldNodesMap.size > 0
          ? this.worldNodesMap
          : new Map(task.district.nodes.map((n) => [n.nodeId, n]));
      const batch = segments.slice(task.kerbIndex, task.kerbIndex + 30);
      const trimContext =
        this.allWorldSegments.length > 0 ? this.allWorldSegments : segments;

      if (task.physicsWorld) {
        for (const seg of batch) {
          this.addSegmentKerbPhysicsColliders(
            seg,
            trimContext,
            nodeMap,
            task.physicsWorld,
            task.physicsColliders
          );
        }
      }

      task.kerbIndex += batch.length;
      if (task.kerbIndex >= segments.length) {
        task.stage = 'props';
      }
      return false;
    }

    if (task.stage === 'props') {
      this.buildDistrictProps(task);
      task.stage = 'finalize';
      return false;
    }

    if (task.stage === 'finalize') {
      // 0. Merge static road meshes once per district & material; batch buildings & props into quadrant BatchedMeshes.
      const protectedGeos = new Set<THREE.BufferGeometry>();
      for (const col of task.roadColliders) {
        if (col instanceof THREE.Mesh) {
          const geo = col.geometry as THREE.BufferGeometry | undefined;
          if (geo) protectedGeos.add(geo);
        }
      }

      const mergedRoads = this.mergeRoadMeshes(task.roadMeshes, protectedGeos, false);
      const mergedLines = this.mergeLineSegments(task.roadLines, false);
      const districtRoadGroup = new THREE.Group();
      districtRoadGroup.name = `district_roads_${task.districtId}`;
      for (const item of [...mergedRoads, ...mergedLines]) {
        districtRoadGroup.add(item.obj);
      }
      this.roadGroup.add(districtRoadGroup);
      this.districtRoadGroups.set(task.districtId, {
        bounds: this.computeDistrictBounds(task.district),
        group: districtRoadGroup,
      });

      const batchedBuildingsAndProps = this.batchStaticGroups(
        [...task.buildingGroups, ...task.batchedPropGroups],
        protectedGeos
      );
      for (const entry of task.buildingGroups) {
        entry.obj.traverse((c) => {
          if (c.name.startsWith('kenney_building_')) this.glbBuildingsBuilt++;
        });
      }
      task.chunkObjects.push(...batchedBuildingsAndProps);

      // 1. Commit quadrant chunk objects to LodManager
      for (const item of task.chunkObjects) {
        this.lodManager.addObject(item.obj, item.x, item.z);
      }

      // 2. Commit colliders & descriptors
      this.colliders.push(...task.roadColliders, ...task.buildingColliders);
      this.staticBoxDescs.push(...task.staticBoxDescs);

      // 3. Register traffic signal visuals for live per-frame updates
      this.signalVisuals.push(...task.signalVisuals);
      this.districtSignalVisuals.set(task.districtId, task.signalVisuals);

      // 4. Save district state for unloading (include districtRoadGroup so disposal/tests see all renderables)
      this.districtChunkObjects.set(task.districtId, [
        ...task.chunkObjects,
        { obj: districtRoadGroup, x: 0, z: 0 },
      ]);
      this.districtColliders.set(task.districtId, [
        ...task.roadColliders,
        ...task.buildingColliders,
      ]);
      this.districtPhysicsColliders.set(task.districtId, task.physicsColliders);
      this.districtStaticBoxDescs.set(task.districtId, task.staticBoxDescs);
      this.loadedDistricts.add(task.districtId);

      // 5. Hide low-poly silhouette now that full LOD is built
      const sil = this.silhouettes.get(task.districtId);
      if (sil) {
        sil.visible = false;
      }

      return true;
    }

    return true;
  }

  private computeDistrictBounds(district: DistrictData): DistrictBounds {
    const worldRef = this.worldData?.districts.find((d) => d.districtId === district.districtId);
    if (worldRef?.bounds) {
      return worldRef.bounds;
    }
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const node of district.nodes) {
      if (node.x < minX) minX = node.x;
      if (node.z < minZ) minZ = node.z;
      if (node.x > maxX) maxX = node.x;
      if (node.z > maxZ) maxZ = node.z;
    }
    if (!Number.isFinite(minX)) {
      return { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
    }
    return { minX: minX - 20, minZ: minZ - 20, maxX: maxX + 20, maxZ: maxZ + 20 };
  }

  /**
   * Synchronously updates 3D traffic signal pole red/yellow/green emissive lenses
   * from SignalController. Zero heap allocations.
   */
  updateTrafficSignals(signals: SignalController): void {
    for (let i = 0; i < this.signalVisuals.length; i++) {
      const entry = this.signalVisuals[i]!;
      const phase = signals.getSignalStatus(entry.nodeId, entry.approachIndex);
      syncTrafficSignalVisual(entry, phase);
    }
  }

  /**
   * Synchronously builds a complete district immediately (legacy/direct mode).
   */
  buildDistrict(district: DistrictData, physicsWorld?: PhysicsWorld): void {
    const task = this.createTask(district.districtId, district, physicsWorld);
    while (!this.stepTask(task)) {
      // Execute all slices until finished
    }
  }

  private cleanupTaskResources(task: BuildDistrictTask): void {
    const objs = [
      ...task.roadMeshes,
      ...task.roadLines,
      ...task.buildingGroups,
      ...task.batchedPropGroups,
      ...task.chunkObjects,
    ];
    for (const item of objs) {
      disposeHierarchy(item.obj);
    }
    for (const c of task.roadColliders) disposeHierarchy(c);
    for (const c of task.buildingColliders) disposeHierarchy(c);
    if (task.physicsWorld) {
      for (const col of task.physicsColliders) {
        task.physicsWorld.removeCollider(col);
      }
    }
  }

  /**
   * Unloads and disposes a district that has moved beyond the unload radius.
   * Removes physics colliders, disposes Three.js non-shared meshes/geometries/materials,
   * and restores the distant low-poly silhouette.
   */
  unloadDistrict(districtId: DistrictId): void {
    for (let i = this.buildQueue.length - 1; i >= 0; i--) {
      if (this.buildQueue[i]!.districtId === districtId) {
        const [aborted] = this.buildQueue.splice(i, 1);
        if (aborted) this.cleanupTaskResources(aborted);
      }
    }

    if (!this.loadedDistricts.has(districtId)) return;

    // 1. Remove and dispose chunk & district-road objects
    const roadEntry = this.districtRoadGroups.get(districtId);
    const chunkObjs = this.districtChunkObjects.get(districtId) ?? [];
    for (const item of chunkObjs) {
      if (roadEntry && item.obj === roadEntry.group) {
        this.roadGroup.remove(item.obj);
      } else {
        this.lodManager.removeObject(item.obj, item.x, item.z);
      }
      disposeHierarchy(item.obj);
    }
    this.districtRoadGroups.delete(districtId);
    this.districtChunkObjects.delete(districtId);

    // 2. Unregister district traffic signals
    const sigs = this.districtSignalVisuals.get(districtId) ?? [];
    for (const s of sigs) {
      const idx = this.signalVisuals.indexOf(s);
      if (idx !== -1) this.signalVisuals.splice(idx, 1);
    }
    this.districtSignalVisuals.delete(districtId);

    // 3. Remove physics colliders
    if (this.physicsWorld) {
      const pCols = this.districtPhysicsColliders.get(districtId) ?? [];
      for (const col of pCols) {
        this.physicsWorld.removeCollider(col);
      }
    }
    this.districtPhysicsColliders.delete(districtId);

    // 4. Remove raycast colliders & dispose their private geometries
    const cols = this.districtColliders.get(districtId) ?? [];
    for (const c of cols) {
      const idx = this.colliders.indexOf(c);
      if (idx !== -1) {
        this.colliders.splice(idx, 1);
      }
      disposeHierarchy(c);
    }
    this.districtColliders.delete(districtId);

    // 5. Remove static box descs
    const descs = this.districtStaticBoxDescs.get(districtId) ?? [];
    for (const d of descs) {
      const idx = this.staticBoxDescs.indexOf(d);
      if (idx !== -1) {
        this.staticBoxDescs.splice(idx, 1);
      }
    }
    this.districtStaticBoxDescs.delete(districtId);

    // 6. Restore silhouette visibility
    const sil = this.silhouettes.get(districtId);
    if (sil) {
      sil.visible = true;
    }

    this.loadedDistricts.delete(districtId);
  }

  isDistrictLoaded(districtId: DistrictId): boolean {
    return this.loadedDistricts.has(districtId);
  }

  isDistrictBuilding(districtId: DistrictId): boolean {
    return this.buildQueue.some((t) => t.districtId === districtId);
  }

  getLoadedDistricts(): DistrictId[] {
    return Array.from(this.loadedDistricts);
  }

  getSilhouette(districtId: DistrictId): THREE.Object3D | undefined {
    return this.silhouettes.get(districtId);
  }

  getBuildQueueLength(): number {
    return this.buildQueue.length;
  }

  /**
   * Main per-frame update loop.
   * Manages district streaming (loads within 400m, unloads > 700m),
   * executes asynchronous build slices respecting the frame time budget (<= 4 ms),
   * and updates chunk visibility culling.
   */
  update(
    cameraPos: { x: number; z: number },
    maxDistance = 250,
    maxBudgetMs = 4
  ): void {
    if (this.worldData && this.districtProvider) {
      // 1. Check which districts need loading (<= 400m)
      const toLoad = districtsToLoad(cameraPos, this.worldData, 400);
      for (const distId of toLoad) {
        if (!this.loadedDistricts.has(distId) && !this.isDistrictBuilding(distId)) {
          const district = this.districtProvider(distId);
          if (district) {
            this.buildQueue.push(
              this.createTask(distId, district, this.physicsWorld)
            );
          }
        }
      }

      // 2. Check which districts need unloading (> 700m)
      const toUnload = districtsToUnload(
        cameraPos,
        this.loadedDistricts,
        this.worldData,
        700
      );
      for (const distId of toUnload) {
        this.unloadDistrict(distId);
      }

      // 3. Process time-sliced build queue within frame budget
      const startTime = performance.now();
      while (this.buildQueue.length > 0) {
        const currentTask = this.buildQueue[0]!;
        const finished = this.stepTask(currentTask);
        if (finished) {
          this.buildQueue.shift();
        }
        if (performance.now() - startTime >= maxBudgetMs) {
          break;
        }
      }
    }

    // 4. Update spatial chunk, traffic-signal, and district-road visibility culling
    this.lodManager.update(cameraPos, maxDistance);
    const sigMaxDistSq = Math.min(maxDistance, 85) ** 2;
    for (let i = 0; i < this.signalVisuals.length; i++) {
      const g = this.signalVisuals[i]!.group;
      const dx = g.position.x - cameraPos.x;
      const dz = g.position.z - cameraPos.z;
      g.visible = dx * dx + dz * dz <= sigMaxDistSq;
    }
    for (const entry of this.districtRoadGroups.values()) {
      entry.group.visible = distanceToDistrictBounds(entry.bounds, cameraPos) <= maxDistance;
    }
  }

  private mergeLineSegments(lines: PositionedObj[], perChunk: boolean): PositionedObj[] {
    if (lines.length === 0) return [];
    const chunkSize = this.lodManager.chunkSize;
    const buckets = new Map<
      string,
      { cx: number; cz: number; material: THREE.Material; verts: number[] }
    >();

    for (const entry of lines) {
      const lineObj = entry.obj;
      if (!(lineObj instanceof THREE.LineSegments)) continue;
      lineObj.updateMatrixWorld(true);
      const lineGeo = lineObj.geometry as THREE.BufferGeometry;
      const posAttr = lineGeo.getAttribute('position');
      if (!posAttr) continue;

      const cx = perChunk ? Math.floor((entry.x - 1e-3) / chunkSize) : 0;
      const cz = perChunk ? Math.floor((entry.z - 1e-3) / chunkSize) : 0;
      const lineMat = lineObj.material as THREE.Material | THREE.Material[];
      const mat = Array.isArray(lineMat) ? lineMat[0]! : lineMat;
      const key = `${cx},${cz}|${mat.uuid}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          cx: perChunk ? (cx + 0.5) * chunkSize : 0,
          cz: perChunk ? (cz + 0.5) * chunkSize : 0,
          material: mat,
          verts: [],
        };
        buckets.set(key, bucket);
      }

      const v = new THREE.Vector3();
      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(lineObj.matrixWorld);
        bucket.verts.push(v.x, v.y, v.z);
      }
      if (!lineGeo.userData?.shared) {
        lineGeo.dispose();
      }
    }

    const result: PositionedObj[] = [];
    for (const bucket of buckets.values()) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(bucket.verts, 3));
      geo.computeBoundingSphere();
      const merged = new THREE.LineSegments(geo, bucket.material);
      result.push({ obj: merged, x: bucket.cx, z: bucket.cz });
    }
    return result;
  }

  private mergeRoadMeshes(
    entries: PositionedObj[],
    protectedGeos: Set<THREE.BufferGeometry> = new Set(),
    perChunk = true
  ): PositionedObj[] {
    if (entries.length === 0) return [];
    const chunkSize = this.lodManager.chunkSize;
    const result: PositionedObj[] = [];

    type RoadItem = { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 };
    type Bucket = {
      chunkX: number;
      chunkZ: number;
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      items: RoadItem[];
      hasColor: boolean;
      hasUv: boolean;
      hasIndex: boolean;
      hasNonIndex: boolean;
    };
    const buckets = new Map<string, Bucket>();

    for (const entry of entries) {
      entry.obj.updateMatrixWorld(true);
      const cx = perChunk ? Math.floor((entry.x - 1e-3) / chunkSize) : 0;
      const cz = perChunk ? Math.floor((entry.z - 1e-3) / chunkSize) : 0;
      const chunkCenterX = perChunk ? (cx + 0.5) * chunkSize : 0;
      const chunkCenterZ = perChunk ? (cz + 0.5) * chunkSize : 0;

      entry.obj.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const mat = child.material as THREE.Material | THREE.Material[];
        const geo = child.geometry as THREE.BufferGeometry;
        if (Array.isArray(mat)) {
          const worldClone = new THREE.Mesh(geo, mat);
          worldClone.name = child.name;
          worldClone.castShadow = child.castShadow;
          worldClone.receiveShadow = child.receiveShadow;
          child.matrixWorld.decompose(
            worldClone.position,
            worldClone.quaternion,
            worldClone.scale
          );
          worldClone.updateMatrix();
          result.push({ obj: worldClone, x: entry.x, z: entry.z });
          return;
        }
        if (!geo.getAttribute('position')) return;

        const key = `${cx},${cz}|${mat.uuid}|${child.castShadow ? 1 : 0}|${child.receiveShadow ? 1 : 0}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            chunkX: chunkCenterX,
            chunkZ: chunkCenterZ,
            material: mat,
            castShadow: child.castShadow,
            receiveShadow: child.receiveShadow,
            items: [],
            hasColor: false,
            hasUv: false,
            hasIndex: false,
            hasNonIndex: false,
          };
          buckets.set(key, bucket);
        }
        if (geo.getAttribute('color')) bucket.hasColor = true;
        if (geo.getAttribute('uv')) bucket.hasUv = true;
        if (geo.index) bucket.hasIndex = true;
        else bucket.hasNonIndex = true;
        bucket.items.push({ geometry: geo, matrix: child.matrixWorld.clone() });
      });
    }

    for (const bucket of buckets.values()) {
      const useNonIndexed = bucket.hasNonIndex || (bucket.hasIndex && bucket.hasNonIndex);
      const clones: THREE.BufferGeometry[] = [];

      for (const item of bucket.items) {
        const g = useNonIndexed && item.geometry.index
          ? item.geometry.toNonIndexed()
          : item.geometry.clone();
        g.applyMatrix4(item.matrix);
        g.translate(-bucket.chunkX, 0, -bucket.chunkZ);

        const posCount = g.getAttribute('position')?.count ?? 0;
        if (!g.getAttribute('normal')) {
          g.computeVertexNormals();
        }
        if (bucket.hasUv && !g.getAttribute('uv')) {
          g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
        }
        if (bucket.hasColor && !g.getAttribute('color')) {
          const white = new Float32Array(posCount * 3);
          white.fill(1);
          g.setAttribute('color', new THREE.BufferAttribute(white, 3));
        }
        for (const attrName of Object.keys(g.attributes)) {
          if (
            attrName !== 'position' &&
            attrName !== 'normal' &&
            attrName !== 'uv' &&
            attrName !== 'color'
          ) {
            g.deleteAttribute(attrName);
          }
          if (attrName === 'uv' && !bucket.hasUv) g.deleteAttribute('uv');
          if (attrName === 'color' && !bucket.hasColor) g.deleteAttribute('color');
        }
        clones.push(g);
      }

      const merged = clones.length === 1 ? clones[0]! : mergeGeometries(clones, false);
      if (clones.length > 1) {
        for (const g of clones) g.dispose();
      } else if (!merged && clones[0]) {
        clones[0].dispose();
      }

      for (const item of bucket.items) {
        if (!item.geometry.userData?.shared && !protectedGeos.has(item.geometry)) {
          item.geometry.dispose();
        }
      }

      if (merged) {
        merged.computeBoundingSphere();
        const mesh = new THREE.Mesh(merged, bucket.material);
        mesh.position.set(bucket.chunkX, 0, bucket.chunkZ);
        mesh.castShadow = bucket.castShadow;
        mesh.receiveShadow = bucket.receiveShadow;
        result.push({ obj: mesh, x: bucket.chunkX, z: bucket.chunkZ });
      }
    }

    return result;
  }

  private batchStaticGroups(
    entries: PositionedObj[],
    protectedGeos: Set<THREE.BufferGeometry> = new Set()
  ): PositionedObj[] {
    if (entries.length === 0) return [];
    const chunkSize = this.lodManager.chunkSize;
    const result: PositionedObj[] = [];

    type BatchItem = { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 };
    type Bucket = {
      chunkX: number;
      chunkZ: number;
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      items: BatchItem[];
    };
    const buckets = new Map<string, Bucket>();

    for (const entry of entries) {
      entry.obj.updateMatrixWorld(true);
      const cx = Math.floor(entry.x / chunkSize);
      const cz = Math.floor(entry.z / chunkSize);
      const chunkCenterX = (cx + 0.5) * chunkSize;
      const chunkCenterZ = (cz + 0.5) * chunkSize;

      entry.obj.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const mat = child.material as THREE.Material | THREE.Material[];
        const geo = child.geometry as THREE.BufferGeometry;
        if (Array.isArray(mat)) {
          const worldClone = new THREE.Mesh(geo, mat);
          worldClone.name = child.name;
          worldClone.castShadow = child.castShadow;
          worldClone.receiveShadow = child.receiveShadow;
          worldClone.userData = { ...child.userData };
          child.matrixWorld.decompose(
            worldClone.position,
            worldClone.quaternion,
            worldClone.scale
          );
          worldClone.updateMatrix();
          result.push({ obj: worldClone, x: entry.x, z: entry.z });
          return;
        }
        if (!geo.getAttribute('position')) return;

        const key = `${cx},${cz}|${mat.uuid}|${child.castShadow ? 1 : 0}|${child.receiveShadow ? 1 : 0}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            chunkX: chunkCenterX,
            chunkZ: chunkCenterZ,
            material: mat,
            castShadow: child.castShadow,
            receiveShadow: child.receiveShadow,
            items: [],
          };
          buckets.set(key, bucket);
        }
        bucket.items.push({ geometry: geo, matrix: child.matrixWorld.clone() });
      });
    }

    for (const bucket of buckets.values()) {
      let hasIndex = false;
      let hasNonIndex = false;
      let anyColor = false;
      let allColor = true;
      let anyUv = false;
      let allUv = true;
      let anyNormal = false;
      let allNormal = true;

      for (const item of bucket.items) {
        const g = item.geometry;
        if (g.index) hasIndex = true;
        else hasNonIndex = true;
        if (g.getAttribute('color')) anyColor = true;
        else allColor = false;
        if (g.getAttribute('uv')) anyUv = true;
        else allUv = false;
        if (g.getAttribute('normal')) anyNormal = true;
        else allNormal = false;
      }

      const needsNormalize =
        (hasIndex && hasNonIndex) ||
        (anyColor && !allColor) ||
        (anyUv && !allUv) ||
        (anyNormal && !allNormal);

      const tempNormalized = new Map<string, THREE.BufferGeometry>();
      const resolveGeo = (src: THREE.BufferGeometry): THREE.BufferGeometry => {
        if (!needsNormalize) return src;
        const cached = tempNormalized.get(src.uuid);
        if (cached) return cached;
        const g = hasIndex && hasNonIndex && src.index ? src.toNonIndexed() : src.clone();
        const count = g.getAttribute('position')?.count ?? 0;
        if (anyNormal && !g.getAttribute('normal')) {
          g.computeVertexNormals();
        }
        if (anyUv && !g.getAttribute('uv')) {
          g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
        }
        if (anyColor && !g.getAttribute('color')) {
          const white = new Float32Array(count * 3);
          white.fill(1);
          g.setAttribute('color', new THREE.BufferAttribute(white, 3));
        }
        tempNormalized.set(src.uuid, g);
        return g;
      };

      let vertexCount = 0;
      let indexCount = 0;
      const resolvedItems: BatchItem[] = [];
      for (const item of bucket.items) {
        const g = resolveGeo(item.geometry);
        const posAttr = g.getAttribute('position');
        if (!posAttr) continue;
        vertexCount += posAttr.count;
        indexCount += g.index ? g.index.count : posAttr.count;
        resolvedItems.push({ geometry: g, matrix: item.matrix });
      }

      const batched = new THREE.BatchedMesh(
        resolvedItems.length,
        vertexCount,
        Math.max(indexCount, vertexCount),
        bucket.material
      );
      batched.castShadow = bucket.castShadow;
      batched.receiveShadow = bucket.receiveShadow;

      const geoIdMap = new Map<string, number>();
      for (const item of resolvedItems) {
        let geoId = geoIdMap.get(item.geometry.uuid);
        if (geoId === undefined) {
          geoId = batched.addGeometry(item.geometry);
          geoIdMap.set(item.geometry.uuid, geoId);
        }
        const instId = batched.addInstance(geoId);
        batched.setMatrixAt(instId, item.matrix);
      }

      for (const tempGeo of tempNormalized.values()) {
        tempGeo.dispose();
      }
      for (const item of bucket.items) {
        if (!item.geometry.userData?.shared && !protectedGeos.has(item.geometry)) {
          item.geometry.dispose();
        }
      }

      batched.computeBoundingSphere();
      result.push({ obj: batched, x: bucket.chunkX, z: bucket.chunkZ });
    }

    return result;
  }

  dispose(): void {
    for (const task of this.buildQueue) {
      this.cleanupTaskResources(task);
    }
    this.buildQueue.length = 0;

    for (const id of Array.from(this.loadedDistricts)) {
      this.unloadDistrict(id);
    }

    for (const item of this.connectorObjects) {
      this.lodManager.removeObject(item.obj, item.x, item.z);
      disposeHierarchy(item.obj);
    }
    this.connectorObjects.length = 0;

    for (const col of this.connectorColliders) {
      const idx = this.colliders.indexOf(col);
      if (idx !== -1) this.colliders.splice(idx, 1);
      disposeHierarchy(col);
    }
    this.connectorColliders.length = 0;

    if (this.physicsWorld) {
      for (const pCol of this.connectorPhysicsColliders) {
        this.physicsWorld.removeCollider(pCol);
      }
    }
    this.connectorPhysicsColliders.length = 0;

    for (const sil of this.silhouettes.values()) {
      this.silhouetteGroup.remove(sil);
      disposeHierarchy(sil);
    }
    this.silhouettes.clear();

    if (this.horizonSkyline) {
      this.root.remove(this.horizonSkyline);
      disposeHierarchy(this.horizonSkyline);
      this.horizonSkyline = undefined;
    }

    if (this.skylineBackdrop) {
      this.root.remove(this.skylineBackdrop);
      disposeHierarchy(this.skylineBackdrop);
      this.skylineBackdrop = undefined;
    }

    this.signageAtlas.dispose();
    this.roadBuilder.dispose();
    this.buildingBuilder.dispose();
    this.canonicalPropMaterials.clear();
    this.districtRoadGroups.clear();
    this.roadGroup.clear();
    this.lodManager.chunks.clear();
    this.lodManager.root.clear();
    this.root.clear();
  }
}
