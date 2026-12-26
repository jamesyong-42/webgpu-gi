# Solstice · WebGPU global illumination

**[Open the live demo](https://jamesyong-42.github.io/webgpu-gi/)** · [Compare direct light and full GI](https://jamesyong-42.github.io/webgpu-gi/?scene=cornell&mode=compare)

Move the sun through a sculpture court. Watch a red wall tint a white pedestal. Turn the lights down in a mirrored corridor. Solstice is a small real-time renderer built with JavaScript, WebGPU and WGSL.

![Sunlight on a red trefoil above a reflecting pool](assets/atrium-full.jpg)

<details>
<summary>Watch the three scenes in motion (12 seconds)</summary>

![The sun moves across the Atrium, a divider reveals color bleeding in Color Study, and emissive strips light up After Hours](docs/walkthrough.webp)

The renderer drew each frame of this [walkthrough](docs/validation.md#record-a-walkthrough). See the [benchmark results](docs/validation.md#measure-performance) for measured frame times.

</details>

The renderer computes diffuse light in world space. It keeps the endpoints of visibility rays separate from their radiance. A light edit can reuse the paths. A moving object changes those paths, so the renderer refits its acceleration structure and retraces only paths that could meet the sculpture along its motion. A camera orbit can reuse the entire diffuse solution, including light from objects outside the frame.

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
2. Trace cosine-weighted rays through a threaded bounding volume hierarchy in a WebGPU compute pass. Each connection fits in four bytes. A GPU work queue selects paths for retracing when objects move.
3. Iterate diffuse light transport in two alternating HDR atlases. Keep the world-space result independent of both camera and exposure.
4. Rasterize visible surfaces into a reverse-Z depth buffer and normal/object buffer. Shade each visible pixel once, including GGX highlights, a traced reflection on polished materials and short-range contact occlusion.
5. Integrate sunlight through haze, filter bloom and accumulate subpixel samples. When the camera moves, reuse the last image where depth agrees. Stop submitting GPU work when the image has settled.

See [the implementation notes](docs/renderer.md), [validation and performance](docs/validation.md), [Lumen research](docs/lumen.md) and [other GI research](docs/gi.md).

### Scope

Solstice uses an original technique inspired by surface caching in Lumen and precomputed radiance transfer. It targets curated scenes made from analytic solids. It has no general triangle importer or hardware ray tracing dependency. Glossy reflections use one sharp secondary ray. The curved sculpture uses a smooth raster mesh and short cylinders for ray queries. Fast motion can expose noise, fine occluders can leak through coarse diffuse tiles, and highlights can alias. Performance varies by adapter.

## Verify

```sh
npm ci
npx playwright install chromium --only-shell
npm test
npm run test:gpu
npm run test:stills
npm run test:offline
npm run test:report
```

The browser tests use a native WebGPU canvas with SwiftShader and inspect linear irradiance before tone mapping. Run `npm run benchmark` for a small software benchmark. On a machine with a hardware adapter, use `HARDWARE=1 npm run benchmark` to request a hardware measurement. See [the benchmark guide](docs/validation.md) for details.
