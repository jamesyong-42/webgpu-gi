# Solstice · WebGPU global illumination

**[Open the live demo](https://jamesyong-42.github.io/webgpu-gi/)** · [Direct light and full GI](https://jamesyong-42.github.io/webgpu-gi/?scene=cornell&mode=compare) · [Compare releases and measurements](https://jamesyong-42.github.io/webgpu-gi/study/) · [Research](docs/research-2026.md)

Move the sun through a sculpture court. Watch a red wall tint a white pedestal. Turn the lights down in a mirrored corridor. Solstice is a small real-time renderer built with JavaScript, WebGPU and WGSL.

![Sunlight on a red trefoil above a reflecting pool](assets/atrium-full.jpg)

<details>
<summary>Watch the three scenes in motion (12 seconds)</summary>

![The sun moves across the Atrium, a divider reveals color bleeding in Color Study, and emissive strips light up After Hours](docs/walkthrough.webp)

The renderer drew each frame of this [walkthrough](docs/validation.md#record-a-walkthrough). See the [benchmark results](docs/validation.md#measure-performance) for measured frame times.

</details>

The renderer computes diffuse light in world space. It keeps the endpoints of visibility rays separate from their radiance. A light edit can reuse the paths. A moving object changes those paths, so the renderer refits its acceleration structure and retraces only paths that could meet the sculpture along its motion. A camera orbit can reuse the entire diffuse solution, including light from objects outside the frame.

In [After Hours](https://jamesyong-42.github.io/webgpu-gi/?scene=nocturne&quality=balanced), look for the soft colored reflections on the floor and the sharp reflections in the chrome sphere. The renderer aims one in four diffuse rays toward an emissive panel. At the same budget of 96 rays, this reduced the error on a [narrow test light](docs/validation.md#narrow-emitter) from 0.1264 to 0.0142 against its analytic integral.

### Inspect the results

The [rendering study](https://jamesyong-42.github.io/webgpu-gi/study/) works without WebGPU. Drag the divider to compare the two releases, then inspect the measurements.

At the same budget of 96 rays per texel, the update reduced filtered diffuse lighting error by **47% in The Atrium, 34% in Color Study and 60% in After Hours**. The [Balanced comparison](docs/validation.md#balanced-gallery-settings) measures normalized RMS error in linear RGB against a 1,024-ray reference at 92,448 surface texels.

A [second WebGPU driver](docs/validation.md#cross-driver-comparison) reproduced the gains within one percentage point in each scene. Both drivers ran in software.

At 320 × 180 on SwiftShader, the median [reduction in frame time per pair](docs/validation.md#comparing-the-two-releases) in the Performance preset was **14–22% during object motion** and **10–17% during relighting**. Balanced improved motion in all three scenes, but camera orbits took 6–10% longer in two. Use the built-in benchmark to measure your GPU.

- [Surface lighting](https://jamesyong-42.github.io/webgpu-gi/study/?scene=cornell#map-title) shows the light under the Color Study blocks. Switch between the raw and filtered estimates or point at a cell to read its linear RGB values.
- [Independent path tracing](https://jamesyong-42.github.io/webgpu-gi/study/?scene=cornell&reference=dense#map-title) checks 10,895 exposed texel centers in Color Study. Against 200.8 million CPU paths, filtered error fell from 4.20% to 3.05%. A [smaller sample on the back wall](docs/validation.md#checking-every-exposed-texel-center) got slightly worse.
- [Lighting in motion](https://jamesyong-42.github.io/webgpu-gi/study/?scene=nocturne&edit=relight#timeline-title) compares each of 12 consecutive changes to a fresh reference. Try **Change error** to see how closely each renderer follows the light as the panels brighten.
- [Moving shutter](docs/validation.md#moving-shutter) checks the delay between blocking a light and seeing the surface go dark. The test calculates the visible part of the light at each step.

Small movements of the sun reuse the previous light field and sample the [difference along the same rays](docs/renderer.md#tracking-a-moving-sun). The corridor [tracks panel brightness](docs/renderer.md#tracking-emissive-panels) separately from the faint sky. In the [matched tests](docs/validation.md#accuracy-during-edits), the diffuse solver finishes in **two more updates** after the light stops changing and 25 after the sculpture stops moving. The original renderer used 39 for each edit at the same 96-ray budget. Display sampling can continue after the light field settles.

## Run

Use Node.js 20 or later and a WebGPU browser.

```sh
git clone https://github.com/jamesyong-42/webgpu-gi.git
cd webgpu-gi
npm run dev
```

Open [localhost:3000](http://localhost:3000). The app has no runtime dependencies or required build step. A static server such as `python3 -m http.server 3000` also works. Use localhost or HTTPS for the multi-file app. Opening the source `index.html` directly from disk will block module and shader loading.

A browser without WebGPU shows **Stills**, with the same scenes and lighting comparisons captured from the renderer. Live light, camera and object controls require a WebGPU adapter.

GitHub Pages serves the root of the `gh-pages` branch over HTTPS. To publish a tested update from `main`, run `git push origin main:gh-pages`. The `.nojekyll` file lets Pages serve the project files directly.

### Take it offline

Run `npm ci` and `npm run build` to generate **`dist/solstice.html`**. Copy that single file anywhere and open it in a browser. The shaders, JavaScript, styles and images are embedded. The file works offline in Chromium, including interactive rendering where the browser permits local WebGPU.

## Explore the light

| Scene | Try this |
| --- | --- |
| The Atrium | Animate the sun and rotate the red sculpture. Watch the shadow on the plinth and the reflection in the pool. |
| Color Study | Choose **Compare** and drag the divider across the white surfaces. Orbit until the red wall leaves the frame and check its reflected light. |
| After Hours | Reduce **Emission** to zero. The corridor loses the warm and cool illumination from its emissive strips. |

| Direct | Full GI | Indirect diffuse |
| --- | --- | --- |
| ![Color Study, direct](assets/cornell-direct.jpg) | ![Color Study, full](assets/cornell-full.jpg) | ![Color Study, indirect](assets/cornell-indirect.jpg) |
| ![After Hours, direct](assets/nocturne-direct.jpg) | ![After Hours, full](assets/nocturne-full.jpg) | ![After Hours, indirect](assets/nocturne-indirect.jpg) |

Drag to orbit and scroll or pinch to zoom. Double-click to restore the current camera. The arrows next to the camera icon switch viewpoints. Renderer settings include quality, object pose, reflections, bloom, timing information and lossless PNG export.

To measure your device, open **Renderer settings → Benchmark**. The gallery times a camera orbit, a lighting change and a moving sculpture. It repeats the motion with full retracing as a control. **Save JSON** downloads the timings locally. Press Escape to stop a run and return to your view.

| Shortcut | Action |
| --- | --- |
| 1 · 2 · 3 · 4 | Full GI · direct · indirect · compare |
| Space | Animate or pause the light |
| M | Animate or pause the sculpture |
| R · F | Reset scene · fullscreen |
| Arrow keys · + · − | Orbit and zoom when the canvas has focus |
| Left · right | Adjust the focused comparison divider |

Use query parameters to open a specific view, for example [Color Study with the divider](http://localhost:3000/?scene=cornell&mode=compare&quality=balanced). The scene IDs are `atrium`, `cornell` and `nocturne`. View names are `full`, `direct`, `indirect` and `compare`. Quality names are `eco`, `balanced` and `fine`.

## Rendering

1. Rasterize a sun shadow map and inject direct radiance and emission into a surface atlas.
2. Trace rays through a threaded bounding volume hierarchy in WebGPU compute. The builder removes redundant bounding boxes, cutting box visits by [25% across three test poses](docs/validation.md#traversal). Combine cosine sampling with area-light proposals where available. Each connection fits in four bytes. A GPU work queue selects paths for retracing when objects move.
3. Iterate diffuse light transport in two alternating HDR atlases. Compare two groups of rays to estimate noise and filter the displayed light without blurring across thin walls.
4. Rasterize reverse-Z depth, normals and object IDs. Shade the visible surfaces and queue reflective pixels for ray tracing. Balanced and High soften the sun's shadow with distance, sample bounded GGX visible normals for rough reflections and reconstruct them using geometry and hit distance. Ray cones filter the tile grid in the chrome sphere.
5. Integrate sunlight through haze, filter bloom and accumulate subpixel samples. Interlace sampling in space and time using Z++. When the camera moves, reuse the last image where depth agrees. Stop submitting GPU work when the image has settled.

See [how it works](docs/renderer.md), [measured accuracy and performance](docs/validation.md), the [2026 graphics review](docs/research-2026.md), [Lumen research](docs/lumen.md) and [other GI approaches](docs/gi.md).

### Scope

Solstice takes inspiration from surface caching in Lumen and precomputed radiance transfer. It targets curated scenes made from analytic solids. It has no general triangle importer or hardware ray tracing dependency. Reflections use one secondary ray. Performance mode keeps them sharp. The curved sculpture uses a smooth raster mesh and short cylinders for ray queries. Fast motion can expose noise, moving occluders can leak through coarse diffuse tiles, and highlights can alias. Performance varies by adapter.

## Verify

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

The browser tests use a native WebGPU canvas with SwiftShader and inspect linear irradiance before tone mapping. Run `npm run test:quality` for a longer comparison against a 1,024-direction reference or `npm run test:paths` to reproduce the 241-point independent CPU comparison. Use `npm run benchmark` for a small software benchmark or `HARDWARE=1 npm run benchmark` to request a hardware measurement. See [the benchmark guide](docs/validation.md) for the full experiments.
