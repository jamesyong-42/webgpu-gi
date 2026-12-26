# Real-time diffuse GI in WebGPU

These design notes distinguish a practical first implementation from research directions. The recommendations assume opaque Lambertian surfaces and a small scene with cheap software intersections.

## A baseline with measurable error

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

## Validation plan

- Lock exposure and compare direct-only, indirect-only and combined output. Change a colored wall to gray and check that the matching tint disappears from a nearby neutral surface.
- Pan until that wall leaves the frame. The bounce should remain. Move an occluder and check for trails and leaks on both sides.
- Compare fixed-camera linear output against a long unfiltered accumulation with independent samples. This checks reconstruction error. A reference using the same estimator cannot detect shared transport bias.
- Report adapter, internal resolution, rays per pixel, history length, median and 95th-percentile frame times after warm-up. Use WebGPU timestamp queries where available. Host submission time alone cannot establish GPU cost.
