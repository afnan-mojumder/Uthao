# Uthao Bike Physics Plan (T9.46)

> **Status:** Plan only — no code changes until reviewed and approved.
> **Reference:** Adapted from OSDS (`https://github.com/simcruisegame/osds`, MIT, `docs/technical-deep-dive.md` §13) for a two-wheeled Dhaka commuter motorcycle (110–150 cc).

---

## 1. Current State in `src/physics/`

| File | Current Responsibility |
|---|---|
| `src/physics/bikeModel.ts` | Kinematic bicycle model (`WHEELBASE`, speed-scaled `steerMaxDegAt0..Vmax`, 5-speed shift schedule, `dryLateralGrip` / `wetLateralGrip`, `wobble` when `aLat > gripLimit`, visual `lean` derived from `atan2(-v * yawRate, g)`). |
| `src/physics/MotorcycleController.ts` | Steps `stepBike()`, sweeps a `0.35 m` capsule (`PhysicsWorld.sweepCapsule`), resolves dynamic traffic overlap (`resolveDynamicOverlap`), classifies `scuff` / `bump` (`>= 8 km/h`) / `crash` (`> 25 km/h`), and emits `bike/nearMiss` + `bike/collision`. |
| `src/physics/PhysicsWorld.ts` | Rapier 3D world wrapper holding static building/kerb/median boxes, ground/flyover deck colliders, and traffic capsules. |

### Audit Items & Recent Alignment Context
- **H-3 (hard steering bleeds speed):** Mitigated in `bikeModel.ts:208–219` by clamping `yawRate` to `(gripLimit * STEER_SLIDE_ALLOWANCE) / absSpeed` instead of decaying longitudinal speed during hard turns. However, there is no combined longitudinal + lateral friction circle: braking hard at full lean/steer still gets full braking deceleration AND full lateral grip simultaneously.
- **H-8 (soft-lock after static contact):** `MotorcycleController.ts` uses `sweepCapsule` slide output (`_slide`) for static geometry and only calls `resolveDynamicOverlap` for traffic. If the `0.35 m` capsule ever starts slightly overlapping a static box (kerb/wall/corner), `_slide` can collapse to ~0 without an explicit static depenetration push-out.
- **Kerb Collider vs. Visual Kerb Alignment (T9.41):** Visual kerbs are now aligned strictly on real road segment lines with mitre/bevel joins; largest visual-to-collider gap across all 577 chained bends is **0.1168 m** (`<= 0.15 m`).
- **Mohakhal Flyover Result (T9.45):** `tests/e2e/mohakhalFlyover.spec.ts` passed (`maxY = 6.0 m`, `minDeckY = 6.0 m`, `stuckFrames = 0`, descended east ramp to `y = 2.12 m`). Current ground/deck elevation tracking works cleanly on the 3-part `<= 6%` ramps.

---

## 2. Identified Physics Gaps

1. **No combined-slip tyre model (TMeasy-style):** Braking and cornering budgets are independent (`effectiveBrake` never reduces `gripLimit`, and high lateral demand never limits braking/throttle traction).
2. **Coarse surface friction:** `env.surface` is a single `0..1` scalar from `segment.surfaceCondition`. There is no distinct surface table for dry asphalt, wet asphalt, painted markings, puddle decals, or kerb/shoulder gravel.
3. **No two-wheeler counter-steer or low-speed balance dynamics:** `lean` is a passive visual `lerp` (`atan2(-v * yawRate, 9.81)`) rather than a coupled roll state with counter-steer initiation at speed and caster/trail stability below `~8 km/h`.
4. **Fixed-rate isolation:** `SIM_DT = 1/60` is already fixed in `GameSession`, but `bikeModel` integration uses single-step Euler (`avgSpeed`) without sub-stepping when `dt` spikes or high-speed capsule sweeps graze tight corners.
5. **Unsourced bike figures:** `data/bikes.json` stores gameplay stats (`vmax`, `accel`, `brake`), not published reference figures (0–60 km/h, 60–0 km/h braking distance, minimum turning circle) for 110–150 cc Dhaka commuter bikes.

---

## 3. Target Architecture (OSDS §13 Adapted to Two-Wheelers)

### 3.1 Fixed-Rate Physics Step
- Keep `PHYSICS_DT = 1 / 60` (`16.67 ms`) decoupled from render FPS, with accumulator clamping (`MAX_FRAME_DT`) and optional `2x` sub-step (`1/120 s`) inside `MotorcycleController.update` when speed `> 18 m/s` or during active static contact.

### 3.2 Combined Tyre Grip (TMeasy-Style Friction Ellipse)
- Replace independent longitudinal/lateral caps with normalized combined slip:
  - Longitudinal demand: `fxNorm = F_long / (mu * N)` (from throttle drive or front/rear braking).
  - Lateral demand: `fyNorm = F_lat / (mu * N)` (from desired yaw / lean centripetal force `m * v * yawRate`).
  - Combined utilization: `u = hypot(fxNorm / maxLongScale, fyNorm / maxLatScale)`.
  - When `u > 1`, scale both forces along the TMeasy ellipse (`fx /= u`, `fy /= u`) and trigger `wobble` / tyre scrub audio when `u > 0.95` (preserving H-3: gentle cornering at constant throttle never bleeds speed, only braking+cornering beyond tyre limits shares grip).

### 3.3 Surface Grip Table
Define a data-driven surface friction table (`mu_peak`, `mu_slide`, `rollingDrag`):
- `dryAsphalt`: `mu = 0.95`
- `wetAsphalt`: `mu = 0.68`
- `puddle`: `mu = 0.48`, extra hydrodynamic drag
- `kerb`: `mu = 0.72` (plus bump impulse if crossed obliquely)
- `looseShoulder`: `mu = 0.55`, higher rolling resistance

### 3.4 Two-Wheeler Roll, Counter-Steer & Low-Speed Balance
- **Roll state (`lean`, `leanRate`):** Second-order roll dynamics driven by target lean angle (`atan(v * yawRate / g)`), clamped by `leanMaxDeg` (`32°–38°` commuter bikes) and passenger mass (`+70 kg` raises CoG slightly).
- **Counter-steer & speed-dependent steering:** At `v < 2.5 m/s` (`< 9 km/h`), direct handlebar steering (`steerMaxDegAt0` ~ `32°–35°`) with upright balance assist (no tip-over soft-lock in traffic); above `~5 m/s`, progressive roll-into-turn lag simulates counter-steer initiation smoothly without fighting keyboard/touch/gamepad `KeyA`/`KeyD` expectations.
- **Static contact depenetration (H-8):** Add a static-overlap check (`PhysicsWorld.resolveStaticOverlap`) when `sweepCapsule` returns `toi === 0`, pushing the capsule out along the minimum translation normal so static corner touches never freeze the bike.

### 3.5 Sourced Vehicle Data (`data/bikes.json`)
Add optional `physicsBenchmark` metadata and calibrated specs for Dhaka's 3 commuter tiers:
- **100 cc Commuter (`old100`, e.g., Runner Dayang 100 / Bajaj Platina 100 class):** wet mass `~112 kg`, `vmax ~ 85 km/h`, `0–60 km/h` in `~9.5–11.0 s`, `60–0 km/h` dry braking `~18–20 m`, turning radius `~2.1 m`.
- **125 cc Commuter (`used125`, e.g., Bajaj Discover 125 class):** wet mass `~122 kg`, `vmax ~ 100 km/h`, `0–60 km/h` in `~7.0–8.5 s`, `60–0 km/h` dry braking `~16–18 m`, turning radius `~2.2 m`.
- **150 cc Commuter (`new150`, e.g., Yamaha FZS 150 class):** wet mass `~135 kg`, `vmax ~ 115 km/h`, `0–60 km/h` in `~5.2–6.2 s`, `60–0 km/h` dry braking `~14–16 m` (disc/ABS), turning radius `~2.3 m`.

---

## 4. Step-by-Step Change List & Benchmark Tests

1. **Step 1 — Static depenetration (H-8) & sub-stepping:** Add `resolveStaticOverlap` in `PhysicsWorld.ts` and invoke on `toi === 0` in `MotorcycleController.ts`.
   - *Test:* Unit test placing bike capsule `0.05 m` inside a wall/kerb box and asserting immediate escape with `speed >= 0` (no soft-lock).
2. **Step 2 — Surface grip table & puddle detection:** Map `RoadSegment.surfaceCondition`, `weather`, and puddle/kerb proximity to `SurfaceKind` (`dryAsphalt`, `wetAsphalt`, `puddle`, `kerb`).
   - *Test:* Unit test asserting longer braking distance on `puddle` vs `wetAsphalt` vs `dryAsphalt`.
3. **Step 3 — TMeasy combined-slip ellipse:** Replace decoupled `effectiveBrake` / `gripLimit` clamping in `bikeModel.ts` with combined-slip scaling while preserving H-3 (no speed bleed on steady-state turns).
   - *Test:* Combined braking + steering test verifying `wobble` triggers when `u > 0.95` and steady-state cornering preserves speed.
4. **Step 4 — Two-wheeler roll & low-speed balance:** Add `leanRate` dynamics and speed-blended steering authority in `bikeModel.ts`.
   - *Test:* Low-speed (`< 2 m/s`) U-turn test + high-speed (`20 m/s`) chicane stability test.
5. **Step 5 — Benchmark test suite (`tests/unit/physics/benchmarks.test.ts`):**
   - Assert `0–60 km/h` acceleration time, `60–0 km/h` braking distance, and minimum turning circle for `old100`, `used125`, and `new150` fall within published 110–150 cc commuter ranges.
   - Re-run `tests/e2e/mohakhalFlyover.spec.ts` and `tests/unit/sim/districts.test.ts` to verify flyover ramp traversal stays green.
