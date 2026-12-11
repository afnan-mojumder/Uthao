# Uthao (উঠাও) — Quality Assurance & Playtest Matrix

> **Reference: `docs/MASTER.md` §21 (Acceptance Tests) & GDD §17 (Testing and Balancing)**  
> This document maps every acceptance criterion in `docs/MASTER.md` §21 and every design verification question in GDD §17 to live automated `GameSession`/unit/balance tests, Playwright browser E2E specs (including `vite preview` tests against built `dist/`), and manual hardware playtest protocols.

---

## 0. `docs/MASTER.md` §21 Acceptance Test Matrix

### §21.1 Driving and World

| `docs/MASTER.md` §21 Criterion | Automated `GameSession` / Unit / Balance Test | Automated Browser E2E Test | Verification Summary |
|---|---|---|---|
| **Player visibly rides a motorcycle.** | `tests/unit/sim/worldMilestone3.test.ts` — `runs req_tutorial_01 in 3D from Clinic to Campus Gate with Nabila on pillion and settles once` | `tests/e2e/smoke.spec.ts` — `bike mesh is in frame and the camera stays outside colliders near a wall` | `MotorcycleMesh` renders player rider + bike in 3D scene and seats Nabila on pillion; smoke E2E verifies bike mesh is in frame in live WebGL. |
| **Camera shows the road and avoids clipping through buildings.** | `tests/unit/render/renderer.test.ts` — `world mode: the camera checks every streamed building collider and no test-scene box` | `tests/e2e/perf.spec.ts` — `medium quality with shadows stays <= 100 draw calls and camera never clips into buildings` | `CameraRig` raycasts against streamed `PhysicsWorld` building/wall colliders (`isCameraClipping() === false`) across chase and first-person views. |
| **Roads connect and support turns, U-turns, and alleys.** | `tests/unit/sim/districts.test.ts` — `all pickup POIs, flyover, U-turn, alley, and market segments are reachable round-trip from Mirpara`<br>`tests/unit/sim/road.test.ts` — `divided road requires uturn node to reverse` | `tests/e2e/panels.spec.ts` — `7-district World Map renders all 7 districts, prototype badge, road/river/greenery legend, tea filter & closest node selection` | All 7 Dhaka districts and world connectors form a connected graph supporting turns, divided-road U-turn nodes, flyovers, and narrow alleys. |
| **Buildings do not block roads or pedestrian paths.** | `tests/unit/sim/districts.test.ts` — `zero building lots overlap any road or sidewalk polygon across all 7 districts`<br>`tests/unit/render/cityBuilder.test.ts` — `ground POI props (teaStall, fuel, garage) never overlap any building lot or road carriageway across all 7 districts` | `tests/e2e/smoke.spec.ts` — `bike mesh is in frame and the camera stays outside colliders near a wall` | `validate-data.mjs`, `districts.test.ts`, and `cityBuilder.test.ts` enforce zero OBB overlap between building lots, POI props, and road/sidewalk corridors across all 7 districts. |
| **Traffic follows roads without persistent overlap.** | `tests/unit/sim/gameSession.test.ts` — `10 game minutes in the live session: no agent pair overlaps > 3 s, none off-road` | `tests/e2e/perf.spec.ts` — `cross-district drive keeps fps >= 30 on pixel7 low` | Live `GameSession` 10-minute rush-hour run maintains zero off-road agents and zero persistent `> 3s` overlaps; `pixel7` cross-district drive sustains `>= 30 FPS`. |
| **Pedestrians use sidewalks and react to vehicles.** | `tests/unit/sim/pedestrians.test.ts` — `turns corners onto adjacent sidewalk segments instead of reversing at non-crossing junctions`<br>`tests/unit/sim/trafficAwareness.test.ts` — `pedestrians walk forward across crosswalks (no moonwalking) and scatter on nearby accidents` | `tests/e2e/perf.spec.ts` — `low quality autopilot 30s budget check` | `PedestrianManager` keeps pedestrians on sidewalks/crosswalks and triggers horn-yield, step-back, and accident-scatter reactions. |
| **Collisions and wet-road behavior are understandable.** | `tests/unit/sim/gameSession.test.ts` — `driving into a wall through MotorcycleController stops the bike and emits a collision`<br>`tests/unit/sim/gameSession.test.ts` — `rain cuts grip and visibility and changes demand and patience` | `tests/e2e/smoke.spec.ts` — `new player reaches riding, and a choice card resolves` | Wall/traffic collisions emit impact events with recoverable scuffs vs. crashes; wet roads reduce lateral grip and extend braking distance within the 30–40% band. |

### §21.2 Ride Lifecycle

| `docs/MASTER.md` §21 Criterion | Automated `GameSession` / Unit / Balance Test | Automated Browser E2E Test | Verification Summary |
|---|---|---|---|
| **Requests can be accepted, negotiated, declined, or cancelled.** | `tests/unit/sim/tripFsm.test.ts` — `with negotiation enabled the ride waits in Negotiating until a fare is agreed`<br>`tests/unit/sim/tripFsm.test.ts` — `a passenger walking away during negotiation ends Declined with nothing active` | `tests/e2e/negotiation.spec.ts` — `negotiation flow: debug-spawn a bargainer, counter twice, accept, assert the fare on the receipt @dev-only` | Authoritative `TripFsm` validates `RequestAvailable -> Negotiating -> Accepted` as well as `Declined` and `Cancelled`; E2E verifies full counteroffer bargaining through receipt. |
| **Pickup and destination are reachable through the road network.** | `tests/unit/sim/gameSession.test.ts` — `offers real generated requests with no hardcoded ride`<br>`tests/unit/sim/RequestGenerator.test.ts` — `generator never emits unroutable request (10k samples)` | `tests/e2e/ride.spec.ts` — `ride completes via autopilot @dev-only` | `RequestGenerator` and `RoadNetwork.route` guarantee motorcycle-accessible pickup and drop-off reachability across 10,000 sampled requests and live autopilot rides. |
| **Pickup relocation changes trip outcomes.** | `tests/unit/sim/worldGroundedRide.test.ts` — `4. genuinely relocates pickup pin to nearby junction when choosing drive on enc_wrong_pickup_pin`<br>`tests/unit/sim/pickupAndReroute.test.ts` — `alleyChoice and relocateAlley move an alley destination to the alley entrance and reprice` | `tests/e2e/negotiation.spec.ts` — `negotiation flow: debug-spawn a bargainer, counter twice, accept, assert the fare on the receipt @dev-only` | Relocating pickup or refusing narrow-alley entry updates pickup/dropoff node, walking distance, route ETA, and repriced fare. |
| **Old navigation clears on completion.** | `tests/unit/sim/tripFsm.test.ts` — `after completion, the view has no nav target or stale objective` | `tests/e2e/ride.spec.ts` — `ride completes via autopilot @dev-only` | `deriveRideView(rideManager)` and HUD/Phone state clear `navTargetNodeId`, `nextTurn`, and `etaMinutes` immediately on completion. |
| **Fare, commission, fuel, expenses, and net earnings reconcile.** | `tests/unit/sim/gameSession.test.ts` — `tripFuelLiters accumulates during a trip and feeds settleTrip`<br>`tests/unit/sim/economy.test.ts` — `the ledger reconciles: net + fuelCost equals ledger sum for the request` | `tests/e2e/prototype.spec.ts` — `prototype: accept, negotiate, ride, encounter, drop off, reconcile, continue @dev-only` | `TripReceipt.net` reconciles 1:1 with `EconomyManager` ledger entries and distance/idle fuel consumption; `prototype.spec.ts` verifies TripSummary-to-ledger reconciliation in browser. |
| **Reloads and state transitions cannot pay a trip twice.** | `tests/unit/save/SaveSystem.test.ts` — `reload during Completing pays exactly once`<br>`tests/unit/sim/gameSession.test.ts` — `an already-settled tutorial ride still announces completion without paying twice` | `tests/e2e/saveLoad.spec.ts` — `loading a mid-trip save cancels live ride cleanly to Idle with no double-pay or penalty` | `EconomyManager.settledRequests` enforces idempotent settlement across reloads, and mid-trip saves restore cleanly to `Idle`. |

### §21.3 Consequences

| `docs/MASTER.md` §21 Criterion | Automated `GameSession` / Unit / Balance Test | Automated Browser E2E Test | Verification Summary |
|---|---|---|---|
| **Passengers remember important choices.** | `tests/unit/sim/campaignBeats.test.ts` — `returning passengers react to earlier flags, warm and cool`<br>`tests/unit/sim/worldMilestone2.test.ts` — `Pillar D1: enc_regular_direct_call spawns a real live direct ride with Tanvir instead of instant +150 cash` | `tests/e2e/contacts.spec.ts` — `opens phone modal, navigates to contacts tab, and shows locked/unlocked regulars` | Recurring characters persist `characterRelationships` and `passengerTrust` in `ReputationSystem`, unlocking direct phone bookings and memory-specific dialogue. |
| **Exploitation has consequences and is not a guaranteed profitable strategy.** | `tests/balance/rides.test.ts` — `exploiting is not reliably profitable`<br>`tests/balance/campaign.test.ts` — `exploiter policy: suffers severe riderIntegrity & platformStanding loss and earns <= smartPro * 1.05` | `tests/e2e/panels.spec.ts` — `after a choice, the Karma panel shows the change and its reason @dev-only` | 200-seed 20-day headless `GameSession` campaign proves exploitation has higher variance, severe `riderIntegrity`/`platformStanding` drops, and cannot reliably beat honest play. |
| **Bribery is not guaranteed and may increase exposure.** | `tests/balance/campaign.test.ts` — `briber policy: accumulates evidenceExposure and police costs, earning < smartPro`<br>`tests/unit/sim/police.test.ts` — `a bribe can raise evidenceExposure; fines never do` | `tests/e2e/panels.spec.ts` — `Karma panel reveals criminalExposure and evidenceExposure only when > 0 and logs attributed events @dev-only` | Bribe attempts fail with most officers, raise `evidenceExposure`, and leave the briber policy behind honest play over 20-day runs. |
| **Police behavior varies without portraying every officer as corrupt.** | `tests/unit/sim/police.test.ts` — `most officers refuse bribes`<br>`tests/unit/sim/worldMilestone2.test.ts` — `Pillar B: stages visible 3D police checkpoints (cue + active), violation signal stops, and locked alley ambushes` | `tests/e2e/panels.spec.ts` — `after a choice, the Karma panel shows the change and its reason @dev-only` | `PoliceSystem` models distinct officer archetypes with lawful warnings/fines, repeat-offender severity, and bribe refusals. |
| **Accident outcomes reflect severity and response.** | `tests/unit/sim/accidents.test.ts` — `high-speed crash into another vehicle (rider at fault) interrupts, charges compensation, and resumes via resumeTrip()`<br>`tests/unit/sim/accidents.test.ts` — `serious injury crash charges medical and cancels/fails the trip instead of resuming` | `tests/e2e/smoke.spec.ts` — `debug-started encounter can be answered @dev-only` | `AccidentSystem` scales responsibility, compensation, medical costs, and trip cancellation/resumption across severity and player choices. |
| **Helpful/safe choices can create meaningful benefits.** | `tests/balance/campaign.test.ts` — `The trust-focused policy reaches Trusted Local in >= 60% of runs with savings < 15,000`<br>`tests/unit/sim/campaignBeats.test.ts` — `Nabila: a reliable well-rated trip earns trust, a rough one or a crash costs it` | `tests/e2e/contacts.spec.ts` — `opens phone modal, navigates to contacts tab, and shows locked/unlocked regulars` | Safe riding and helpful encounter choices boost `publicReputation`, `riderIntegrity`, tips, and regular character relationships. |

### §21.4 Story and UI

| `docs/MASTER.md` §21 Criterion | Automated `GameSession` / Unit / Balance Test | Automated Browser E2E Test | Verification Summary |
|---|---|---|---|
| **Mission prerequisites and objectives work.** | `tests/unit/sim/campaignChapters.test.ts` — `walks all 6 chapters (ch1-ch6) through live GameSession and reaches Day 20 finale without softlocks`<br>`tests/unit/sim/worldMilestone3.test.ts` — `grounds fuel, reach, rideWith, and Kamal relationship missions into 3D violet beacons, NPCs, and mapLiveSignal` | `tests/e2e/firstRide.spec.ts` — `first ride tutorial completes via autopilot + scripted choices` | All 6 campaign chapters and side missions validate prerequisites, objective counters, fail-forward recovery, and live 3D beacons. |
| **Major choices persist and recurring characters respond to them.** | `tests/unit/save/SaveSystem.test.ts` — `mission objective progress survives a reload`<br>`tests/unit/sim/campaignFlags.test.ts` — `Chapter 4: a flag set before a mission unlocks still counts when it unlocks` | `tests/e2e/saveLoad.spec.ts` — `saves and loads slot1 cleanly via Pause -> SaveSlots with full SaveV2 state` | Story `branchFlags`, `promises`, `karmaLog`, and `characterRelationships` persist across `SaveV2` save/load and drive Chapter 5–6 callbacks. |
| **Multiple play styles can reach viable endings.** | `tests/balance/endings.test.ts` — `shows all 5 endings reached by real-simulation bot policies`<br>`tests/unit/sim/endings.test.ts` — `drives all 5 endings on Day 20 through live GameManager m6_decision` | `tests/e2e/menus.spec.ts` — `pure-player preview flow: manual driving, SaveSlots save/load, Continue reload, DayEnd + Ending Share Scorecard, and offline SW readiness` | All 5 endings (`independent_rider`, `workshop_owner`, `trusted_local`, `fast_money`, `fresh_start`) are proven reachable through natural multi-day simulation play across 6 bot policies in `tests/balance/endings.test.ts`; `menus.spec.ts` verifies Ending + Share Scorecard on `dist/`. |
| **U, S, and J open UI Sheet, Story, and Karma panels if configured.** | `tests/unit/ui/panels.test.ts` — `UiSheet links all overlays and reads dynamic settingsSignal.value.controls` | `tests/e2e/panels.spec.ts` — `U, J, K open UiSheet, Journal, KarmaPanel and Escape closes each back to gameplay` | `KeyU` opens `UiSheet`, `KeyJ` opens Story `Journal`, and `KeyK` opens `KarmaPanel` (while `KeyS` remains WASD brake/reverse per Pre-flight Ruling 9); all obey rebinding and stationary guards. |
| **All displayed buttons work.** | `tests/unit/ui/panels.test.ts` — `UiSheet links all overlays and reads dynamic settingsSignal.value.controls` | `tests/e2e/a11y.spec.ts` — `all 13 modals set role="dialog" + aria-modal="true", trap Tab focus, and clean up inert on close (including stacked Pause -> Settings/SaveSlots) @dev-only`<br>`tests/e2e/menus.spec.ts` — `modals (SaveSlots, Ending, Journal) close via real pointer clicks and system overlays layer on top @dev-only` | Every visible button across HUD, Phone, Negotiation, Map, Pause, Garage, Journal, Karma, UiSheet, DayEnd, Ending, SaveSlots, and Settings dispatches a real bound action (enforced by dev-mode dead-button guard). |
| **Objective, passenger, navigation, and trip state stay synchronized.** | `tests/unit/sim/tripFsm.test.ts` — `the view points at pickup, then at the destination, and is not reallocated` | `tests/e2e/ride.spec.ts` — `ride completes via autopilot @dev-only`<br>`tests/e2e/hud.spec.ts` — `T2.8 Rider HUD & Minimap e2e verification @dev-only` | `deriveRideView(rideManager)` and `syncHudWithCache` derive HUD objective, passenger status, 3D markers, and minimap route from the single authoritative `RideManager` state machine. |
| **Test at target resolution and on lowest target hardware.** | `tests/unit/sim/gameSession.test.ts` — `offers real generated requests with no hardcoded ride` | `tests/e2e/input.spec.ts` — `TouchActions pads and 8-button strip have >=44px targets and zero HUD overlap at 915x412 and 667x375`<br>`tests/e2e/perf.spec.ts` — `cross-district drive keeps fps >= 30 on pixel7 low` | Playwright runs all E2E specs on both `desktop-chrome` (`1280×720`) and `pixel7` (`915×412` & `667×375`) with `>= 44px` touch targets and zero HUD overlap; physical lowest-target Android phone checklist lives in §7 below. |
| **Report actual test results and remaining placeholders; do not claim untested features work.** | `tests/unit/qa/testMatrix.test.ts` — `maps every docs/MASTER.md §21 criterion to existing GameSession or Playwright tests on disk`<br>`tests/unit/ui/mapScreen.test.ts` — `shows localized "prototype map" label with no asset, and renders supplied asset + unobstructed district labels & docked legend when asset is present` | `tests/e2e/panels.spec.ts` — `7-district World Map renders all 7 districts, prototype badge, road/river/greenery legend, tea filter & closest node selection` | Vector Dhaka map displays `map-prototype-badge` when `public/assets/map/dhaka.webp` is absent (`HAS_DHAKA_MAP_ASSET = false`); `career_choice` is wired live to Day 20 endings via `m6_decision` (though `Ending.tsx` retains `career-choice-prototype-notice` on paid options); actual gate results and remaining placeholders are reported truthfully in `docs/progress/afnan.md` and `docs/QUESTIONS.md`. |

---

## 1. Driving Systems

| GDD §17 Question | Automated Test | Manual Playtest Protocol | Pass Criteria |
|---|---|---|---|
| **Can the player brake and turn predictably?** | `tests/unit/physics/bikeModel.test.ts`<br>`tests/unit/physics/MotorcycleController.test.ts`<br>`tests/e2e/menus.spec.ts` | Accelerate to 40 km/h on an open road, then apply full brakes before an intersection white line. Steer into a 90° turn at 20 km/h. | Bike comes to a controlled stop within designated braking distance without sudden angular velocity spikes or snapping. Turning arc feels responsive and smooth. |
| **Are collisions understandable rather than arbitrary?** | `tests/unit/physics/MotorcycleController.test.ts`<br>`tests/unit/sim/verticalSliceEncounters.test.ts`<br>`tests/unit/sim/accidents.test.ts` | 1. Clip a rickshaw wheel at 15 km/h.<br>2. Drive directly into a concrete flyover pillar at 35 km/h. | 1. Low-speed glancing bump triggers a visual wobble, bump sound, and minor passenger patience ding.<br>2. High-speed direct collision triggers an immediate crash event with clear audio/visual feedback and position reset. |
| **Can the player recover from a missed turn?** | `tests/unit/sim/pickupAndReroute.test.ts`<br>`tests/unit/sim/road.test.ts`<br>`tests/unit/sim/bikeRecovery.test.ts` | Intentionally drive past a designated turn onto a divided avenue. | Turn-by-turn guidance and minimap immediately recalculate route to the nearest legal U-turn opening (within 400m) without dead-ending or directing the player across a physical median. |
| **Do wet roads feel different without becoming uncontrollable?** | `tests/unit/physics/bikeModel.test.ts`<br>`tests/unit/sim/timeAndWeather.test.ts` | Play through Day 7 monsoon weather. Attempt standard braking and cornering. | Wet braking distance increases by ~30–40% and tires show water spray particles, but steering friction clamps prevent uncontrollable fishtailing when driving cautiously. |

---

## 2. Fare Negotiation

| GDD §17 Question | Automated Test | Manual Playtest Protocol | Pass Criteria |
|---|---|---|---|
| **Do passengers have distinct behavior?** | `tests/unit/sim/PassengerAI.test.ts`<br>`tests/unit/sim/NegotiationSystem.test.ts`<br>`tests/unit/sim/dialogue.test.ts` | Negotiate rides with each of the archetypes: Commuter, Student, Office Worker, Urgent, Local Regular, Unfamiliar Traveler, Difficult Negotiator, Unreliable, and Luggage/Family. | Each archetype exhibits distinct budget tolerance, patience decay, urgency weighting, walk tolerance, and colloquial Bangla dialogue pool. |
| **Can players understand why a fare was accepted or rejected?** | `tests/unit/sim/NegotiationSystem.test.ts`<br>`tests/unit/ui/negotiation.test.ts`<br>`tests/e2e/negotiation.spec.ts` | Counter far above passenger budget or let round timer expire. | Negotiation modal displays explicit outcome reason badge with icon (`TOO_EXPENSIVE`, `OUT_OF_PATIENCE`, `URGENT`, `TRUSTS_YOU`, `FAIR_PRICE`). |
| **Is declining a bad ride sometimes the correct decision?** | `tests/balance/rides.test.ts`<br>`tests/unit/sim/fare.test.ts` | Receive a low-budget offer heading into a flooded alley during rush hour. | Declining the ride saves time and fuel; picking up a subsequent cross-district rider yields higher net profit. SmartPro bot policy confirms declining unprofitable trips beats accepting blindly. |
| **Can the player make a reasonable profit without exploiting a single strategy?** | `tests/balance/rides.test.ts`<br>`tests/balance/endings.test.ts`<br>`tests/unit/sim/economy.test.ts` | Test multiple distinct playstyles: (A) short-hop market runs, (B) high-volume regular bookings, (C) selective rush-hour rides. | All three distinct playstyles yield sustainable net profit (৳800–৳1,800/day) sufficient to pay daily living expenses and save towards motorcycle upgrades. |

---

## 3. Economy and Progression

| GDD §17 Question | Automated Test | Manual Playtest Protocol | Pass Criteria |
|---|---|---|---|
| **Does fuel cost scale sensibly with distance and traffic?** | `tests/unit/sim/economy.test.ts`<br>`tests/unit/sim/bikes.test.ts` | Compare fuel consumption of a 5 km open-road run vs a 5 km crawl through dense traffic. | Fuel consumption scales with distance and adds idle fuel burn during heavy traffic congestion (~30% higher fuel consumption per km in heavy jams). |
| **Can a player recover after a bad day?** | `tests/unit/sim/dayLifecycle.test.ts`<br>`tests/unit/save/SaveSystem.test.ts`<br>`tests/e2e/dayEnd.spec.ts` | Simulate a Day 3 net loss (-৳500) due to accidents and repairs. | Player enters debt gracefully with warning from Ma; completing 5 standard rides on Days 4–5 completely recovers solvency without a game-over death spiral. |
| **Are repairs meaningful without becoming a constant punishment?** | `tests/unit/sim/garage.test.ts`<br>`tests/unit/ui/garage.test.ts`<br>`tests/e2e/garage.spec.ts` | Ride 50 km across multiple days; inspect garage repair items at Kamal's workshop. | Wear scales gradually with mileage (oil at 100 km, brake pads at 200 km). Routine maintenance averages < 12% of gross revenue. Kamal's trust discount reduces costs by 20%. |
| **Are off-app rides a trade-off rather than a guaranteed exploit?** | `tests/unit/sim/NegotiationSystem.test.ts`<br>`tests/unit/sim/RideManager.test.ts`<br>`tests/balance/endings.test.ts` | Accept multiple consecutive off-app rides during career. | Off-app rides yield 100% fare without platform commission, but carry risk of detection strikes (3 strikes = platform suspension for 2 days) and payment disputes, proving it is a strategic risk rather than an exploit. |

---

## 4. Narrative and Identity

| GDD §17 Question | Automated Test | Manual Playtest Protocol | Pass Criteria |
|---|---|---|---|
| **Do recurring characters remember important choices?** | `tests/unit/sim/dialogue.test.ts`<br>`tests/unit/sim/identity.test.ts`<br>`tests/unit/sim/campaignChapters.test.ts`<br>`tests/e2e/contacts.spec.ts` | 1. Give corporate commuter Tanvir an early prompt ride.<br>2. Drive gently with Mrs. Ferdousi's child.<br>3. Inspect subsequent dialogue. | Tanvir's subsequent dialogue mentions boss commendation; Mrs. Ferdousi praises safe driving and unlocks direct phone bookings; Rahim chacha references hidden cuts. |
| **Are multiple endings achievable through different play styles?** | `tests/unit/sim/endings.test.ts`<br>`tests/unit/ui/ending.test.ts`<br>`tests/balance/endings.test.ts`<br>`tests/e2e/menus.spec.ts` | Execute headless bot playthroughs under distinct policies: SmartPro, Trust-Focused, Reckless, Off-App Heavy, Workshop Partner, and Recovery. | Each policy reaches its corresponding distinct ending: Independent Rider, Trusted Local, Fast Money, Fresh Start, or Workshop Owner. Trusted Local is reachable even with modest savings. |
| **Does the game avoid treating every risky passenger as a criminal?** | `tests/unit/sim/crime.test.ts`<br>`tests/unit/sim/dialogue.test.ts`<br>`docs/DECISIONS.md` | Interact with 10 random passengers generated with the 'risky' archetype. | Risky passengers include hurried students, night workers, and fast riders; only scripted story encounters (Ch 4 suspicious pickup) involve actual police investigations. Stereotype review verified. |
| **Do helpful and safe choices have meaningful outcomes?** | `tests/unit/sim/campaignChapters.test.ts`<br>`tests/unit/sim/reputation.test.ts`<br>`tests/balance/campaign.test.ts` | 1. Waive fare for hospital run in Ch 3.<br>2. Return lost phone in side mission.<br>3. Wear helmet and obey traffic signals. | Helpful choices reward substantial Public Reputation (+25–30), build permanent character relationships, and unlock premium direct booking contacts. |

---

## 5. Performance and Polish

| GDD §17 Question | Automated Test | Manual Playtest Protocol | Pass Criteria |
|---|---|---|---|
| **Test on the lowest target Android hardware.** | `tests/unit/physics/MotorcycleController.test.ts`<br>`tests/e2e/input.spec.ts`<br>`tests/e2e/boot.spec.ts` | Deploy static build on entry-level Android phone in landscape mode. | Application boots into interactive 3D scene in < 3.0s; touch controls and orientation lock respond immediately. |
| **Measure frame rate in dense traffic.** | `tests/unit/sim/hotPathAllocations.test.ts`<br>`tests/unit/sim/traffic.test.ts`<br>`tests/e2e/perf.spec.ts` | Drive through Mirpara commercial market during morning rush hour (15+ active vehicles, pedestrians, rickshaws). | Frame rate remains steady at or above 30 FPS without frame drops > 100 ms. Hot-path vectors are pooled with zero allocations. |
| **Profile memory and loading times.** | `tests/unit/render/assets.test.ts`<br>`tests/unit/render/lodStreaming.test.ts`<br>`tests/e2e/menus.spec.ts` | Run a 20-minute continuous driving session across 4 districts; monitor JavaScript heap. | JS heap memory remains stable below 100 MB without leaks; texture memory is managed via shared atlases; initial entry JS shell `<= 400 KB` gzipped; `menus.spec.ts` verifies Service Worker caching and offline Main Menu reload on built `dist/`. |
| **Use simplified distant traffic.** | `tests/unit/render/cityBuilder.test.ts`<br>`tests/unit/render/lodStreaming.test.ts` | Observe incoming traffic vehicles at 100m distance. | Distant vehicles render as lightweight bounding silhouettes or low-poly proxies, transitioning seamlessly to detailed geometry at < 60m. |
| **Avoid loading the whole city at once.** | `tests/unit/render/lodStreaming.test.ts`<br>`tests/unit/sim/districts.test.ts` | Drive from Mirpara to Puran Para. Monitor district streaming logs. | `loadAllDistricts()` splits non-Mirpara districts into lazy chunks and `CityBuilder` streams districts progressively in time-sliced stages; distant districts remain unbuilt until proximity threshold is crossed. |

---

## 6. Verification Status Summary

- **Total `docs/MASTER.md` §21 Acceptance Criteria:** 27 / 27 mapped & automated (100%)
- **Total GDD §17 Questions:** 21 / 21 mapped & automated (100%)
- **Automated QA Test Suite:** `tests/unit/qa/testMatrix.test.ts`
- **Production Bundle & Preview E2E Gate:** `node scripts/verify-prod-bundle.mjs` + `PLAYWRIGHT_PREVIEW=1 npx playwright test --grep-invert @dev-only` (including `tests/e2e/menus.spec.ts` offline Service Worker reload against built `dist/`)

## Gate M1: the prototype protocol (T8.7)

Automated: `tests/e2e/prototype.spec.ts` runs accept, negotiate, autopilot ride, one debug encounter, drop off, summary-to-ledger reconciliation and continue, on desktop and pixel7, and `tests/e2e/menus.spec.ts` + `tests/e2e/firstRide.spec.ts` + `tests/e2e/panels.spec.ts` verify pure-player UI flows against built `dist/` via `vite preview`. Passing automated tests does not replace human playtesting sign-off.

Play it by hand on a fresh career, on PC and then on an Android phone:

1. Start a new career from the main menu. Without help, reach the first ride.
2. Accept a fare, then negotiate with the passenger. Does the panel make the passenger's mood and the fare choice clear?
3. Ride to pickup, then to drop-off. Do the navigation and objective text say what to do next?
4. When an encounter appears, answer it. Does the sim resume cleanly?
5. At drop-off, read the summary. Do its rows match what your money did? Continue, then find the next fare.
6. Repeat on the phone. Is it enjoyable, and is anything unplayable?

Record in one line per point: pass, or what broke and how it felt. Then tick `GATE-M1` in `docs/QUESTIONS.md`.

---

## 7. v2.1.0 Android Hardware Playtest Checklist

> **T12.5 Environment Status:** Physical Android hardware testing was **NOT RUN** during T12.5. The only attached ADB target (`adb-36071FDH3002KX-C4fQjp._adb-tls-connect._tcp`, `Pixel_7_Pro`) returned `artemis doctor` `verdict: "blocked"` (device locked on lock screen, and flagship hardware rather than lowest-target Android hardware) and was left untouched.

### Pre-Flight Device Readiness (ARTEMIS / ADB)

- [ ] Connect an unlocked lowest-target Android phone (budget 2–3 GB RAM Android Chrome device, e.g., Snapdragon 660/680 or Helio G85 class) over USB debugging or wireless ADB.
- [ ] Verify readiness with `artemis doctor` / `adb devices -l`. If locked, follow the `artemis doctor` guidance verbatim:
  > `"Unlock the Android device and leave it on the home screen. Readiness is checked automatically every few seconds."`
- [ ] Serve the production bundle (`npm run build && npm run preview -- --host`) or deploy to a staging preview URL and open in Android Chrome in landscape orientation.

### Performance & Resource Targets (Lowest Target Android Phone)

- [ ] **Load Time:** Main Menu reaches interactive readiness in `< 3.0s`; clicking New Career streams Mirpara into interactive 3D in `< 4.0s`; offline reload via Service Worker succeeds with airplane mode enabled.
- [ ] **Frame Rate (FPS):** Steady `>= 30 FPS` on Low quality preset while riding through Mirpara rush-hour traffic (15+ vehicles, rickshaws, pedestrians); zero frame spikes `> 100 ms`.
- [ ] **Memory & Thermal:** Chrome DevTools `JSHeapSize` stays `< 100 MB` across a 20-minute cross-district ride (district streaming `400m` load / `700m` hysteresis unload) with zero WebGL context loss.
- [ ] **Touch & Viewport:** Portrait orientation shows the rotate-to-landscape overlay; landscape (`915×412` / `667×375`) keeps all touch targets `>= 44×44px` with zero HUD/minimap/quick-action overlap.

### Full Single-Ride Loop Verification (On-Device)

- [ ] **Boot & Tutorial:** Start a fresh career; verify touch throttle/brake/steering controls and camera toggle (`touch-btn-camera`) respond immediately.
- [ ] **Request & Negotiation:** Open Phone (`touch-btn-phone`), accept an incoming ride (`accept-request`), counter once, and agree a fare (`accept-btn`).
- [ ] **Pickup & Trip:** Follow minimap/turn indicator to pickup, trigger/answer one encounter `ChoiceCard`, and complete drop-off.
- [ ] **Reconciliation:** Confirm `TripSummary` rows (`fare`, `commission`, `fuel`, `net`) match HUD today's net earnings and clear stale navigation/ETA on Continue.
- [ ] **Real Android OSM World Drive:** Ride each of the 7 districts (`Mirpur`, `Farmgate`, `Dhanmondi`, `Mohakhali`, `Gulshan`, `Puran Dhaka`, `Motijheel`) on a real Android phone, confirming smooth FPS, road/kerb driveability, and distant skyline visibility.
