# Real-time diffuse GI in WebGPU

The renderer uses an explicit [world-space transport graph](renderer.md). Its strongest assumption is that the small gallery has stable surface coordinates and known motion bounds. The following alternatives answer two questions. Where should the renderer spend the next ray, and how long can the resulting information be trusted?

See the [2026 review and experiments](research-2026.md) for the sampling, guiding, reflection and reconstruction methods tested on these scenes.

## An alternative per-pixel baseline

1. Trace a cosine-weighted hemisphere direction from each visible point. Intersect the full scene so an off-camera red panel can illuminate a visible white wall. At the secondary hit, evaluate direct lighting with a visibility ray. Offset ray origins along the geometric normal to avoid self-intersection.
2. For Lambertian reflection the cosine term divided by the sampling density cancels the BRDF's factor of 1/π. The per-sample estimate of outgoing indirect radiance is therefore the receiver's albedo times incoming radiance. Include the secondary surface's own albedo in its reflected light. If direct sampling already accounts for the same emitters, omit emission on the first diffuse ray hit to avoid counting direct paths twice.
3. Accumulate incoming radiance in linear HDR before multiplying by receiver albedo. Read previous history and write new history in separate textures, swapping each frame. Invalidate on cuts, resize and abrupt lighting edits. For camera motion, reproject world positions into the previous camera, rejecting samples outside the image or with incompatible depth or normals. Moving objects need their own motion data or history rejection.
4. Filter diffuse illumination using depth and normal agreement to preserve silhouettes. Apply receiver albedo, add direct and specular light, then tone map. Keeping texture detail outside the filter avoids blurring painted surfaces.

## Where a larger GPU budget helps

| Bottleneck | Research approach | Cost or failure mode |
| --- | --- | --- |
| Grain in shadowed areas | [SVGF](https://research.nvidia.com/labs/rtr/publication/schied2017spatiotemporal/) uses temporal luminance moments and variance-guided wavelet filtering. Estimate variance as max(0, E[Y²] − E[Y]²). | Several full-image passes consume bandwidth. Newly revealed pixels lack reliable moments. |
| Too many rays per visible pixel | [DDGI](https://research.nvidia.com/publication/2019-05_dynamic-diffuse-global-illumination-ray-traced-irradiance-fields) amortizes work across world-space probes and uses distance moments to estimate visibility when interpolating. | Thin walls expose light leaks. Probe spacing and refresh rates determine detail and lag. |
| Bright indirect paths rarely sampled | [ReSTIR GI](https://research.nvidia.com/publication/2021-06_restir-gi-path-resampling-real-time-path-tracing) reuses selected path samples across pixels and frames. | Requires weighted reservoirs, correct changes of sampling density and visibility handling. Averaging colors alone does not implement path resampling. |
| Correlated paths and weak initial samples | [ReSTIR-PG](https://research.nvidia.com/labs/rtr/publication/zeng2025restirpg/) learns directional proposals from previously resampled paths. | Requires a working resampling pipeline and additional distribution state. |

## How much history to keep

In [Incremental Updates for Rapid Glossy Global Illumination](https://www-sop.inria.fr/reves/Basilic/2001/GD01/partialPart.pdf) ([Eurographics 2001](https://doi.org/10.1111/1467-8659.00519)), Granier and Drettakis use spatial indexing to locate light paths affected by motion. Solstice has a simpler case. One known assembly moves inside a bounded volume. A bit per path conservatively identifies possible interactions with that volume, including mirror detours. The GPU gathers flagged indices before retracing.

At the other end of this design choice, Jon Greenberg's [ORCA presentation at SIGGRAPH 2026](https://www.advances.realtimerendering.com/s2026/index.html) describes a radiance cache built entirely within one frame. A transient cache is attractive when geometry changes everywhere and there is little reliable history. In the three Solstice tests, about 89–95% of stored slots are outside the repair set, including the unused diffuse slots on ideal conductors. This makes persistence useful, at the cost of a buffer that grows with both surface area and directional samples.

## Sources of off-camera information

Two 2026 approaches explore learned representations. [Kim and colleagues at AMD](https://gpuopen.com/learn/lightweight-attention-based-indirect-illumination/) augment camera buffers with reflected flux from the lights' viewpoints and a one-sample indirect estimate. [Xu and colleagues](https://research.nvidia.com/labs/rtr/publication/xu2026generalizable/) encode geometry and materials in a 3D point representation and query nearby learned features. Both need trained parameters. The galleries can directly trace the complete analytic scene and inspect linear radiance at any surface. This keeps the implementation self-contained and makes it possible to test a wall that is entirely behind the camera.

## Validation

The [test results](validation.md) cover analytic energy transport, color transfer with the source behind the camera, a moving occluder, atlas isolation, temporal variation and exact agreement of selective and full retracing. The timing harness records completed frames and available GPU timestamps separately. A remaining useful check for new scenes is comparison with an independent high-sample path tracer. A reference using the same estimator can miss shared sources of bias.
