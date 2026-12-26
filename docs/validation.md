# Checking the renderer

## Reproduce

Use Node.js 20+ and the lockfile. On Linux, install the Chromium system dependencies if Playwright reports missing shared libraries.

```sh
npm ci
npx playwright install chromium --only-shell
npm test
npm run test:gpu
npm run test:stills
npm run test:offline
npm run test:report
```

The CPU tests cover geometry, transforms, atlas packing and dispatch coverage, BVH traversal indices and refits, and camera constraints. The browser tests start a temporary loopback server, compile the production WGSL in Playwright's Chromium headless shell, render to a native WebGPU canvas, read linear atlas values and inspect presented pixels. SwiftShader is the default adapter. The stills test explicitly disables WebGPU and checks all nine images at desktop and mobile viewport sizes.

The [standalone test](../test/offline.mjs) moves the single-file build to an empty directory and disables networking in Chromium. It exercises the native canvas and lighting view switch, then disables WebGPU and decodes both sides of the comparison. The test fails on an HTTP request or browser error.

The [camera sweep](../test/camera.test.js) covers 63,612 combinations of requested yaw, pitch and zoom across nine camera targets. It checks the constrained eye against static object bounds and five poses of each moving assembly, with a 0.05-unit margin. The nine preset views must be unchanged by the constraints.

The [shader tests](../test/shaders.test.js) pass the same concatenated WGSL module to Naga. They check that all 15 entry points translate to HLSL and Metal Shading Language and that SPIR-V generation succeeds. This tests a second shader compiler alongside Chromium. Running the generated code on each target device remains a separate step.

## Analytic references

[transport.mjs](../test/transport.mjs) reads RGBA16F **before** display filtering, exposure, bloom and tone mapping. All values below are linear irradiance divided by π. The first checks use replacement sweeps to isolate the transport operator. A separate check uses the shipped temporal mixing policy and stopping rule.

### Uniform closed enclosure

Six inward-facing surfaces have emission (0.5, 0.125, 0.5625) and reflectance (0.5, 0.75, 0.25). Every ray should hit a surface of equal outgoing radiance. For emission e and albedo ρ, the exact recurrence is H₀ = 0, Hₖ₊₁ = e + ρHₖ. The solution after k full updates is e(1 − ρᵏ)/(1 − ρ). The limiting RGB value is (1, 0.5, 0.75).

Measured maximum absolute channel errors on SwiftShader were zero at updates 1, 2 and 4, and 0.000116 at update 16. The shipped temporal schedule with 32 batches had 0.005859 maximum absolute error relative to equilibrium at its stop point. Turning all emitters off cleared the cache in one update. A second enclosure uses alternating wall colors and per-wall emission (1 − ρ)H*, yielding the same prescribed equilibrium.

### Off-camera color transfer

A white ceiling illuminates a neutral wall at −Z. The opposite wall at +Z changes from neutral reflectance (0.8, 0.8, 0.8) to red (0.8, 0.05, 0.05). The other walls absorb light. The first gather on the receiver is neutral in both cases. A tint can arrive only through further bounces.

| Opposite surface | Receiver red | Receiver green | Receiver blue |
| --- | ---: | ---: | ---: |
| Neutral | 0.239314 | 0.239314 | 0.239314 |
| Red | 0.239314 | 0.204115 | 0.204115 |

The camera starts at the origin facing the receiver, with the colored wall behind it. Turning 180° keeps every receiver texel and channel bit-identical and submits no additional light-transport updates. The numbers are measured before view-dependent effects.

### Atlas isolation

Six black interior walls share texture boundaries with a panel of radiance 64 outside the closed room. The exact interior result is zero. Quantizing the ray endpoints used to push some bilinear samples across a card boundary. The maximum spurious value on SwiftShader was 0.039795. After reserving a margin for rounding, all 12 atlas densities from 8 through 30 in steps of two measured zero. This check isolates a texture addressing problem. Thin geometry or low-resolution shadows can still cause other kinds of light leaks.

### Parallel panel

The receiver samples a unit-radiance, downward-facing square with side 2 located one unit above the biased ray origin. The analytic contribution is the integral of d² / (π(d² + x² + y²)²) over the panel, with d the perpendicular distance. The test evaluates the closed-form corner integral for **each** of 256 receiver positions, then averages them. Each receiver uses 128 unique directions. Repeated uses of the same link are counted once.

| Occlusion | Reference | Measured mean |
| --- | ---: | ---: |
| None | 0.548310 | 0.548615 |
| Half | 0.274155 | 0.273346 |
| Full | 0 | 0 |
| Full blocker moved out of the way | 0.548310 | 0.548615 |
| Blocker returned | 0 | 0 |

The analytic tests cover specific diffuse transport cases. They do not bound errors in every scene, reflection or material.

### Moving geometry and link reuse

[reuse.mjs](../test/reuse.mjs) interrupts initialization, moves the sculpture several times and compares the entire resulting visibility buffer to a fresh trace at the final pose. The test uses a reduced atlas density of two texels per world unit and 12 samples per texel. The same bit patterns must be recovered for all endpoints, including sky misses, blocked rays and mirror detours.

| Scene | Cached links | Marked for repair | Reused | Mismatches |
| --- | ---: | ---: | ---: | ---: |
| The Atrium | 235,200 | 27,791 | 207,409 | 0 |
| Color Study | 43,392 | 5,624 | 37,768 | 0 |
| After Hours | 130,752 | 16,034 | 114,718 | 0 |

These counts are scene and sampling dependent. The conservative test deliberately permits false positives, which cost an extra trace. The regression checks that skipping the remaining rays yields the same packed values as a full rebuild.

### Temporal variation

The motion checks in [transport.mjs](../test/transport.mjs) use six batches, alternating emissive and black walls and zero diffuse albedo. This isolates the gather from multi-bounce feedback. A shutter moves outside the enclosure in one test. In the other, a stationary interior shutter is repeatedly flagged for repair, so some paths are marked and others stay valid. Both cases should have fixed lighting. History blending is off.

For each texel, subtract its six-frame mean. The table gives the root mean square of these differences over all six frames and all wall texels. The last column compares the new per-texel means to a stationary reference that visits every direction equally. The single-batch results used [b30c101](https://github.com/jamesyong-42/webgpu-gi/commit/b30c101) with the same test inputs.

| Case | Single batch RMS | Pooled stable links RMS | Maximum cycle mean error |
| --- | ---: | ---: | ---: |
| Exterior motion | 0.130174 | 0 | 0.000163 |
| Mixed visibility | 0.135220 | 0.069735 | 0.000203 |

The viewer also blends history and filters spatially. These numbers isolate sampling noise in two controlled cases. Moving shadows legitimately change the amount of light in the gallery scenes.

### Camera motion and disocclusion

[reprojection.mjs](../test/reprojection.mjs) pans a 192 × 108 camera past a green post in front of alternating red and black stripes. It repeats the same eight camera positions with and without reprojection. A stationary eight-sample frame at the final position provides the reference for the wall. On SwiftShader the red channel RMS error fell from 55.98 to 28.87 on an 8-bit scale. This measures reconstruction of thin edges in one synthetic image.

The single-sample sequence identifies newly exposed pixels where the green channel dropped from above 190 to below 5. Across 1,964 such pixels, the largest green value after reprojection was zero. A separate check requires history rejection after camera cuts, mode and exposure changes, a light cut and resizing.

## Measure performance

In the gallery, choose a scene and quality, then open **Renderer settings → Benchmark**. The same command works in the standalone file. The run starts from the default camera and lighting for the active scene at the current canvas resolution. The viewer collects 60 measured frames per phase on hardware or eight when it detects a software adapter. Choose **Save JSON** to keep the report, including pass timings when available. The browser sends no data to a server. Press Escape or switch tabs to stop the run. The viewer restores the previous camera, lighting and split afterward.

The [command-line runner](../test/benchmark.mjs) uses the same [measurement code](../src/benchmark.js) with explicit dimensions and the standard quality profiles. For comparisons, match the reported resolution, active texels, shadow size and link budget. The viewer uses a lighter Performance profile on software adapters.

```sh
npm run benchmark
HARDWARE=1 SCENE=atrium QUALITY=balanced WIDTH=1280 HEIGHT=720 SAMPLES=120 npm run benchmark
```

The hardware option uses the browser's chosen adapter and rejects a reported software adapter. Set `CHROME` to override the executable. On a machine with headless GPU restrictions, open the app in a hardware-accelerated browser and inspect **Renderer → GPU passes**. Hover the value for the latest timing breakdown. Timestamp queries are optional.

The benchmark waits for each submission to finish. It records cold frame costs through the first idle point, then changes only the camera, light, or geometry. The motion sequence is repeated with full retracing as a control. Each phase skips two initial frames. It reports median and nearest-rank p95 wall time plus per-pass timestamps where supported. Pass times exclude CPU work and browser presentation. Wall time includes submission and queue completion. The UI stops submitting when idle, so an idle FPS number would be misleading.

Illustrative software run at [6fd905e](https://github.com/jamesyong-42/webgpu-gi/commit/6fd905e646e436380ecd28e7affde1d68ded816b) using Chromium on a four-core cloud workspace, Color Study at 320 × 180, Performance profile, 13,248 active texels, 48 cached endpoints per texel and 32 measured frames per phase. The orbit phase includes camera reprojection. Both motion phases pool stable samples.

```sh
SAMPLES=32 npm run benchmark
```

| Phase | Median completed frame | p95 completed frame | Visibility tracing |
| --- | ---: | ---: | --- |
| Orbit | 134.0 ms | 173.0 ms | Skipped |
| Relight | 153.1 ms | 231.2 ms | Skipped |
| Move sculpture | 227.4 ms | 273.6 ms | Selective repair |
| Move sculpture, control | 333.1 ms | 373.8 ms | Full batch |

Selective repair reduced median frame time by 31.7% compared with retracing the full batch in this run. See [the complete benchmark output](swiftshader.json) for per-pass distributions. SwiftShader executes these shaders on the CPU. Hardware frame rates have yet to be measured.

## Regenerate the gallery

`npm run capture` settles each lighting cache, renders each mode and writes the nine JPEGs in `assets/`. The capture script uses the native canvas with the Balanced profile, 1440 × 810 and ten display samples by default. Set `SCENE=atrium` to capture a single scene. A software run can take several minutes.

## Record a walkthrough

With FFmpeg and its libx264 encoder installed, run `npm run showcase`. The [capture script](../test/showcase.mjs) renders 96 distinct frames per scene at 1280 × 720 and writes `test/output/showcase.mp4`. Each camera position, light setting, sphere pose and comparison split is evaluated by the gallery renderer. The capture uses the Performance atlas, 2048² shadows and light shafts. The 24 fps playback rate is set during encoding. Measure rendering speed with the benchmark above.

For a quick preview of the shots, use `DRAFT=1 npm run showcase`. This writes nine frames and `test/output/draft.mp4` at 640 × 360. Set `HARDWARE=1` to use the browser's default adapter for either recording.

The [README](../README.md) includes a smaller 8 fps animation. To regenerate it from the full recording, run the following command with FFmpeg's animated WebP encoder available.

```sh
ffmpeg -y -i test/output/showcase.mp4 -vf 'fps=8,scale=640:-2:flags=lanczos' -c:v libwebp_anim -loop 0 -quality 76 -compression_level 4 docs/walkthrough.webp
```
