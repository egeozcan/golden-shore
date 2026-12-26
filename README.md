# Golden Shore — Sandcastle Cove

A touch-first WebGL2 sandcastle sandbox for preschoolers. [Play the published game](https://egeozcan.github.io/golden-shore/).

## On the beach

- Build a tower, keep, wall, pyramid or sea turtle with a bucket. Each mold presses into the same sand you can dig, pour, rake and smooth.
- Cut a canal from the ocean to a moat. Waves run up the beach, carry loose sand into the water and deposit it as the current slows. Undercut banks can collapse. Wet sand darkens, wicks moisture into its neighbors and dries gradually.
- Drag the wooden rake to cut seven furrows and push sand onto the ridges between them. Drop a sailboat in the water to watch it pitch, roll, drift with the current and leave a wake.
- Uncover six buried treasures, decorate the beach with flags, shells, bridges and lanterns, and watch the crabs and seagull. Cycle from morning to twilight for fireflies and bioluminescent surf.
- Sculpt with one finger. Use two to orbit and zoom. Choose a camera preset, follow a castle blueprint, undo a stroke or take a postcard.

## Run locally

Use Node.js 22.18+ or 24+ for the tests and CPU benchmark. They run the TypeScript simulation directly.

```sh
npm ci
npm run dev
```

`npm test` checks the simulation, rendering data and frame budget. `npm run benchmark` reports median and 95th-percentile CPU times for the moat, digging, watering, a wave and pointer hits. It excludes WebGL, so use the browser test to measure frame rate.

## Measure on an iPad

1. Build and serve the production game on a computer on the same trusted Wi-Fi network.

   ```sh
   npm run build
   npm run preview
   ```

2. Open the **Network** URL printed by Vite in Safari on the iPad. Append `?benchmark=1` after the trailing slash.
3. Tap **Play** and leave the tab visible for about 19 seconds. The test runs idle play, digging, watering, a turtle stamp, a wave and twilight. Results stay on the device.
4. Compare the FPS, p95 frame interval and smallest drawing buffer for each activity. At 60 Hz one refresh takes 16.7 ms. For comparable runs keep the same device, orientation and power settings. Repeat after a few minutes of play to check performance as the tablet warms up.

For a live FPS and pixel count during ordinary play, use `?stats=1`. Omit both options to hide diagnostics.

## Simulation and rendering

The 20 m square beach has 481 × 481 sand samples (4.17 cm spacing) and 241 × 241 water samples (8.33 cm spacing). Every other sand vertex lines up with a water sample. Each pair of neighboring water cells shares one flow value. Water and suspended sand move together on each fluid step. Erosion and deposition run in staggered bands at 20 Hz. Loose sand settles locally at 60 Hz. Touch rays follow the terrain grid and test the actual triangles along their path.

Rendering starts at the device pixel ratio, capped at 2. Repeated missed frames can lower the 3D drawing resolution in steps down to 62.5% per axis. It recovers gradually during steady play. The simulation grids, touch coordinates, interface and postcard resolution stay fixed.

To limit rendering cost, small glass objects use tinted transparency, extra lanterns share six local lights, and sand texture filtering is capped at 8× for color and 4× for grain detail.
