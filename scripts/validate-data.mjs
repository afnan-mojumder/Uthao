import fs from 'node:fs';
import path from 'node:path';
import {
  DistrictSchema,
  ArchetypesDataSchema,
  EncounterDefSchema,
  WorldDataSchema,
  MissionDefSchema,
  EndingDefSchema,
  CharactersDataSchema,
  BikesDataSchema,
  DialogueDataSchema,
} from '../src/sim/schemas.ts';

// T7.5: load the canonical character ids up front so encounters/missions
// below can be checked against them (catches the `kamal_bhai` vs
// `char_kamal` split class of bug: a characterId that no character
// actually has).
const charactersPathForIds = path.resolve('data/characters.json');
let validCharacterIds = new Set();
const validCharactersMap = new Map();
if (fs.existsSync(charactersPathForIds)) {
  const rawChars = JSON.parse(fs.readFileSync(charactersPathForIds, 'utf-8'));
  validCharacterIds = new Set(rawChars.map((c) => c.id));
  for (const c of rawChars) validCharactersMap.set(c.id, c);
}

function collectCharacterIds(value, out) {
  if (Array.isArray(value)) {
    for (const item of value) collectCharacterIds(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (key === 'characterId' && typeof v === 'string') {
        out.push(v);
      } else {
        collectCharacterIds(v, out);
      }
    }
  }
}

function checkCharacterIds(value, label) {
  const found = [];
  collectCharacterIds(value, found);
  for (const cid of found) {
    if (!validCharacterIds.has(cid)) {
      console.error(`${label}: characterId '${cid}' not found in data/characters.json`);
      process.exit(1);
    }
  }
}

// Validate dialogue files
const dialogueDir = path.resolve('data/dialogue');
const dicts = { bn: {}, en: {} };
if (fs.existsSync(dialogueDir)) {
  const langs = ['bn', 'en'];

  for (const lang of langs) {
    const langDir = path.join(dialogueDir, lang);
    if (fs.existsSync(langDir)) {
      const files = fs.readdirSync(langDir);
      for (const file of files) {
        if (file.endsWith('.json')) {
          const filePath = path.join(langDir, file);
          try {
            const content = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
            Object.assign(dicts[lang], content);
          } catch (err) {
            console.error(`Invalid JSON in ${filePath}:`, err);
            process.exit(1);
          }
        }
      }
    }
  }

  // Verify per-file bidirectional key parity between bn and en dialogue files
  const bnDir = path.join(dialogueDir, 'bn');
  const enDir = path.join(dialogueDir, 'en');
  if (fs.existsSync(bnDir) && fs.existsSync(enDir)) {
    const bnFiles = fs.readdirSync(bnDir).filter((f) => f.endsWith('.json')).sort();
    const enFiles = fs.readdirSync(enDir).filter((f) => f.endsWith('.json')).sort();
    if (bnFiles.join(',') !== enFiles.join(',')) {
      console.error(`Dialogue file list mismatch between bn (${bnFiles.join(', ')}) and en (${enFiles.join(', ')})`);
      process.exit(1);
    }
    for (const file of enFiles) {
      const enContent = JSON.parse(fs.readFileSync(path.join(enDir, file), 'utf-8'));
      const bnContent = JSON.parse(fs.readFileSync(path.join(bnDir, file), 'utf-8'));
      const missingInBn = Object.keys(enContent).filter((k) => typeof bnContent[k] === 'undefined');
      const missingInEn = Object.keys(bnContent).filter((k) => typeof enContent[k] === 'undefined');
      if (missingInBn.length > 0 || missingInEn.length > 0) {
        console.error(`Key parity mismatch in dialogue file '${file}': missingInBn=${missingInBn.length}, missingInEn=${missingInEn.length}`);
        process.exit(1);
      }
    }
  }

  // Verify two-way key parity between bn and en dialogue dictionaries
  const enKeys = Object.keys(dicts.en);
  const missingBnKeys = enKeys.filter((k) => typeof dicts.bn[k] === 'undefined');
  if (missingBnKeys.length > 0) {
    console.error(`Missing bn dialogue keys (${missingBnKeys.length}):`, missingBnKeys);
    process.exit(1);
  }
  const bnKeys = Object.keys(dicts.bn);
  const missingEnKeys = bnKeys.filter((k) => typeof dicts.en[k] === 'undefined');
  if (missingEnKeys.length > 0) {
    console.error(`Missing en dialogue keys (${missingEnKeys.length}):`, missingEnKeys);
    process.exit(1);
  }
}

// Validate district files
function renderRoadWidth(seg) {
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

function obbOverlaps(ax, az, ahx, ahz, ayaw, bx, bz, bhx, bhz, byaw) {
  const aux = Math.cos(ayaw);
  const auz = -Math.sin(ayaw);
  const avx = Math.sin(ayaw);
  const avz = Math.cos(ayaw);
  const bux = Math.cos(byaw);
  const buz = -Math.sin(byaw);
  const bvx = Math.sin(byaw);
  const bvz = Math.cos(byaw);
  const dx = bx - ax;
  const dz = bz - az;

  const separated = (tx, tz) => {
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

const loadedDistricts = new Map();
const districtsDir = path.resolve('data/districts');
if (fs.existsSync(districtsDir)) {
  const files = fs.readdirSync(districtsDir);
  for (const file of files) {
    if (file.endsWith('.json')) {
      const filePath = path.join(districtsDir, file);
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const result = DistrictSchema.safeParse(raw);
        if (!result.success) {
          console.error(`Schema validation failed for ${filePath}:`, result.error.format());
          process.exit(1);
        }

        const district = result.data;
        loadedDistricts.set(district.districtId, district);

        // Check 1: Every string key exists in bn + en
        for (const poi of district.pois) {
          if (typeof dicts.en[poi.nameKey] === 'undefined') {
            console.error(`District ${filePath}: POI nameKey '${poi.nameKey}' missing in en dialogue`);
            process.exit(1);
          }
          if (typeof dicts.bn[poi.nameKey] === 'undefined') {
            console.error(`District ${filePath}: POI nameKey '${poi.nameKey}' missing in bn dialogue`);
            process.exit(1);
          }
        }

        // Check 2: Every POI on a pickupPractical segment
        for (const poi of district.pois) {
          const onPractical = district.segments.some(
            (s) => (s.startNodeId === poi.nodeId || s.endNodeId === poi.nodeId) && s.pickupPractical
          );
          if (!onPractical) {
            console.error(`District ${filePath}: POI ${poi.id} (${poi.nodeId}) is not on any pickupPractical segment`);
            process.exit(1);
          }
        }

        const nodeMap = new Map(district.nodes.map((n) => [n.nodeId, n]));

        // Check 2b: Segment geometry validity (>0 length, no one-way divided medians)
        for (const seg of district.segments) {
          const sNode = nodeMap.get(seg.startNodeId);
          const eNode = nodeMap.get(seg.endNodeId);
          if (!sNode || !eNode) {
            console.error(`District ${filePath}: segment ${seg.segmentId} references missing node`);
            process.exit(1);
          }
          const len = Math.hypot(eNode.x - sNode.x, eNode.z - sNode.z);
          if (len <= 0.1) {
            console.error(`District ${filePath}: zero-length segment ${seg.segmentId}`);
            process.exit(1);
          }
          if (seg.oneWay && seg.divided) {
            console.error(`District ${filePath}: one-way segment ${seg.segmentId} must not have divided=true central median`);
            process.exit(1);
          }
          if (!(seg.width > 0) || !(seg.speedLimit > 0)) {
            console.error(`District ${filePath}: segment ${seg.segmentId} must have positive width and speedLimit`);
            process.exit(1);
          }
        }

        // Check 2c: Building lot OBB vs road/sidewalk and lot-vs-lot overlap validation
        const lots = district.lots ?? [];
        for (let i = 0; i < lots.length; i++) {
          const lot = lots[i];
          if (lot.width < 10 || lot.width > 22 || lot.depth < 10 || lot.depth > 16) {
            console.error(
              `District ${filePath}: building lot ${lot.lotId} footprint ${lot.width}x${lot.depth} outside [10..22]x[10..16]`
            );
            process.exit(1);
          }
          for (const seg of district.segments) {
            if (seg.roadType === 'flyover') continue;
            const sNode = nodeMap.get(seg.startNodeId);
            const eNode = nodeMap.get(seg.endNodeId);
            if (!sNode || !eNode) continue;
            const dx = eNode.x - sNode.x;
            const dz = eNode.z - sNode.z;
            const len = Math.hypot(dx, dz);
            if (len < 0.1) continue;
            const roadW = Math.max(seg.width, renderRoadWidth(seg));
            const sidewalkW = seg.roadType === 'alley' ? 0.28 : 1.88;
            if (
              obbOverlaps(
                lot.x,
                lot.z,
                lot.width / 2,
                lot.depth / 2,
                lot.facingHeading,
                (sNode.x + eNode.x) / 2,
                (sNode.z + eNode.z) / 2,
                roadW / 2 + sidewalkW,
                len / 2,
                Math.atan2(dx, dz)
              )
            ) {
              console.error(
                `District ${filePath}: building lot ${lot.lotId} overlaps road/sidewalk of ${seg.segmentId}`
              );
              process.exit(1);
            }
          }
          for (let j = i + 1; j < lots.length; j++) {
            const other = lots[j];
            if (
              obbOverlaps(
                lot.x,
                lot.z,
                lot.width / 2,
                lot.depth / 2,
                lot.facingHeading,
                other.x,
                other.z,
                other.width / 2,
                other.depth / 2,
                other.facingHeading
              )
            ) {
              console.error(
                `District ${filePath}: building lot ${lot.lotId} overlaps lot ${other.lotId}`
              );
              process.exit(1);
            }
          }
        }

        // Check 3: Every divided road has a U-turn node every <= 400 m
        const dividedSegs = district.segments.filter((s) => s.divided);
        if (dividedSegs.length > 0) {
          const uturnNodeIds = new Set(
            district.nodes
              .filter((n) => n.kind === 'uturn' || (n.tags && n.tags.includes('uturn')))
              .map((n) => n.nodeId)
          );

          for (const seg of dividedSegs) {
            const sNode = nodeMap.get(seg.startNodeId);
            const eNode = nodeMap.get(seg.endNodeId);
            if (!sNode || !eNode) continue;
            const midX = (sNode.x + eNode.x) / 2;
            const midZ = (sNode.z + eNode.z) / 2;

            let nearestDist = Infinity;
            for (const uId of uturnNodeIds) {
              const uNode = nodeMap.get(uId);
              if (uNode) {
                const d = Math.hypot(uNode.x - midX, uNode.z - midZ);
                if (d < nearestDist) nearestDist = d;
              }
            }
            if (nearestDist > 400) {
              console.error(
                `District ${filePath}: divided segment ${seg.segmentId} is ${nearestDist.toFixed(1)}m from nearest U-turn (max 400m)`
              );
              process.exit(1);
            }
          }
        }

        // Check 4: Graph strongly connected for motorcycles (excluding inaccessible)
        const motoSegs = district.segments.filter((s) => s.motorcycleAccessible);
        if (motoSegs.length > 0) {
          const adj = new Map();
          const revAdj = new Map();
          const accessibleNodes = new Set();

          for (const s of motoSegs) {
            accessibleNodes.add(s.startNodeId);
            accessibleNodes.add(s.endNodeId);
            if (!adj.has(s.startNodeId)) adj.set(s.startNodeId, []);
            if (!adj.has(s.endNodeId)) adj.set(s.endNodeId, []);
            if (!revAdj.has(s.startNodeId)) revAdj.set(s.startNodeId, []);
            if (!revAdj.has(s.endNodeId)) revAdj.set(s.endNodeId, []);

            adj.get(s.startNodeId).push(s.endNodeId);
            revAdj.get(s.endNodeId).push(s.startNodeId);

            if (!s.oneWay) {
              adj.get(s.endNodeId).push(s.startNodeId);
              revAdj.get(s.startNodeId).push(s.endNodeId);
            }
          }

          const startNode = accessibleNodes.values().next().value;
          if (startNode) {
            // Forward BFS
            const visited = new Set();
            const queue = [startNode];
            visited.add(startNode);
            while (queue.length > 0) {
              const curr = queue.shift();
              for (const next of (adj.get(curr) || [])) {
                if (!visited.has(next)) {
                  visited.add(next);
                  queue.push(next);
                }
              }
            }

            // Backward BFS
            const revVisited = new Set();
            const revQueue = [startNode];
            revVisited.add(startNode);
            while (revQueue.length > 0) {
              const curr = revQueue.shift();
              for (const next of (revAdj.get(curr) || [])) {
                if (!revVisited.has(next)) {
                  revVisited.add(next);
                  revQueue.push(next);
                }
              }
            }

            if (visited.size !== accessibleNodes.size || revVisited.size !== accessibleNodes.size) {
              console.error(
                `District ${filePath}: motorcycle road network is not strongly connected! ` +
                  `Reachable forward: ${visited.size}/${accessibleNodes.size}, reachable backward: ${revVisited.size}/${accessibleNodes.size}`
              );
              process.exit(1);
            }
          }
        }

        // Check 4b: No orphaned nodes with zero connected segments
        const connectedNodes = new Set();
        for (const s of district.segments) {
          connectedNodes.add(s.startNodeId);
          connectedNodes.add(s.endNodeId);
        }
        const orphanNodes = district.nodes
          .map((n) => n.nodeId)
          .filter((id) => !connectedNodes.has(id));
        if (orphanNodes.length > 0) {
          console.error(
            `District ${filePath}: orphaned node(s) with no connected segments: ${orphanNodes.join(', ')}`
          );
          process.exit(1);
        }
      } catch (err) {
        console.error(`Failed reading district ${filePath}:`, err);
        process.exit(1);
      }
    }
  }
}

// Validate world.json file
const worldPath = path.resolve('data/world.json');
if (fs.existsSync(worldPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(worldPath, 'utf-8'));
    const result = WorldDataSchema.safeParse(raw);
    if (!result.success) {
      console.error(`Schema validation failed for ${worldPath}:`, result.error.format());
      process.exit(1);
    }

    const world = result.data;
    if (!world.calibration) {
      console.error(`World ${worldPath}: missing affine map calibration`);
      process.exit(1);
    }
    const calDet =
      world.calibration.a * world.calibration.d -
      world.calibration.b * world.calibration.c;
    if (!Number.isFinite(calDet) || Math.abs(calDet) <= 1e-12) {
      console.error(`World ${worldPath}: degenerate affine map calibration (det=${calDet})`);
      process.exit(1);
    }
    const worldNodes = new Map();
    const worldLots = [];
    let totalSignals = 0;

    for (const dRef of world.districts) {
      const dist = loadedDistricts.get(dRef.districtId);
      if (!dist) {
        console.error(`World ${worldPath}: referenced district '${dRef.districtId}' missing`);
        process.exit(1);
      }
      for (const n of dist.nodes) {
        worldNodes.set(n.nodeId, n);
        if (n.signal === true) totalSignals++;
      }
      for (const lot of dist.lots ?? []) {
        worldLots.push({ districtId: dist.districtId, lot });
      }
    }

    if (totalSignals < 12) {
      console.error(`World ${worldPath}: only ${totalSignals} signaled junctions across 7 districts (expected >= 12)`);
      process.exit(1);
    }

    for (const dId of ['mirpara', 'fulgate', 'puranpara', 'motinagar']) {
      const dist = loadedDistricts.get(dId);
      if (!dist || !dist.segments.some((s) => s.roadType === 'market')) {
        console.error(`World ${worldPath}: district '${dId}' must have roadType === 'market' segments`);
        process.exit(1);
      }
    }

    const mohakhal = loadedDistricts.get('mohakhal');
    if (mohakhal) {
      for (const fId of ['mohakhal_fly_w', 'mohakhal_fly_mid', 'mohakhal_fly_e']) {
        const fn = mohakhal.nodes.find((n) => n.nodeId === fId);
        if (!fn || (fn.y ?? 0) < 5.5) {
          console.error(`Mohakhal flyover node '${fId}' must have y >= 5.5m (got ${fn?.y ?? 0})`);
          process.exit(1);
        }
      }
    }

    for (const conn of world.connectors) {
      const sNode = worldNodes.get(conn.startNodeId);
      const eNode = worldNodes.get(conn.endNodeId);
      if (!sNode || !eNode) {
        console.error(`World ${worldPath}: connector ${conn.segmentId} references missing node`);
        process.exit(1);
      }
      const dx = eNode.x - sNode.x;
      const dz = eNode.z - sNode.z;
      const len = Math.hypot(dx, dz);
      if (len < 20) {
        console.error(`World ${worldPath}: connector ${conn.segmentId} length ${len.toFixed(2)}m < 20m`);
        process.exit(1);
      }
      if (conn.oneWay && conn.divided) {
        console.error(`World ${worldPath}: one-way connector ${conn.segmentId} must not have divided=true`);
        process.exit(1);
      }
      const roadW = Math.max(conn.width, renderRoadWidth(conn));
      const sidewalkW = conn.roadType === 'alley' ? 0.28 : 1.88;
      const cx = (sNode.x + eNode.x) / 2;
      const cz = (sNode.z + eNode.z) / 2;
      const yaw = Math.atan2(dx, dz);
      for (const { districtId, lot } of worldLots) {
        if (
          obbOverlaps(
            lot.x,
            lot.z,
            lot.width / 2,
            lot.depth / 2,
            lot.facingHeading,
            cx,
            cz,
            roadW / 2 + sidewalkW,
            len / 2,
            yaw
          )
        ) {
          console.error(
            `World ${worldPath}: building lot ${lot.lotId} (${districtId}) overlaps connector ${conn.segmentId}`
          );
          process.exit(1);
        }
      }
    }

    // Cross-district lot-vs-lot overlap check
    for (let i = 0; i < worldLots.length; i++) {
      const a = worldLots[i];
      for (let j = i + 1; j < worldLots.length; j++) {
        const b = worldLots[j];
        if (a.districtId === b.districtId) continue;
        if (
          obbOverlaps(
            a.lot.x,
            a.lot.z,
            a.lot.width / 2,
            a.lot.depth / 2,
            a.lot.facingHeading,
            b.lot.x,
            b.lot.z,
            b.lot.width / 2,
            b.lot.depth / 2,
            b.lot.facingHeading
          )
        ) {
          console.error(
            `World ${worldPath}: cross-district lot overlap ${a.districtId}/${a.lot.lotId} <-> ${b.districtId}/${b.lot.lotId}`
          );
          process.exit(1);
        }
      }
    }

    // Unified world motorcycle strong connectivity & reachability of all POIs + §5 features from Mirpara (art_n_0)
    const allWorldSegs = [
      ...world.districts.flatMap((dRef) => loadedDistricts.get(dRef.districtId).segments),
      ...world.connectors,
    ];
    const worldAdj = new Map();
    const worldRevAdj = new Map();
    const accessibleWorldNodes = new Set();
    for (const s of allWorldSegs) {
      if (!s.motorcycleAccessible) continue;
      accessibleWorldNodes.add(s.startNodeId);
      accessibleWorldNodes.add(s.endNodeId);
      if (!worldAdj.has(s.startNodeId)) worldAdj.set(s.startNodeId, []);
      if (!worldAdj.has(s.endNodeId)) worldAdj.set(s.endNodeId, []);
      if (!worldRevAdj.has(s.startNodeId)) worldRevAdj.set(s.startNodeId, []);
      if (!worldRevAdj.has(s.endNodeId)) worldRevAdj.set(s.endNodeId, []);
      worldAdj.get(s.startNodeId).push(s.endNodeId);
      worldRevAdj.get(s.endNodeId).push(s.startNodeId);
      if (!s.oneWay) {
        worldAdj.get(s.endNodeId).push(s.startNodeId);
        worldRevAdj.get(s.startNodeId).push(s.endNodeId);
      }
    }
    const bfsReach = (start, graph) => {
      const seen = new Set([start]);
      const q = [start];
      for (let i = 0; i < q.length; i++) {
        for (const nxt of graph.get(q[i]) ?? []) {
          if (!seen.has(nxt)) {
            seen.add(nxt);
            q.push(nxt);
          }
        }
      }
      return seen;
    };
    const worldOrigin = 'art_n_0';
    const fwdWorld = bfsReach(worldOrigin, worldAdj);
    const revWorld = bfsReach(worldOrigin, worldRevAdj);
    if (fwdWorld.size !== accessibleWorldNodes.size || revWorld.size !== accessibleWorldNodes.size) {
      console.error(
        `World ${worldPath}: unified motorcycle network is not strongly connected from ${worldOrigin} ` +
          `(fwd ${fwdWorld.size}/${accessibleWorldNodes.size}, rev ${revWorld.size}/${accessibleWorldNodes.size})`
      );
      process.exit(1);
    }
    for (const dRef of world.districts) {
      const dist = loadedDistricts.get(dRef.districtId);
      for (const poi of dist.pois) {
        if (!fwdWorld.has(poi.nodeId) || !revWorld.has(poi.nodeId)) {
          console.error(`World ${worldPath}: POI ${poi.id} (${poi.nodeId}) not reachable round-trip from ${worldOrigin}`);
          process.exit(1);
        }
      }
    }
    for (const feature of ['flyover', 'uturn', 'alley', 'market']) {
      const featureSegs = allWorldSegs.filter(
        (s) => s.motorcycleAccessible && (s.roadType === feature || (s.tags && s.tags.includes(feature)))
      );
      if (featureSegs.length === 0) {
        console.error(`World ${worldPath}: missing accessible ${feature} segments`);
        process.exit(1);
      }
    }
  } catch (err) {
    console.error(`Failed reading world ${worldPath}:`, err);
    process.exit(1);
  }
}

// Validate archetypes file
const archetypesPath = path.resolve('data/archetypes.json');
if (fs.existsSync(archetypesPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(archetypesPath, 'utf-8'));
    const result = ArchetypesDataSchema.safeParse(raw);
    if (!result.success) {
      console.error(`Schema validation failed for ${archetypesPath}:`, result.error.format());
      process.exit(1);
    }
    const seenPassengerNames = new Set();
    for (const [archId, archDef] of Object.entries(result.data)) {
      const archPortraitPath = path.resolve('public/assets/portraits', `${archId}.webp`);
      if (!fs.existsSync(archPortraitPath)) {
        console.error(`Archetype '${archId}': missing portrait file ${archPortraitPath}`);
        process.exit(1);
      }
      for (const nameKey of archDef.names) {
        if (seenPassengerNames.has(nameKey)) {
          console.error(`Archetypes ${archetypesPath}: duplicate passenger name key '${nameKey}' in '${archId}'`);
          process.exit(1);
        }
        seenPassengerNames.add(nameKey);
        if (typeof dicts.en[nameKey] === 'undefined') {
          console.error(`Archetype '${archId}': passenger nameKey '${nameKey}' missing in en dialogue`);
          process.exit(1);
        }
        if (typeof dicts.bn[nameKey] === 'undefined') {
          console.error(`Archetype '${archId}': passenger nameKey '${nameKey}' missing in bn dialogue`);
          process.exit(1);
        }
      }
    }
  } catch (err) {
    console.error(`Failed reading archetypes ${archetypesPath}:`, err);
    process.exit(1);
  }
}

// Validate encounters
const loadedEncountersMap = new Map();
const flagSetters = new Set(['ch6_decision_made=true']);
const startMissionTargets = [];
const encountersDir = path.resolve('data/encounters');
if (fs.existsSync(encountersDir)) {
  const files = fs.readdirSync(encountersDir);
  for (const file of files) {
    if (file.endsWith('.json')) {
      const filePath = path.join(encountersDir, file);
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (!Array.isArray(raw)) {
          console.error(`Expected array of encounters in ${filePath}`);
          process.exit(1);
        }
        for (const enc of raw) {
          const res = EncounterDefSchema.safeParse(enc);
          if (!res.success) {
            console.error(`Encounter schema error in ${filePath} (${enc?.id}):`, res.error.format());
            process.exit(1);
          }
          loadedEncountersMap.set(enc.id, enc);
          checkCharacterIds(enc, `Encounter ${enc.id} in ${filePath}`);
          if (typeof dicts.en[enc.lineKey] === 'undefined') {
            console.error(`Encounter ${enc.id} in ${filePath}: lineKey '${enc.lineKey}' missing in en dialogue`);
            process.exit(1);
          }
          if (typeof dicts.bn[enc.lineKey] === 'undefined') {
            console.error(`Encounter ${enc.id} in ${filePath}: lineKey '${enc.lineKey}' missing in bn dialogue`);
            process.exit(1);
          }
          if (enc.cueKey) {
            if (typeof dicts.en[enc.cueKey] === 'undefined') {
              console.error(`Encounter ${enc.id} in ${filePath}: cueKey '${enc.cueKey}' missing in en dialogue`);
              process.exit(1);
            }
            if (typeof dicts.bn[enc.cueKey] === 'undefined') {
              console.error(`Encounter ${enc.id} in ${filePath}: cueKey '${enc.cueKey}' missing in bn dialogue`);
              process.exit(1);
            }
          }
          const checkOutcomeCoverage = (table, encId, choiceId) => {
            if (!Array.isArray(table) || table.length === 0) return;
            const flagKeys = new Set();
            const thresholds = new Set([0, 50, 100]);
            for (const entry of table) {
              const req = entry.requires;
              if (!req) continue;
              for (const k of Object.keys(req.flags ?? {})) flagKeys.add(k);
              for (const k of Object.keys(req.notFlags ?? {})) flagKeys.add(k);
              for (const field of ['bikeConditionMin', 'bikeConditionMax', 'bikeConditionGt', 'bikeConditionLt']) {
                if (typeof req[field] === 'number') {
                  const t = req[field];
                  thresholds.add(Math.max(0, t - 0.005));
                  thresholds.add(t);
                  thresholds.add(Math.min(100, t + 0.005));
                }
              }
            }
            const sortedThresh = [...thresholds].sort((a, b) => a - b);
            const condSamples = [...sortedThresh];
            for (let i = 0; i + 1 < sortedThresh.length; i++) {
              condSamples.push((sortedThresh[i] + sortedThresh[i + 1]) / 2);
            }
            const flagList = [...flagKeys];
            const flagCombos = 1 << flagList.length;
            const matchesReq = (req, bikeCondition, flagsObj) => {
              if (!req) return true;
              if (req.bikeConditionMax !== undefined && bikeCondition > req.bikeConditionMax) return false;
              if (req.bikeConditionMin !== undefined && bikeCondition < req.bikeConditionMin) return false;
              if (req.bikeConditionGt !== undefined && bikeCondition <= req.bikeConditionGt) return false;
              if (req.bikeConditionLt !== undefined && bikeCondition >= req.bikeConditionLt) return false;
              for (const [k, v] of Object.entries(req.flags ?? {})) {
                if (flagsObj[k] !== v) return false;
              }
              for (const [k, expectedAbsent] of Object.entries(req.notFlags ?? {})) {
                if (expectedAbsent ? Boolean(flagsObj[k]) : flagsObj[k] === false) return false;
              }
              return true;
            };
            for (let mask = 0; mask < flagCombos; mask++) {
              const flagsObj = {};
              for (let b = 0; b < flagList.length; b++) {
                flagsObj[flagList[b]] = Boolean(mask & (1 << b));
              }
              for (const bc of condSamples) {
                const eligibleWeight = table
                  .filter((e) => e.weight > 0 && matchesReq(e.requires, bc, flagsObj))
                  .reduce((s, e) => s + e.weight, 0);
                if (eligibleWeight <= 0) {
                  console.error(
                    `Encounter ${encId} choice ${choiceId}: outcome table has predicate gap at bikeCondition=${bc}, flags=${JSON.stringify(flagsObj)}`
                  );
                  process.exit(1);
                }
              }
            }
          };
          const checkEffectKeys = (effects, choiceId) => {
            for (const eff of effects ?? []) {
              if (eff.type === 'flag') {
                flagSetters.add(`${eff.key}=${String(eff.value)}`);
              } else if (eff.type === 'startMission') {
                startMissionTargets.push({ encounterId: enc.id, choiceId, missionId: eff.missionId });
              } else if (eff.type === 'outcome') {
                checkOutcomeCoverage(eff.table, enc.id, choiceId);
                for (const entry of eff.table ?? []) {
                  if (typeof dicts.en[entry.lineKey] === 'undefined') {
                    console.error(`Encounter ${enc.id} choice ${choiceId}: outcome lineKey '${entry.lineKey}' missing in en dialogue`);
                    process.exit(1);
                  }
                  if (typeof dicts.bn[entry.lineKey] === 'undefined') {
                    console.error(`Encounter ${enc.id} choice ${choiceId}: outcome lineKey '${entry.lineKey}' missing in bn dialogue`);
                    process.exit(1);
                  }
                  checkEffectKeys(entry.effects, choiceId);
                }
              }
            }
          };
          for (const choice of enc.choices) {
            if (typeof dicts.en[choice.labelKey] === 'undefined') {
              console.error(`Encounter ${enc.id} choice ${choice.id} in ${filePath}: labelKey '${choice.labelKey}' missing in en dialogue`);
              process.exit(1);
            }
            if (typeof dicts.bn[choice.labelKey] === 'undefined') {
              console.error(`Encounter ${enc.id} choice ${choice.id} in ${filePath}: labelKey '${choice.labelKey}' missing in bn dialogue`);
              process.exit(1);
            }
            if (choice.riskKey) {
              if (typeof dicts.en[choice.riskKey] === 'undefined') {
                console.error(`Encounter ${enc.id} choice ${choice.id} in ${filePath}: riskKey '${choice.riskKey}' missing in en dialogue`);
                process.exit(1);
              }
              if (typeof dicts.bn[choice.riskKey] === 'undefined') {
                console.error(`Encounter ${enc.id} choice ${choice.id} in ${filePath}: riskKey '${choice.riskKey}' missing in bn dialogue`);
                process.exit(1);
              }
            }
            checkEffectKeys(choice.effects, choice.id);
          }
        }
      } catch (err) {
        console.error(`Failed reading encounter file ${filePath}:`, err);
        process.exit(1);
      }
    }
  }
}

// Validate upgrades.json
const upgradesPath = path.resolve('data/upgrades.json');
if (fs.existsSync(upgradesPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(upgradesPath, 'utf-8'));
    if (!Array.isArray(raw)) {
      console.error(`Expected array of upgrades in ${upgradesPath}`);
      process.exit(1);
    }
    for (const upg of raw) {
      if (typeof dicts.en[upg.nameKey] === 'undefined') {
        console.error(`Upgrade ${upg.id}: nameKey '${upg.nameKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[upg.nameKey] === 'undefined') {
        console.error(`Upgrade ${upg.id}: nameKey '${upg.nameKey}' missing in bn dialogue`);
        process.exit(1);
      }
      if (typeof dicts.en[upg.descKey] === 'undefined') {
        console.error(`Upgrade ${upg.id}: descKey '${upg.descKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[upg.descKey] === 'undefined') {
        console.error(`Upgrade ${upg.id}: descKey '${upg.descKey}' missing in bn dialogue`);
        process.exit(1);
      }
    }
  } catch (err) {
    console.error(`Failed reading upgrades file ${upgradesPath}:`, err);
    process.exit(1);
  }
}

// Validate missions: schema, dialogue keys, MASTER §15 fields, and no mission must require an upgrade
const loadedMissionsMap = new Map();
const missionsDir = path.resolve('data/missions');
if (fs.existsSync(missionsDir)) {
  const files = fs.readdirSync(missionsDir);
  for (const file of files) {
    if (file.endsWith('.json')) {
      const filePath = path.join(missionsDir, file);
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const missions = Array.isArray(raw) ? raw : [raw];
        for (const m of missions) {
          const res = MissionDefSchema.safeParse(m);
          if (!res.success) {
            console.error(`Mission schema error in ${filePath} (${m?.id}):`, res.error.format());
            process.exit(1);
          }
          if (loadedMissionsMap.has(m.id)) {
            console.error(`Duplicate mission id '${m.id}' in ${filePath}`);
            process.exit(1);
          }
          loadedMissionsMap.set(m.id, { mission: m, filePath });
          checkCharacterIds(m, `Mission ${m.id} in ${filePath}`);

          for (const rew of m.rewards ?? []) {
            if (rew.type === 'flag') {
              flagSetters.add(`${rew.key}=${String(rew.value)}`);
            }
          }

          if (typeof dicts.en[m.titleKey] === 'undefined') {
            console.error(`Mission ${m.id} in ${filePath}: titleKey '${m.titleKey}' missing in en dialogue`);
            process.exit(1);
          }
          if (typeof dicts.bn[m.titleKey] === 'undefined') {
            console.error(`Mission ${m.id} in ${filePath}: titleKey '${m.titleKey}' missing in bn dialogue`);
            process.exit(1);
          }
          if (typeof dicts.en[m.descKey] === 'undefined') {
            console.error(`Mission ${m.id} in ${filePath}: descKey '${m.descKey}' missing in en dialogue`);
            process.exit(1);
          }
          if (typeof dicts.bn[m.descKey] === 'undefined') {
            console.error(`Mission ${m.id} in ${filePath}: descKey '${m.descKey}' missing in bn dialogue`);
            process.exit(1);
          }

          const objIds = new Set();
          for (const obj of m.objectives) {
            if (objIds.has(obj.id)) {
              console.error(`Mission ${m.id} in ${filePath}: duplicate objective id '${obj.id}'`);
              process.exit(1);
            }
            objIds.add(obj.id);
            if (typeof dicts.en[obj.descKey] === 'undefined') {
              console.error(`Mission ${m.id} objective ${obj.id}: descKey '${obj.descKey}' missing in en dialogue`);
              process.exit(1);
            }
            if (typeof dicts.bn[obj.descKey] === 'undefined') {
              console.error(`Mission ${m.id} objective ${obj.id}: descKey '${obj.descKey}' missing in bn dialogue`);
              process.exit(1);
            }
            if (obj.type === 'buy' && obj.target === 'upgrade') {
              console.error(`Mission ${m.id} objective ${obj.id} in ${filePath} illegally requires an upgrade!`);
              process.exit(1);
            }
          }
        }
      } catch (err) {
        console.error(`Failed reading mission file ${filePath}:`, err);
        process.exit(1);
      }
    }
  }

  // MASTER §15 cross-reference validation over all missions & district/encounter data
  const loadedPoiIds = new Set();
  const loadedPoiKinds = new Set();
  const loadedZoneTags = new Set();
  for (const dist of loadedDistricts.values()) {
    for (const poi of dist.pois ?? []) {
      loadedPoiIds.add(poi.id);
      loadedPoiKinds.add(poi.kind);
      loadedZoneTags.add(poi.kind);
    }
    for (const node of dist.nodes ?? []) {
      for (const tag of node.tags ?? []) loadedZoneTags.add(tag);
    }
    for (const seg of dist.segments ?? []) {
      loadedZoneTags.add(seg.roadType);
      for (const tag of seg.tags ?? []) loadedZoneTags.add(tag);
    }
  }

  for (const target of startMissionTargets) {
    if (!loadedMissionsMap.has(target.missionId)) {
      console.error(`Encounter ${target.encounterId} choice ${target.choiceId}: startMission '${target.missionId}' does not exist`);
      process.exit(1);
    }
  }

  for (const { mission: m, filePath } of loadedMissionsMap.values()) {
    for (const pre of m.prerequisites ?? []) {
      if (!loadedMissionsMap.has(pre)) {
        console.error(`Mission ${m.id} in ${filePath}: prerequisite '${pre}' does not exist`);
        process.exit(1);
      }
    }
    for (const unl of m.unlocks ?? []) {
      if (!loadedMissionsMap.has(unl)) {
        console.error(`Mission ${m.id} in ${filePath}: unlocks '${unl}' does not exist`);
        process.exit(1);
      }
    }
    for (const obj of m.objectives) {
      if (obj.type === 'completeRides') {
        if (obj.district && !loadedDistricts.has(obj.district)) {
          console.error(`Mission ${m.id} objective ${obj.id}: unknown district '${obj.district}'`);
          process.exit(1);
        }
        if (obj.zoneTag && !loadedZoneTags.has(obj.zoneTag)) {
          console.error(`Mission ${m.id} objective ${obj.id}: zoneTag '${obj.zoneTag}' not found in any district`);
          process.exit(1);
        }
        if (
          obj.distinctDistricts !== undefined &&
          (obj.distinctDistricts < 1 || obj.distinctDistricts > loadedDistricts.size || obj.distinctDistricts > obj.count)
        ) {
          console.error(`Mission ${m.id} objective ${obj.id}: invalid distinctDistricts=${obj.distinctDistricts}`);
          process.exit(1);
        }
        if (obj.beforeMinute !== undefined && (obj.beforeMinute < 0 || obj.beforeMinute > 1440)) {
          console.error(`Mission ${m.id} objective ${obj.id}: invalid beforeMinute=${obj.beforeMinute}`);
          process.exit(1);
        }
      } else if (obj.type === 'rideWith') {
        const ch = validCharactersMap.get(obj.characterId);
        if (!ch) {
          console.error(`Mission ${m.id} objective ${obj.id}: rideWith character '${obj.characterId}' missing`);
          process.exit(1);
        }
        if (ch.canRide === false) {
          console.error(`Mission ${m.id} objective ${obj.id}: rideWith character '${obj.characterId}' has canRide=false`);
          process.exit(1);
        }
      } else if (obj.type === 'relationship') {
        if (!validCharactersMap.has(obj.characterId)) {
          console.error(`Mission ${m.id} objective ${obj.id}: relationship character '${obj.characterId}' missing`);
          process.exit(1);
        }
        if (obj.min < -100 || obj.min > 100) {
          console.error(`Mission ${m.id} objective ${obj.id}: relationship min=${obj.min} out of [-100, 100]`);
          process.exit(1);
        }
      } else if (obj.type === 'reach') {
        if (obj.poiId.startsWith('poi_kind:')) {
          const kind = obj.poiId.slice('poi_kind:'.length);
          if (!loadedPoiKinds.has(kind)) {
            console.error(`Mission ${m.id} objective ${obj.id}: reach poi_kind '${kind}' missing from districts`);
            process.exit(1);
          }
        } else if (!loadedPoiIds.has(obj.poiId)) {
          console.error(`Mission ${m.id} objective ${obj.id}: reach poiId '${obj.poiId}' missing from districts`);
          process.exit(1);
        }
      } else if (obj.type === 'choose' || obj.type === 'survive') {
        const enc = loadedEncountersMap.get(obj.encounterId);
        if (!enc) {
          console.error(`Mission ${m.id} objective ${obj.id}: encounter '${obj.encounterId}' missing`);
          process.exit(1);
        }
        for (const cid of obj.choiceIds ?? []) {
          if (!enc.choices.some((c) => c.id === cid)) {
            console.error(`Mission ${m.id} objective ${obj.id}: choiceId '${cid}' missing from '${obj.encounterId}'`);
            process.exit(1);
          }
        }
      } else if (obj.type === 'flag') {
        const flagExpr = `${obj.key}=${String(obj.value)}`;
        if (!flagSetters.has(flagExpr)) {
          console.error(`Mission ${m.id} objective ${obj.id}: flag '${flagExpr}' has no mission reward, encounter choice, or engine setter`);
          process.exit(1);
        }
      } else if (obj.type === 'earnNet') {
        if (obj.amount <= 0 || (obj.byDay !== undefined && obj.byDay < 1)) {
          console.error(`Mission ${m.id} objective ${obj.id}: invalid earnNet bounds`);
          process.exit(1);
        }
      } else if (obj.type === 'payExpense') {
        if (!obj.expenseId || (obj.amount !== undefined && obj.amount <= 0)) {
          console.error(`Mission ${m.id} objective ${obj.id}: invalid payExpense bounds`);
          process.exit(1);
        }
      }
    }
  }
}

// Validate endings.json
const endingsPath = path.resolve('data/endings.json');
if (fs.existsSync(endingsPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(endingsPath, 'utf-8'));
    if (!Array.isArray(raw)) {
      console.error(`Expected array of endings in ${endingsPath}`);
      process.exit(1);
    }
    const REQUIRED_ENDING_IDS = [
      'independent_rider',
      'workshop_owner',
      'trusted_local',
      'fast_money',
      'fresh_start',
    ];
    const seenEndingIds = new Set();
    for (const ending of raw) {
      const res = EndingDefSchema.safeParse(ending);
      if (!res.success) {
        console.error(`Ending schema error in ${endingsPath} (${ending?.id}):`, res.error.format());
        process.exit(1);
      }
      if (ending.id === 'ending_v1_first_week') {
        console.error(`Legacy ending 'ending_v1_first_week' must not be present in ${endingsPath}`);
        process.exit(1);
      }
      seenEndingIds.add(ending.id);
      if (typeof dicts.en[ending.titleKey] === 'undefined') {
        console.error(`Ending ${ending.id}: titleKey '${ending.titleKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[ending.titleKey] === 'undefined') {
        console.error(`Ending ${ending.id}: titleKey '${ending.titleKey}' missing in bn dialogue`);
        process.exit(1);
      }
      if (typeof dicts.en[ending.descKey] === 'undefined') {
        console.error(`Ending ${ending.id}: descKey '${ending.descKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[ending.descKey] === 'undefined') {
        console.error(`Ending ${ending.id}: descKey '${ending.descKey}' missing in bn dialogue`);
        process.exit(1);
      }
    }
    for (const reqId of REQUIRED_ENDING_IDS) {
      if (!seenEndingIds.has(reqId)) {
        console.error(`Required ending '${reqId}' missing in ${endingsPath}`);
        process.exit(1);
      }
    }
    if (seenEndingIds.size !== REQUIRED_ENDING_IDS.length) {
      console.error(`Expected exactly ${REQUIRED_ENDING_IDS.length} endings in ${endingsPath}, got ${seenEndingIds.size}`);
      process.exit(1);
    }
  } catch (err) {
    console.error(`Failed reading endings file ${endingsPath}:`, err);
    process.exit(1);
  }
}

// Validate characters.json
const charactersPath = path.resolve('data/characters.json');
if (fs.existsSync(charactersPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(charactersPath, 'utf-8'));
    const res = CharactersDataSchema.safeParse(raw);
    if (!res.success) {
      console.error(`Characters schema error in ${charactersPath}:`, res.error.format());
      process.exit(1);
    }
    for (const char of res.data) {
      const charPortraitPath = path.resolve('public/assets/portraits', `${char.id}.webp`);
      if (!fs.existsSync(charPortraitPath)) {
        console.error(`Character ${char.id}: missing portrait file ${charPortraitPath}`);
        process.exit(1);
      }
      if (typeof dicts.en[char.nameKey] === 'undefined') {
        console.error(`Character ${char.id}: nameKey '${char.nameKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[char.nameKey] === 'undefined') {
        console.error(`Character ${char.id}: nameKey '${char.nameKey}' missing in bn dialogue`);
        process.exit(1);
      }
      if (typeof dicts.en[char.roleKey] === 'undefined') {
        console.error(`Character ${char.id}: roleKey '${char.roleKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[char.roleKey] === 'undefined') {
        console.error(`Character ${char.id}: roleKey '${char.roleKey}' missing in bn dialogue`);
        process.exit(1);
      }
      if (char.bioKey) {
        if (typeof dicts.en[char.bioKey] === 'undefined') {
          console.error(`Character ${char.id}: bioKey '${char.bioKey}' missing in en dialogue`);
          process.exit(1);
        }
        if (typeof dicts.bn[char.bioKey] === 'undefined') {
          console.error(`Character ${char.id}: bioKey '${char.bioKey}' missing in bn dialogue`);
          process.exit(1);
        }
      }
    }
  } catch (err) {
    console.error(`Failed reading characters file ${charactersPath}:`, err);
    process.exit(1);
  }
}


// Validate bikes file
const bikesPath = path.resolve('data/bikes.json');
if (fs.existsSync(bikesPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(bikesPath, 'utf-8'));
    const res = BikesDataSchema.safeParse(raw);
    if (!res.success) {
      console.error(`Bikes schema error in ${bikesPath}:`, res.error.format());
      process.exit(1);
    }
    for (const bike of res.data) {
      if (typeof dicts.en[bike.nameKey] === 'undefined') {
        console.error(`Bike ${bike.id}: nameKey '${bike.nameKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[bike.nameKey] === 'undefined') {
        console.error(`Bike ${bike.id}: nameKey '${bike.nameKey}' missing in bn dialogue`);
        process.exit(1);
      }
      if (typeof dicts.en[bike.descKey] === 'undefined') {
        console.error(`Bike ${bike.id}: descKey '${bike.descKey}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[bike.descKey] === 'undefined') {
        console.error(`Bike ${bike.id}: descKey '${bike.descKey}' missing in bn dialogue`);
        process.exit(1);
      }
    }
  } catch (err) {
    console.error(`Failed reading bikes file ${bikesPath}:`, err);
    process.exit(1);
  }
}


// Validate dialogue_lines.json (T5.7 Richer Dialogue)
const dialogueLinesPath = path.resolve('data/dialogue_lines.json');
if (fs.existsSync(dialogueLinesPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(dialogueLinesPath, 'utf-8'));
    const res = DialogueDataSchema.safeParse(raw);
    if (!res.success) {
      console.error(`Dialogue lines schema error in ${dialogueLinesPath}:`, res.error.format());
      process.exit(1);
    }
    const lines = res.data;

    // Check 1: Every line key exists in en and bn
    for (const line of lines) {
      if (typeof dicts.en[line.key] === 'undefined') {
        console.error(`DialogueLine ${line.id}: key '${line.key}' missing in en dialogue`);
        process.exit(1);
      }
      if (typeof dicts.bn[line.key] === 'undefined') {
        console.error(`DialogueLine ${line.id}: key '${line.key}' missing in bn dialogue`);
        process.exit(1);
      }
    }

    // Check 2: >= 15 unique lines per archetype per phase across all 11 archetypes
    const archetypes = [
      'bargainer',
      'commuter',
      'careful',
      'regular',
      'risky',
      'student',
      'office',
      'urgent',
      'traveler',
      'unreliable',
      'family',
    ];
    const phases = ['greeting', 'offer', 'counter', 'accept', 'reject', 'small_talk', 'drop_off'];

    for (const arch of archetypes) {
      for (const ph of phases) {
        const matching = lines.filter((l) => l.archetype === arch && l.phase === ph && !l.characterId);
        if (matching.length < 15) {
          console.error(
            `DialogueLine validation failed: Archetype '${arch}' phase '${ph}' has ${matching.length} lines, required >= 15!`
          );
          process.exit(1);
        }
        const uniqueEn = new Set(matching.map((l) => String(dicts.en[l.key] ?? '').trim()));
        const uniqueBn = new Set(matching.map((l) => String(dicts.bn[l.key] ?? '').trim()));
        if (uniqueEn.size < 15 || uniqueBn.size < 15) {
          console.error(
            `DialogueLine uniqueness failed: Archetype '${arch}' phase '${ph}' has uniqueEn=${uniqueEn.size}, uniqueBn=${uniqueBn.size} (required >= 15)!`
          );
          process.exit(1);
        }
      }
    }
  } catch (err) {
    console.error(`Failed reading dialogue_lines.json ${dialogueLinesPath}:`, err);
    process.exit(1);
  }
}

console.log('Data validation passed.');
