# Golden Shore — Sandcastle Cove

A photorealistic, touch-first 3D beach sand-building sandbox game crafted for preschool kids (ages 3–5) running in WebGL2 right in the browser.

**Play Live:** https://egeozcan.github.io/golden-shore/

## Features

- **Real-Time Deformable Granular Sand**: 224×224 heightfield with dry-vs-wet angle-of-repose slumping, dynamic moisture darkening, micro-quartz sun glints, steep sandcastle strata, and underwater sunlight caustics powered by custom GLSL shaders and seamless 1024×1024 PBR texture sets (albedo, normal, roughness).
- **Living Ocean & Water-Filled Moats**: Rolling Gerstner coastal waves with animated lacy shoreline foam, interactive "Make a Wave!" high-tide surges, and water-table moats that fill naturally when digging deep or pouring with the watering can.
- **Tactile Beach Tools & Castle Molds**:
  - 5 glossy beach bucket molds (**Tower**, **Royal Keep**, **Castle Wall**, **Stepped Pyramid**, **Sea Turtle**) with animated *pat-pat-PLOP!* stamping.
  - **Pour Sand**, **Dig Shovel**, **Watering Can**, **Wooden Sand Rake** (orientation-tracking parallel grooves), and **Smooth Pat**.
  - 10 placeable 3D beach treasures & props: fluttering cloth flags, pearlescent conch & scallop shells, starfish, translucent frosted sea glass, driftwood moat bridges, floating wooden sailboats, and glowing beach lanterns.
- **Hidden Buried Treasures & Beach Wildlife**: Dig to uncover 6 buried treasures (giant pearl oyster, golden doubloons, fossil ammonite, glowing sapphire, mini sunken chest) while hermit crabs scuttle across the beach and a coastal seagull glides overhead.
- **Dynamic Time-of-Day & Bioluminescent Twilight**: Cycle smoothly from Morning → Noon → Golden Hour Sunset → Starlit Twilight with real-time PMREM IBL sky reflections, auto-lit beach lanterns, fireflies, and glowing electric-cyan bioluminescent waves.
- **Preschool-First Touch UX & Procedural Web Audio**: Word-free oversized tactile icons, single-finger sculpting + two-finger pinch/orbit camera, one-tap camera angle presets, optional glowing castle blueprints, 2-tap safety beach reset, postcard photo snapshot, and zero-download procedural Web Audio coastal foley.

## Local Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```
