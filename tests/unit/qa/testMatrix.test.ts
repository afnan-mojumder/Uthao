import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

interface MatrixTestRef {
  file: string;
  title: string;
}

interface Master21Row {
  section: 'Driving and world' | 'Ride lifecycle' | 'Consequences' | 'Story and UI';
  criterion: string;
  tests: MatrixTestRef[];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MASTER_21_MATRIX: Master21Row[] = [
  // Driving and world (7)
  {
    section: 'Driving and world',
    criterion: 'Player visibly rides a motorcycle.',
    tests: [
      {
        file: 'tests/unit/sim/worldMilestone3.test.ts',
        title: 'runs req_tutorial_01 in 3D from Clinic to Campus Gate with Nabila on pillion and settles once',
      },
      {
        file: 'tests/e2e/smoke.spec.ts',
        title: 'bike mesh is in frame and the camera stays outside colliders near a wall',
      },
    ],
  },
  {
    section: 'Driving and world',
    criterion: 'Camera shows the road and avoids clipping through buildings.',
    tests: [
      {
        file: 'tests/unit/render/renderer.test.ts',
        title: 'world mode: the camera checks every streamed building collider and no test-scene box',
      },
      {
        file: 'tests/e2e/perf.spec.ts',
        title: 'medium quality with shadows stays <= 100 draw calls and camera never clips into buildings',
      },
    ],
  },
  {
    section: 'Driving and world',
    criterion: 'Roads connect and support turns, U-turns, and alleys.',
    tests: [
      {
        file: 'tests/unit/sim/districts.test.ts',
        title: 'all pickup POIs, flyover, U-turn, alley, and market segments are reachable round-trip from Mirpara',
      },
      {
        file: 'tests/unit/sim/road.test.ts',
        title: 'divided road requires uturn node to reverse',
      },
      {
        file: 'tests/e2e/panels.spec.ts',
        title: '7-district World Map renders all 7 districts, prototype badge, road/river/greenery legend, tea filter & closest node selection',
      },
    ],
  },
  {
    section: 'Driving and world',
    criterion: 'Buildings do not block roads or pedestrian paths.',
    tests: [
      {
        file: 'tests/unit/sim/districts.test.ts',
        title: 'zero building lots overlap any road or sidewalk polygon across all 7 districts',
      },
      {
        file: 'tests/unit/render/cityBuilder.test.ts',
        title: 'ground POI props (teaStall, fuel, garage) never overlap any building lot or road carriageway across all 7 districts',
      },
      {
        file: 'tests/e2e/smoke.spec.ts',
        title: 'bike mesh is in frame and the camera stays outside colliders near a wall',
      },
    ],
  },
  {
    section: 'Driving and world',
    criterion: 'Traffic follows roads without persistent overlap.',
    tests: [
      {
        file: 'tests/unit/sim/gameSession.test.ts',
        title: '10 game minutes in the live session: no agent pair overlaps > 3 s, none off-road',
      },
      {
        file: 'tests/e2e/perf.spec.ts',
        title: 'cross-district drive keeps fps >= 30 on pixel7 low',
      },
    ],
  },
  {
    section: 'Driving and world',
    criterion: 'Pedestrians use sidewalks and react to vehicles.',
    tests: [
      {
        file: 'tests/unit/sim/pedestrians.test.ts',
        title: 'turns corners onto adjacent sidewalk segments instead of reversing at non-crossing junctions',
      },
      {
        file: 'tests/unit/sim/trafficAwareness.test.ts',
        title: 'pedestrians walk forward across crosswalks (no moonwalking) and scatter on nearby accidents',
      },
      {
        file: 'tests/e2e/perf.spec.ts',
        title: 'low quality autopilot 30s budget check',
      },
    ],
  },
  {
    section: 'Driving and world',
    criterion: 'Collisions and wet-road behavior are understandable.',
    tests: [
      {
        file: 'tests/unit/sim/gameSession.test.ts',
        title: 'driving into a wall through MotorcycleController stops the bike and emits a collision',
      },
      {
        file: 'tests/unit/sim/gameSession.test.ts',
        title: 'rain cuts grip and visibility and changes demand and patience',
      },
      {
        file: 'tests/e2e/smoke.spec.ts',
        title: 'new player reaches riding, and a choice card resolves',
      },
    ],
  },

  // Ride lifecycle (6)
  {
    section: 'Ride lifecycle',
    criterion: 'Requests can be accepted, negotiated, declined, or cancelled.',
    tests: [
      {
        file: 'tests/unit/sim/tripFsm.test.ts',
        title: 'with negotiation enabled the ride waits in Negotiating until a fare is agreed',
      },
      {
        file: 'tests/unit/sim/tripFsm.test.ts',
        title: 'a passenger walking away during negotiation ends Declined with nothing active',
      },
      {
        file: 'tests/e2e/negotiation.spec.ts',
        title: 'negotiation flow: debug-spawn a bargainer, counter twice, accept, assert the fare on the receipt @dev-only',
      },
    ],
  },
  {
    section: 'Ride lifecycle',
    criterion: 'Pickup and destination are reachable through the road network.',
    tests: [
      {
        file: 'tests/unit/sim/gameSession.test.ts',
        title: 'offers real generated requests with no hardcoded ride',
      },
      {
        file: 'tests/unit/sim/RequestGenerator.test.ts',
        title: 'generator never emits unroutable request (10k samples)',
      },
      {
        file: 'tests/e2e/ride.spec.ts',
        title: 'ride completes via autopilot @dev-only',
      },
    ],
  },
  {
    section: 'Ride lifecycle',
    criterion: 'Pickup relocation changes trip outcomes.',
    tests: [
      {
        file: 'tests/unit/sim/worldGroundedRide.test.ts',
        title: '4. genuinely relocates pickup pin to nearby junction when choosing drive on enc_wrong_pickup_pin',
      },
      {
        file: 'tests/unit/sim/pickupAndReroute.test.ts',
        title: 'alleyChoice and relocateAlley move an alley destination to the alley entrance and reprice',
      },
      {
        file: 'tests/e2e/negotiation.spec.ts',
        title: 'negotiation flow: debug-spawn a bargainer, counter twice, accept, assert the fare on the receipt @dev-only',
      },
    ],
  },
  {
    section: 'Ride lifecycle',
    criterion: 'Old navigation clears on completion.',
    tests: [
      {
        file: 'tests/unit/sim/tripFsm.test.ts',
        title: 'after completion, the view has no nav target or stale objective',
      },
      {
        file: 'tests/e2e/ride.spec.ts',
        title: 'ride completes via autopilot @dev-only',
      },
    ],
  },
  {
    section: 'Ride lifecycle',
    criterion: 'Fare, commission, fuel, expenses, and net earnings reconcile.',
    tests: [
      {
        file: 'tests/unit/sim/gameSession.test.ts',
        title: 'tripFuelLiters accumulates during a trip and feeds settleTrip',
      },
      {
        file: 'tests/unit/sim/economy.test.ts',
        title: 'the ledger reconciles: net + fuelCost equals ledger sum for the request',
      },
      {
        file: 'tests/e2e/prototype.spec.ts',
        title: 'prototype: accept, negotiate, ride, encounter, drop off, reconcile, continue @dev-only',
      },
    ],
  },
  {
    section: 'Ride lifecycle',
    criterion: 'Reloads and state transitions cannot pay a trip twice.',
    tests: [
      {
        file: 'tests/unit/save/SaveSystem.test.ts',
        title: 'reload during Completing pays exactly once',
      },
      {
        file: 'tests/unit/sim/gameSession.test.ts',
        title: 'an already-settled tutorial ride still announces completion without paying twice',
      },
      {
        file: 'tests/e2e/saveLoad.spec.ts',
        title: 'loading a mid-trip save cancels live ride cleanly to Idle with no double-pay or penalty',
      },
    ],
  },

  // Consequences (6)
  {
    section: 'Consequences',
    criterion: 'Passengers remember important choices.',
    tests: [
      {
        file: 'tests/unit/sim/campaignBeats.test.ts',
        title: 'returning passengers react to earlier flags, warm and cool',
      },
      {
        file: 'tests/unit/sim/worldMilestone2.test.ts',
        title: 'Pillar D1: enc_regular_direct_call spawns a real live direct ride with Tanvir instead of instant +150 cash',
      },
      {
        file: 'tests/e2e/contacts.spec.ts',
        title: 'opens phone modal, navigates to contacts tab, and shows locked/unlocked regulars',
      },
    ],
  },
  {
    section: 'Consequences',
    criterion: 'Exploitation has consequences and is not a guaranteed profitable strategy.',
    tests: [
      {
        file: 'tests/balance/rides.test.ts',
        title: 'exploiting is not reliably profitable',
      },
      {
        file: 'tests/balance/campaign.test.ts',
        title: 'exploiter policy: suffers severe riderIntegrity & platformStanding loss and earns <= smartPro * 1.05',
      },
      {
        file: 'tests/e2e/panels.spec.ts',
        title: 'after a choice, the Karma panel shows the change and its reason @dev-only',
      },
    ],
  },
  {
    section: 'Consequences',
    criterion: 'Bribery is not guaranteed and may increase exposure.',
    tests: [
      {
        file: 'tests/balance/campaign.test.ts',
        title: 'briber policy: accumulates evidenceExposure and police costs, earning < smartPro',
      },
      {
        file: 'tests/unit/sim/police.test.ts',
        title: 'a bribe can raise evidenceExposure; fines never do',
      },
      {
        file: 'tests/e2e/panels.spec.ts',
        title: 'Karma panel reveals criminalExposure and evidenceExposure only when > 0 and logs attributed events @dev-only',
      },
    ],
  },
  {
    section: 'Consequences',
    criterion: 'Police behavior varies without portraying every officer as corrupt.',
    tests: [
      {
        file: 'tests/unit/sim/police.test.ts',
        title: 'most officers refuse bribes',
      },
      {
        file: 'tests/unit/sim/worldMilestone2.test.ts',
        title: 'Pillar B: stages visible 3D police checkpoints (cue + active), violation signal stops, and locked alley ambushes',
      },
      {
        file: 'tests/e2e/panels.spec.ts',
        title: 'after a choice, the Karma panel shows the change and its reason @dev-only',
      },
    ],
  },
  {
    section: 'Consequences',
    criterion: 'Accident outcomes reflect severity and response.',
    tests: [
      {
        file: 'tests/unit/sim/accidents.test.ts',
        title: 'high-speed crash into another vehicle (rider at fault) interrupts, charges compensation, and resumes via resumeTrip()',
      },
      {
        file: 'tests/unit/sim/accidents.test.ts',
        title: 'serious injury crash charges medical and cancels/fails the trip instead of resuming',
      },
      {
        file: 'tests/e2e/smoke.spec.ts',
        title: 'debug-started encounter can be answered @dev-only',
      },
    ],
  },
  {
    section: 'Consequences',
    criterion: 'Helpful/safe choices can create meaningful benefits.',
    tests: [
      {
        file: 'tests/balance/campaign.test.ts',
        title: 'The trust-focused policy reaches Trusted Local in >= 60% of runs with savings < 15,000',
      },
      {
        file: 'tests/unit/sim/campaignBeats.test.ts',
        title: 'Nabila: a reliable well-rated trip earns trust, a rough one or a crash costs it',
      },
      {
        file: 'tests/e2e/contacts.spec.ts',
        title: 'opens phone modal, navigates to contacts tab, and shows locked/unlocked regulars',
      },
    ],
  },

  // Story and UI (8)
  {
    section: 'Story and UI',
    criterion: 'Mission prerequisites and objectives work.',
    tests: [
      {
        file: 'tests/unit/sim/campaignChapters.test.ts',
        title: 'walks all 6 chapters (ch1-ch6) through live GameSession and reaches Day 20 finale without softlocks',
      },
      {
        file: 'tests/unit/sim/worldMilestone3.test.ts',
        title: 'grounds fuel, reach, rideWith, and Kamal relationship missions into 3D violet beacons, NPCs, and mapLiveSignal',
      },
      {
        file: 'tests/e2e/firstRide.spec.ts',
        title: 'first ride tutorial completes via autopilot + scripted choices',
      },
    ],
  },
  {
    section: 'Story and UI',
    criterion: 'Major choices persist and recurring characters respond to them.',
    tests: [
      {
        file: 'tests/unit/save/SaveSystem.test.ts',
        title: 'mission objective progress survives a reload',
      },
      {
        file: 'tests/unit/sim/campaignFlags.test.ts',
        title: 'Chapter 4: a flag set before a mission unlocks still counts when it unlocks',
      },
      {
        file: 'tests/e2e/saveLoad.spec.ts',
        title: 'saves and loads slot1 cleanly via Pause -> SaveSlots with full SaveV2 state',
      },
    ],
  },
  {
    section: 'Story and UI',
    criterion: 'Multiple play styles can reach viable endings.',
    tests: [
      {
        file: 'tests/balance/endings.test.ts',
        title: 'shows all 5 endings reached by real-simulation bot policies',
      },
      {
        file: 'tests/unit/sim/endings.test.ts',
        title: 'drives all 5 endings on Day 20 through live GameManager m6_decision',
      },
      {
        file: 'tests/e2e/menus.spec.ts',
        title: 'pure-player preview flow: manual driving, SaveSlots save/load, Continue reload, DayEnd + Ending Share Scorecard, and offline SW readiness',
      },
    ],
  },
  {
    section: 'Story and UI',
    criterion: 'U, S, and J open UI Sheet, Story, and Karma panels if configured.',
    tests: [
      {
        file: 'tests/e2e/panels.spec.ts',
        title: 'U, J, K open UiSheet, Journal, KarmaPanel and Escape closes each back to gameplay',
      },
      {
        file: 'tests/unit/ui/panels.test.ts',
        title: 'UiSheet links all overlays and reads dynamic settingsSignal.value.controls',
      },
    ],
  },
  {
    section: 'Story and UI',
    criterion: 'All displayed buttons work.',
    tests: [
      {
        file: 'tests/e2e/a11y.spec.ts',
        title: 'all 13 modals set role="dialog" + aria-modal="true", trap Tab focus, and clean up inert on close (including stacked Pause -> Settings/SaveSlots) @dev-only',
      },
      {
        file: 'tests/e2e/menus.spec.ts',
        title: 'modals (SaveSlots, Ending, Journal) close via real pointer clicks and system overlays layer on top @dev-only',
      },
    ],
  },
  {
    section: 'Story and UI',
    criterion: 'Objective, passenger, navigation, and trip state stay synchronized.',
    tests: [
      {
        file: 'tests/unit/sim/tripFsm.test.ts',
        title: 'the view points at pickup, then at the destination, and is not reallocated',
      },
      {
        file: 'tests/e2e/ride.spec.ts',
        title: 'ride completes via autopilot @dev-only',
      },
      {
        file: 'tests/e2e/hud.spec.ts',
        title: 'T2.8 Rider HUD & Minimap e2e verification @dev-only',
      },
    ],
  },
  {
    section: 'Story and UI',
    criterion: 'Test at target resolution and on lowest target hardware.',
    tests: [
      {
        file: 'tests/e2e/input.spec.ts',
        title: 'TouchActions pads and 8-button strip have >=44px targets and zero HUD overlap at 915x412 and 667x375',
      },
      {
        file: 'tests/e2e/perf.spec.ts',
        title: 'cross-district drive keeps fps >= 30 on pixel7 low',
      },
    ],
  },
  {
    section: 'Story and UI',
    criterion: 'Report actual test results and remaining placeholders; do not claim untested features work.',
    tests: [
      {
        file: 'tests/unit/qa/testMatrix.test.ts',
        title: 'maps every docs/MASTER.md §21 criterion to existing GameSession or Playwright tests on disk',
      },
      {
        file: 'tests/unit/ui/mapScreen.test.ts',
        title: 'shows localized "prototype map" label with no asset, and renders supplied asset + unobstructed district labels & docked legend when asset is present',
      },
      {
        file: 'tests/e2e/panels.spec.ts',
        title: '7-district World Map renders all 7 districts, prototype badge, road/river/greenery legend, tea filter & closest node selection',
      },
    ],
  },
];

describe('QA Test Matrix Verification (T12.5 / MASTER.md §21 & GDD §17)', () => {
  const playtestDocPath = path.resolve('docs/PLAYTEST.md');
  const masterDocPath = path.resolve('docs/MASTER.md');

  it('docs/PLAYTEST.md exists and covers MASTER.md §21, all 5 GDD §17 categories, and the v2.1.0 Android checklist', () => {
    expect(fs.existsSync(playtestDocPath)).toBe(true);
    const content = fs.readFileSync(playtestDocPath, 'utf-8');

    expect(content).toContain('## 0. `docs/MASTER.md` §21 Acceptance Test Matrix');
    expect(content).toContain('## 1. Driving Systems');
    expect(content).toContain('## 2. Fare Negotiation');
    expect(content).toContain('## 3. Economy and Progression');
    expect(content).toContain('## 4. Narrative and Identity');
    expect(content).toContain('## 5. Performance and Polish');
    expect(content).toContain('## 7. v2.1.0 Android Hardware Playtest Checklist');
    expect(content).toContain(
      'Unlock the Android device and leave it on the home screen. Readiness is checked automatically every few seconds.'
    );
  });

  it('maps every docs/MASTER.md §21 criterion to existing GameSession or Playwright tests on disk', () => {
    expect(fs.existsSync(masterDocPath)).toBe(true);
    const masterContent = fs.readFileSync(masterDocPath, 'utf-8');
    const sec21Match = masterContent.split('## 21. Acceptance Tests')[1]?.split('## 22.')[0] ?? '';
    const extractedBullets = Array.from(sec21Match.matchAll(/^- (.+)$/gm)).map((m) => m[1]!.trim());
    expect(extractedBullets).toEqual(MASTER_21_MATRIX.map((r) => r.criterion));

    const playtestContent = fs.readFileSync(playtestDocPath, 'utf-8');

    for (const row of MASTER_21_MATRIX) {
      expect(
        playtestContent,
        `MASTER.md §21 criterion "${row.criterion}" must be mapped in docs/PLAYTEST.md`
      ).toContain(row.criterion);
      expect(row.tests.length, `Row "${row.criterion}" must name at least one real test`).toBeGreaterThan(0);

      for (const ref of row.tests) {
        const fullPath = path.resolve(ref.file);
        expect(fs.existsSync(fullPath), `Referenced test file "${ref.file}" must exist on disk`).toBe(true);
        const testSrc = fs.readFileSync(fullPath, 'utf-8');
        const titleRegex = new RegExp(`\\b(?:it|test)\\s*\\(\\s*['"\`]${escapeRegex(ref.title)}['"\`]`);
        expect(
          titleRegex.test(testSrc),
          `Referenced test title "${ref.title}" must exist as an it(...) or test(...) in ${ref.file}`
        ).toBe(true);
        expect(
          playtestContent,
          `docs/PLAYTEST.md must reference "${ref.file}" for "${row.criterion}"`
        ).toContain(ref.file);
      }
    }
  });

  const gdd17Questions = [
    // Driving
    'Can the player brake and turn predictably?',
    'Are collisions understandable rather than arbitrary?',
    'Can the player recover from a missed turn?',
    'Do wet roads feel different without becoming uncontrollable?',
    // Negotiation
    'Do passengers have distinct behavior?',
    'Can players understand why a fare was accepted or rejected?',
    'Is declining a bad ride sometimes the correct decision?',
    'Can the player make a reasonable profit without exploiting a single strategy?',
    // Economy
    'Does fuel cost scale sensibly with distance and traffic?',
    'Can a player recover after a bad day?',
    'Are repairs meaningful without becoming a constant punishment?',
    'Are off-app rides a trade-off rather than a guaranteed exploit?',
    // Narrative
    'Do recurring characters remember important choices?',
    'Are multiple endings achievable through different play styles?',
    'Does the game avoid treating every risky passenger as a criminal?',
    'Do helpful and safe choices have meaningful outcomes?',
    // Performance
    'Test on the lowest target Android hardware.',
    'Measure frame rate in dense traffic.',
    'Profile memory and loading times.',
    'Use simplified distant traffic.',
    'Avoid loading the whole city at once.',
  ];

  it('maps all 21 GDD §17 verification questions in docs/PLAYTEST.md', () => {
    const content = fs.readFileSync(playtestDocPath, 'utf-8');
    for (const q of gdd17Questions) {
      expect(content, `Question "${q}" should be documented in PLAYTEST.md`).toContain(q);
    }
  });

  it('all automated unit, balance, and E2E test files referenced in PLAYTEST.md exist on disk with real test cases', () => {
    const content = fs.readFileSync(playtestDocPath, 'utf-8');
    const unitAndBalanceMatches = content.match(/tests\/(unit|balance)\/[a-zA-Z0-9_/.-]+\.test\.ts/g) || [];
    const e2eMatches = content.match(/tests\/e2e\/[a-zA-Z0-9_/.-]+\.spec\.ts/g) || [];

    expect(unitAndBalanceMatches.length).toBeGreaterThan(25);
    expect(e2eMatches.length).toBeGreaterThan(10);

    const uniqueFiles = Array.from(new Set([...unitAndBalanceMatches, ...e2eMatches]));
    for (const file of uniqueFiles) {
      const fullPath = path.resolve(file);
      expect(fs.existsSync(fullPath), `Referenced test file "${file}" must exist`).toBe(true);
      const testSrc = fs.readFileSync(fullPath, 'utf-8');
      expect(
        /\b(it|test)\s*\(/.test(testSrc),
        `Referenced test file "${file}" must contain at least one executable it(...) or test(...) block`
      ).toBe(true);
    }
  });

  it('package.json is at v2.1.0 release candidate and browser tsconfig excludes node globals', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8')) as {
      version: string;
    };
    expect(pkg.version).toBe('2.1.0');

    const tsconfig = JSON.parse(fs.readFileSync(path.resolve('tsconfig.json'), 'utf-8')) as {
      compilerOptions?: { types?: string[] };
      include?: string[];
    };
    expect(tsconfig.compilerOptions?.types ?? []).not.toContain('node');
    expect(tsconfig.include).toEqual(['src']);
  });
});
