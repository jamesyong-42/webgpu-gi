# Solstice · WebGPU light lab

Run `python3 -m http.server 3000` here and open http://localhost:3000 in a WebGPU browser. No bundler, runtime dependencies or downloaded assets. Drag the gallery to orbit, scroll to zoom and move the sun to rebuild illumination. Compare divides the view at a draggable boundary. Direct shows only the directional sun on geometry. Indirect includes sky illumination and reflected light. Visible sky and mirror paths are shared between modes.

![Software WebGPU capture](gallery.png)

## Renderer

- The scene in lab.js uses 16 boxes and a mirror sphere. Analytic intersections give rays the same access to visible and off-camera surfaces. The camera and reflected rays evaluate hard sun shadows at display resolution.
- A WGSL compute pass maintains two RGBA16F atlases. Each planar face reserves a 48 × 48 slot. The active rectangle scales with face dimensions, rounded up to whole 8 × 8 workgroups. This scene uses 24,448 active texels, down from 175,104 at uniform resolution. That reduces diffuse rays from 700,416 to 97,792 per update. This count excludes shadow and mirror rays and does not measure GPU time or change allocated atlas memory. Hidden room faces are masked. Four cosine-weighted rays per active texel estimate diffuse irradiance divided by π each update. At a hit, the shader multiplies the secondary material by visible sun plus the preceding atlas's diffuse estimate. A miss samples the sky. The mirror can redirect a path once.
- The first update ignores earlier radiance. Later updates propagate multiple bounces, with a running mean transitioning to an exponential average at 96 updates. The static scene stops tracing diffuse rays at 192 updates. Orbit and exposure edits preserve history. Sun edits invalidate it. The display pass filters within face boundaries, applies albedo and tone maps in linear light before gamma encoding.
- See [Lumen notes](docs/lumen.md) and [GI research](docs/gi.md) for sources and alternative approaches.

- Eight stratified subpixel offsets smooth stationary edges. A separate screen history accumulates tone-mapped samples in linear color, transitioning to a 1/8 moving average. View changes clear screen history while retaining world-space GI. Once both histories have settled the renderer stops submitting GPU work until the view changes.

## Testing

With the server running, install Playwright locally with `npm install --no-save playwright` and run `node smoke.cjs`. Set CHROME to your Chromium binary if it differs from /usr/bin/chromium. This local Linux test launches a disposable browser without the Chromium sandbox. Use only on trusted local code. It runs the actual compute and render shaders on SwiftShader, substituting an offscreen attachment with CPU readback for the browser swapchain. It writes gallery.png, compares mean RGB values for all four modes and checks independent camera and sun invalidation. This checks gross lighting behavior, not physical accuracy or native presentation.

## Limits

This is a small static scene experiment. It has no triangle acceleration structure, dynamic object tracking or rough specular transport. Cost per ray scales linearly with box count. Fixed tile resolution and filtering soften contact shadows and may leak across thin occluders. Rapidly moving the sun restarts sampling and can show noise. For performance evaluation record adapter, resolution and FPS separately during the first 192 updates and after convergence. Software readback timing is unsuitable for predicting interactive hardware performance.
