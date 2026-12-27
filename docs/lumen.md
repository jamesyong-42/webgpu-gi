# Surface caching and relighting

Epic's Lumen separates visibility, surface shading and the final gather. The WebGPU implementation uses this separation in a smaller setting where the geometry is known and can be parameterized exactly for most shapes.

| Primary source | Decision for Solstice |
| --- | --- |
| [Lumen technical details](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine) | Lumen combines screen traces with a world-space fallback and uses cards to cache surface information. Solstice directly queries a world-space BVH of analytic objects and assigns explicit surface charts. It can preserve a contribution from a wall that leaves the frame. |
| [Epic's SIGGRAPH 2022 presentation](https://advances.realtimerendering.com/s2022/SIGGRAPH2022-Advances-Lumen-Wright%20et%20al.pdf) | Lumen amortizes indirect updates and manages lag during motion. Solstice schedules fixed batches of visibility rays, uses short history during edits and independently invalidates screen samples. |
| [Epic's overview of the final gather](https://www.unrealengine.com/tech-blog/unreal-engine-5-goes-all-in-on-dynamic-global-illumination-with-lumen) | Keep high-frequency material detail and specular reflections separate from a lower-resolution diffuse solution. Solstice filters incoming irradiance within individual cards before applying visible surface texture. |
| [AMD GI-1.0](https://gpuopen.com/download/publications/GPUOpen2022_GI1_0.pdf) | Two-level caching can combine screen probes with a world-space cache. This implementation keeps one world-space transport cache and restores contact detail in screen space. |
| [NVIDIA SHaRC integration](https://github.com/NVIDIA-RTX/SHARC/blob/main/docs/Integration.md#responsive-lighting) | Shorter histories respond more quickly to changing illumination. The explicit light and object controls supply the change signal without needing a spatial hash or learned detector. |
| [Sloan et al., Precomputed Radiance Transfer](https://www.microsoft.com/en-us/research/publication/precomputed-radiance-transfer-real-time-rendering-dynamic-low-frequency-lighting-environments/) | Static transfer can be reused as illumination changes. Solstice keeps explicit sample endpoints so the light direction is free to change and primary sun shadows stay sharp. |

## Where the frame time goes

Epic's [Lumen Performance Guide](https://dev.epicgames.com/documentation/unreal-engine/lumen-performance-guide-for-unreal-engine?lang=en-US) separates scene lighting, screen probe gather and smooth reflections. Scene lighting cost depends on the fraction of surface cache updated. The world-space radiance cache trades probe resolution and updates per frame against responsiveness. Screen probe spacing affects the sharpness of indirect shadows. These settings control different sources of error.

In Solstice, increasing the display resolution leaves the number of diffuse rays unchanged. Raising the surface density changes the world-space sample spacing and can reduce the number of stored directions under the fixed memory cap. There is no screen probe gather. With timestamp support the [benchmark](validation.md#measure-performance) breaks the work down by pass.

| Work | Passes to inspect |
| --- | --- |
| Direct light and emission | `shadow`, `inject` or `injectChange` |
| Diffuse visibility | `buildLinks` for a full batch, `collect` and `repair` for selective updates |
| Diffuse transport | `bounce`, or `motionEstimate` and `motionUpdate` during repairs |
| Surface reconstruction | `filterCards` |
| Primary visible surfaces | `geometry` and `shade` |
| Reflections | `polished`, or `sampleGloss`, `filterGlossX` and `resolveGloss` |

## Later production work

Epic's [Unreal Engine 5.9 release notes](https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-engine-5-9-release-notes?application_version=5.9) discuss the latency of CPU readback for scene updates and GPU-driven cache work. Solstice keeps both its visibility repair count and its reflective-pixel count on the device. A small atomic counter dispatches the necessary workgroups. Timing and validation readbacks are separate from render scheduling.

[The 2025 MegaLights presentation](https://advances.realtimerendering.com/s2025/content/MegaLights_Stochastic_Direct_Lighting_2025.pdf) discusses a related direct lighting problem. The [Solstice experiments](research-2026.md#experiments-in-after-hours) show why choosing a light using a surface tile works here, and where extra visibility tests failed to help.

## What is specific to this implementation

The atlas stores a diffuse solution, while a separate array stores the geometry-dependent ray endpoints. A light edit samples the same connections with new radiance. Moving geometry can invalidate a subset of those connections. A conservative motion bound and a GPU work queue select the rays to repair. A fast animation still has fewer validated directions available in each frame.

The scenes are bounded, procedural and designed for analytic intersections. Engine features such as geometry streaming, automatic mesh card generation, distance fields and hardware ray tracing are outside this implementation. See [the renderer](renderer.md) for the actual passes and [validation](validation.md) for the tests.
