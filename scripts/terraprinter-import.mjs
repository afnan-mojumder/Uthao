#!/usr/bin/env node
/**
 * terraprinter-import.mjs: Convert TerraPrinter's Dhaka 3D-print GLB into a lightweight
 * distant skyline backdrop (`public/models/dhaka_backdrop.glb`) aligned to the OSM district.
 *
 * Usage:
 *   node scripts/terraprinter-import.mjs
 *   node scripts/terraprinter-import.mjs --scale 0.75 --osm data/osm/mirpur10.json
 *
 * Input:
 *   assets-src/terraprinter/dhaka.glb (or dhaka-terraprinter.com.glb)
 *
 * Output:
 *   public/models/dhaka_backdrop.glb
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

function parseArgs(argv) {
  const opts = {
    input: null,
    osm: 'data/osm/mirpur10.json',
    out: 'public/models/dhaka_backdrop.glb',
    scale: 0.75,
    realSizeM: 4000,
    simplifyRatio: 0.05,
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
      case '--real-size':
        opts.realSizeM = Number(next());
        break;
      case '--ratio':
        opts.simplifyRatio = Number(next());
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
    'assets-src/terraprinter/dhaka.glb',
    'assets-src/terraprinter/dhaka-terraprinter.com.glb',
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

function findBestAlignment(roadsNode, osmNodes, mPerUnit) {
  const pos = roadsNode.getMesh().listPrimitives()[0].getAttribute('POSITION');
  const arr = pos.getArray();

  // Sample road mesh vertices in scaled metres
  const pts = [];
  const stride = Math.max(1, Math.floor(arr.length / 3 / 25000)) * 3;
  for (let i = 0; i < arr.length; i += stride) {
    pts.push([arr[i] * mPerUnit, arr[i + 2] * mPerUnit]);
  }

  const cell = 20;
  const grid = new Map();
  for (const [x, z] of pts) {
    const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    let list = grid.get(key);
    if (!list) {
      list = [];
      grid.set(key, list);
    }
    list.push([x, z]);
  }

  const evaluate = (rotDeg, ox, oz) => {
    const rad = (rotDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    let sumSq = 0;
    let sumAbs = 0;
    let maxErr = 0;
    for (const n of osmNodes) {
      const dx = n.x - ox;
      const dz = n.z - oz;
      const mx = dx * c + dz * s;
      const mz = -dx * s + dz * c;
      const gx = Math.floor(mx / cell);
      const gz = Math.floor(mz / cell);
      let bestSq = 1e9;
      for (let ix = gx - 2; ix <= gx + 2; ix++) {
        for (let iz = gz - 2; iz <= gz + 2; iz++) {
          const list = grid.get(`${ix},${iz}`);
          if (!list) continue;
          for (const [px, pz] of list) {
            const d2 = (px - mx) * (px - mx) + (pz - mz) * (pz - mz);
            if (d2 < bestSq) bestSq = d2;
          }
        }
      }
      const d = Math.sqrt(Math.min(bestSq, 2500));
      sumSq += d * d;
      sumAbs += d;
      if (d > maxErr) maxErr = d;
    }
    return {
      rms: Math.sqrt(sumSq / osmNodes.length),
      mean: sumAbs / osmNodes.length,
      max: maxErr,
      rot: rotDeg,
      ox,
      oz,
    };
  };

  let best = { rms: Infinity, mean: Infinity, max: Infinity, rot: 0, ox: 0, oz: 0 };
  const halfSpan = (4000 * 0.75) / 2;
  for (const rot of [0, 90, 180, 270]) {
    for (let ox = -halfSpan; ox <= halfSpan; ox += 150) {
      for (let oz = -halfSpan; oz <= halfSpan; oz += 150) {
        const res = evaluate(rot, ox, oz);
        if (res.rms < best.rms) best = res;
      }
    }
  }

  // Fine search: ±150m in 10m steps, then ±15m in 1m steps
  let fine = best;
  for (let ox = best.ox - 150; ox <= best.ox + 150; ox += 10) {
    for (let oz = best.oz - 150; oz <= best.oz + 150; oz += 10) {
      const res = evaluate(best.rot, ox, oz);
      if (res.rms < fine.rms) fine = res;
    }
  }
  let finest = fine;
  for (let ox = fine.ox - 15; ox <= fine.ox + 15; ox += 1) {
    for (let oz = fine.oz - 15; oz <= fine.oz + 15; oz += 1) {
      const res = evaluate(fine.rot, ox, oz);
      if (res.rms < finest.rms) finest = res;
    }
  }
  return finest;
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

  const longestSideUnits = computeHorizontalSpan(doc);
  const realMPerUnit = opts.realSizeM / longestSideUnits;
  const gameMPerUnit = realMPerUnit * opts.scale;
  console.log(
    `Model span: ${longestSideUnits.toFixed(4)} units -> real=${realMPerUnit.toFixed(1)} m/unit, scaled(${opts.scale})=${gameMPerUnit.toFixed(1)} m/unit`
  );

  // Check if Terrain is flat
  const terrainNode = root.listNodes().find((n) => n.getName() === 'Terrain');
  let baseY = 0;
  if (terrainNode?.getMesh()) {
    const tPos = terrainNode.getMesh().listPrimitives()[0].getAttribute('POSITION');
    const mn = tPos.getMin([]);
    const mx = tPos.getMax([]);
    const reliefM = (mx[1] - mn[1]) * gameMPerUnit;
    console.log(`Terrain vertical span: ${reliefM.toFixed(1)} m (dropping flat base plate / terrain)`);
  }

  // Align against Roads mesh
  const roadsNode = root.listNodes().find((n) => n.getName() === 'Roads');
  if (!roadsNode?.getMesh()) {
    throw new Error('Roads node not found in TerraPrinter GLB for alignment');
  }
  const align = findBestAlignment(roadsNode, osmData.nodes, gameMPerUnit);
  console.log(
    `Alignment: rot=${align.rot} deg, offset=(${align.ox}, ${align.oz}) m, RMS error=${align.rms.toFixed(2)} m, mean=${align.mean.toFixed(2)} m, max=${align.max.toFixed(2)} m`
  );

  // Keep only Buildings and Water
  const keepNames = new Set(['Buildings', 'Water']);
  const waterNode = root.listNodes().find((n) => n.getName() === 'Water');
  const buildingsNode = root.listNodes().find((n) => n.getName() === 'Buildings');
  if (waterNode?.getMesh()) {
    baseY = waterNode.getMesh().listPrimitives()[0].getAttribute('POSITION').getMin([])[1];
  } else if (buildingsNode?.getMesh()) {
    baseY = buildingsNode.getMesh().listPrimitives()[0].getAttribute('POSITION').getMin([])[1];
  }

  for (const node of [...root.listNodes()]) {
    if (node.getMesh() && !keepNames.has(node.getName())) {
      node.dispose();
    }
  }

  // Bake scale, rotation, baseY shift, and alignment offset into vertex positions
  const rad = (align.rot * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);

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
      for (let i = 0; i < arr.length; i += 3) {
        const mx = arr[i] * gameMPerUnit;
        const my = (arr[i + 1] - baseY) * gameMPerUnit;
        const mz = arr[i + 2] * gameMPerUnit;
        arr[i] = mx * c - mz * s + align.ox;
        arr[i + 1] = my;
        arr[i + 2] = mx * s + mz * c + align.oz;
      }
      pos.setArray(arr);

      // Remove UV/extra attributes not needed for flat-shaded skyline backdrop
      for (const sem of prim.listSemantics()) {
        if (sem !== 'POSITION' && sem !== 'NORMAL') {
          prim.setAttribute(sem, null);
        }
      }

      // For Buildings: decimate to a crisp distant skyline (drop underside faces, <12m clutter,
      // and keep only the tallest/prominent silhouette triangles per 25m cell).
      if (node.getName() === 'Buildings') {
        const idxAttr = prim.getIndices();
        const normAttr = prim.getAttribute('NORMAL');
        const normArr = normAttr ? normAttr.getArray() : null;
        const triCount = idxAttr ? idxAttr.getCount() / 3 : arr.length / 9;

        const cellSize = 40;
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

          // Drop downward-facing triangles (hidden undersides)
          if (normArr) {
            const ny = (normArr[i0 * 3 + 1] + normArr[i1 * 3 + 1] + normArr[i2 * 3 + 1]) / 3;
            if (ny < -0.5) continue;
          }

          const maxY = Math.max(v0[1], v1[1], v2[1]);
          if (maxY < 16) continue;

          const cx = (v0[0] + v1[0] + v2[0]) / 3;
          const cz = (v0[2] + v1[2] + v2[2]) / 3;
          const key = `${Math.floor(cx / cellSize)},${Math.floor(cz / cellSize)}`;
          const prev = cellMaxH.get(key) ?? 0;
          if (maxY > prev) cellMaxH.set(key, maxY);

          triData.push({ v0, v1, v2, n0: normArr ? [normArr[i0*3], normArr[i0*3+1], normArr[i0*3+2]] : [0,1,0], n1: normArr ? [normArr[i1*3], normArr[i1*3+1], normArr[i1*3+2]] : [0,1,0], n2: normArr ? [normArr[i2*3], normArr[i2*3+1], normArr[i2*3+2]] : [0,1,0], maxY, key });
        }

        const keptPos = [];
        const keptNorm = [];
        for (const td of triData) {
          const cellPeak = cellMaxH.get(td.key) ?? 0;
          if (td.maxY >= 30 || td.maxY >= cellPeak - 2.0) {
            keptPos.push(...td.v0, ...td.v1, ...td.v2);
            keptNorm.push(...td.n0, ...td.n1, ...td.n2);
          }
        }

        pos.setArray(new Float32Array(keptPos));
        if (normAttr) normAttr.setArray(new Float32Array(keptNorm));
        if (idxAttr) prim.setIndices(null);
      }
    }
  }

  // Weld, simplify, quantize, and meshopt-compress for distant mobile-friendly skyline
  await doc.transform(
    dedup(),
    weld({ tolerance: 1.0 }),
    simplify({
      simplifier: MeshoptSimplifier,
      ratio: opts.simplifyRatio,
      error: 0.25,
      lockBorder: false,
    }),
    prune(),
    quantize({
      quantizePosition: 12,
      quantizeNormal: 8,
    }),
    meshopt({ encoder: MeshoptEncoder, level: 'high' })
  );

  // Report output stats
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
  const sizeKb = (fs.statSync(opts.out).size / 1024).toFixed(1);
  console.log(`Wrote ${opts.out} (${sizeKb} KB, ${Math.round(totalTris)} triangles)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
