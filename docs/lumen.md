# What to borrow from Lumen

Epic separates visibility, surface shading, and gathering indirect light. That separation makes it possible to reuse work across rays and frames. The following design options are for a compact WebGPU scene. They describe tradeoffs, not a claim of engine parity.

| Epic’s approach | Portable experiment |
| --- | --- |
| [Screen traces with a world-space fallback](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine) | For a handful of primitives, trace analytically in world space from the outset. Pan until a colored wall exits the view. Its bounce should stay visible. |
| [Surface Cache and lighting feedback](https://forums.unrealengine.com/t/lumen-gi-and-reflections-feedback-thread/501108?page=16) | Give each planar face its own texture region. Trace cosine-weighted rays from its texels and read previous-frame outgoing radiance at each hit. Swap read and write textures after the dispatch. Static geometry allows precomputing hit indices, but moving geometry requires retracing. |
| [Reduced-resolution final gather and full-resolution shading](https://www.unrealengine.com/tech-blog/unreal-engine-5-goes-all-in-on-dynamic-global-illumination-with-lumen) | Filter diffuse lighting before applying detailed albedo. For a screen-space gather, reject neighbors across depth and normal discontinuities. For an atlas, clamp bilinear taps inside each face to avoid bleeding across seams. Keep sharp reflections separate. |

## Energy and validation

For Lambertian surfaces with cosine-weighted sampling, the outgoing radiance estimate is `emission + albedo * (directIrradiance / π + mean(incomingRadiance))`. Count each light path once. If direct lighting explicitly samples an area light, omit that emitter’s emission from the corresponding gather hits while retaining reflected light. Keep the solve in linear HDR and apply exposure and tone mapping only for display.

Compare direct-only, indirect-only and combined views with fixed exposure. Switch a light off and measure the decay of bounced light. Inspect dark corners for leaks and pan across silhouettes for stale history. Report resolution, adapter, sample count, steady-state frame time and initial cache cost separately.
