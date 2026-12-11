#!/usr/bin/env node
/**
 * terraprinter-import.mjs: Convert TerraPrinter's Dhaka GLB into a lightweight
 * distant skyline backdrop (`public/models/dhaka_backdrop.glb`) positioned from
 * embedded coordinates and verified against OSM road geometry.
 *
 * Usage:
 *   node scripts/terraprinter-import.mjs
 *   node scripts/terraprinter-import.mjs --scale 0.75 --osm data/districts/mirpara.json
 *
 * Input (checked in order):
 *   assets-src/terraprinter/dhaka-full.glb
 *   assets-src/terraprinter/dhaka-terraprinter.com (2).glb
 *   assets-src/terraprinter/dhaka.glb
 *
 * Output:
 *   public/models/dhaka_backdrop.glb (<= 1.5 MB)
 */
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import {
  weld,
  simplify,
  quantize,
  prune,
  dedup,
  meshopt,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const M_PER_DEG_LAT = 111_320;
const MIRPUR10_LAT = 23.8069;
const MIRPUR10_LON = 90.3687;
const MAX_BACKDROP_BYTES = 1.5 * 1024 * 1024; // 1.5 MB

function parseArgs(argv) {
  const opts = {
    input: null,
    osm: 'data/districts/mirpara.json',
    out: 'public/models/dhaka_backdrop.glb',
    scale: 0.75,
    widthKm: null,
    maxRmsM: 15,
    maxOffsetDiffM: 50,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '--input':
        opts.input = next();
        break;
      case '--osm':
        opts.osm = next();
        break;
      case '--out':
        opts.out = next();
        break;
      case '--scale':
        opts.scale = Number(next());
        break;
      case '--width-km':
        opts.widthKm = Number(next());
        break;
      default:
        throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

function resolveInputPath(explicitInput) {
  if (explicitInput) {
    if (!fs.existsSync(explicitInput)) throw new Error(`Missing input GLB: ${explicitInput}`);
    return explicitInput;
  }
  const candidates = [
    'assets-src/terraprinter/dhaka-full.glb',
    'assets-src/terraprinter/dhaka-terraprinter.com (2).glb',
    'assets-src/terraprinter/dhaka.glb',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`No TerraPrinter GLB found. Tried: ${candidates.join(', ')}`);
}

function computeHorizontalSpan(doc) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const mn = pos.getMin([]);
      const mx = pos.getMax([]);
      minX = Math.min(minX, mn[0]);
      maxX = Math.max(maxX, mx[0]);
      minZ = Math.min(minZ, mn[2]);
      maxZ = Math.max(maxZ, mx[2]);
    }
  }
  return Math.max(maxX - minX, maxZ - minZ);
}

function parseModelCenterFromExtras(rootNode) {
  const ex = rootNode?.getExtras?.() ?? {};
  if (ex.centre && Number.isFinite(ex.centre.lat) && Number.isFinite(ex.centre.lon)) {
    return { lat: ex.centre.lat, lon: ex.centre.lon, source: 'extras.centre' };
  }
  const urlStr = typeof ex.url === 'string' ? ex.url : '';
  const hash = urlStr.split('#')[1] ?? '';
  const params = new URLSearchParams(hash);
  const sel = params.get('sel');
  if (sel && sel.startsWith('square:')) {
    const nums = sel.slice('square:'.length).split(',').map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite)) {
      return { lat: (nums[1] + nums[3]) / 2, lon: (nums[0] + nums[2]) / 2, source: 'extras.url(sel)' };
    }
  }
  const lat = Number(params.get('lat'));
  const lon = Number(params.get('lon'));
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    return { lat, lon, source: 'extras.url(lat/lon)' };
  }
  throw new Error('Could not find model centre coordinates in GLB root node extras');
}

function ptSegDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  const rx = px - (ax + t * dx);
  const rz = pz - (az + t * dz);
  return rx * rx + rz * rz;
}

function runRoadFitCheck(roadsNode, osmData, xzScale, computedOx, computedOz) {
  const mainNodeIds = new Set();
  for (const s of osmData.segments) {
    if (s.roadType === 'main') {
      mainNodeIds.add(s.startNodeId);
      mainNodeIds.add(s.endNodeId);
    }
  }
  const checkNodes = osmData.nodes.filter((n) => mainNodeIds.has(n.nodeId));
  const targetNodes = checkNodes.length >= 10 ? checkNodes : osmData.nodes;

  const prim = roadsNode.getMesh().listPrimitives()[0];
  const arr = prim.getAttribute('POSITION').getArray();
  const idx = prim.getIndices();
  const triCount = idx ? idx.getCount() / 3 : arr.length / 9;

  const tris = [];
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getScalar(t * 3) : t * 3;
    const i1 = idx ? idx.getScalar(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getScalar(t * 3 + 2) : t * 3 + 2;
    const x0 = arr[i0 * 3] * xzScale;
    const z0 = arr[i0 * 3 + 2] * xzScale;
    const x1 = arr[i1 * 3] * xzScale;
    const z1 = arr[i1 * 3 + 2] * xzScale;
    const x2 = arr[i2 * 3] * xzScale;
    const z2 = arr[i2 * 3 + 2] * xzScale;
    const wx = (x0 + x1 + x2) / 3 + computedOx;
    const wz = (z0 + z1 + z2) / 3 + computedOz;
    if (wx >= -200 && wx <= 650 && wz >= -200 && wz <= 650) {
      tris.push([x0, z0, x1, z1, x2, z2]);
    }
  }

  const evalRms = (ox, oz) => {
    let sum2 = 0;
    for (const n of targetNodes) {
      const mx = n.x - ox;
      const mz = n.z - oz;
      let best2 = 1e9;
      for (let i = 0; i < tris.length; i++) {
        const [x0, z0, x1, z1, x2, z2] = tris[i];
        const d2 = Math.min(
          ptSegDist2(mx, mz, x0, z0, x1, z1),
          ptSegDist2(mx, mz, x1, z1, x2, z2),
          ptSegDist2(mx, mz, x2, z2, x0, z0)
        );
        if (d2 < best2) best2 = d2;
      }
      sum2 += Math.min(best2, 2500);
    }
    return Math.sqrt(sum2 / targetNodes.length);
  };

  const computedRms = evalRms(computedOx, computedOz);
  let best = { rms: computedRms, ox: computedOx, oz: computedOz };
  for (let dx = -100; dx <= 100; dx += 10) {
    for (let dz = -100; dz <= 100; dz += 10) {
      const r = evalRms(computedOx + dx, computedOz + dz);
      if (r < best.rms) best = { rms: r, ox: computedOx + dx, oz: computedOz + dz };
    }
  }
  const diffM = Math.hypot(best.ox - computedOx, best.oz - computedOz);
  return {
    nodeCount: targetNodes.length,
    triCount: tris.length,
    computedRms,
    fittedOx: best.ox,
    fittedOz: best.oz,
    fittedRms: best.rms,
    diffM,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const inputPath = resolveInputPath(opts.input);
  const osmData = JSON.parse(fs.readFileSync(opts.osm, 'utf8'));

  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);

  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression])
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder,
    });
  const doc = await io.read(inputPath);
  const root = doc.getRoot();

  const dhakaNode = root.listNodes().find((n) => n.getName() === 'Dhaka') ?? root.listNodes()[0];
  const extras = dhakaNode?.getExtras?.() ?? {};
  const longestSideUnits = computeHorizontalSpan(doc);

  const modelCenter = parseModelCenterFromExtras(dhakaNode);
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((MIRPUR10_LAT * Math.PI) / 180);

  let realMPerUnit;
  let scaleSource;
  if (opts.widthKm !== null && Number.isFinite(opts.widthKm)) {
    realMPerUnit = (opts.widthKm * 1000) / longestSideUnits;
    scaleSource = `--width-km (${opts.widthKm} km)`;
  } else if (
    extras.bounds &&
    Number.isFinite(extras.bounds.west) &&
    Number.isFinite(extras.bounds.east) &&
    Number.isFinite(extras.bounds.south) &&
    Number.isFinite(extras.bounds.north)
  ) {
    const midLatRad = (((extras.bounds.south + extras.bounds.north) / 2) * Math.PI) / 180;
    const widthM = (extras.bounds.east - extras.bounds.west) * M_PER_DEG_LAT * Math.cos(midLatRad);
    const heightM = (extras.bounds.north - extras.bounds.south) * M_PER_DEG_LAT;
    const spanM = Math.max(widthM, heightM);
    realMPerUnit = spanM / longestSideUnits;
    scaleSource = `extras.bounds (${(spanM / 1000).toFixed(2)} km)`;
  } else if (Number.isFinite(extras.groundMetresPerUnit)) {
    realMPerUnit = extras.groundMetresPerUnit;
    scaleSource = 'extras.groundMetresPerUnit';
  } else {
    throw new Error('Specify --width-km or provide extras.bounds / groundMetresPerUnit in GLB extras');
  }

  const vertExag = Number.isFinite(extras.verticalExaggeration) ? extras.verticalExaggeration : 1;
  const xzScale = realMPerUnit * opts.scale;
  const yScale = (realMPerUnit / vertExag) * opts.scale;

  // World north is -z, x is east. Mirpur-10 tile centre at scale=0.75 is (225, 225).
  const tileCenterX = 300 * opts.scale;
  const tileCenterZ = 300 * opts.scale;
  const mirpurInModelX = (MIRPUR10_LON - modelCenter.lon) * mPerDegLon * opts.scale;
  const mirpurInModelZ = (modelCenter.lat - MIRPUR10_LAT) * M_PER_DEG_LAT * opts.scale;
  const computedOx = tileCenterX - mirpurInModelX;
  const computedOz = tileCenterZ - mirpurInModelZ;

  console.log(`Input: ${inputPath}`);
  console.log(`Scale source: ${scaleSource}`);
  console.log(`Model centre (${modelCenter.source}): lat=${modelCenter.lat}, lon=${modelCenter.lon}`);
  console.log(`Scale: xz=${xzScale.toFixed(1)} m/unit, y=${yScale.toFixed(1)} m/unit (scale=${opts.scale})`);
  console.log(`Computed offset: (${computedOx.toFixed(1)}, ${computedOz.toFixed(1)}) m`);

  // Step 2: Road-fit verification check (+-100m around computed position)
  const roadsNode = root.listNodes().find((n) => n.getName() === 'Roads');
  if (!roadsNode?.getMesh()) {
    throw new Error('Roads node not found in TerraPrinter GLB for verification check');
  }
  const fit = runRoadFitCheck(roadsNode, osmData, xzScale, computedOx, computedOz);
  console.log(
    `Road-fit check (${fit.nodeCount} main OSM nodes vs ${fit.triCount} road tris): ` +
      `computed RMS=${fit.computedRms.toFixed(2)} m, ` +
      `fitted offset=(${fit.fittedOx.toFixed(1)}, ${fit.fittedOz.toFixed(1)}) m, ` +
      `fitted RMS=${fit.fittedRms.toFixed(2)} m, offset diff=${fit.diffM.toFixed(1)} m`
  );

  if (fit.fittedRms > opts.maxRmsM || fit.diffM > opts.maxOffsetDiffM) {
    throw new Error(
      `Road-fit check FAILED (fitted RMS=${fit.fittedRms.toFixed(2)}m > ${opts.maxRmsM}m or diff=${fit.diffM.toFixed(1)}m > ${opts.maxOffsetDiffM}m). Stopping without shipping.`
    );
  }

  // Step 3: Keep only Buildings and Water, drop flat Terrain / base plate & other layers.
  // Use Terrain's top surface (maxY) as groundY = 0 so building bases sit at y = 0 and water sits at y = 0.2.
  const keepNames = new Set(['Buildings', 'Water']);
  const terrainNode = root.listNodes().find((n) => n.getName() === 'Terrain');
  const waterNode = root.listNodes().find((n) => n.getName() === 'Water');
  const buildingsNode = root.listNodes().find((n) => n.getName() === 'Buildings');
  let groundY = 0;
  if (terrainNode?.getMesh()) {
    groundY = terrainNode.getMesh().listPrimitives()[0].getAttribute('POSITION').getMax([])[1];
  } else if (waterNode?.getMesh()) {
    groundY = waterNode.getMesh().listPrimitives()[0].getAttribute('POSITION').getMax([])[1];
  } else if (buildingsNode?.getMesh()) {
    groundY = buildingsNode.getMesh().listPrimitives()[0].getAttribute('POSITION').getMin([])[1];
  }
  console.log(`Ground reference Y: ${groundY.toFixed(6)} model units (clamping building bases to y=0, water to y=0.2)`);

  for (const node of [...root.listNodes()]) {
    if (node.getMesh() && !keepNames.has(node.getName())) {
      node.dispose();
    }
  }

  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    node.setTranslation([0, 0, 0]);
    node.setRotation([0, 0, 0, 1]);
    node.setScale([1, 1, 1]);

    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const arr = pos.getArray();
      const isWater = node.getName() === 'Water';
      for (let i = 0; i < arr.length; i += 3) {
        arr[i] = arr[i] * xzScale + computedOx;
        arr[i + 1] = isWater ? 0.2 : Math.max(0, (arr[i + 1] - groundY) * yScale);
        arr[i + 2] = arr[i + 2] * xzScale + computedOz;
      }
      pos.setArray(arr);

      for (const sem of prim.listSemantics()) {
        if (sem !== 'POSITION' && sem !== 'NORMAL') {
          prim.setAttribute(sem, null);
        }
      }

      // Drop small buildings/underside clutter while preserving tall landmarks & rich skyline
      const idxAttr = prim.getIndices();
      const normAttr = prim.getAttribute('NORMAL');
      const normArr = normAttr ? normAttr.getArray() : null;
      const triCount = idxAttr ? idxAttr.getCount() / 3 : arr.length / 9;

      if (node.getName() === 'Buildings') {
        const cellSize = 28;
        const cellMaxH = new Map();
        const triData = [];
        const getVert = (vi) => [arr[vi * 3], arr[vi * 3 + 1], arr[vi * 3 + 2]];

        for (let t = 0; t < triCount; t++) {
          const i0 = idxAttr ? idxAttr.getScalar(t * 3) : t * 3;
          const i1 = idxAttr ? idxAttr.getScalar(t * 3 + 1) : t * 3 + 1;
          const i2 = idxAttr ? idxAttr.getScalar(t * 3 + 2) : t * 3 + 2;
          const v0 = getVert(i0);
          const v1 = getVert(i1);
          const v2 = getVert(i2);

          if (normArr) {
            const ny = (normArr[i0 * 3 + 1] + normArr[i1 * 3 + 1] + normArr[i2 * 3 + 1]) / 3;
            if (ny < -0.5) continue;
          }

          const maxY = Math.max(v0[1], v1[1], v2[1]);
          if (maxY < 8) continue;

          const cx = (v0[0] + v1[0] + v2[0]) / 3;
          const cz = (v0[2] + v1[2] + v2[2]) / 3;
          const inSkylineRing = cx >= -3500 && cx <= 5300 && cz >= -3500 && cz <= 5300;
          if (!inSkylineRing && maxY < 24) continue;

          const key = `${Math.floor(cx / cellSize)},${Math.floor(cz / cellSize)}`;
          const prev = cellMaxH.get(key) ?? 0;
          if (maxY > prev) cellMaxH.set(key, maxY);

          triData.push({
            v0, v1, v2,
            n0: normArr ? [normArr[i0 * 3], normArr[i0 * 3 + 1], normArr[i0 * 3 + 2]] : [0, 1, 0],
            n1: normArr ? [normArr[i1 * 3], normArr[i1 * 3 + 1], normArr[i1 * 3 + 2]] : [0, 1, 0],
            n2: normArr ? [normArr[i2 * 3], normArr[i2 * 3 + 1], normArr[i2 * 3 + 2]] : [0, 1, 0],
            maxY,
            key,
          });
        }

        const keptPos = [];
        const keptNorm = [];
        const cellTriCount = new Map();
        for (const td of triData) {
          const cellPeak = cellMaxH.get(td.key) ?? 0;
          const cnt = cellTriCount.get(td.key) ?? 0;
          if ((td.maxY >= 16 || td.maxY >= cellPeak - 4.0) && cnt < 96) {
            keptPos.push(...td.v0, ...td.v1, ...td.v2);
            keptNorm.push(...td.n0, ...td.n1, ...td.n2);
            cellTriCount.set(td.key, cnt + 1);
          }
        }
        pos.setArray(new Float32Array(keptPos));
        if (normAttr) normAttr.setArray(new Float32Array(keptNorm));
        if (idxAttr) prim.setIndices(null);
      } else if (node.getName() === 'Water') {
        // Keep top water faces at y=0.2, drop underside/skirt faces and tiny puddles
        const keptPos = [];
        const keptNorm = [];
        const getVert = (vi) => [arr[vi * 3], arr[vi * 3 + 1], arr[vi * 3 + 2]];
        for (let t = 0; t < triCount; t++) {
          const i0 = idxAttr ? idxAttr.getScalar(t * 3) : t * 3;
          const i1 = idxAttr ? idxAttr.getScalar(t * 3 + 1) : t * 3 + 1;
          const i2 = idxAttr ? idxAttr.getScalar(t * 3 + 2) : t * 3 + 2;
          if (normArr) {
            const ny = (normArr[i0 * 3 + 1] + normArr[i1 * 3 + 1] + normArr[i2 * 3 + 1]) / 3;
            if (ny < 0.5) continue;
          }
          const v0 = getVert(i0), v1 = getVert(i1), v2 = getVert(i2);
          const area2 = Math.abs((v1[0] - v0[0]) * (v2[2] - v0[2]) - (v2[0] - v0[0]) * (v1[2] - v0[2]));
          if (area2 < 200) continue;
          keptPos.push(...v0, ...v1, ...v2);
          if (normArr) {
            keptNorm.push(
              normArr[i0 * 3], normArr[i0 * 3 + 1], normArr[i0 * 3 + 2],
              normArr[i1 * 3], normArr[i1 * 3 + 1], normArr[i1 * 3 + 2],
              normArr[i2 * 3], normArr[i2 * 3 + 1], normArr[i2 * 3 + 2]
            );
          }
        }
        pos.setArray(new Float32Array(keptPos));
        if (normAttr) normAttr.setArray(new Float32Array(keptNorm));
        if (idxAttr) prim.setIndices(null);
      }
    }
  }

  await doc.transform(
    dedup(),
    weld({ tolerance: 1.0 }),
    simplify({
      simplifier: MeshoptSimplifier,
      ratio: 0.8,
      error: 0.04,
      lockBorder: false,
    }),
    prune(),
    quantize({
      quantizePosition: 12,
      quantizeNormal: 8,
    }),
    meshopt({ encoder: MeshoptEncoder, level: 'high' })
  );

  let totalTris = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const pos = prim.getAttribute('POSITION');
      totalTris += idx ? idx.getCount() / 3 : pos ? pos.getCount() / 3 : 0;
    }
  }

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  await io.write(opts.out, doc);
  const bytes = fs.statSync(opts.out).size;
  const sizeKb = (bytes / 1024).toFixed(1);
  console.log(`Wrote ${opts.out} (${sizeKb} KB, ${Math.round(totalTris)} triangles)`);

  if (bytes > MAX_BACKDROP_BYTES) {
    throw new Error(`Backdrop size ${sizeKb} KB exceeds 1.5 MB budget (${MAX_BACKDROP_BYTES} bytes)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
