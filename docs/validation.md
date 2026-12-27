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
npm run test:study
```

The CPU tests cover geometry, transforms, atlas packing and dispatch coverage, BVH traversal indices and refits, and camera constraints. The browser tests start a temporary loopback server, compile the production WGSL in Playwright's Chromium headless shell, render to a native WebGPU canvas, read linear atlas values and inspect presented pixels. SwiftShader is the default adapter. The stills test explicitly disables WebGPU and checks all nine images at desktop and mobile viewport sizes.

The [standalone test](../test/offline.mjs) moves the single-file build to an empty directory and disables networking in Chromium. It exercises the native canvas and lighting view switch, then disables WebGPU and decodes both sides of the comparison. The test fails on an HTTP request or browser error.

The [release comparison test](../test/study.mjs) disables WebGPU and checks the scene links, original and updated images, keyboard and pointer interaction and layout from 320 to 1,440 pixels wide. It delays the measurements to check that a shared link still reaches the correct chart and that changing an edit while a CPU reference loads preserves both selections. It compares both timing presets against the saved measurements and recomputes each scene's lighting errors from the published linear samples.

The [camera sweep](../test/camera.test.js) covers 63,612 combinations of requested yaw, pitch and zoom across nine camera targets. It checks the constrained eye against static object bounds and five poses of each moving assembly, with a 0.05-unit margin. The nine preset views must be unchanged by the constraints.

The [shader tests](../test/shaders.test.js) validate the production WGSL with Naga. Its target writers expect specialization to have finished, so the tests substitute both possible values for the panel sampling override. They check that all 23 entry points translate to HLSL and Metal Shading Language 1.2 and that SPIR-V generation succeeds. Running the generated code on each target device remains a separate step.

### Testing another WebGPU driver

The [optional native runner](../test/native/run.mjs) uses Node.js 24 or later and a separate installation of Dawn. It creates an offscreen WebGPU texture for the presentation pass. The browser and native tests share [the same 14 fixtures and tolerances](../test/fixtures.mjs). The browser suite also checks the user interface and actual canvas presentation. Run the following from the project root on a machine with a Vulkan driver, or omit `WEBGPU_BACKEND` to use Dawn's default adapter.

```sh
npm ci --prefix test/native --ignore-scripts
WEBGPU_BACKEND=vulkan npm run test:native
```

To [compare both releases](../test/native/compare.mjs), install the Playwright Chromium build as above and create the original checkout as described [below](#reproduce-the-comparison). Chromium verifies the original scene signatures. The runner compares every numeric input with Node at 32-bit precision because procedural rotations can differ in the low bits of a JavaScript number. Native Dawn solves both releases at Balanced density. It uses the published 1,024-ray reference and CPU paths, then prints JSON. The errors are ratios, so multiply by 100 for percentages.

```sh
BASELINE=../solstice-original WEBGPU_BACKEND=vulkan node test/native/run.mjs
```

## Gallery reference

[quality.mjs](../test/quality.mjs) computes an independent set of cosine-weighted Hammersley directions with a random rotation per receiver. It traces 1,024 directions per surface texel and uses all of them for sixteen Jacobi sweeps. The [reference shader](../test/reference.wgsl) uses separate visibility and accumulation passes, the same analytic geometry, sources, endpoint encoding and material model as the gallery, and no emitter proposals. This comparison isolates sampling, convergence and filtering error. The reference has finite-sample noise and shares geometric and material approximations with both renderers.

The comparison uses the [original gallery](https://github.com/jamesyong-42/webgpu-gi/tree/0e130c4) and the updated renderer with a single common reference. All numbers come from linear RGB before the camera, exposure and tone curve. For each set of receivers, normalized RMS error in percent is 100 × √(Σ‖estimate − reference‖² / Σ‖reference‖²). The [data](quality.json) include raw error, the first update, two comparisons of the settled light and signed bias.

### Reduced-density sweep

This test uses two texels per world unit, a 1,024² sun shadow map and 6,096 receiver texels on selected floors, walls and ceilings. Other surfaces still participate in transport. The renderer traces up to 34,112 receiver positions across all three scenes. This smaller layout lets all scenes reach 160 stored directions within the same buffer cap.

For the first comparison, both estimates and the reference receive the same 3 × 3 binomial kernel. This measures how much sampling error survives identical smoothing. Each pair lists the original and updated errors in percent.

| Scene | First four rays | 48 rays | 96 rays | 160 rays |
| --- | ---: | ---: | ---: | ---: |
| The Atrium | 36.60 → 33.90 | 5.83 → 5.33 | 4.57 → 3.71 | 4.21 → 2.89 |
| Color Study | 28.19 → 25.83 | 3.59 → 3.01 | 3.10 → 2.16 | 3.10 → 1.71 |
| After Hours | 32.85 → 25.15 | 6.62 → 5.42 | 5.88 → 3.43 | 5.14 → 2.64 |

The second comparison reads the actual filtered surface texture from each renderer and compares it to the **unsmoothed** reference. This includes both residual noise and any detail lost to reconstruction. It still excludes screen effects, which are tested separately below.

| Scene | 48 rays | 96 rays | 160 rays |
| --- | ---: | ---: | ---: |
| The Atrium | 12.85 → 7.69 | 12.29 → 5.81 | 12.19 → 4.74 |
| Color Study | 6.95 → 4.74 | 6.68 → 3.41 | 6.76 → 2.93 |
| After Hours | 21.62 → 7.90 | 21.41 → 5.56 | 21.13 → 4.56 |

At 96 directions the reduction is 49–74% in the displayed surface field and 19–42% under matched filtering. In the original gallery, the fixed filter blurred the sharp lighting changes between the columns even as the number of rays increased.

### Balanced gallery settings

The full-density comparison uses the gallery's Balanced preset of eight texels per world unit, a 2,048² shadow map for sunlight and 96 directions per texel. The reference traces 1,024 directions at each of 263,120 active surface texels. It uses 16 sweeps to propagate light through the scene. The measurements cover 92,448 texels on the selected surfaces.

Each error pair runs from the original renderer to the update. **Raw** reads the cache before reconstruction. **Matched** applies the same binomial filter to each estimate and the reference. **Displayed** compares the renderer's own reconstruction to the unsmoothed reference. The last column gives the relative reduction in displayed error using unrounded values.

| Scene | Measured texels | Raw (%) | Matched (%) | Displayed (%) | Reduction |
| --- | ---: | ---: | ---: | ---: | ---: |
| The Atrium | 41,440 | 11.35 → 9.29 | 4.37 → 3.26 | 8.54 → 4.50 | 47.3% |
| Color Study | 11,776 | 8.01 → 5.83 | 3.07 → 1.97 | 4.10 → 2.69 | 34.3% |
| After Hours | 39,232 | 13.45 → 8.30 | 5.17 → 2.95 | 9.53 → 3.85 | 59.6% |

Pooling the RGB samples across scenes gives 12.91% → 8.22% before filtering and 9.11% → 3.82% after reconstruction. This weights bright surfaces heavily. The three scene results show how much the gains vary. The [independent CPU check](#independent-path-tracing) below tests whether the improvement in Color Study survives a different transport model.

### Cross-driver comparison

We ran both releases on [Mesa llvmpipe](llvmpipe.json) through native Dawn, with the same 92,448 receiver positions and 96 directions per texel. We held the published high-sample reference fixed. The last column compares each release with its own filtered SwiftShader result, using the RMS magnitude of that result as the denominator. All columns show normalized errors in percent, from the original to the update.

| Scene | Raw error | Filtered error | Difference between drivers |
| --- | ---: | ---: | ---: |
| The Atrium | 11.31 → 9.28 | 8.58 → 4.50 | 0.61 → 0.34 |
| Color Study | 7.98 → 5.82 | 4.14 → 2.69 | 0.61 → 0.21 |
| After Hours | 13.39 → 8.30 | 9.57 → 3.85 | 0.48 → 0.17 |

Against the [dense CPU reference](#checking-every-exposed-texel-center) in Color Study, raw error fell from 8.06% to 5.98% and filtered error from 4.20% to 3.03%. Both WebGPU drivers ran in software. The [native runner](#testing-another-webgpu-driver) checks how the numerical results transfer across drivers, independently of frame time.

### Reproduce the comparison

Use an unmodified second checkout for the baseline. Both runs check the scene geometry, camera-independent lighting and receiver layout against the stored reference before comparing them.

```sh
git worktree add --detach ../solstice-original 0e130c4
npm run test:quality
BASELINE=../solstice-original REFERENCE=test/output/reference.json npm run test:quality
QUALITY=balanced npm run test:quality
QUALITY=balanced BASELINE=../solstice-original REFERENCE=test/output/reference-balanced.json npm run test:quality
```

The script writes JSON files to `test/output/`. Set `SCENE=cornell` for a shorter run. The Balanced reference can take a long time on a CPU. It keeps all directions for a scene in chunks of up to 16,384 texels, with up to 64 MiB per chunk. The entire Atrium reference needs about 499 MiB just for visibility. The interactive renderer caps its link buffer at 96 MiB. Regenerate references after changes to shaders, sources or scene layout.

### Accuracy during edits

[The interactive chart](https://jamesyong-42.github.io/webgpu-gi/study/?scene=nocturne&edit=relight) shows how the error changes after a user releases the light or motion slider. Each run begins with a settled cache and makes 12 changes on consecutive transport updates. The last change reaches the same light and geometry as the stationary reference. This gives a comparison at an identical endpoint even though the paths to get there differ.

For relighting, the sun moves one degree per update in the daytime scenes. In After Hours, panel intensity increases from 0.40 to 1.00 in steps of 0.05. For motion, the normalized object pose decreases from 0.48 to 0.00 in steps of 0.04. Both tests use the 96-direction budget. Each measured step runs the production reconstruction filter. The [data](recovery.json) include raw RGB error, filtered error and bias at the last change, after 1, 3, 7 and 15 further submissions while the solver is active, and at convergence. Once it settles the chart holds its last estimate. These are counts of transport updates. The camera may continue sampling the finished surface field.

The table gives **filtered lighting error in percent at Balanced density**. Each pair runs from the original gallery to the update. The last column counts how many additional transport updates each version needed after the final edit.

| Scene | Edit | Last change | +1 | +7 | Settled | Extra updates |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| The Atrium | Light | 10.89 → 7.15 | 9.93 → 4.62 | 8.80 → 4.52 | 8.19 → 4.52 | 39 → 2 |
| The Atrium | Object | 10.82 → 5.56 | 12.24 → 5.46 | 11.28 → 5.40 | 8.31 → 4.50 | 39 → 25 |
| Color Study | Light | 6.29 → 4.33 | 5.64 → 2.85 | 4.35 → 2.72 | 3.58 → 2.72 | 39 → 2 |
| Color Study | Object | 6.72 → 3.17 | 7.82 → 3.12 | 7.29 → 3.07 | 3.72 → 2.68 | 39 → 25 |
| After Hours | Light | 12.18 → 3.97 | 11.03 → 3.84 | 9.71 → 3.84 | 8.98 → 3.84 | 39 → 2 |
| After Hours | Object | 12.70 → 4.39 | 14.29 → 4.51 | 13.05 → 4.34 | 9.16 → 3.84 | 39 → 25 |

Both raw and filtered error were lower than the original at all 36 checkpoints in each density. This counts the six readings per edit, including the held values after convergence. Error can still rise for a few updates. In After Hours it went from 4.39% to 4.51% on the first repair after motion. The solver stops after a finite number of sweeps, so its final result can differ slightly from a cold solve at the same pose.

Why do the counts differ? The [solar update](renderer.md#tracking-a-moving-sun) and [panel update](renderer.md#tracking-emissive-panels) reuse the complete visibility field and can finish with two full sweeps. Object motion has to finish repairing the other 23 batches as well. Changes that invalidate history can take longer.

The [reconstruction experiment](research-2026.md#how-much-does-the-repair-order-matter) isolates the effects of the temporal noise estimate and the order in which the renderer refreshes rays. The endpoint comparison cannot show whether an improvement lasts throughout a move. The [continuous test](#continuous-edits) checks that separately.

We also ran the light changes **in reverse** at the reduced density, starting twelve degrees above the daytime sun angle or at 1.60 times the nighttime emission. At the last slider change, filtered error fell from 15.39% to 10.25% in The Atrium, 8.72% to 5.92% in Color Study and 21.21% to 5.62% in After Hours. In The Atrium the signed bias was still +3.63% at release. Retaining history can leave excess energy while the light dims.

Filtered error fell at all 18 reverse checkpoints. Raw error fell at 17. The exception was The Atrium after convergence, where raw error rose from 9.36% to 9.40%. Filtering brought the updated result to 5.93%, compared with 12.07% in the original.

After computing both references, reproduce the two forward tests and the reduced-density reverse light sweep with the following commands.

```sh
RECOVERY=1 REFERENCE=test/output/reference.json npm run test:quality
RECOVERY=1 BASELINE=../solstice-original REFERENCE=test/output/reference.json npm run test:quality
RECOVERY=1 QUALITY=balanced REFERENCE=test/output/reference-balanced.json npm run test:quality
RECOVERY=1 QUALITY=balanced BASELINE=../solstice-original REFERENCE=test/output/reference-balanced.json npm run test:quality
RECOVERY=reverse REFERENCE=test/output/reference.json npm run test:quality
RECOVERY=reverse BASELINE=../solstice-original REFERENCE=test/output/reference.json npm run test:quality
```

### Continuous edits

The [timeline](https://jamesyong-42.github.io/webgpu-gi/study/?scene=atrium&edit=motion#timeline-title) measures light on fixed world-space surfaces during every step of the same 12 edits. For each light setting or pose, [sequence.mjs](../test/sequence.mjs) solves a separate 1,024-direction, 16-sweep reference from scratch. Each reference starts with direct light only. The fixed direction sequence gives the same rays in unchanged areas, reducing noise in the differences. Both gallery versions update progressively at 96 directions per texel. This test uses the reduced layout of 6,096 measured points across the three scenes.

Let X and R be the renderer and reference RGB values at the same receiver, and let Δ denote the difference from the preceding step. The [two error measures](../test/sequence-metrics.mjs) divide by the same reference energy.

- **Lighting error** measures the level at each step, 100 × √(Σ‖X − R‖² / Σ‖R‖²).
- **Change error** measures the part of each frame-to-frame change that the reference does not explain, 100 × √(Σ‖ΔX − ΔR‖² / Σ‖R‖²). This includes sampling variation and lag. A constant offset cancels.

The sums cover all receivers and steps 1–12. Step 0 is the settled starting state and contributes only to the first difference. The change in the reference itself uses ΔR in the numerator. These errors describe diffuse lighting on the surface. They do not measure perceptual flicker in the final image or how fast the frames reach the screen.

Each pair compares the original gallery with the update, in percent after filtering. The first three numeric columns combine all twelve steps. The last two count how many individual steps had lower error in the updated renderer.

| Scene | Edit | Reference change | Lighting error | Change error | Lower lighting error | Lower change error |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| The Atrium | Light | 7.23 | 14.62 → 8.58 | 9.90 → 5.80 | 12 | 12 |
| The Atrium | Object | 0.78 | 13.65 → 6.55 | 3.75 → 3.11 | 12 | 9 |
| Color Study | Light | 4.56 | 8.90 → 5.75 | 7.22 → 3.73 | 12 | 12 |
| Color Study | Object | 0.61 | 7.85 → 3.86 | 3.07 → 2.03 | 12 | 12 |
| After Hours | Light | 6.71 | 23.78 → 5.58 | 9.55 → 1.11 | 12 | 12 |
| After Hours | Object | 0.70 | 22.35 → 6.03 | 4.63 → 2.72 | 12 | 12 |

Before filtering, both errors fell at all 72 steps. After filtering, lighting error fell at all 72 and change error fell at 69. When the sculpture moved in The Atrium, change error rose at steps 3 (3.28% → 3.65%), 5 (2.87% → 3.12%) and 6 (3.01% → 3.03%). Even the lower aggregate change error of 3.11% exceeds the reference change of 0.78%. The estimate still varies more than the lighting in this test. The [shutter test](#moving-shutter) separately examines the risk of hiding real changes by retaining too much history.

Run the following command after the reduced-density comparison. Set `RESUME=1` to keep completed intermediate references after an interruption. The cache checks the scene, shader, test fixture, renderer source tree, adapter and step. The [data builder](../tools/study-data.mjs) requires the result at step 12 to match the separate endpoint run exactly, even though the continuous test runs the display filter at every change.

```sh
BASELINE=../solstice-original npm run test:sequence
```

For a solver experiment, an existing complete set of reference steps can be held fixed with `REFERENCE_REVISION` set to the commit that produced it. This checks the cache key against the specified source tree and recomputes the midpoint of every sequence for an exact comparison. The published intermediate references were generated with the source tree at [b4f17b0](https://github.com/jamesyong-42/webgpu-gi/tree/b4f17b0) before the solar control update. The reference solve always starts cold, without that update.

### Inspect the surface data

In the [interactive comparison](https://jamesyong-42.github.io/webgpu-gi/study/?scene=cornell#map-title), choose a surface and switch between lighting and error. The percentage beside each map is normalized RMS error on that surface. The scene chart includes all its measured surfaces. Per-cell error is the Euclidean RGB difference divided by the reference RMS magnitude across the surface. Bright yellow represents 20% or more. The pointer readout shows the actual value even above that limit.

Each scene's `.bin` file contains five consecutive planes of linear RGB. They are the reference, original filtered, updated filtered, original raw and updated raw fields. Each channel is a little-endian IEEE binary16. Within a plane, rectangles follow the order given by `balanced.layouts` in [quality.json](quality.json) and concatenate row by row without padding. The [decoder](../study/fields.js) reads every sample without WebGPU. The viewer rotates tall surfaces for readability. Lighting maps use (x / (1 + x)) raised to 1/2.2 per channel. All measurements use the original linear values.

## Independent path tracing

Run `npm run test:paths` to compare Color Study against a [double-precision CPU path tracer](../test/path-reference.mjs). This check uses the scene description, the same Lambertian material parameters, the modeled sky gradient and the gallery's fixed 0.86 mirror coefficient. It traces each path directly against 16 boxes and one sphere, evaluates solar visibility with a shadow ray, and draws fresh directions for successive bounces. It uses no surface cache, shadow map, acceleration structure, WGSL or packed visibility links.

The [runner](../test/paths.mjs) selects a regular 8 × 8 grid of texel centers on each of four surfaces. Fifteen centers lie inside another solid and are excluded. At each of the remaining 241 positions, two independently jittered 256 × 256 sets of cosine-weighted paths estimate incident diffuse light divided by π, up to 16 diffuse bounces. Every path starts at the receiver, so it excludes the direct sun term at that receiver. The [data](paths.json) preserve both estimates at each position. The squared difference between the two estimates divided by four estimates the variance of their average.

### High precision at selected points

The [grid comparison](https://jamesyong-42.github.io/webgpu-gi/study/?scene=cornell&reference=paths#map-title) uses 31,588,352 paths. Each error is a percentage of the CPU reference RMS magnitude for that row. The column labeled 1,024 measures the separate high-sample WebGPU reference against the CPU result. Both interactive renderers use Balanced settings and 96 stored directions.

| Surface | Points | CPU noise | 1,024 | Original raw | Updated raw | Original filtered | Updated filtered |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All surfaces | 241 | 0.21 | 1.39 | 8.10 | 6.59 | 3.22 | 2.70 |
| Floor | 55 | 0.22 | 1.46 | 5.37 | 4.17 | 2.81 | 1.95 |
| Back wall | 58 | 0.22 | 1.91 | 8.72 | 7.52 | 3.22 | 3.30 |
| Red wall | 64 | 0.22 | 1.22 | 8.80 | 7.59 | 3.63 | 2.94 |
| Teal wall | 64 | 0.18 | 1.06 | 8.29 | 6.12 | 3.06 | 2.38 |

The overall reduction was 18.6% before filtering and 16.2% afterward. On the back wall, the raw estimate improved but the filtered estimate got slightly worse. The increase appears against both independent estimates, from 3.25% to 3.32% against the first and from 3.21% to 3.29% against the second. The selected locations matter. For example, at texel (36, 2) counted from zero on that wall, the CPU reference red channel was 1.239. The original filter produced 1.247 and the update produced 1.188.

### Checking every exposed texel center

Run `DENSE=1 npm run test:paths` for the [dense comparison](https://jamesyong-42.github.io/webgpu-gi/study/?scene=cornell&reference=dense#map-title). This uses different seeds, with two 96 × 96 sets at each of 10,895 centers for a total of 200,816,640 paths. The excluded 881 centers are inside other solids. Each row of the [data](paths-full.json) includes two independent estimates A and B.

The maps compare with (A + B) / 2. The file also gives a second estimate of squared relative error for a prediction X, `crossSquaredError`. This divides Σ (X − A) · (X − B) by Σ A · B. Independence cancels the expected reference noise energy in each sum. The ratio can still have finite-sample bias. These checks estimate the noise in the CPU reference, which is distinct from uncertainty about performance in other scenes.

All errors are percentages. The 1,024 column measures the WebGPU reference against the CPU mean. The last column takes the square root of the cross estimate for the two filtered solutions.

| Surface | Points | CPU noise | 1,024 | Raw | Filtered | Filtered, cross estimate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| All surfaces | 10,895 | 0.59 | 1.87 | 8.11 → 6.00 | 4.20 → 3.05 | 4.16 → 2.99 |
| Floor | 3,411 | 0.65 | 1.62 | 5.57 → 4.38 | 4.00 → 2.40 | 3.94 → 2.31 |
| Back wall | 2,364 | 0.63 | 2.75 | 8.76 → 7.36 | 5.05 → 4.20 | 5.01 → 4.16 |
| Red wall | 2,560 | 0.59 | 1.76 | 9.56 → 7.00 | 4.38 → 3.26 | 4.34 → 3.20 |
| Teal wall | 2,560 | 0.50 | 1.35 | 8.21 → 5.22 | 3.53 → 2.36 | 3.50 → 2.30 |

Across all four surfaces the updated renderer reduced error by 26.1% before filtering and 27.4% afterward. It had a smaller filtered RGB error at 6,759 of the 10,895 points. The improvement remained when using either independent estimate alone, from 4.24% to 3.12% against A and from 4.25% to 3.09% against B.

The denser test helps explain the back wall result. At the same 58 locations as the sparse test, the new CPU run still showed a regression, from 3.21% to 3.48%. Across the other 2,306 wall locations the error fell from 5.09% to 4.22%. The difference between the two conclusions comes from which points were sampled. The interactive maps show both sets of locations.

This comparison includes geometric and interpolation errors that the shared-atlas test cannot detect. It still assumes the gallery's material model and a point sun for transport. It covers a subset of one scene and measures light at the surface before the display pipeline. The [unit tests](../test/paths.test.js) check sky integration, a closed emissive room, an angled box and a spherical blocker.

## Analytic references

[transport.mjs](../test/transport.mjs) reads RGBA16F **before** display filtering, exposure, bloom and tone mapping. All values below are linear irradiance divided by π. The first checks use replacement sweeps to isolate the transport operator. A separate check uses the shipped temporal mixing policy and stopping rule.

### Uniform closed enclosure

Six inward-facing surfaces have emission (0.5, 0.125, 0.5625) and reflectance (0.5, 0.75, 0.25). Every ray should hit a surface of equal outgoing radiance. For emission e and albedo ρ, the exact recurrence is H₀ = 0, Hₖ₊₁ = e + ρHₖ. The solution after k full updates is e(1 − ρᵏ)/(1 − ρ). The limiting RGB value is (1, 0.5, 0.75).

Measured maximum absolute channel errors on SwiftShader were zero at updates 1, 2 and 4, and 0.000116 at update 16. All 196,608 rays ended on valid cards. The shipped temporal schedule with 32 batches had a maximum absolute error of 0.000488 relative to equilibrium at its stop point. Turning all emitters off cleared the cache in one update. A second enclosure uses alternating wall colors and per-wall emission (1 − ρ)H*, yielding the same prescribed equilibrium.

### Off-camera color transfer

A white ceiling illuminates a neutral wall at −Z. The opposite wall at +Z changes from neutral reflectance (0.8, 0.8, 0.8) to red (0.8, 0.05, 0.05). The other walls absorb light. The first gather on the receiver is neutral in both cases. A tint can arrive only through further bounces.

| Opposite surface | Receiver red | Receiver green | Receiver blue |
| --- | ---: | ---: | ---: |
| Neutral | 0.237615 | 0.237615 | 0.237615 |
| Red | 0.237615 | 0.202338 | 0.202338 |

The camera starts at the origin facing the receiver, with the colored wall behind it. Turning 180° keeps every receiver texel and channel bit-identical and submits no additional light-transport updates. The numbers are measured before view-dependent effects.

### Atlas isolation

[tubes.mjs](../test/tubes.mjs) evaluates all 3,072 vertices on the 96 shared rings of the Atrium sculpture through the two primitive IDs that meet there. At density two with 16 directions, the normalized RMS mismatch was 27.26% with independent cylinder lookups and below 0.0001% with centerline blending. The denominator is the RMS magnitude of the blended RGB light. The test also samples both sides of the angular wrap. Continuity alone does not establish lighting accuracy.

Six black interior walls share texture boundaries with a panel of radiance 64 outside the closed room. The exact interior result is zero. Quantizing the ray endpoints used to push some bilinear samples across a card boundary. The maximum spurious value on SwiftShader was 0.039795. After reserving a margin for rounding, all 12 atlas densities from 8 through 30 in steps of two measured zero. This check isolates a texture addressing problem. Thin geometry or low-resolution shadows can still cause other kinds of light leaks.

### Parallel panel

The receiver samples a unit-radiance, downward-facing square with side 2 located one unit above the biased ray origin. The analytic contribution is the integral of d² / (π(d² + x² + y²)²) over the panel, with d the perpendicular distance. The test evaluates the closed-form corner integral for **each** of 256 receiver positions, then averages them. Each receiver uses 128 unique directions. Repeated uses of the same link are counted once.

| Occlusion | Reference | Measured mean |
| --- | ---: | ---: |
| None | 0.548310 | 0.547729 |
| Half | 0.274155 | 0.273438 |
| Full | 0 | 0 |
| Full blocker moved out of the way | 0.548310 | 0.547729 |
| Blocker returned | 0 | 0 |

### Narrow emitter

A 0.12 × 1.2 rectangle of radiance 10 sits one unit above 256 receiver positions, offset to one side. A shutter clips the visible width by a different amount at each position. The test integrates the visible area analytically for each texel and compares two estimators with the same total number of directions. The area-guided estimator spends one in four rays on the rectangle and uses the balance heuristic for both proposals.

| Shutter | Rays per receiver | Cosine RMSE | Area-guided RMSE | Missed lit texels, cosine → guided |
| --- | ---: | ---: | ---: | ---: |
| Open | 48 | 0.20147 | 0.02364 | 31 → 0 |
| Open | 96 | 0.12642 | 0.01424 | 4 → 0 |
| Partial | 48 | 0.14590 | 0.02041 | 39 → 0 |
| Partial | 96 | 0.09372 | 0.01237 | 17 → 0 |
| Closed | 48 and 96 | 0 | 0 | 0 → 0 |

A missed lit texel has an analytic value above 0.05 and an estimate of zero. The signed mean error of the guided solution stayed below 0.001 in magnitude. Setting the emission to zero cleared the contribution in one update.

With the shutter open at 96 rays, the test reduces the brightness multiplier from 1 to 0.4 and brings it back in 24 steps. Since all the surrounding surfaces absorb light, the receiver mean should vary in proportion to the multiplier. The largest relative deviation from the scaled initial mean was 0.113%. Every cached visibility slot stayed active. This measures the response to brightness changes separately from the error against the analytic integral.

### Constant sky and changing emission

Multiplying all the light in the scene by the panel brightness would pass the previous test. A second run in [transport.mjs](../test/transport.mjs) adds a constant sky of strength 0.038 to the red panel. Sky radiance has equal red and green components at every direction. The receiver is black. Green measures only skylight and red minus green measures only the panel. We repeat the 24-step cycle eight times.

The expected panel response is each starting value times the brightness multiplier. The expected sky response is its starting value. At each of the 192 steps, we measure relative error in the mean and normalized RMS error across all 256 receiver texels. The table gives the maximum of each metric over the run. Both versions use the updated renderer with the same 96 stored paths per texel.

| Brightness update | Panel mean | Panel RMS | Sky mean | Sky RMS |
| --- | ---: | ---: | ---: | ---: |
| Approximate gain, ordinary gather | 1.929% | 3.508% | 20.886% | 20.914% |
| Gain and signed correction | 0.110% | 1.233% | 0.133% | 3.738% |

This measures stability relative to the starting solve. Errors in that solve remain possible. The test also checks that a simultaneous sky change or a large relative brightness jump disables the [paired update](renderer.md#tracking-emissive-panels). See the [gather width and coefficient comparison](research-2026.md#separating-the-panels-from-the-sky) for the tested tradeoffs.

We also measured the cost of this change [against the preceding solver](panel-timing.json), with the other rendering features held fixed. On SwiftShader at 320 × 180 in Balanced, median frame time during panel relighting fell from 493.9 to 441.7 ms and p95 from 533.7 to 491.9 ms. The updated solver was faster in 21 of 24 pairs. The median gather time fell from 203.0 to 134.6 ms, while the source pass increased from 21.3 to 24.6 ms. This isolates the brightness update at [37b887a](https://github.com/jamesyong-42/webgpu-gi/tree/37b887a), before the rounding change below. The [release comparison](#comparing-the-two-releases) includes that change and uses the original gallery as its baseline.

```sh
git worktree add --detach ../solstice-before-panels 1307baf
git worktree add --detach ../solstice-panel-update 37b887a
(
  cd ../solstice-panel-update
  npm ci
  BASELINE=../solstice-before-panels SCENE=nocturne QUALITY=balanced SAMPLES=24 node test/paired.mjs
)
```

### Rounding during light edits

The 192-step test uncovered a difference in how two Vulkan drivers store half-precision light. We first verified it with values immediately above and below the midpoint between adjacent representable numbers. For example, writing 1.000732421875 directly to an RGBA16F storage texture on Mesa llvmpipe produced 1.0. The nearest value is 1.0009765625.

Each row gives the maximum relative error in the **mean panel contribution** during the same brightness cycle. The target is below 0.5% on both drivers. Chromium used SwiftShader. Native Dawn used Mesa llvmpipe 25.0.7 with LLVM 19.1.7. Both ran on the CPU.

| RGB history write | SwiftShader | llvmpipe |
| --- | ---: | ---: |
| Storage texture conversion alone | 0.110% | 0.887% |
| WGSL `quantizeToF16` before storage | 0.919% | 0.112% |
| [Explicit round to nearest, ties to even](renderer.md#precision-of-the-feedback-loop) | 0.110% | 0.112% |

The [rounding test](../test/precision.mjs) checks the midpoint between every pair of consecutive nonnegative finite binary16 values, the adjacent binary32 values on either side of each midpoint and three inputs at the upper limit. All 95,232 results matched on each driver. The test reads back 32-bit floats to isolate the rounding calculation. The brightness test includes the actual half-precision storage writes.

### Solar response

The [solar tests](../test/transport.mjs) separate variation under constant illumination from the delay in following a real change. The same renderer runs twice. The first run disables the [control variate](renderer.md#tracking-a-moving-sun) and uses the ordinary temporal blend. The second enables it. Both runs begin with the sun 38° from vertical. At each speed, the sun advances 12 steps and reverses for 12 steps. They measure the raw incident light before display reconstruction.

- A lone floor receives indirect light only from the sky. Its known radiance is (0.91, 0.91, 0.98) × (0.605 + 0.495 y), where y is the ray's upward component. The cosine-weighted mean of y is 2/3. The correct indirect result stays constant as the sun moves.
- A small black patch looking down at a 512-unit floor receives the sun reflected off it. The sky is black. At height 0.2 the patch sees almost the entire hemisphere filled by the floor. The large-plane limit is the RGB floor reflectance times the vertical component of the sun direction. This result should change immediately.

Each pair gives the RMS error with the ordinary blend and with the control variate. The units are linear RGB, with no percentage normalization. The change error uses the difference between successive residuals.

| Receiver | Degrees per step | Lighting RMS | Change RMS |
| --- | ---: | ---: | ---: |
| Floor under sky | 0.4 | 0.00955 → 0.00475 | 0.01044 → 0.00309 |
| Floor under sky | 1.0 | 0.00950 → 0.00431 | 0.01058 → 0.00396 |
| Patch over floor | 0.4 | 0.00178 → 0.00079 | 0.00059 → 0.00020 |
| Patch over floor | 1.0 | 0.00488 → 0.00189 | 0.00171 → 0.00051 |

Turning off both sources must clear the indirect lighting on the very next update. A source change also invalidates the control variate. These two fixtures have uniform incident distributions across each receiver. The [gallery sequences](#continuous-edits) include moving shadow boundaries.

### Thin dividers

[filter.mjs](../test/filter.mjs) places a 0.012-unit divider across a continuous receiver with 0.125-unit texel spacing. It samples the reconstructed lighting every 0.002 units, including values between cache samples. Three offsets on each axis give six tests. With ordinary filtering and interpolation, the peak false red contribution in the three horizontal scans ranged from 0.258 to 0.503. With the geometric cuts, the peak on the dark side was zero across all six scans. The dimmest point on the lit side measured 0.805.

A separate 2,048-texel test checks the four-tap filter against explicit binomial convolution on open cards. It then adds checkerboard noise of amplitude 0.03125 to a lighting step from 0.125 to 0.875. The guided filter reduced flat-region RMS error to 0.00139 with a peak error of 0.00635 at the step.

These fixtures isolate particular errors. They cannot bound leakage through arbitrary moving or curved geometry.

### Traversal

[traversal.mjs](../test/traversal.mjs) uses a test-only shader with counters for ray launches and visits to bounding boxes. It compares both tree layouts against the uninstrumented production pipeline at three poses (0, 0.35 and 0.965) with four directions per active texel at density two. All 409,344 packed endpoints matched. The number of actual traces also depends on mirror detours, emitter sampling and skipped conductor surfaces.

| Scene | Nodes, binary → compact | Ray traces | Box tests per ray, binary → compact | Reduction |
| --- | ---: | ---: | ---: | ---: |
| The Atrium | 363 → 274 | 235,200 | 30.12 → 22.97 | 23.7% |
| Color Study | 33 → 24 | 43,093 | 11.97 → 9.96 | 16.7% |
| After Hours | 81 → 58 | 118,957 | 22.98 → 16.08 | 30.0% |

The 397,250 rays visited 7,744,153 bounding boxes after compaction, down from 10,332,976. The 25.1% total reduction measures traversal work. Completed frame times also include shading, filtering and other passes.

### Moving geometry and link reuse

[reuse.mjs](../test/reuse.mjs) interrupts initialization, moves the sculpture several times and compares the entire resulting visibility buffer to a fresh trace at five different poses per scene. These include a jump, a wraparound and a return to rest. The test uses a reduced atlas density of two texels per world unit and 12 samples per texel. The same bit patterns must be recovered for all endpoints, including sky misses, blocked rays and mirror detours.

| Scene | Cached links | Marked for repair | Reused | Mismatches |
| --- | ---: | ---: | ---: | ---: |
| The Atrium | 235,200 | 25,636 | 209,564 | 0 |
| Color Study | 43,392 | 1,991 | 41,401 | 0 |
| After Hours | 130,752 | 6,316 | 124,436 | 0 |

The table counts slots for one cache per scene, including the zeroed diffuse slots on ideal metals. All 2,046,720 word comparisons across the five poses matched. These counts are scene and sampling dependent. The conservative test deliberately permits false positives, which cost an extra trace. The regression checks that skipping the remaining rays yields the same packed values as a full rebuild.

Two additional Color Study runs interrupt the interleaved repair order. One uses three groups of four batches as in Performance. The other uses two groups of six and a final single batch. After several small changes and a pause partway through a repair, all 173,568 and 188,032 entries respectively matched fresh traces. The test also checks that the motion passes preserve the repair count and store each texel's RGB change and squared length in the space vacated by its four jobs.

### Temporal variation

The motion checks in [transport.mjs](../test/transport.mjs) use six batches, alternating emissive and black walls and zero diffuse albedo. This isolates the gather from multi-bounce feedback. A shutter moves outside the enclosure in one test. In the other, a stationary interior shutter is repeatedly flagged for repair, so some paths are marked and others stay valid. Both cases should have fixed lighting. History blending is off.

For each texel, subtract its six-frame mean. The table gives the root mean square of these differences over all six frames and all wall texels. The last column compares the new per-texel means to a stationary reference that visits every direction equally. The single-batch results used [b30c101](https://github.com/jamesyong-42/webgpu-gi/commit/b30c101) with the same test inputs and an earlier direction sequence.

| Case | Single batch RMS | Pooled stable links RMS | Maximum cycle mean error |
| --- | ---: | ---: | ---: |
| Exterior motion | 0.130174 | 0 | 0.000163 |
| Mixed visibility | 0.135220 | 0.069382 | 0.000203 |

The viewer also blends history and filters spatially. These numbers isolate sampling noise in two controlled cases. Moving shadows legitimately change the amount of light in the gallery scenes.

### Moving shutter

How quickly does a surface go dark when an object blocks the light? A slow blend can give a low noise score while leaving a visible trail. [This test](../test/shutter.mjs) places a black shutter halfway from a 16 × 16 receiver to an area light. The light spans 0.30 × 1.20 units and has red radiance 4. The black receiver reflects none of that light back into the room. Each point's exact incident light follows from integrating the visible rectangle, using the same ray offset as the renderer and treating the 0.00002-unit shutter as a plane.

Both renderers have 96 directions per texel. The first test closes the shutter over 12 updates, reopens it over 12 and repeats the cycle. The period deliberately matches the 24-batch repair schedule. A second test takes 96 updates each way. The chart shows the **mean across the receiver**, normalized to the analytic open value, during the fast test.

![Analytic, original and updated receiver brightness over 48 updates. The updated result tracks both transitions more closely.](shutter.svg)

Each pair gives percentages for the original gallery and the update. The first error uses all 256 raw samples at every moving step. The second first averages the signed error across the receiver at each step. Both RMS errors use the same normalization by the RMS of the analytic light across all points and moving steps. The last columns give the most light remaining at closure and the least restored at reopening, relative to the exact open mean.

| Updates each way | Per-texel error | Error in the mean | Closed | Reopened |
| ---: | ---: | ---: | ---: | ---: |
| 12 | 71.39 → 26.45 | 29.36 → 11.90 | 8.71 → 2.19 | 90.32 → 94.63 |
| 96 | 62.57 → 15.51 | 5.91 → 6.05 | 0.0001 → 0.0082 | 98.24 → 99.09 |

At the slower speed, average brightness was slightly less accurate during the transition despite the large reduction in per-texel noise. The [blend experiment](research-2026.md#following-a-moving-shadow) explains why this test includes both speeds. To regenerate the curves and save the linear samples, use the [baseline checkout](#reproduce-the-comparison) and run the command below.

```sh
BASELINE=../solstice-original node tools/shutter-plot.mjs > test/output/shutter.json
```

### Camera motion and disocclusion

[reprojection.mjs](../test/reprojection.mjs) pans a 192 × 108 camera past a green post in front of alternating red and black stripes. It repeats the same eight camera positions with and without reprojection. A stationary eight-sample frame at the final position provides the reference for the wall. On SwiftShader the red channel RMS error fell from 55.98 to 28.87 on an 8-bit scale. This measures reconstruction of thin edges in one synthetic image.

The single-sample sequence identifies newly exposed pixels where the green channel dropped from above 190 to below 5. Across 1,964 such pixels, the largest green value after reprojection was zero. A separate check requires history rejection after camera cuts, mode and exposure changes, a light cut and resizing.

### Temporal sample distribution

[sampling.mjs](../test/sampling.mjs) reads the production WGSL sequences over 64 × 64 pixels. Each aligned 2 × 2, 4 × 4 and 8 × 8 square must visit every equal-length stratum once. Each pixel must do the same across eight frames. A synthetic shadow boundary crosses 4,096 positions. With twelve samples along the view ray per frame, the eight-frame RMS error fell from 0.01211 to 0.00428. For a sector on the contact disk and ten angular samples per frame, the corresponding errors were 0.01959 and 0.00511.

### Sun disk

[shadows.mjs](../test/shadows.mjs) rasterizes a straight occluding edge in a 1,024² depth texture. The analytic visible fraction for a uniform solar disk is ½ + (asin(s) + s√(1 − s²)) / π. Here s is the signed distance to the edge divided by the penumbra radius and clamped to [−1, 1]. Each row reports RMS error over 256 positions spanning eight shadow texels. Each world unit covers 128 shadow texels.

| Blocker distance | Single bilinear comparison | Soft shadow, one frame | Soft shadow, eight frames |
| --- | ---: | ---: | ---: |
| 0.25 | 0.0758 | 0.0758 | 0.0758 |
| 2 | 0.0704 | 0.0158 | 0.0078 |
| 4 | 0.1499 | 0.0308 | 0.0043 |
| 6 | 0.2045 | 0.0412 | 0.0119 |

The nearest edge stays at the resolution of the comparison sampler. Separate unblocked planes with depth slopes of 0.25, 1, 2 and 8 remained fully lit. This test has a single straight edge aligned to the shadow grid. The sparse blocker search can miss small occluders in a more complicated scene.

### Reflections

[gloss.mjs](../test/gloss.mjs) compares bounded visible-normal sampling on the GPU to independent quadrature of the isotropic GGX lobe on the CPU. Over six roughness and view-angle combinations, 32,768 directions per case gave a maximum absolute error of 0.000084. The test also checks the two-dimensional sample strata in space and time.

[reflections.mjs](../test/reflections.mjs) puts a rectangular strip behind the camera and reflects it in a plane of roughness 0.32. The reference integrates 32 × 96 points on the light for each tested pixel, then applies the camera falloff and display curve. RMS errors in the gamma-decoded red channel were 0.1234 for a sharp ray, 0.0208 for a single reconstructed rough frame and 0.0157 after eight frames. The test also verifies one job per visible mirror pixel at three viewport sizes and checks that turning off the emitter clears history.

Changing the direction of a zero-intensity sun should leave that strip unchanged. Advancing the sample sequence on every submission caused an RMS difference of 16.51 levels in the 8-bit red channel over eight edits. Restarting the sequence with the projection sample reduced the difference to zero.

[footprint.mjs](../test/footprint.mjs) measures tile coverage on a plane and in its reflection in a sphere of radius 1.42. The CPU reference traces 1,024 Hammersley subpixel rays per pixel. The test excludes silhouette crossings and measures seam coverage on a 0 to 1 scale before applying material color or lighting. Signed mean error with the curvature correction was −0.0011 on the floor and −0.00065 in the mirror.

| Surface | Pixels | Point sample RMS | Planar cone RMS | Cone with curvature RMS |
| --- | ---: | ---: | ---: | ---: |
| Floor | 2,048 | 0.1710 | 0.0126 | 0.0126 |
| Floor in mirror | 1,588 | 0.1758 | 0.0578 | 0.0227 |

### Display reuse

[edits.mjs](../test/edits.mjs) compares incremental display edits with a full redraw at an odd 127 × 73 resolution. It moves the divider near both edges, reverses direction, changes bloom, haze, exposure, reflections and mode, then adds sunlight to an emitter-only scene. The comparison includes both sharp and rough reflections. It checks the HDR texture and the displayed image separately. All 407,924 pixels matched, with twelve edits skipping shading entirely and seventeen using a partial strip.

## Storage budgets

Run `npm run test:profiles` to repeat the [allocation checks](../test/profiles.mjs). Each entry below gives the effective directions per texel and the total logical allocation in MiB. The test checks allocations at the listed resolution, then draws and reads back a 193 × 109 frame for every scene and preset. These figures exclude browser and driver overhead. The [raw data](profiles.json) break down scene, screen and shared resources.

| Preset | Allocated resolution | The Atrium | Color Study | After Hours |
| --- | --- | ---: | ---: | ---: |
| Performance | 1024 × 576 | 48 / 39.0 | 48 / 26.3 | 48 / 31.9 |
| Balanced | 1600 × 900 | 96 / 129.1 | 96 / 73.5 | 96 / 105.7 |
| High | 2560 × 1440 | 96 / 322.7 | 160 / 220.5 | 108 / 258.9 |

The 96 MiB limit on visibility storage reduces the ray count in two High configurations. After Hours initially uses a one-pixel shadow map. Deferring the full map saves approximately 4, 16 or 64 MiB depending on the preset.

## Measure performance

In the gallery, choose a scene and quality, then open **Renderer settings → Benchmark**. The same command works in the standalone file. The run starts from the default camera and lighting for the active scene at the current canvas resolution. The viewer collects 60 measured frames per phase on hardware or eight when it detects a software adapter. Choose **Save JSON** to keep the report, including pass timings when available. The browser sends no data to a server. Press Escape or switch tabs to stop the run. The viewer restores the previous camera, lighting and split afterward.

The [command-line runner](../test/benchmark.mjs) uses the same [measurement code](../src/benchmark.js) with explicit dimensions and the standard quality profiles. For comparisons, match the reported resolution, active texels, shadow size and link budget. The viewer uses a lighter Performance profile on software adapters.

```sh
npm run benchmark
HARDWARE=1 SCENE=atrium QUALITY=balanced WIDTH=1280 HEIGHT=720 SAMPLES=120 npm run benchmark
```

The hardware option uses the browser's chosen adapter and rejects a reported software adapter. Set `CHROME` to override the executable. On a machine with headless GPU restrictions, open the app in a hardware-accelerated browser and inspect **Renderer → GPU passes**. Hover the value for the latest timing breakdown. Timestamp queries are optional.

The benchmark waits for each submission to finish. It records cold frame costs through the first idle point, then changes only the camera, light, or geometry. The motion sequence is repeated with full retracing as a control. Each phase skips two initial frames. It reports median and nearest-rank p95 wall time plus per-pass timestamps where supported. Pass times exclude CPU work and browser presentation. Wall time includes submission and queue completion. The UI stops submitting when idle, so an idle FPS number would be misleading.

### Comparing the two releases

The [paired runner](../test/paired.mjs) alternates which version renders first at each step. Both draw the same scene, camera, lighting and pose on the same adapter. It checks the active texel count, link budget and shadow map setting for each pair. Each phase drops four warmup pairs, then measures 24 pairs in Performance or 12 in Balanced. The different counts give different step sizes when dragging the divider and moving the object. Compare versions within a row.

All timings below use Chromium and SwiftShader on a four-core cloud workspace at 320 × 180. SwiftShader executes these shaders on the CPU. The small screen emphasizes transport cost relative to per-pixel shading. The measurements include command submission and queue completion, with no overlap between frames. The timer starts at draw time, after creating the pipelines and scene resources. Drivers can defer some work until first use. The [full results](paired.json) include each pair of frame times in order, p95 values, the number of wins and per-pass medians. Hardware frame rates remain unmeasured.

The table gives **median completed frame time in milliseconds**, from the original gallery to the update.

| Preset | Scene | Orbit | Exposure | Divider | Relight | Move object |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Performance | The Atrium | 275.0 → 257.7 | 257.0 → 25.7 | 251.8 → 37.7 | 371.6 → 341.6 | 752.4 → 624.1 |
| Performance | Color Study | 164.3 → 144.9 | 145.3 → 26.1 | 145.8 → 35.6 | 188.2 → 154.8 | 248.8 → 196.1 |
| Performance | After Hours | 236.7 → 224.7 | 226.1 → 26.2 | 225.9 → 34.8 | 326.4 → 285.8 | 595.0 → 465.5 |
| Balanced | The Atrium | 303.3 → 337.1 | 282.7 → 47.3 | 279.0 → 81.6 | 536.0 → 592.6 | 1200.7 → 1093.0 |
| Balanced | Color Study | 164.9 → 157.9 | 142.3 → 24.2 | 140.8 → 35.7 | 219.7 → 205.2 | 370.0 → 293.0 |
| Balanced | After Hours | 243.7 → 262.9 | 229.0 → 27.8 | 222.7 → 51.9 | 463.8 → 442.8 | 1124.5 → 937.3 |

The next table uses each pair of frames separately. It gives the **median percentage change in frame time** and the number of pairs in which the update finished first. A negative change means a shorter wait. Taking the median of pairwise ratios can give a different result from dividing the two medians above. Small changes can fall within run-to-run variation.

| Preset | Scene | Orbit | Exposure | Divider | Relight | Move object |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Performance | The Atrium | -7.7% (20/24) | -89.9% (24/24) | -85.2% (24/24) | -9.6% (23/24) | -14.1% (23/24) |
| Performance | Color Study | -13.2% (20/24) | -82.1% (24/24) | -76.5% (24/24) | -17.1% (24/24) | -22.0% (23/24) |
| Performance | After Hours | -6.6% (21/24) | -88.4% (24/24) | -84.5% (24/24) | -12.6% (23/24) | -21.5% (24/24) |
| Balanced | The Atrium | +10.0% (1/12) | -83.7% (12/12) | -71.4% (12/12) | +8.0% (1/12) | -9.1% (12/12) |
| Balanced | Color Study | -5.4% (8/12) | -83.0% (12/12) | -75.4% (12/12) | -7.0% (11/12) | -18.8% (11/12) |
| Balanced | After Hours | +6.3% (1/12) | -89.1% (12/12) | -76.8% (12/12) | -3.3% (8/12) | -17.1% (12/12) |

The updated renderer finished first in all 108 exposure pairs and all 108 divider pairs. An exposure edit can reuse the shaded image. The divider only needs a strip of new shading. Object motion was faster in 70 of 72 Performance pairs and 35 of 36 Balanced pairs.

Balanced includes the new soft sun shadows and filtered rough reflections. Orbiting was 10.0% slower in The Atrium and 6.3% slower in After Hours by the paired measure. Relighting was 8.0% slower in The Atrium. In After Hours the paired median for panel edits improved by 3.3%, with only eight wins in twelve pairs.

On a cold start, the renderer builds the visibility cache and accumulates display samples until it stops submitting work. These are single runs. The total sums each version’s own completed frames through that point.

| Preset | Scene | Frames | Total (ms) | First frame (ms) |
| --- | --- | ---: | ---: | ---: |
| Performance | The Atrium | 28 → 24 | 31579.5 → 26952.7 | 2848.4 → 2567.1 |
| Performance | Color Study | 28 → 24 | 8314.7 → 6532.8 | 1238.3 → 1019.1 |
| Performance | After Hours | 28 → 24 | 22729.6 → 21920.8 | 2086.5 → 2163.0 |
| Balanced | The Atrium | 40 → 32 | 107961.7 → 94658.0 | 5057.1 → 4634.7 |
| Balanced | Color Study | 40 → 32 | 21491.5 → 18184.2 | 1581.0 → 1308.0 |
| Balanced | After Hours | 40 → 32 | 79990.2 → 85097.5 | 4040.3 → 4098.5 |

The update needed fewer frames in every case. In After Hours on Balanced, those frames took 85.1 seconds in total, up from 80.0 seconds. This measures the full refinement period. The first image appears earlier.

### Selective repair versus full retracing

This separate test uses the updated renderer for both runs. Color Study at 320 × 180 with the Performance profile has 13,248 active texels and 48 cached endpoints per texel. We measured 32 frames per phase. The orbit phase includes camera reprojection. Both motion phases pool stable samples. The control retraces all four directions in the current batch at every diffuse texel.

```sh
SAMPLES=32 npm run benchmark
```

| Phase | Median completed frame | p95 completed frame | Visibility tracing |
| --- | ---: | ---: | --- |
| Orbit | 147.7 ms | 197.0 ms | Skipped |
| Relight | 158.2 ms | 215.9 ms | Skipped |
| Move sculpture | 197.9 ms | 245.9 ms | Selective repair |
| Move sculpture, control | 370.5 ms | 470.4 ms | Full batch |

Selective repair reduced median frame time by 46.6% compared with retracing the full batch in this run. See [the complete benchmark output](swiftshader.json) for per-pass distributions. SwiftShader executes these shaders on the CPU. Hardware frame rates have yet to be measured.

## Rebuild the public measurements

First run all four [quality comparisons](#reproduce-the-comparison), the [edit tests](#accuracy-during-edits) and the [continuous tests](#continuous-edits) above with the same renderer revisions and adapter. Then, on an otherwise idle machine, measure the five interactions in both profiles for every scene. Use a clean working tree for each renderer. These commands replace the published data files in your local checkout.

```sh
for scene in nocturne atrium cornell
do
  BASELINE=../solstice-original SCENE=$scene QUALITY=eco SAMPLES=24 \
    node test/paired.mjs > "test/output/eco-$scene.json"
  BASELINE=../solstice-original SCENE=$scene QUALITY=balanced SAMPLES=12 \
    node test/paired.mjs > "test/output/balanced-$scene.json"
done
node test/profiles.mjs > docs/profiles.json
SAMPLES=32 node test/benchmark.mjs > docs/swiftshader.json
npm run study:data
node test/paths.mjs > docs/paths.json
DENSE=1 node test/paths.mjs > docs/paths-full.json
npm run test:study
```

The [data builder](../tools/study-data.mjs) checks each full-density receiver layout and adapter, the timing revisions and sample counts, the stored scene errors, and the lossless conversion of every RGB channel. The [browser test](../test/study.mjs) then reads the public files over HTTP and checks the charts and individual surface maps.

## Regenerate the gallery

`npm run capture` settles each lighting cache, renders each mode and writes the nine JPEGs in `assets/`. The capture script uses the native canvas with the Balanced profile, 1440 × 810 and eight display samples by default. Set `SCENE=atrium` to capture a single scene. A software run can take several minutes.

## Record a walkthrough

With FFmpeg and its libx264 encoder installed, run `npm run showcase`. The [capture script](../test/showcase.mjs) renders 96 distinct frames per scene at 1280 × 720 and writes `test/output/showcase.mp4`. Each camera position, light setting, sphere pose and comparison split is evaluated by the gallery renderer. The capture uses the Balanced profile, including rough reflections. The 24 fps playback rate is set during encoding. Measure rendering speed with the benchmark above.

For a quick preview of the shots, use `DRAFT=1 npm run showcase`. This writes nine frames and `test/output/draft.mp4` at 640 × 360. Set `HARDWARE=1` to use the browser's default adapter for either recording.

The [README](../README.md) includes a smaller 8 fps animation. To regenerate it from the full recording, run the following command with FFmpeg's animated WebP encoder available.

```sh
ffmpeg -y -i test/output/showcase.mp4 -vf 'fps=8,scale=640:-2:flags=lanczos' -c:v libwebp_anim -loop 0 -quality 76 -compression_level 4 docs/walkthrough.webp
```
