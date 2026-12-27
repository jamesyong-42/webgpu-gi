# How Solstice transports light

The central decision is to store **visibility separately from lighting**. Rotating the camera changes the visible surfaces. Moving the sun changes the energy on those surfaces. Moving a sculpture changes the paths between them. The invalidation rules follow those three cases.

| Change | Camera samples | Shadow and source atlas | Visibility links | Diffuse estimate |
| --- | --- | --- | --- | --- |
| Small orbit or zoom after settling | Reproject visible surfaces | Keep | Keep | Keep |
| Camera cut, resize or exposure | Reset | Keep | Keep | Keep |
| Comparison divider | Reset, shade the changed strip on repeated drags | Keep | Keep | Keep |
| Light direction or emission | Reset | Update sources, refresh shadows for direction changes | Keep | Update with shorter history or cold start |
| Sculpture pose | Reset | Rebuild | Repair affected paths | Update after a BVH refit |
| Scene or quality | Reset | Rebuild | Retrace | Cold start |

## Geometry and storage

[geometry.js](../src/geometry.js) builds a raster mesh and analytic ray primitives from the same transforms. A surface-area heuristic splits a binary tree. A second pass removes interior bounds when it is cheaper to visit the children directly. Every retained node has a forward escape index. A miss skips the entire subtree and a hit advances to the next node, avoiding a stack per shader invocation. World-aligned boxes fill their leaves exactly, so their slab entry distance is already the hit.

For a node of area B with children L and R and a retained ancestor of area A, the model estimates a cost proportional to box tests. A leaf costs A. Keeping an interior node costs A + C(L, B) + C(R, B). Removing it costs C(L, A) + C(R, A). Take the smaller cost and cache the child plans for the retained case. The root can also be removed. A ray then starts at the first of several top-level ranges. The hierarchy uses the same 32-byte record at every width.

A rigid edit refits bounds bottom-up in linear time. It finds each next sibling at the current child's escape index and rechecks which boxes are still world-aligned. [motion.js](../src/motion.js) shares transform parameters with the vertex shader, keeping the rasterized silhouette, shadow map and ray queries aligned.

A **card** is a rectangular patch of diffuse light. Boxes use planar cards, ellipsoids use six projected faces and cylinders use a mantle plus caps. Rectangles are sized by the dimensions of each face, rounded to blocks of 4 × 4 and packed on shelves. Workgroups process four blocks each. Unused atlas space consumes texture memory but no visibility links. Hidden faces may be omitted. Hitting an omitted face blocks a ray.

[common.wgsl](../src/shaders/common.wgsl) maps a card texel to world position and normal and maps a ray hit back to a card. Packing a normalized coordinate at half scale into a 16-bit unsigned normalized value introduces up to 1/65535 error after decoding. Lookups stay 1/64000 of the atlas extent inside the edge texel centers to absorb that rounding. The display filter clamps taps to the same rectangle. For thin boxes, a hit near an edge selects its closest face in world units. Normalizing by a small half-extent first could amplify rounding error enough to select the unallocated side of a wall.

## Visibility graph

[cache.wgsl](../src/shaders/cache.wgsl) builds four links per active receiver per step. A per-texel shift turns the progressive R2 sequence into cosine-weighted directions. [An offline optimizer](../tools/sample-mask.mjs) coordinates neighboring shifts for the 3 × 3 display filter. Each 32 × 32 block on a card gets a shared additional random rotation. The same directions are regenerated during repair. Pure conductors have no diffuse lobe and skip diffuse ray generation.

A ray sees off-screen surfaces through the full scene BVH. A smooth metal hit can redirect it once, with an approximate fixed throughput of 0.86. The high bit of the lower half-word flags possible interaction with the moving assembly. The remaining bits have four interpretations.

| Decoded coordinates, ignoring flags | Stored information |
| --- | --- |
| Both nonzero | Two 15-bit atlas coordinates and a mirror bit |
| U nonzero, V zero | Final elevation for the analytic sky and a mirror bit |
| Both zero | Opaque blocker with no card, or a rejected light sample |
| U zero, V nonzero | Direct emitter hit with a six-bit one-based panel slot and a ten-bit square-root weight in the upper half-word |

A real atlas lookup always stays inside its edge texel centers. Neither coordinate can round to zero. A panel hit cannot collide with a blocked code because its slot is nonzero. Reusing one of these four-byte records makes relighting cheap. Residual bias comes from the finite atlas, interpolation, quantization, the material model and a fixed set of sample directions.

### Emissive panels and multiple importance sampling

[panels.wgsl](../src/shaders/panels.wgsl) targets the broad faces of up to 63 static, purely emissive boxes. Other surfaces, secondary mirror hits and the remaining sides of each box stay reachable via cosine sampling. Scenes without eligible panels use four cosine rays per batch.

With panels, the GPU builds one cumulative distribution per 4 × 4 tile at scene setup. Four subrectangles estimate each light's projected contribution. Ten percent uniform probability keeps weak candidates reachable. The distribution is frozen, and moving receivers use a uniform fallback. A global emitter brightness change only changes radiance. It leaves the proposal probabilities intact.

Three rays per batch follow the cosine distribution. The fourth selects a panel with probability P and a uniform position on the side facing the receiver. A backfacing, missing or occluded sample contributes zero. Let c be the receiver cosine, l the absolute light cosine, A the face area and t the distance.

```text
pCos   = c / π
pLight = P t² / (A l)
w      = 3 pCos / (3 pCos + pLight)
```

Both ways of reaching the same panel store the same balance weight w. For every other cosine path the weight is one. The batch sum is divided by three. The expectation of the two panel terms combines to the original cosine integral, subject to finite sampling and weight quantization. A reflected view of the light has no competing direct proposal. See the [panel tests](validation.md#narrow-emitter) and [proposal comparison](research-2026.md#experiments-in-after-hours).

### Repairing links on the GPU

The allowed motion of an assembly has a conservative bounding box. For a translation, take the union of the bounds at both ends. For a rotation about the vertical axis, bound the radius of every corner around the pivot. Include a small margin for numerical offsets. For a translating sphere, refine the box test with the distance between the path segment and the segment traced by the center. For rotation about a fixed vertical axis, test the closest approach to that axis inside the clipped box interval. These capsule and cylinder checks reject corners of the box that the objects cannot reach. Near-parallel capsule cases fall back to the conservative box.

A ray whose entire path ends before entering this volume cannot be occluded or revealed by that assembly. The initial trace marks rays that intersect the volume before the first hit, including rays launched from moving receivers. For mirror paths it checks the second segment too. The same test applies to misses and opaque blockers with no atlas card.

When a pose changes, the GPU collects indices of the marked rays for one batch. The compute shader writes the workgroup count as it appends jobs. An indirect dispatch updates that subset of endpoints. The CPU never needs to read the count. A circular batch index tracks which batches have been repaired at the current pose. A batch encountered for the first time always receives a full trace.

This assumes one rigid assembly, known motion bounds and stable material and card indices. A changed topology or motion envelope must rebuild the scene. The light on a static endpoint is free to change because the links encode connectivity rather than stored RGB.

### Reducing flicker during motion

The repair order matters even when two orders trace exactly the same rays. Suppose 24 batches hold 96 endpoints per texel. If each batch draws from a shared pool of six, visiting them in sequence reuses nearly the same stable estimate six frames in a row. [The scheduler](../src/motion.js) visits batches 0, 6, 12, 18, then 1, 7, 13, 19, and so on. It continues this order when the object stops until all damaged links are repaired. A short last pool contributes only its actual batches. The first build always runs sequentially so a partially initialized cache never exposes unwritten links.

Once the buffer has been initialized, each new pose can use the freshly repaired batch and **any unmarked ray**. To bound bandwidth, Performance splits its 48 directions into three groups of four batches, limiting a gather to 16 links. Balanced and High use up to six batches per group. The six-batch software fallback stays in a single group.

Compute the mean radiance of all unmarked links for a texel in the current group. Replace each unmarked slot in the current batch with this mean. A marked slot uses only its freshly repaired value. Even the stable links look up current radiance, so they respond to moving shadows.

If a batch contains m marked slots, add those m values to (4 − m) times the stable mean. Divide by four in the cosine-only estimator, or three with the panel proposal and balance weights. With no stable links the second term vanishes. For a fixed scene, summing over a group gives the stable mean exactly as many slots as there are stable links in that group, preserving the cycle average. The [motion test](validation.md#temporal-variation) measures both temporal variation and agreement with the original cycle.

The gather reads four links at once through a read-only vector view of the same buffer that repair addresses one word at a time. Static and repaired paths share a lookup before accumulating into separate sums. Moving receivers can skip the search for reusable directions. WebGPU pipeline overrides remove panel handling from the trace, repair and gather shaders for scenes without eligible emitters.

## Diffuse feedback

All transport is evaluated in linear HDR. Let H denote incident diffuse irradiance divided by π, ρ the diffuse albedo after metallic attenuation and D the sum of emitted and directly reflected sun radiance. For a Lambertian surface the cosine-weighted probability density cancels the cosine and π in the integral.

```text
outgoing(x)  = D(x) + ρ(x) H(x)
sample(x, y) = throughput · outgoing(y)        for a surface hit
             = throughput · sky(direction)     for a miss
estimate(x)  = weighted sum from x with the proposal normalization above
Hnew(x)      = (1 − α) Hold(x) + α estimate(x)
```

Injection updates the source atlas and seeds the outgoing atlas before the first gather. A gather reads the previous outgoing map, then writes indirect and outgoing values into a separate pair of RGBA16F textures. The progressive solver rotates through up to four batches, or 16 links per texel per update. Once all paths are valid, the final two Jacobi replacements use every stored direction. This removes the dependence of the final light field on the last small group of samples. Temporal mixing damps noise while additional iterations propagate higher-order bounces. A lighting cut drops the previous indirect term. Motion advances the ray sequence even when geometry invalidates links every frame.

With an initialized cache and a steady light source, each successive object pose starts with 14% fresh light for the four-batch groups and 16% elsewhere. During startup or a simultaneous lighting change this starts at 34% when history is valid. Direct visibility responds to the new pose immediately. A [moving shadow](research-2026.md#following-a-moving-shadow) may need a much faster indirect response than the quiet parts of the room.

During repairs, let d be a texel's fresh RGB estimate minus its predicted light before mixing. The [motionEstimate pass](../src/shaders/cache.wgsl) writes d and its squared length over the four words previously reserved for this texel's repair jobs. Those jobs have all finished. The count at the beginning of the buffer stays intact. The next pass, **motionUpdate**, reads each 4 × 4 tile to form the mean change μ and the mean squared change E. Small denominators are clamped in the implementation.

```text
agreement = ‖μ‖² / E
alignment = clamp(μ · d / ‖d‖², 0, 1)
α         = mix(starting weight, 0.95, alignment × smoothstep(0.08, 0.42, agreement))
```

Agreement detects changes that survive averaging across the tile. Alignment reduces the boost for an isolated large sample or one whose color changes in a different direction. Neighbors influence how fast the texel responds. Its RGB still comes exclusively from its own history and current estimate. Both passes index only complete tiles and require no extra allocation. Static and light-only updates with no pending repairs use the ordinary gather.

The analytic sun is sampled explicitly using a shadow map. Sky misses and hits on emissive panels enter the diffuse gather once. In the UI, **Direct** includes the sun, visible emitters, highlights and direct reflections. **Indirect** isolates diffuse illumination from this gather. Sky backgrounds remain visible. Because of these conventions, the nonlinear tone curve and bloom, adding two displayed screenshots does not reconstruct the full image.

### Tracking a moving sun

During a small change in solar direction the same world-space rays can estimate a change in light. Let P be the previous input to the gather, O the current outgoing field, H the estimated incident light, and G the gather over this update's directions. The [control variate](research-2026.md#following-small-movements-of-the-sun) uses coefficient c and fresh weight α.

```text
O        = Dnew + ρ Hold
residual = O − c P
Hnew     = max(0, (1 − α + α c) Hold + α G(residual))
```

The previous input P is still in the other outgoing texture. The [injection pass](../src/shaders/cache.wgsl) writes O as usual and puts the signed residual in the texture that will later hold filtered light. The gather reads the residual, then the display filter overwrites that temporary data. Subtraction commutes with bilinear interpolation up to storage and arithmetic precision. A sky miss contributes (1 − c) times the usual sky value. Each link still needs a single lookup.

The [scheduler](../src/renderer.js) starts this update after a full sweep and continues while the sun moves smoothly. It compares the two unit sun vectors by their Euclidean distance. Up to a distance of 0.0087, about half a degree, Performance reads eight links and Balanced reads twelve, with c = 0.85 and α = 0.93. High reads sixteen with c = 0.75 and α = 0.90. All presets use the latter settings through 0.035, about two degrees. A larger step, a different sky or intensity, an active panel sampler or a geometry change disables this prediction. A partial repair cannot seed a new run. The ordinary full sweeps still finish the solve.

### Tracking emissive panels

The corridor has two light sources. The brightness slider multiplies all emitters by the same gain g. The faint sky stays fixed. If the sky were black, a converged diffuse solution would scale exactly with g at every bounce. Per step, the renderer predicts g times the previous light and corrects that prediction using eight links. It uses the paired fields above with c = 0.96 and α = 1.

```text
g        = new emission / old emission
O        = Dnew + ρ g Hold
residual = O − c g P
Hnew     = max(0, c g Hold + G(residual))
```

The residual for an ordinary hit comes from the temporary texture. Two paths bypass it.

- A direct [panel link](../src/shaders/panels.wgsl) carries the usual sampling weight times (1 − c) times the new emission, since g times the old emission equals the new emission.
- A sky miss contributes (1 − c g) times the unchanged sky radiance. This can be negative when the panels brighten. Clamping individual contributions would leave the sky too bright.

Applying the entire correction keeps the change in panel brightness from leaking into the sky. The [mixed lighting test](validation.md#constant-sky-and-changing-emission) measures both components separately. The method still has finite sampling error and depends on how closely the previous estimate matches the stored input.

This update requires static geometry, a valid pair of fields, no sunlight, identical sky settings, an absolute emission change below 0.1 and a gain in [0.8, 1.25]. With an incomplete pair or a larger relative step, a small edit instead scales history by the clamped ratio of emission plus sky strength, then uses ordinary gathers. A switch to or from zero clears the previous lighting.

### Precision of the feedback loop

The panel update reuses 96% of the scaled estimate. If a driver rounds the RGB estimate down on every write to the half-precision texture, the errors accumulate. With unit gain and a constant error per write, the geometric series approaches 1 / (1 − 0.96) = 25 times that error.

During a paired panel or sun update, [the shader](../src/shaders/cache.wgsl) rounds the nonnegative RGB history explicitly before writing it. For a normal half-precision value, it keeps the first ten fraction bits of the 32-bit float, choosing the even result at a tie. Below 2⁻¹⁴ it rounds to a multiple of 2⁻²⁴. Values above 65,504 saturate. The subsequent texture write receives an already representable value. This costs no extra storage or texture reads. The [driver check](validation.md#rounding-during-light-edits) tests the arithmetic and the accumulated error separately.

### Reconstructing the surface field

The unfiltered estimate drives subsequent bounces. [The display filter](../src/shaders/filter.wgsl) combines four bilinear reads to implement a 3 × 3 binomial kernel on open surfaces. A thin wall can split a single card into lit and dark regions. [At setup](../src/barriers.js), rows and columns of static planar cards are clipped against static box blockers. Each texel records a rejection mask for its nine neighbors, plus two five-bit positions for cuts toward the next column and row. A diagonal is blocked if either axis-aligned route crosses a cut.

Near a cut, the filter explicitly normalizes the connected taps. Once all directions are valid, the two final sweeps also estimate the noise of the incoming light. Split N batches into groups of m and N − m with RGB means A and B. The shader records the running sum at the split point, so it can compute the following quantity without any additional ray or light lookups.

```text
V = m (N − m) / N² · ‖A − B‖²
```

For equal halves, this is one quarter of their squared difference. The halves of a progressive sequence can be correlated. V guides filtering and is only an approximation to the variance of the full estimate. It travels in the unfiltered atlas alpha channel. Negative alpha disables adaptation until a complete sweep supplies the first estimate.

When the next edit preserves history, let α be the fraction of fresh light, g the prior gain (usually one) and Δ the change from the predicted light after mixing. The progressive update uses

```text
Δ    = Hnew − g Hold
Vnew = (1 − α + α c) g² Vold + ½ ‖Δ‖²
```

For stationary, independent estimates of variance σ² with g = 1 and c = 0, exponential averaging has variance α σ² / (2 − α). At equilibrium the expected squared change is twice α times this variance. The update above has that fixed point. In motion, changes in the true signal and reuse of correlated rays also affect Δ. The estimate controls only reconstruction. During edits the shader keeps the fast kernel when the squared RGB difference between the center and its smoothed value is at most 0.55 times the local variance estimate.

The filter estimates local noise from the connected binomial neighborhood. A second 3 × 3 pass within the same shader attenuates taps whose squared RGB difference is large relative to this noise. The output alpha channel now carries the low ten bits of the geometric mask. During display, a nonzero interpolated alpha invokes a four-texel lookup that chooses the appropriate side of the cut. Contact visibility from nearby screen depths further attenuates only the displayed diffuse light.

These corrections protect the displayed field. They leave the internal transport interpolation unchanged. Multiple barriers within one gap, moving blockers and curved surfaces can still leak. Avoid placing two independently lit regions within one cache texel when building a scene.

The red tube needs a different treatment. The smooth raster mesh shares rings, while rays see short, overlapping cylinders. Near a join the last row of a card may be inside the neighboring cylinder. For display the shader estimates the centerline by subtracting the surface normal times the radius. It blends the center rows of the two nearest segments and wraps the angular coordinate inside each card. Both sides of a ring then query the same pair of cards with equal weights. This reduces banding at the cost of smoothing some variation along each short segment.

## Presentation and budgets

[view.wgsl](../src/shaders/view.wgsl) reconstructs world positions from reverse-Z depth. Procedural grain, seams and water ripples are display details. Grain fades as the pixel footprint grows. The tile material integrates thin seams over that footprint, including the spread caused by curved mirrors. A lighting-only edit that repeats the same camera and subpixel projection reuses depth, normals and object IDs. Zero sunlight skips the sun shadow pass. An emitter-only scene starts with a 1 × 1 shadow texture and allocates the profile's full map on the first edit that introduces sunlight.

Balanced and High give the visible sun an angular radius of about 0.266°. Five shadow depths estimate the distance to the blocker. The shader spends eight extra comparison samples near the boundary, with the footprint growing in proportion to this distance. Each sample corrects for the slope of the receiving plane. Performance, secondary reflections and the diffuse atlas use the original single bilinear shadow comparison.

The shading pass writes nonreflective pixels and compacts visible reflective coordinates into a GPU queue. The count drives an indirect dispatch. The sharp path traces one reflected direction and applies Fresnel weighting. In Balanced and High, materials with perceptual roughness from 0.18 up to 0.45 use [bounded visible-normal sampling](../src/shaders/gloss.wgsl) with isotropic GGX, Schlick Fresnel and correlated Smith masking. A missed ray uses the environment. The sun highlight is evaluated separately. Below-horizon samples contribute zero.

The horizontal and vertical reconstruction passes read the same queue. A 9 × 9 footprint uses 18 taps. Depth, normals, object identity or shared tube membership, hit distance and the comparison split guide filtering. Queued HDR pixels hold the raw sample until the resolve pass. Only one extra RGBA16F target is needed. A scene switch reuses the primary buffers when the resolution stays fixed.

Repeated exposure, glow and haze edits reuse the HDR target whenever the lighting, camera projection, sample phase, mode and reflection settings agree. Re-enabling bloom regenerates the glow texture. A divider drag can scissor shading to the strip of changed pixels. The glossy path expands it by four pixels on each side to account for the filter footprint. Four more columns at either edge provide raw input. The renderer temporarily saves the resolved values of those outside columns in the unused edges of the horizontal scratch image and restores them before bloom. The [edit test](../test/edits.mjs) checks HDR and display values against full redraws.

[post.wgsl](../src/shaders/post.wgsl) samples the shadow map along each view ray for single scattering when enabled, extracts above-white energy for quarter-resolution bloom and applies a filmic curve. Eight subpixel positions and a stationary screen history reduce aliasing. Temporally interlaced Z sampling coordinates the haze offsets, contact disk rotations and rough reflection points across space and time. The screen sequence restarts with the jitter whenever a view loses history. This avoids changing noise on a stationary surface at every lighting edit. See the [research notes](research-2026.md).

During small camera moves in a settled scene, reproject each visible world position into the last camera. The depth attachments alternate every frame, keeping the last depth buffer available without an extra copy. Reconstruct each of the four candidate taps with the previous jitter. Reject taps outside the image, across the comparison divider, too far from the expected depth, or off the current surface plane. Clip the remaining history to a local color range and reduce its weight on polished surfaces. A camera cut, geometry edit, light change, resize or display adjustment clears history. Depth tests can still miss changes between nearly coplanar surfaces.

| Profile | Target texels per world unit | Maximum links per texel | Shadow map | Maximum display pixels |
| --- | ---: | ---: | ---: | ---: |
| Performance | 5 | 48 | 1024² | 760,000 |
| Balanced | 8 | 96 | 2048² | 1,650,000 |
| High | 12 | 160 | 4096² | 3,800,000 |

The link buffer is capped at the smaller of 96 MiB and the device storage binding limit. A dense scene can use fewer links than the profile maximum. The in-app counter reports the effective number. Performance mode skips volumetric scattering and uses sharp reflections throughout. Software adapters in the viewer get a smaller Performance profile to keep the controls usable.

The first solve takes max(16, pending batches) + 2 transport updates. After a small change with an initialized cache, the minimum number of progressive updates drops from 16 to four. Geometry must still complete every pending repair. During recovery the first three frames after a movement start with 10%, 15% and 20% fresh light. Subsequent progressive frames start with 20%. The local response above can increase these weights while repairs are in progress. The last two updates replace the estimate with full sweeps.

A control update for the sun or the panels already has the full set of valid paths. When the light stops changing, the next two submissions use every direction. Inserting three partial gathers before those sweeps had sometimes added noise back after a small movement. Starting the full sweeps immediately trades a heavier first update at release for earlier convergence.

The first complete sweep restarts the eight-sample view history. With B batches and a still camera that is max(16, B) + 8 submitted frames from cold start. A pure camera change after convergence needs eight view samples. The controller sleeps once the image settles until an input, animation or resize invalidates it. The [edit measurements](validation.md#accuracy-during-edits) count transport updates separately from display samples.

The memory estimate in Renderer settings sums buffer sizes and the logical byte counts of single-mip textures. A queued coordinate costs four bytes per possible display pixel. The optional glossy scratch texture adds eight bytes per pixel, and the barrier mask costs four bytes per atlas location. The estimate excludes allocator padding, compiled pipelines, query storage, browser presentation surfaces and temporary exports. The benchmark JSON separates scene, screen and shared storage.
