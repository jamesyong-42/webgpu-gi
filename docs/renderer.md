# How Solstice transports light

The central decision is to store **visibility separately from lighting**. Rotating the camera changes the visible surfaces. Moving the sun changes the energy on those surfaces. Moving a sculpture changes the paths between them. The invalidation rules follow those three cases.

| Change | Camera samples | Shadow and source atlas | Visibility links | Diffuse estimate |
| --- | --- | --- | --- | --- |
| Small orbit or zoom after settling | Reproject visible surfaces | Keep | Keep | Keep |
| Camera cut, resize or exposure | Reset | Keep | Keep | Keep |
| Light direction or emission | Reset | Update sources, refresh shadows for direction changes | Keep | Update with shorter history or cold start |
| Sculpture pose | Reset | Rebuild | Repair affected paths | Update after a BVH refit |
| Scene or quality | Reset | Rebuild | Retrace | Cold start |

## Geometry and storage

[geometry.js](../src/geometry.js) builds a raster mesh and analytic ray primitives from the same transforms. A surface-area heuristic splits the tree. Every node has a forward escape index. A miss skips the entire subtree and a hit advances to the next node, avoiding a stack per shader invocation. A rigid edit refits bounds bottom-up in linear time. [motion.js](../src/motion.js) shares transform parameters with the vertex shader, keeping the rasterized silhouette, shadow map and ray queries aligned.

A **card** is a rectangular patch of diffuse light. Boxes use planar cards, ellipsoids use six projected faces and cylinders use a mantle plus caps. Rectangles are sized by the dimensions of each face, rounded to blocks of 4 × 4 and packed on shelves. Workgroups process four blocks each. Unused atlas space consumes texture memory but no visibility links. Hidden faces may be omitted. Hitting an omitted face blocks a ray.

[common.wgsl](../src/shaders/common.wgsl) maps a card texel to world position and normal and maps a ray hit back to a card. Packing a normalized coordinate at half scale into a 16-bit unsigned normalized value introduces up to 1/65535 error after decoding. Lookups stay 1/64000 of the atlas extent inside the edge texel centers to absorb that rounding. The display filter also clamps its taps to the same rectangle.

## Visibility graph

[cache.wgsl](../src/shaders/cache.wgsl) takes four new cosine-weighted samples per active texel during each construction step. Each texel has a hash-based shift of an R2 low-discrepancy sequence. A ray sees off-screen and hidden surfaces through the full scene BVH. A smooth metal hit may redirect the path once.

Each 32-bit endpoint packs two 15-bit coordinates, a mirror flag and a motion flag. A mirror detour has a fixed throughput of 0.86. For a sky miss, V is zero and U encodes the final direction's elevation. Two zero coordinates encode a blocked path. Sky color depends only on elevation. Surface lookups start at the first texel center, half a texel from the edge, leaving zero available for the reserved codes.

This representation makes an existing hit inexpensive to relight. It also introduces bias from atlas resolution, bilinear interpolation, quantization and finite directional sampling. Reusing an endpoint never creates a new independent sample.

### Repairing links on the GPU

The allowed motion of an assembly has a conservative bounding box. For a translation, take the union of the bounds at both ends. For a rotation about the vertical axis, bound the radius of every corner around the pivot. Include a small margin for numerical offsets.

A ray whose entire path ends before entering this volume cannot be occluded or revealed by that assembly. The initial trace marks rays that intersect the volume before the first hit, including all rays launched inside it. For mirror paths it checks the second segment too. The same test applies to misses and opaque blockers with no atlas card.

When a pose changes, the GPU collects indices of the marked rays for one batch. The compute shader writes the workgroup count as it appends jobs. An indirect dispatch updates that subset of endpoints. The CPU never needs to read the count. A circular batch index tracks which batches have been repaired at the current pose. A batch encountered for the first time always receives a full trace.

This assumes one rigid assembly, known motion bounds and stable material and card indices. A changed topology or motion envelope must rebuild the scene. The light on a static endpoint is free to change because the links encode connectivity rather than stored RGB.

### Reducing flicker during motion

Once the buffer has been initialized, each new pose can use the freshly repaired batch and **any unmarked ray**. To bound bandwidth, split the buffer into fixed groups of up to six batches. Compute the mean radiance of all unmarked links for a texel in the current group. Replace each unmarked slot in the current batch with this mean. A marked slot uses only its freshly repaired value. Even the stable links look up current radiance, so they respond to moving shadows.

If a batch contains m marked slots, its estimate is the sum of those m values plus (4 − m) times the stable mean, all divided by four. With no stable links the second term vanishes. Every batch has total weight one. For a fixed scene, summing over a group gives the stable mean exactly as many slots as there are stable links in that group, preserving the cycle average. The [motion test](validation.md#temporal-variation) measures both temporal variation and agreement with the original cycle.

## Diffuse feedback

All transport is evaluated in linear HDR. Let H denote incident diffuse irradiance divided by π, ρ the diffuse albedo after metallic attenuation and D the sum of emitted and directly reflected sun radiance. For a Lambertian surface the cosine-weighted probability density cancels the cosine and π in the integral.

```text
outgoing(x)  = D(x) + ρ(x) H(x)
sample(x, y) = throughput · outgoing(y)        for a surface hit
             = throughput · sky(direction)     for a miss
estimate(x)  = mean of samples from x
Hnew(x)      = (1 − α) Hold(x) + α estimate(x)
```

Injection updates the source atlas and seeds the outgoing atlas before the first gather. A gather reads the previous outgoing map, then writes indirect and outgoing values into a separate pair of RGBA16F textures. The stationary solver rotates through up to four batches, or 16 links per texel per update. Temporal mixing damps noise while additional iterations propagate higher-order bounces. A lighting cut drops the previous indirect term. Motion advances the ray sequence even when geometry invalidates links every frame.

The analytic sun is sampled explicitly using a shadow map. Sky misses and hits on emissive panels enter the diffuse gather once. In the UI, **Direct** includes the sun, visible emitters, highlights and direct reflections. **Indirect** isolates diffuse illumination from this gather. Sky backgrounds remain visible. Because of these conventions, the nonlinear tone curve and bloom, adding two displayed screenshots does not reconstruct the full image.

The unfiltered estimate drives subsequent bounces. A 3 × 3 binomial filter smooths a separate copy for display. Nearby depth samples attenuate only displayed diffuse light at sub-texel contacts. These screen-space corrections never enter the feedback loop.

## Presentation and budgets

[view.wgsl](../src/shaders/view.wgsl) reconstructs world position from reverse-Z depth, decodes the object and normal, and evaluates material detail. The raster and ray passes agree on the base material. Procedural grain, tile seams and water ripples are display details. Specular materials use single-ray reflections and Fresnel weighting. Roughness controls reflection strength and the GGX sun highlight. This is an approximation to a full rough-specular integral.

[post.wgsl](../src/shaders/post.wgsl) samples the shadow map along each view ray for single scattering when enabled, extracts above-white energy for quarter-resolution bloom and applies a filmic curve. Eight stratified subpixel positions and a stationary screen history reduce aliasing.

During small camera moves in a settled scene, reproject each visible world position into the last camera. The depth attachments alternate every frame, keeping the last depth buffer available without an extra copy. Reconstruct each of the four candidate taps with the previous jitter. Reject taps outside the image, across the comparison divider, too far from the expected depth, or off the current surface plane. Clip the remaining history to a local color range and reduce its weight on polished surfaces. A camera cut, geometry edit, light change, resize or display adjustment clears history. Depth tests can still miss changes between nearly coplanar surfaces.

| Profile | Target texels per world unit | Maximum links per texel | Shadow map | Maximum display pixels |
| --- | ---: | ---: | ---: | ---: |
| Performance | 5 | 48 | 1024² | 760,000 |
| Balanced | 8 | 96 | 2048² | 1,650,000 |
| High | 12 | 160 | 4096² | 3,800,000 |

The link buffer is capped at the smaller of 96 MiB and the device storage binding limit. A dense scene can use fewer links than the profile maximum. The in-app counter reports the effective number. Performance mode skips volumetric scattering. Software adapters in the viewer get a smaller Performance profile to keep the controls usable.

The renderer stops after the link capacity plus 16 transport updates since the most recent change, and at least 12 samples of the current view. These fixed budgets can leave residual error. The controller sleeps until an input, animation or resize invalidates the frame.
