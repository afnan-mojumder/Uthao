# Third-Party Licenses & Attributions

Uthao (`উঠাও`) builds upon open-source software, open fonts, and public-domain (CC0 1.0) creative assets. All third-party components and their licenses are listed below.

---

## 1. Runtime Software Libraries

### Three.js (`three` v0.186.1)
- **Author:** Mr.doob and Three.js Contributors
- **License:** MIT License
- **Source:** https://github.com/mrdoob/three.js

```text
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
```

---

### Preact (`preact` v11.0.2) & `@preact/signals` (v2.11.3)
- **Author:** Jason Miller and Preact Contributors
- **License:** MIT License
- **Source:** https://github.com/preactjs/preact / https://github.com/preactjs/signals

```text
The MIT License (MIT)

Copyright (c) 2015-present Jason Miller

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
```

---

### Zod (`zod` v4.6.7)
- **Author:** Colin McDonnell
- **License:** MIT License
- **Source:** https://github.com/colinhacks/zod

```text
MIT License

Copyright (c) 2020 Colin McDonnell

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
```

---

## 2. Typography (`public/fonts/hind-siliguri-*.woff2`)

### Hind Siliguri (`400`, `500`, `600`, `700`)
- **Foundry / Designer:** Indian Type Foundry (ITF) — Jyotish Sonowal & Manishasha
- **License:** SIL Open Font License, Version 1.1 (`OFL-1.1`)
- **Source:** https://github.com/itfoundry/hind-siliguri

```text
Copyright 2015 Indian Type Foundry (info@indiantypefoundry.com)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is available with a FAQ at: https://openfontlicense.org

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the conditions of the SIL Open Font License 1.1.
```

---

## 3. 3D Models & Audio Samples (`public/assets/models/`, `public/assets/audio/`)

### Kenney Asset Packs (CC0 1.0 Universal)
- **Creator:** Kenney (Kenney Vleugels — https://kenney.nl)
- **License:** Creative Commons Zero v1.0 Universal (`CC0-1.0` — Public Domain Dedication)
- **Packs Used (verified via `assets.manifest.json` & `scripts/fetch-assets.mjs`):**
  1. **Kenney City Kit (Commercial)** — https://kenney.nl/assets/city-kit-commercial (`building_commercial_*`)
  2. **Kenney City Kit (Suburban)** — https://kenney.nl/assets/city-kit-suburban (`building_residential_*`, `prop_tree_*`)
  3. **Kenney City Kit (Roads)** — https://kenney.nl/assets/city-kit-roads (`prop_streetlight*`, `prop_traffic_light`, `prop_utility_pole`, `prop_barrier`, `prop_cone`, `prop_sign_highway`, `prop_dumpster`)
  4. **Kenney Car Kit** — https://kenney.nl/assets/car-kit (`vehicle_sedan`, `vehicle_hatchback`, `vehicle_taxi`, `vehicle_suv`, `vehicle_van`, `vehicle_delivery`, `vehicle_truck`)
  5. **Kenney UI Audio** — https://kenney.nl/assets/ui-audio (`ui_click`, `ui_switch`)
  6. **Kenney Impact Sounds** — https://kenney.nl/assets/impact-sounds (`impact_light`, `impact_metal`, `impact`)

### First-Party Procedural Dhaka 3D Geometry & Synthesized Soundscape
- **Dhaka Procedural 3D Models (`src/render/vehicles.ts`, `src/render/dhakaProps.ts`):** Custom procedural Three.js geometry for Dhaka motorcycles (`Runner Dayang 100cc`, `Bajaj Discover 125cc`, `Yamaha FZS 150cc`), green CNG auto-rickshaws, colorful cycle rickshaws, Dhaka city buses, tea stalls (`টং দোকান`), fuel canopies, garage shutters, footbridges, rooftop water tanks, overhead utility cables, and Bangla shop signboards. Licensed under the root `MIT License`.
- **Dhaka Synthesized Soundscape (`scripts/fetch-assets.mjs`, `src/audio/AudioManager.ts`):** Deterministically synthesized CC0-1.0 / MIT audio loops and chimes (`engine`, `horn`, `rain_light`, `rain_heavy`, `dhaka_street`, `phone_ring`, `cash`, `thunder`) plus real-time Web Audio DSP synthesis.

### Spatial City Audio Recordings (CC0 / Public Domain / CC BY 4.0)
Processed as 16 kHz mono seamless loops and edge-faded one-shots in `public/assets/audio/city_*.wav` (lazy-loaded by `src/audio/PositionalAudioSystem.ts`):
1. **Rickshaw Bell (`city_rickshaw_bell.wav`)** — `156064_marcolo91_bicycle-bell.wav` by **marcolo91**, License: **CC0 1.0** (https://commons.wikimedia.org/wiki/File:156064_marcolo91_bicycle-bell.wav).
2. **CNG Horn (`city_cng_horn.wav`)** — `WWS_CITROEN2CV6Charlestonhorn.ogg` by **Work With Sounds / Technical Museum of Slovenia**, License: **CC BY 4.0** (https://commons.wikimedia.org/wiki/File:WWS_CITROEN2CV6Charlestonhorn.ogg).
3. **Car Horn (`city_car_horn.wav`)** — `WWS_CarPrinzNSU1200C8211horn.ogg` by **Work With Sounds / Technical Museum of Slovenia**, License: **CC BY 4.0** (https://commons.wikimedia.org/wiki/File:WWS_CarPrinzNSU1200C8211horn.ogg).
4. **Bus/Truck Horn (`city_bus_horn.wav`)** — `Fog_signal_Bremerhaven.ogg` by **Tvabutzku1234**, License: **CC0 1.0** (https://commons.wikimedia.org/wiki/File:Fog_signal_Bremerhaven.ogg).
5. **Market Chatter (`city_market_chatter.wav`)** — `Flea_market_in_the_rain.ogg` by **stephan**, License: **Public Domain** (https://commons.wikimedia.org/wiki/File:Flea_market_in_the_rain.ogg).
6. **Construction (`city_construction.wav`)** — `WWS_Pneumaticpickhammer.ogg` by **Work With Sounds / Technical Museum of Slovenia**, License: **CC BY 4.0** (https://commons.wikimedia.org/wiki/File:WWS_Pneumaticpickhammer.ogg).
7. **Tyre / Road Noise (`city_tyre_road.wav`)** — `WWS_102Ntrambackofthecar.ogg` by **Work With Sounds**, License: **CC BY 4.0** (https://commons.wikimedia.org/wiki/File:WWS_102Ntrambackofthecar.ogg).

---

## 4. Geographic & Skyline Backdrop Data

- **OpenStreetMap:** Map data © OpenStreetMap contributors, available under the Open Database License (ODbL) (https://www.openstreetmap.org/copyright).
- **Copernicus Elevation Data:** Copernicus DEM GLO-30 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA.
- **Skyline 3D Model (`public/models/dhaka_backdrop.glb`):** 3D model made with TerraPrinter (terraprinter.com). TerraPrinter is not affiliated with and does not endorse this game.
- **OSDS (`helper/road-grade.mjs`):** MIT License — Copyright (c) 2026 OSDS contributors (https://github.com/simcruisegame/osds). Adapted road chaining (`chainPieces`), Gaussian local linear tangent smoothing (`gaussianLinear`, `chainProfile`), width tapering (`widthAlong`), continuous road ribbon geometry (`roadSurface`), and bridge-end elevation blending (`fixAt`) in `src/render/roadChains.ts` and `src/render/roadMesh.ts`.
