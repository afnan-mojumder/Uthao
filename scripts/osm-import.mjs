#!/usr/bin/env node
/**
 * osm-import.mjs: turn a real Dhaka neighbourhood from OpenStreetMap into an
 * Uthao district file (nodes, segments, lots), to use as a layout blueprint.
 *
 *   node scripts/osm-import.mjs                      # Mirpur-10, 600 m square
 *   node scripts/osm-import.mjs --center 23.7936,90.4066 --size 600 --name gulshan1 --district gulbari
 *   node scripts/osm-import.mjs --scale 0.75         # compress distances by 25%
 *   node scripts/osm-import.mjs --offline            # reuse the cached Overpass response
 *
 * Options:
 *   --center lat,lon   centre of the square to import (default Mirpur-10 roundabout)
 *   --size m           side of the square in metres (default 600, one district tile)
 *   --scale f          multiply all distances (default 1). Road widths and lot sizes are not scaled.
 *   --origin x,z       world position of the square's north-west corner (default 0,0)
 *   --district id      DistrictId written into the file (default mirpara)
 *   --name slug        output name (default mirpur10)
 *   --out dir          output folder (default data/osm)
 *   --no-lots          skip building lots
 *   --offline          read assets-src/osm/<name>.overpass.json instead of downloading
 *   --source s         auto (default: Overpass, then the main OSM API if Overpass refuses),
 *                      overpass, or osmapi (api.openstreetmap.org only)
 *
 * Output:
 *   <out>/<name>.json       DistrictSchema-shaped data: nodes, segments, lots (pois left empty)
 *   <out>/<name>.meta.json  attribution, the bbox, stats, and POI candidates snapped to nodes
 *
 * Output goes to data/osm/, not data/districts/: validate-data.mjs loads every file in
 * data/districts/ and world.json connectors point at hand-made node ids, so wiring an
 * imported district into the world is a separate, deliberate step.
 *
 * The data is © OpenStreetMap contributors, under the ODbL. Shipping it in the game needs the
 * credit "Map data © OpenStreetMap contributors" and, for the extracted data itself, the ODbL.
 */
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------- arguments

const DEFAULT_CENTER = [23.8069, 90.3687]; // Mirpur-10 roundabout
// Public Overpass servers, tried in turn with backoff when one is busy.
const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
// Fallback when Overpass refuses this network (it bans clients that retry too much).
const OSM_API_URL = 'https://api.openstreetmap.org/api/0.6/map.json';
const USER_AGENT = 'uthao-osm-import/1.1 (game map import script)';

function parseArgs(argv) {
  const opts = {
    center: DEFAULT_CENTER,
    size: 600,
    scale: 1,
    origin: [0, 0],
    originExplicit: false,
    district: 'mirpara',
    name: 'mirpur10',
    out: 'data/osm',
    lots: true,
    offline: false,
    source: 'auto',
  };
  const pair = (v, flag) => {
    const p = String(v).split(',').map(Number);
    if (p.length !== 2 || p.some((n) => !Number.isFinite(n))) throw new Error(`${flag} needs two numbers "a,b"`);
    return p;
  };
  const num = (v, flag) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} needs a positive number`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '--center': opts.center = pair(next(), a); break;
      case '--size': opts.size = num(next(), a); break;
      case '--scale': opts.scale = num(next(), a); break;
      case '--origin': opts.origin = pair(next(), a); opts.originExplicit = true; break;
      case '--district': opts.district = next(); break;
      case '--name': opts.name = next().replace(/[^a-z0-9_-]/gi, ''); break;
      case '--out': opts.out = next(); break;
      case '--no-lots': opts.lots = false; break;
      case '--offline': opts.offline = true; break;
      case '--source': {
        const s = next();
        if (!['auto', 'overpass', 'osmapi'].includes(s)) throw new Error('--source must be auto, overpass or osmapi');
        opts.source = s;
        break;
      }
      case '-h':
      case '--help':
        console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown option ${a} (try --help)`);
    }
  }
  return opts;
}

// ---------------------------------------------------------------- geometry

const M_PER_DEG_LAT = 111_320;

function makeProjection(opts) {
  const [lat0, lon0] = opts.center;
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);
  const half = opts.size / 2;
  const bbox = {
    south: lat0 - half / M_PER_DEG_LAT,
    north: lat0 + half / M_PER_DEG_LAT,
    west: lon0 - half / mPerDegLon,
    east: lon0 + half / mPerDegLon,
  };
  // Local metres from the north-west corner: x grows east, z grows south (world north is -z).
  const local = (lat, lon) => ({
    lx: (lon - bbox.west) * mPerDegLon,
    lz: (bbox.north - lat) * M_PER_DEG_LAT,
  });
  const toWorld = (lx, lz) => ({
    x: round(opts.origin[0] + lx * opts.scale),
    z: round(opts.origin[1] + lz * opts.scale),
  });
  return { bbox, local, toWorld };
}

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function pointSegDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/** Douglas-Peucker on [{lx,lz,...}], keeping first and last. */
function simplify(points, tol) {
  if (points.length <= 2) return points;
  let maxD = -1;
  let idx = 0;
  const a = points[0];
  const b = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = pointSegDist(points[i].lx, points[i].lz, a.lx, a.lz, b.lx, b.lz);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD <= tol) return [a, b];
  const left = simplify(points.slice(0, idx + 1), tol);
  const right = simplify(points.slice(idx), tol);
  return left.slice(0, -1).concat(right);
}

// Same maths as scripts/validate-data.mjs, so a lot we keep is a lot that passes there.
function obbOverlaps(ax, az, ahx, ahz, ayaw, bx, bz, bhx, bhz, byaw) {
  const aux = Math.cos(ayaw), auz = -Math.sin(ayaw), avx = Math.sin(ayaw), avz = Math.cos(ayaw);
  const bux = Math.cos(byaw), buz = -Math.sin(byaw), bvx = Math.sin(byaw), bvz = Math.cos(byaw);
  const dx = bx - ax;
  const dz = bz - az;
  const separated = (tx, tz) => {
    const dist = Math.abs(dx * tx + dz * tz);
    const rA = ahx * Math.abs(aux * tx + auz * tz) + ahz * Math.abs(avx * tx + avz * tz);
    const rB = bhx * Math.abs(bux * tx + buz * tz) + bhz * Math.abs(bvx * tx + bvz * tz);
    return dist >= rA + rB - 1e-4;
  };
  return !(separated(aux, auz) || separated(avx, avz) || separated(bux, buz) || separated(bvx, bvz));
}

function renderRoadWidth(seg) {
  if (seg.divided) return 14.0;
  switch (seg.roadType) {
    case 'flyover': return 12.0;
    case 'main': return 10.0;
    case 'residential':
    case 'service': return 8.0;
    case 'market': return 6.0;
    case 'alley': return 4.0;
    default: return 7.0;
  }
}

// ---------------------------------------------------------------- Overpass

function overpassQuery(b) {
  const bb = `${b.south},${b.west},${b.north},${b.east}`;
  return `[out:json][timeout:90];
(
  way["highway"](${bb});
  way["building"](${bb});
  way["amenity"="marketplace"](${bb});
  node["amenity"](${bb});
  node["shop"](${bb});
  node["highway"~"^(bus_stop|traffic_signals)$"](${bb});
);
out body;
>;
out skel qt;`;
}

/**
 * Overpass, polite version: two tries at most, and none after a 4xx. Overpass bans clients that
 * keep retrying, and a banned or blocked network gets null here so the caller can fall back.
 */
async function fetchOverpass(opts, bbox) {
  console.log(`Downloading OSM data from Overpass for ${opts.size} m around ${opts.center.join(', ')} ...`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const url = OVERPASS_URLS[attempt % OVERPASS_URLS.length];
    const host = new URL(url).host;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ data: overpassQuery(bbox) }),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) return JSON.parse(text);
      console.log(`${host} answered ${res.status}${/banned/i.test(text) ? ' (this network is banned there)' : ''}.`);
      if (res.status >= 400 && res.status < 500) continue;
    } catch (err) {
      console.log(`${host}: ${err instanceof Error ? err.message : err}`);
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 5000));
  }
  return null;
}

/**
 * The main OpenStreetMap API "map" call: everything in a bbox, plus every node of each way that
 * touches it, in the same JSON shape as Overpass. Limits: 50,000 nodes and 0.25 square degrees per
 * call, so a bbox that is too big is split in four. One district is one or a few calls; this is
 * light use, but keep it that way: the cache in assets-src/osm/ means reruns need no network.
 */
async function fetchOsmApi(bbox, depth = 0) {
  const q = `${bbox.west.toFixed(6)},${bbox.south.toFixed(6)},${bbox.east.toFixed(6)},${bbox.north.toFixed(6)}`;
  if (depth === 0) console.log(`Downloading OSM data from api.openstreetmap.org (bbox ${q}) ...`);
  const res = await fetch(`${OSM_API_URL}?bbox=${q}`, { headers: { 'User-Agent': USER_AGENT } });
  if (res.status === 400 && depth < 3) {
    const midLat = (bbox.south + bbox.north) / 2;
    const midLon = (bbox.west + bbox.east) / 2;
    const parts = [
      { south: bbox.south, north: midLat, west: bbox.west, east: midLon },
      { south: bbox.south, north: midLat, west: midLon, east: bbox.east },
      { south: midLat, north: bbox.north, west: bbox.west, east: midLon },
      { south: midLat, north: bbox.north, west: midLon, east: bbox.east },
    ];
    const merged = new Map();
    for (const p of parts) {
      await new Promise((r) => setTimeout(r, 1500));
      for (const el of (await fetchOsmApi(p, depth + 1)).elements) merged.set(`${el.type}/${el.id}`, el);
    }
    return { elements: [...merged.values()] };
  }
  if (!res.ok) throw new Error(`api.openstreetmap.org answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

async function loadOsm(opts, bbox) {
  const cacheDir = path.resolve('assets-src/osm');
  const cacheFile = path.join(cacheDir, `${opts.name}.overpass.json`);
  if (opts.offline) {
    if (!fs.existsSync(cacheFile)) throw new Error(`--offline: no cache at ${cacheFile}`);
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  }
  let json = null;
  if (opts.source === 'overpass' || opts.source === 'auto') {
    json = await fetchOverpass(opts, bbox);
    if (!json && opts.source === 'overpass') throw new Error('Overpass is unavailable. Try --source osmapi.');
  }
  if (!json) json = await fetchOsmApi(bbox);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(json));
  console.log(`Cached raw response at ${path.relative(process.cwd(), cacheFile)}`);
  return json;
}

// ---------------------------------------------------------------- road classification

const SKIP_HIGHWAY = new Set([
  'footway', 'path', 'steps', 'cycleway', 'bridleway', 'corridor', 'platform', 'track',
  'construction', 'proposed', 'abandoned', 'elevator', 'bus_stop', 'raceway', 'escape', 'busway',
]);
const SKIP_SERVICE = new Set(['driveway', 'parking_aisle', 'drive-through', 'emergency_access']);
const MARKET_NAME = /\b(bazar|bazaar|market|hat|haat|mor)\b/i;

const PROFILES = {
  //           width lanes speed traffic ped   risk  flood surface
  trunk:      [14,   3,    60,   0.8,    0.15, 0.2,  0.15, 0.95],
  primary:    [12,   2,    50,   0.75,   0.2,  0.15, 0.2,  0.95],
  secondary:  [11,   2,    40,   0.6,    0.25, 0.15, 0.25, 0.9],
  tertiary:   [10,   2,    40,   0.5,    0.3,  0.12, 0.3,  0.9],
  residential:[7,    1,    25,   0.3,    0.35, 0.1,  0.4,  0.85],
  service:    [6,    1,    20,   0.2,    0.25, 0.15, 0.35, 0.8],
  alley:      [3.5,  1,    15,   0.1,    0.5,  0.3,  0.6,  0.7],
  market:     [6,    1,    15,   0.5,    0.8,  0.2,  0.5,  0.75],
};

function classify(tags) {
  const hw = tags.highway;
  if (!hw || SKIP_HIGHWAY.has(hw) || tags.area === 'yes') return null;
  if (hw === 'service' && SKIP_SERVICE.has(tags.service)) return null;
  const base = hw.replace(/_link$/, '');
  let profile;
  let roadType;
  if (['motorway', 'trunk'].includes(base)) [profile, roadType] = ['trunk', 'main'];
  else if (base === 'primary') [profile, roadType] = ['primary', 'main'];
  else if (base === 'secondary') [profile, roadType] = ['secondary', 'main'];
  else if (base === 'tertiary') [profile, roadType] = ['tertiary', 'main'];
  else if (['residential', 'unclassified', 'road'].includes(base)) [profile, roadType] = ['residential', 'residential'];
  else if (base === 'living_street' || (base === 'service' && tags.service === 'alley')) [profile, roadType] = ['alley', 'alley'];
  else if (base === 'service') [profile, roadType] = ['service', 'service'];
  else if (base === 'pedestrian') [profile, roadType] = ['market', 'market'];
  else return null;
  if (roadType !== 'main' && MARKET_NAME.test(tags.name ?? tags['name:en'] ?? '')) [profile, roadType] = ['market', 'market'];

  const [w, lanes, speed, traffic, ped, risk, flood, surface] = PROFILES[profile];
  const unpaved = /unpaved|dirt|gravel|ground|mud|sand|earth|compacted/.test(tags.surface ?? '');
  const rough = /bad|very_bad|horrible|very_horrible|impassable/.test(tags.smoothness ?? '');
  const noMoto = ['no', 'private'].includes(tags.motorcycle) || tags.motor_vehicle === 'no' ||
    tags.vehicle === 'no' || (tags.access === 'no' && !tags.motorcycle);
  const oneway = tags.oneway === 'yes' || tags.oneway === '1' || tags.oneway === 'true' ? 1
    : tags.oneway === '-1' ? -1
    : tags.junction === 'roundabout' || tags.junction === 'circular' || base === 'motorway' ? 1 : 0;

  const tagWidth = parseFloat(tags.width);
  const tagLanes = parseInt(tags.lanes, 10);
  const tagSpeed = parseInt(tags.maxspeed, 10);
  const extra = ['osm', `highway:${hw}`];
  if (tags.junction === 'roundabout') extra.push('roundabout');
  if (tags.bridge && tags.bridge !== 'no') extra.push('bridge');
  if (unpaved) extra.push('unpaved');

  return {
    oneway,
    attrs: {
      width: Number.isFinite(tagWidth) && tagWidth > 1 ? round(tagWidth) : w,
      surfaceCondition: unpaved ? 0.5 : rough ? 0.6 : surface,
      trafficDensity: traffic,
      speedLimit: Number.isFinite(tagSpeed) && tagSpeed > 0 ? tagSpeed : speed,
      turnRestrictions: [],
      motorcycleAccessible: !noMoto,
      pedestrianDensity: ped,
      riskLevel: Math.min(1, round(risk + (unpaved ? 0.1 : 0), 2)),
      oneWay: oneway !== 0,
      divided: false, // OSM maps divided roads as two one-way ways; the game forbids divided+oneWay.
      lanes: Math.max(1, Math.min(6, Number.isFinite(tagLanes) && tagLanes > 0 ? tagLanes : lanes)),
      roadType,
      floodSensitivity: unpaved ? Math.min(1, flood + 0.2) : flood,
      pickupPractical: profile !== 'trunk',
    },
    extraTags: extra,
  };
}

// ---------------------------------------------------------------- graph

function computeSccs(nodeIds, adj) {
  // Iterative Tarjan returning array of SCC node lists.
  let index = 0;
  const idx = new Map(), low = new Map(), onStack = new Set(), stack = [];
  const sccs = [];
  for (const root of nodeIds) {
    if (idx.has(root)) continue;
    const work = [[root, 0]];
    idx.set(root, index); low.set(root, index); index++;
    stack.push(root); onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, i] = frame;
      const nbrs = adj.get(v) ?? [];
      if (i < nbrs.length) {
        frame[1]++;
        const w = nbrs[i];
        if (!idx.has(w)) {
          idx.set(w, index); low.set(w, index); index++;
          stack.push(w); onStack.add(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), idx.get(w)));
        }
      } else {
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1][0];
          low.set(parent, Math.min(low.get(parent), low.get(v)));
        }
        if (low.get(v) === idx.get(v)) {
          const comp = [];
          let w;
          do {
            w = stack.pop();
            onStack.delete(w);
            comp.push(w);
          } while (w !== v);
          sccs.push(comp);
        }
      }
    }
  }
  return sccs;
}

function largestWcc(nodeIds, adj) {
  const seen = new Set();
  let best = [];
  for (const root of nodeIds) {
    if (seen.has(root)) continue;
    const comp = [];
    const q = [root];
    seen.add(root);
    while (q.length) {
      const v = q.pop();
      comp.push(v);
      for (const w of adj.get(v) ?? []) {
        if (!seen.has(w)) {
          seen.add(w);
          q.push(w);
        }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  return new Set(best);
}

// ---------------------------------------------------------------- main

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const worldPath = path.resolve('data/world.json');
  const worldRef = fs.existsSync(worldPath)
    ? JSON.parse(fs.readFileSync(worldPath, 'utf8')).districts?.find((d) => d.districtId === opts.district)
    : null;
  if (worldRef?.bounds && !opts.originExplicit) {
    opts.origin = [worldRef.bounds.minX, worldRef.bounds.minZ];
  }
  const { bbox, local, toWorld } = makeProjection(opts);
  const osm = await loadOsm(opts, bbox);

  const osmNodes = new Map();
  const ways = [];
  for (const el of osm.elements ?? []) {
    if (el.type === 'node') {
      const prev = osmNodes.get(el.id);
      if (!prev || (!prev.tags && el.tags)) osmNodes.set(el.id, el);
    } else if (el.type === 'way') {
      ways.push(el);
    }
  }
  const pt = (id) => {
    const n = osmNodes.get(id);
    return n ? { id, ...local(n.lat, n.lon), tags: n.tags } : null;
  };
  const inside = (p) => p.lx >= 0 && p.lz >= 0 && p.lx <= opts.size && p.lz <= opts.size;

  // 1. Road ways and how many roads touch each OSM node.
  const roads = [];
  const useCount = new Map();
  for (const w of ways) {
    const cls = w.tags ? classify(w.tags) : null;
    if (!cls) continue;
    roads.push({ way: w, cls });
    for (const id of new Set(w.nodes)) useCount.set(id, (useCount.get(id) ?? 0) + 1);
  }

  // 2. Split each way at junctions, simplify the curves, clip to the square.
  const SIMPLIFY_M = 1.5 / opts.scale;
  const MIN_SEG_M = 4 / opts.scale;
  const edges = []; // {a, b, cls, wayId} in OSM node ids, already oriented for one-ways
  const usedPts = new Map();
  for (const { way, cls } of roads) {
    const pts = way.nodes.map(pt).filter(Boolean);
    const isKey = (p, i) => i === 0 || i === pts.length - 1 || useCount.get(p.id) > 1 ||
      p.tags?.highway === 'traffic_signals';
    let chain = [];
    const flush = () => {
      if (chain.length < 2) return;
      let kept = simplify(chain, SIMPLIFY_M);
      // Drop interior points that would make a very short segment.
      const out = [kept[0]];
      for (let i = 1; i < kept.length; i++) {
        const last = out[out.length - 1];
        const d = Math.hypot(kept[i].lx - last.lx, kept[i].lz - last.lz);
        if (i === kept.length - 1) {
          if (d < MIN_SEG_M && out.length > 1) out.pop();
          out.push(kept[i]);
        } else if (d >= MIN_SEG_M) {
          out.push(kept[i]);
        }
      }
      kept = out;
      for (let i = 0; i + 1 < kept.length; i++) {
        let a = kept[i], b = kept[i + 1];
        if (!inside(a) || !inside(b) || a.id === b.id) continue;
        if (cls.oneway === -1) [a, b] = [b, a];
        usedPts.set(a.id, a);
        usedPts.set(b.id, b);
        edges.push({ a: a.id, b: b.id, cls, wayId: way.id });
      }
    };
    pts.forEach((p, i) => {
      chain.push(p);
      if (i > 0 && isKey(p, i)) {
        flush();
        chain = [p];
      }
    });
  }

  // 3. Remove duplicate edges, keep the largest weakly connected motorcycle network,
  //    then relax only cross-SCC one-way edges until strongly connected.
  const seen = new Set();
  const uniq = edges.filter((e) => {
    const k = e.cls.oneway ? `${e.a}>${e.b}` : [e.a, e.b].sort().join('-');
    if (seen.has(k) || seen.has(`${e.a}-${e.b}`) || seen.has([e.a, e.b].sort().join('-'))) return false;
    seen.add(k);
    return true;
  });
  const wccAdj = new Map();
  const addUndir = (u, v) => {
    if (!wccAdj.has(u)) wccAdj.set(u, []);
    wccAdj.get(u).push(v);
  };
  for (const e of uniq) {
    if (!e.cls.attrs.motorcycleAccessible) continue;
    addUndir(e.a, e.b);
    addUndir(e.b, e.a);
  }
  const core = largestWcc([...wccAdj.keys()], wccAdj);
  const keptEdges = uniq.filter((e) => core.has(e.a) && core.has(e.b));
  const droppedEdges = uniq.length - keptEdges.length;
  if (keptEdges.length === 0) throw new Error('No connected road network found in this area. Try a larger --size.');

  let onewayRelaxed = 0;
  for (;;) {
    const adj = new Map();
    const addArc = (u, v) => {
      if (!adj.has(u)) adj.set(u, []);
      adj.get(u).push(v);
    };
    for (const e of keptEdges) {
      if (!e.cls.attrs.motorcycleAccessible) continue;
      addArc(e.a, e.b);
      if (!e.cls.oneway) addArc(e.b, e.a);
      if (!adj.has(e.b)) adj.set(e.b, []);
    }
    const sccs = computeSccs([...adj.keys()], adj);
    if (sccs.length <= 1) break;
    const compOf = new Map();
    sccs.forEach((comp, cid) => comp.forEach((n) => compOf.set(n, cid)));
    let changed = false;
    for (const e of keptEdges) {
      if (!e.cls.attrs.motorcycleAccessible || !e.cls.oneway) continue;
      if (compOf.get(e.a) !== compOf.get(e.b)) {
        e.cls = {
          ...e.cls,
          oneway: false,
          attrs: { ...e.cls.attrs, oneWay: false },
          extraTags: e.cls.extraTags.includes('osm:oneway-relaxed')
            ? e.cls.extraTags
            : [...e.cls.extraTags, 'osm:oneway-relaxed'],
        };
        onewayRelaxed++;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // 4. Game nodes and segments.
  const did = opts.district;
  const nodeIdOf = new Map();
  const nodes = [];
  const degree = new Map();
  for (const e of keptEdges) {
    for (const [u, v] of [[e.a, e.b], [e.b, e.a]]) {
      if (!degree.has(u)) degree.set(u, new Set());
      degree.get(u).add(v);
    }
  }
  const nodeFor = (osmId) => {
    if (nodeIdOf.has(osmId)) return nodeIdOf.get(osmId);
    const p = usedPts.get(osmId);
    const id = `${did}_osm_n${nodes.length}`;
    const deg = degree.get(osmId)?.size ?? 0;
    const { x, z } = toWorld(p.lx, p.lz);
    const tags = ['osm', `osm:node/${osmId}`];
    const edgeM = 5;
    if (p.lx < edgeM || p.lz < edgeM || p.lx > opts.size - edgeM || p.lz > opts.size - edgeM) tags.push('edge');
    if (deg === 2) tags.push('shape');
    const node = { nodeId: id, x, z, kind: deg <= 1 ? 'deadEnd' : 'junction', tags };
    if (p.tags?.highway === 'traffic_signals' || p.tags?.crossing === 'traffic_signals') node.signal = true;
    nodes.push(node);
    nodeIdOf.set(osmId, id);
    return id;
  };
  const segments = [];
  for (const e of keptEdges) {
    const startNodeId = nodeFor(e.a);
    const endNodeId = nodeFor(e.b);
    segments.push({
      segmentId: `S_${did}_osm_${segments.length + 1}`,
      startNodeId,
      endNodeId,
      ...e.cls.attrs,
      district: did,
      tags: [...e.cls.extraTags, `osm:way/${e.wayId}`],
    });
  }
  const nodeById = new Map(nodes.map((n) => [n.nodeId, n]));

  // 5. Building lots from OSM footprints, kept only where they pass the validator's rules.
  const lots = [];
  let lotCandidates = 0;
  if (opts.lots) {
    const segBoxes = segments
      .filter((s) => s.roadType !== 'flyover')
      .map((s) => {
        const a = nodeById.get(s.startNodeId), b = nodeById.get(s.endNodeId);
        const dx = b.x - a.x, dz = b.z - a.z;
        return {
          cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2,
          hx: Math.max(s.width, renderRoadWidth(s)) / 2 + (s.roadType === 'alley' ? 0.28 : 1.88),
          hz: Math.hypot(dx, dz) / 2, yaw: Math.atan2(dx, dz),
        };
      });
    for (const w of ways) {
      if (!w.tags?.building || w.nodes.length < 4) continue;
      const pts = w.nodes.map(pt).filter(Boolean).map((p) => ({ ...p, ...toWorld(p.lx, p.lz) }));
      if (pts.length < 4 || !pts.every(inside)) continue;
      lotCandidates++;
      // Orientation from the longest wall; extents along that wall and across it.
      let best = 0, ux = 1, uz = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z;
        const l = Math.hypot(dx, dz);
        if (l > best) [best, ux, uz] = [l, dx / l, dz / l];
      }
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const p of pts) {
        const u = p.x * ux + p.z * uz, v = -p.x * uz + p.z * ux;
        minU = Math.min(minU, u); maxU = Math.max(maxU, u);
        minV = Math.min(minV, v); maxV = Math.max(maxV, v);
      }
      const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2;
      const cx = cu * ux - cv * uz, cz = cu * uz + cv * ux;
      const width = round(Math.min(22, Math.max(10, maxU - minU)));
      const depth = round(Math.min(16, Math.max(10, maxV - minV)));
      const yaw = round(Math.atan2(-uz, ux), 3); // validator's lot u-axis is (cos yaw, -sin yaw)
      const lot = { x: round(cx), z: round(cz), width, depth, facingHeading: yaw };
      const hitsRoad = segBoxes.some((r) =>
        Math.hypot(r.cx - lot.x, r.cz - lot.z) < r.hz + r.hx + 20 &&
        obbOverlaps(lot.x, lot.z, width / 2, depth / 2, yaw, r.cx, r.cz, r.hx, r.hz, r.yaw));
      if (hitsRoad) continue;
      const hitsLot = lots.some((o) =>
        Math.hypot(o.x - lot.x, o.z - lot.z) < 30 &&
        obbOverlaps(lot.x, lot.z, width / 2, depth / 2, yaw, o.x, o.z, o.width / 2, o.depth / 2, o.facingHeading));
      if (hitsLot) continue;
      const b = w.tags.building;
      const zone = /^(commercial|retail|office|hotel|supermarket|kiosk|shop)$/.test(b) ? 'commercial'
        : /^(school|hospital|government|public|mosque|temple|church|civic|university|college|religious)$/.test(b) ? 'civic'
        : w.tags.shop || w.tags.amenity === 'marketplace' ? 'market'
        : 'residential';
      lots.push({ lotId: `lot_${did}_osm_${lots.length + 1}`, ...lot, zone });
    }
  }

  // 6. POI candidates, snapped to the nearest node. They need name keys in dialogue before they can be real POIs.
  const POI_KIND = [
    [(t) => t.amenity === 'fuel', 'fuel'],
    [(t) => t.amenity === 'pharmacy' || t.shop === 'chemist', 'pharmacy'],
    [(t) => ['school', 'college', 'kindergarten', 'university'].includes(t.amenity), 'school'],
    [(t) => ['hospital', 'clinic', 'doctors'].includes(t.amenity), 'hospital'],
    [(t) => t.amenity === 'marketplace' || ['supermarket', 'mall', 'convenience', 'greengrocer'].includes(t.shop), 'market'],
    [(t) => t.highway === 'bus_stop' || t.public_transport === 'platform', 'busStop'],
    [(t) => ['cafe', 'fast_food'].includes(t.amenity) || t.shop === 'tea', 'teaStall'],
    [(t) => ['car_repair', 'motorcycle'].includes(t.shop) || t.amenity === 'motorcycle_repair', 'garage'],
  ];
  const poiCandidates = [];
  for (const n of osmNodes.values()) {
    if (!n.tags) continue;
    const kind = POI_KIND.find(([test]) => test(n.tags))?.[1];
    if (!kind) continue;
    const p = local(n.lat, n.lon);
    if (!inside(p)) continue;
    const { x, z } = toWorld(p.lx, p.lz);
    let nearest = null, nd = Infinity;
    for (const g of nodes) {
      const d = Math.hypot(g.x - x, g.z - z);
      if (d < nd) [nearest, nd] = [g, d];
    }
    if (nd > 40) continue;
    poiCandidates.push({ kind, nodeId: nearest.nodeId, distanceM: round(nd), x, z, osm: `node/${n.id}`, osmName: n.tags.name ?? n.tags['name:en'] ?? null });
  }

  // 7. Check what validate-data.mjs will check.
  const problems = [];
  for (const s of segments) {
    const a = nodeById.get(s.startNodeId), b = nodeById.get(s.endNodeId);
    if (Math.hypot(b.x - a.x, b.z - a.z) < 0.5) problems.push(`zero-length ${s.segmentId}`);
  }
  const fwd = new Map(), rev = new Map();
  for (const s of segments.filter((x) => x.motorcycleAccessible)) {
    for (const m of [fwd, rev]) for (const id of [s.startNodeId, s.endNodeId]) if (!m.has(id)) m.set(id, []);
    fwd.get(s.startNodeId).push(s.endNodeId); rev.get(s.endNodeId).push(s.startNodeId);
    if (!s.oneWay) { fwd.get(s.endNodeId).push(s.startNodeId); rev.get(s.startNodeId).push(s.endNodeId); }
  }
  const reach = (m) => {
    const start = m.keys().next().value, seenN = new Set([start]), q = [start];
    while (q.length) for (const nx of m.get(q.shift()) ?? []) if (!seenN.has(nx)) { seenN.add(nx); q.push(nx); }
    return seenN.size;
  };
  if (reach(fwd) !== fwd.size || reach(rev) !== rev.size) problems.push('motorcycle network is not strongly connected');
  if (problems.length) throw new Error(`Generated data would fail validation:\n  ${problems.join('\n  ')}`);

  // 8. Write.
  const districtName = worldRef?.name ?? (did === 'mirpara' ? { bn: 'মিরপাড়া', en: 'Mirpara' } : { bn: did, en: did });
  const district = { districtId: did, name: districtName, nodes, segments, pois: [], lots };
  const count = (k) => segments.filter((s) => s.roadType === k).length;
  const lengthM = segments.reduce((sum, s) => {
    const a = nodeById.get(s.startNodeId), b = nodeById.get(s.endNodeId);
    return sum + Math.hypot(b.x - a.x, b.z - a.z);
  }, 0);
  const meta = {
    attribution: 'Map data © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0: https://www.openstreetmap.org/copyright',
    generatedBy: 'scripts/osm-import.mjs',
    generatedAt: new Date().toISOString(),
    source: { center: opts.center, sizeM: opts.size, bbox, osmTimestamp: osm.osm3s?.timestamp_osm_base ?? null },
    transform: { origin: opts.origin, scale: opts.scale, axes: 'x = east, z = south (world north is -z)' },
    stats: {
      nodes: nodes.length,
      segments: segments.length,
      roadLengthM: Math.round(lengthM),
      byRoadType: Object.fromEntries(['main', 'residential', 'service', 'alley', 'market'].map((k) => [k, count(k)])),
      oneWaySegments: segments.filter((s) => s.oneWay).length,
      onewayRelaxed,
      signals: nodes.filter((n) => n.signal).length,
      droppedDisconnectedEdges: droppedEdges,
      lots: lots.length,
      buildingFootprints: lotCandidates,
      poiCandidates: poiCandidates.length,
    },
    poiCandidates,
  };
  fs.mkdirSync(opts.out, { recursive: true });
  const outFile = path.join(opts.out, `${opts.name}.json`);
  const metaFile = path.join(opts.out, `${opts.name}.meta.json`);
  fs.writeFileSync(outFile, JSON.stringify(district, null, 2) + '\n');
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n');

  console.log(`Wrote ${outFile} and ${metaFile}`);
  console.log(JSON.stringify(meta.stats, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
