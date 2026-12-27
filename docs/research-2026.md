# What changed after the 2026 graphics review

Solstice has two different sampling problems. A point on the wall needs light from many directions, even when the camera cannot see the source. A visible pixel needs an image that stays steady as the camera moves. We evaluated those problems separately. The [measurements](validation.md) compare against the [original gallery](https://github.com/jamesyong-42/webgpu-gi/tree/0e130c4), analytic fixtures and a higher-sample solve.

## Sample the surface cache for the filter that will read it

[Donnelly et al., Filter-adapted spatiotemporal sampling for real-time rendering, 2024](https://arxiv.org/abs/2310.15364) optimize sample correlations for a chosen reconstruction filter. [Wolfe, Donnelly and Halen, 2025](https://jcgt.org/published/0014/01/08/paper.pdf) extend this line of work to importance-sampled distributions. Neighboring errors matter because the renderer averages adjacent points.

Solstice uses a scene-independent [offline optimizer](../tools/sample-mask.mjs). Its variables are shifts of entire progressive R2 sequences on a cosine-weighted hemisphere. Its energy models how often a random plane separates two directions. It accounts for the 3 × 3 binomial filter and averages over prefixes of 4, 8, 16, 24, 48, 96 and 160 directions. The [result](../src/sample-mask.js) takes 2 KiB of GPU storage. A common additional shift per card and 32 × 32 block breaks up repetition. The same lookups regenerate each ray during motion repair. [Tests](../test/sample-mask.test.js) use rectangular lights held out from the optimization.

## Distribute screen samples over space and time

[Ahmed, Pharr and Huang, Z++, SIGGRAPH Asia 2026](https://research.nvidia.com/labs/rtr/publication/ahmed2026zpp/) describe temporal interlacing in Section 4.1. Solstice implements the Morton index permutation and the frame-index operations in equations 3 and 5. [The shader](../src/shaders/common.wgsl) uses a one-dimensional sequence for haze offsets and contact directions, and a scrambled two-dimensional Sobol’ sequence for visible GGX normals and points on emitters.

The temporal pattern interacts with the spatial kernel. The old golden-angle step was close to 3/8 of a turn. Combining it with eight stratified temporal shifts repeated nearly the same directions. Advancing 33/80 of a turn distributes ten taps across eighty angular strata over the cycle. The [browser test](../test/sampling.mjs) evaluates 4,096 synthetic shadow boundaries and checks the actual WGSL output. The [two-dimensional test](../test/gloss.mjs) checks every dyadic rectangle of area 1/16 within aligned 4 × 4 groups and of area 1/8 over eight frames at each pixel.

[Ahmed et al., NILE, SIGGRAPH 2026](https://research.nvidia.com/labs/rtr/publication/ahmed2026nile/) provide a more general way to combine low-dimensional samplers. The gallery has a small fixed set of sampling domains. It uses explicit sequences for each domain and tests their interactions. A complete NILE implementation remains outside this renderer.

### Sunlight and the distance to a blocker

The roof slats in the Atrium cast a long shadow. A fixed shadow-map kernel made its far end as sharp as the contact edge. In Balanced and High, Solstice combines [Fernando's percentage-closer soft shadows](https://download.nvidia.com/developer/presentations/2005/SIGGRAPH/PCSS.pdf) with temporal interlacing. Five depths estimate the mean blocker distance. For a distant light with a fixed apparent radius the projected filter radius is proportional to this distance. The shader accounts for the receiver's slope at each sample so an inclined floor does not falsely shadow itself.

Uniform regions and tiny penumbrae keep one bilinear comparison. A partially occluded pixel uses eight rotated samples over the solar disk. The [analytic test](validation.md#sun-disk) checks both the first frame and the eight-frame average. A sparse search can miss a narrow blocker or combine objects at very different depths. Reflected light, haze and indirect transport still sample the center of the sun.

## Make narrow emitters easier to find

A bright strip can contribute substantial light while occupying very little of the hemisphere. [Peters, BRDF Importance Sampling for Polygonal Lights, SIGGRAPH 2021](https://momentsingraphics.de/Siggraph2021.html) describes sampling convex lights according to their BRDF-weighted contribution. [Narkowicz and Costa, MegaLights, SIGGRAPH 2025 course](https://advances.realtimerendering.com/s2025/content/MegaLights_Stochastic_Direct_Lighting_2025.pdf) discuss light selection, wasted shadow rays and the interaction between sampling and denoising.

The [panel sampler](../src/shaders/panels.wgsl) uses a simpler distribution appropriate to static rectangles. A compute pass estimates each panel's contribution to a 4 × 4 surface tile. It retains a uniform component so every eligible light stays reachable. Three cosine rays and one ray aimed at a selected panel share the same four-link budget. A balance heuristic accounts for both ways of reaching that panel. Each ray tests full scene visibility. The selected panel and its weight fit in the existing four bytes, allowing brightness edits without tracing again.

### Experiments in After Hours

These are normalized RGB errors in percent against the same 1,024-direction solve, with identical binomial filtering of each solution. The comparison uses a reduced-density atlas. The choice of sampler used this scene for tuning. The separate narrow-emitter test uses an analytic integral.

| Proposal | 48 rays | 96 rays | 160 rays |
| --- | ---: | ---: | ---: |
| Four cosine rays with the optimized shifts and final solve | 6.02 | 4.18 | 3.31 |
| Three cosine rays and a uniformly chosen panel | 6.05 | 3.96 | 2.90 |
| Weight panels by estimated incident energy | 5.53 | 3.52 | 2.69 |
| Also test visibility to the panel center at setup | 5.50 | 3.64 | 2.79 |
| Two cosine rays and two panel rays with energy weights | 5.91 | 3.80 | 2.84 |
| **Three cosine rays, stratified panel choice and separate 2D points (selected)** | **5.42** | **3.43** | **2.64** |

The center test can miss a partly visible light. Sampling four points along the panel for visibility also cost more and gave 5.49%, 3.64% and 2.81%. The selected distribution uses four geometric quadrature points with no extra visibility rays. A rotating one-dimensional shift chooses the panel, independently of the two-dimensional pattern on it.

Chen et al. reuse intersections among probes and address the resulting visibility changes in [Spatial Multiple Importance Sampling for Real-Time Irradiance Probes](https://doi.org/10.1109/TVCG.2026.3669877) ([TVCG 2026 abstract](https://europepmc.org/article/med/41774582)). Solstice shares a proposal across a tile. Every texel traces its own connections, so moving a sample between two receivers never silently changes its visibility.

## Preserve detail when the rays agree

Smoothing the reference and the candidate equally isolates sampling error. Comparing the displayed field with the unsmoothed reference exposed a second problem. In After Hours, the binomial kernel spread light from the strips across sharp changes in irradiance. At 96 directions in the reduced-density test, the error was 8.38% on the raw solution and 17.57% after that blur.

[Rousselle, Manzi and Zwicker, 2013](https://www.cs.umd.edu/~zwicker/projectpages/RDFC-CGF13.html) estimate uncertainty by splitting Monte Carlo data into two buffers. [Schied et al., SVGF, HPG 2017](https://research.nvidia.com/labs/rtr/publication/schied2017spatiotemporal/) use local variance to guide edge-aware reconstruction. Solstice takes two disjoint subsets of the final surface gather and records their disagreement in an unused channel. The [filter](../src/shaders/filter.wgsl) uses the local average of this signal and the two individual texel estimates. It keeps the ordinary kernel in uncertain regions and gives less weight to a neighbor that differs by more than the expected noise. The same 96-direction test then measured 5.56% error.

[Pikulsky, Optimizing Spatiotemporal Variance-Guided Filtering for Modern GPU Architectures, JCGT 2026](https://jcgt.org/published/0015/01/02/paper.pdf) rearranges samples so dilated wavelet taps become contiguous. Solstice uses adjacent texels in one small surface neighborhood. A wavelet-specific permutation would add work here. The useful memory changes were to read four consecutive visibility words as a vector and keep the noise estimate in the existing half-float atlas. The progressive filter still takes four bilinear reads on open surfaces.

## Reconstruct rough reflections without blurring material detail

[Dupuy and Benyoub, HPG 2023](https://arxiv.org/abs/2306.05044) use spherical caps to sample visible GGX normals. Tokuyoshi and Eto tighten the cap in [Bounded VNDF Sampling for the Smith–GGX BRDF](https://yusuketokuyoshi.com/papers/2024/Bounded_VNDF_Sampling_for_the_Smith-GGX_BRDF.pdf) ([I3D 2024](https://doi.org/10.1145/3651291)). [The reflection shader](../src/shaders/gloss.wgsl) implements the isotropic bound and matching PDF from equations 6 and 10. It evaluates the correlated Smith term and Fresnel response and gives below-horizon samples zero weight. A separate analytic highlight accounts for sunlight.

[Tiago Sousa, idTech 8 Global Illumination, SIGGRAPH 2025 course, slide 22](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf#page=22) describes separable bilateral reconstruction using geometry and ray hit distance. Solstice filters just the stochastic reflection using two nine-tap passes, with hit distance controlling the footprint. The filter checks surface continuity, depth, normals and the comparison divider. Chrome and water keep their sharp paths. The [area-integral test](../test/reflections.mjs) checks the reflected shape of a narrow light.

### Subpixel detail in reflected surfaces

The floor grid in After Hours broke up into dark specks inside the chrome sphere during a camera move. A single reflected sample can land entirely inside a seam that takes up only a small part of the pixel. Tracing additional reflection rays for that pattern would also repeat the visibility work.

[Akenine-Möller et al., Improved Shader and Texture Level of Detail Using Ray Cones, JCGT 2021](https://jcgt.org/published/0010/01/01/) describe how surface curvature changes the spread of a ray cone. Solstice uses equation 5 with the exact inverse radius of each spherical mirror. The [material shader](../src/shaders/view.wgsl) projects the resulting width onto each floor axis and integrates the periodic smoothstep seam profile in closed form. A footprint wider than eight tiles uses the mean coverage. This approximation treats the projected footprint as a rectangle. It keeps one visibility ray per visible reflector.

The [CPU comparison](validation.md#reflections) separates the benefit of integrating the grid from the additional improvement due to curvature. The filter addresses texture sampling. Reflected silhouettes and high-frequency lighting can still alias.

## Choose what to keep across frames

[Greenberg's ORCA presentation, SIGGRAPH 2026 course](https://advances.realtimerendering.com/s2026/index.html) describes a radiance cache built entirely within a frame. That trade makes sense when little survives between frames. The gallery's single moving assembly leaves most connections unchanged. Static lights and camera moves can reuse visibility. During object motion, the GPU selects affected connections using a capsule, cylinder or box enclosing the allowed poses. The [repair test](../test/reuse.mjs) compares every stored word with a fresh trace at five poses per scene.

[Split Radiance Cascades, Freeman, Sannikov and Pitt-Francis, 2026 preprint](https://arxiv.org/abs/2607.20384) uses sparse world-space probes and hit distance to assign contributions to intervals. [Bálint et al., Forget Superresolution, Sample Adaptively, SIGGRAPH 2026](https://balint.io/fssa/) train an adaptive sampling and reconstruction pipeline. These are interesting options for open worlds or sparse screen tracing. Here the geometry fits in surface charts, each diffuse query is inspectable, and the demo can run offline without learned weights.

### Following small movements of the sun

When a cloudless sky lights a clear patch of floor, most of that illumination is unchanged by a small rotation of the sun. A fresh sample of the entire hemisphere can obscure the change we care about. The renderer can instead reuse an estimate of the previous illumination and sample the difference along the same rays.

[Nicolet et al., SIGGRAPH 2023](https://rgl.epfl.ch/publications/Nicolet2023Recursive) derive a recursive control variate in Section 3.2 for successive inverse-rendering iterations. [Shi et al., ReSTCV, SIGGRAPH 2026](https://hercier.github.io/restcv/) use correlated color estimates and sample differences in a reservoir renderer. Their coefficient in Section 5.1.5 accounts for differences in reflectance between receivers. Solstice uses a fixed receiver across time. With unchanged geometry its endpoints line up exactly, so the [implementation](renderer.md#tracking-a-moving-sun) subtracts the two radiance fields once per surface texel before the gather. No path reservoir, second trace or additional atlas is needed.

[Wang et al., Gradient-Domain ReSTIR Path Tracing, Eurographics 2026](https://research.nvidia.com/labs/rtr/publication/wang2026gradient/) estimate differences between pixels and exploit the sparsity of the gradient image. Here the difference is temporal and lives on surfaces, including ones outside the frame. A moving shadow boundary makes the two fields less similar. The following test varies the control coefficient c and the fraction α of the new estimate in the update. Both are fixed over the twelve one-degree sun changes. Every row uses 16 cached directions per change.

| c | α | The Atrium raw | The Atrium filtered | Color Study raw | Color Study filtered |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0.55 | 18.18 | 9.66 | 12.52 | 6.62 |
| 0 | 0.46 | 16.42 | 9.40 | 11.10 | 6.42 |
| 0.25 | 0.65 | 16.86 | 9.13 | 11.40 | 6.16 |
| 0.50 | 0.75 | 14.96 | 8.52 | 9.67 | 5.59 |
| **0.75** | **0.90** | **14.00** | **8.39** | **8.15** | **5.24** |
| 0.90 | 0.96 | 16.28 | 9.34 | 9.11 | 5.75 |

Each entry is normalized RGB error in percent on the last moving frame of the reduced-density test. We used these scenes for tuning. Increasing c too far made both estimates worse. The selected pair also improved the full-density filtered results from 8.42% to 7.15% in The Atrium and from 5.48% to 4.33% in Color Study. The [separate analytic fixtures](validation.md#solar-response) distinguish noise from delayed response to the sun. The gallery clamps negative radiance and rotates through a finite set of directions, so an unbiasedness result for independent samples would not carry over.

For smaller sun movements we also varied how many of the 96 stored directions to read. The following experiment uses the full-density layout and 12 azimuth changes of 0.4° each. The last two columns show the filtered error at the final change. Only the gather width and weights vary. This isolates those choices from the other differences between presets.

| Directions read | c | α | The Atrium | Color Study |
| ---: | ---: | ---: | ---: | ---: |
| 16 | 0 | 0.55 | 7.00% | 4.67% |
| 8 | 0.85 | 0.93 | 6.53% | 4.14% |
| 12 | 0.85 | 0.93 | 5.94% | 3.70% |
| 16 | 0.75 | 0.90 | 5.58% | 3.58% |

Balanced uses 12 directions in this case, saving a quarter of the lookups while keeping most of the improvement. The extra subtraction during light injection and the cost of the other passes also affect the [completed frame times](validation.md#measure-performance).

### Separating the panels from the sky

The [first brightness predictor](https://github.com/jamesyong-42/webgpu-gi/tree/1307baf) scaled the last estimate and blended in a fresh gather of 16 links. Its gain used the sum of sky and panel strengths. The assumption was that the mix of those sources is similar across the room. A point by the open end of the corridor can get most of its light from the sky. A point under a strip can get almost none.

We extended the [recursive control variate](#following-small-movements-of-the-sun) by multiplying the previous estimate **and** its corresponding gather input by the ratio of new to old panel brightness. We then sample the remaining difference. In this [derivation](renderer.md#tracking-emissive-panels) the coefficient for a sky miss differs from the one for a panel hit. In particular, sky corrections can be negative. Both paths retain their existing sample weights.

The first two error columns below measure the filtered lighting and its step-to-step change over the 12 brightness edits in After Hours at reduced density. The last two use the [independent sky test](validation.md#constant-sky-and-changing-emission). They show the largest deviation in the mean sky component and the largest spatial RMS deviation over eight cycles. All errors are percentages.

| Links | c | α | Lighting | Change | Sky mean | Sky RMS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 | First predictor | 0.25 | 6.301 | 3.748 | 20.886 | 20.914 |
| 4 | 0.95 | 1 | 6.207 | 1.777 | 0.347 | 6.124 |
| 8 | 0.95 | 0.75 | 5.574 | 1.061 | 13.229 | 13.576 |
| 8 | 0.95 | 1 | 5.615 | 1.322 | 0.132 | 3.013 |
| **8** | **0.96** | **1** | **5.582** | **1.105** | **0.133** | **3.738** |
| 8 | 0.98 | 1 | 5.558 | 0.720 | 0.273 | 7.265 |
| 12 | 0.95 | 1 | 5.520 | 1.119 | 0.067 | 2.544 |

The partial correction at α = 0.75 looked competitive in the gallery. In the two-source test it scaled part of the constant sky along with the panels. Applying the full correction fixed most of that error. At c = 0.98 the gallery changed more smoothly, but the sky varied twice as much across the receiver as at 0.96. Twelve links lowered spatial noise further. We chose eight to halve the original gather work and kept c at 0.96. These tests informed the choice of parameters.

### How much does the repair order matter?

[Schied, Peters and Dachsbacher, HPG 2018](https://momentsingraphics.de/HPG2018.html) sample temporal changes in shading to adapt how much history the renderer keeps. [Junkins et al., HPG 2026](https://research.nvidia.com/labs/rtr/publication/junkins2026compatibility/) measure temporal covariance alongside image error. These papers point to a problem with repeated samples. A lighting estimate can change very little from frame to frame simply because the renderer kept using the same rays.

In a 96-ray cache, Solstice groups four-ray batches into four pools of six batches each. During motion a receiver can average stable paths within a pool. Processing batches in memory order reuses almost the same average for six frames. [Interleaving the pools](../src/motion.js) changes the average on the next frame and needs no additional traces. This makes the [temporal noise estimate](renderer.md#reconstructing-the-surface-field) more useful for identifying edges.

The following experiment varies the order and the reconstruction independently, keeping the weight on each new estimate at 34%. Each cell is the filtered RGB error in percent on the **last moving frame** of the [reduced-density motion test](validation.md#accuracy-during-edits). The camera and display pipeline are excluded.

| Pool order | Reconstruction during motion | The Atrium | Color Study | After Hours |
| --- | --- | ---: | ---: | ---: |
| Sequential | Fixed | 10.99 | 7.33 | 18.91 |
| Sequential | Temporal noise estimate | 15.27 | 10.05 | 14.32 |
| Interleaved | Fixed | 8.72 | 6.09 | 18.15 |
| Interleaved | Temporal noise estimate | **6.88** | **4.57** | **7.30** |

The adaptive filter alone made two of the three scenes worse. After interleaving, it improved all three. The sequential control visits batches 0 through 23 in order. The fixed control omits the history variance update in [bounce](../src/shaders/cache.wgsl) and keeps the ordinary spatial kernel during motion. Both controls retain the same stationary solver, barrier tests and ray counts.

Continuing to use the pools after the last pose also matters. Switching back to consecutive samples immediately gave errors of 13.23%, 8.79% and 13.16% seven frames later. Keeping the pools until the last repair reduced those errors to 6.15%, 3.68% and 5.94%, respectively. The final two full sweeps use all the directions in either case.

One way to make a cache look steady is to leave it unchanged. That would miss real changes in indirect light. The [continuous edit test](validation.md#continuous-edits) solves a separate reference for every step of a move. It measures both the lighting error and the error in the change from one step to the next. Subtracting the change in the reference keeps a correctly moving shadow from counting as noise.

### How much history should a moving object keep?

We replayed the same 12 steps of object motion in Color Study at reduced density with interleaving and the noise estimate enabled. We varied only the weight α on fresh light. Both error columns are percentages of the reference RMS in linear RGB, after reconstruction. For comparison, the original gallery measured 7.85% lighting error and 3.07% change error. At 34% the new solver followed the average lighting more closely but varied too much between frames.

| Fresh light | Lighting error | Change error | Mean age in updates |
| ---: | ---: | ---: | ---: |
| 34% | 4.40 | 3.54 | 1.94 |
| 26% | 4.09 | 2.82 | 2.85 |
| **20%** | **3.91** | **2.27** | **4.00** |
| 16% | 3.83 | 1.93 | 5.25 |
| 12% | 3.77 | 1.56 | 7.33 |

Mean age is the theoretical value (1 − α) / α for an uninterrupted exponential average. It describes how heavily old inputs weigh in the blend. Recursive bounces, changing visibility and the finite test length all affect the actual delay. At 20% the nominal mean age matches one rotation through the four pools. Reducing the weight to 12% saved another 0.14 percentage points of lighting error here, at the cost of more than three additional updates of mean age.

### Following a moving shadow

The fixed weight of 20% in [this intermediate version](https://github.com/jamesyong-42/webgpu-gi/tree/f51c57d) gave an encouraging result on Color Study. A [moving shutter](validation.md#moving-shutter) exposed a problem. After twelve steps the shutter fully obscured the light. The surface still received 24.75% of its unoccluded illumination.

We also tried storing the contribution of each four-ray batch. On a repair, we added the difference between the current and stored contributions to the running mean over the entire table, then updated that entry. The arithmetic resembles the estimator in [Defazio, Bach and Lacoste-Julien, Section 2, NeurIPS 2014](https://proceedings.neurips.cc/paper_files/paper/2014/file/937964195d6fb3a55cd7cc578165f058-Paper.pdf#page=2). We used radiance in place of gradients and cycled through batches deterministically. This cut the number of lookups to four. At a 20% blend, Color Study's change error fell from 2.27% to 1.48%.

The shutter oscillates once every 24 steps, exactly one pass through the table. A revisited batch can see the same light it saw last cycle while the other entries describe entirely different poses. By the second cycle the table produced nearly half the open illumination both when fully closed and when fully open. We dropped this approach. It also required an extra 13.6 MiB in the Balanced Atrium.

[Tatzgern et al., HPG 2024, slides 23–24](https://www.highperformancegraphics.org/slides24/hpg24_oscgi.pdf#page=23) accumulate light in surface coordinates so a camera move needs no reprojection of that field. [Schied et al., HPG 2018](https://momentsingraphics.de/HPG2018.html) adapt the blend by reevaluating a subset of samples with matched random numbers. Our moving-object path cycles through different directions. Its estimate of change contains sampling noise. We use agreement within a surface tile to decide when to reduce history.

Each texel in a 4 × 4 tile computes the difference between the fresh estimate and its previous light. The shader compares the squared length of the mean difference with the mean squared length. The ratio is one for identical nonzero changes and 1/16 for an isolated outlier. The [local blend](renderer.md#diffuse-feedback) also checks whether each change aligns with the mean. A texel can replace up to 95% of its history in one step. Each texel still blends only its own light. The statistic can miss a shadow that moves across just one or two texels.

We used the shutter as a stress test while tuning. Each row lists a complete configuration. The first two columns measure normalized per-texel RMS error for the fast and slow cycles. The remaining columns measure the worst endpoint of the two fast cycles as a percentage of the exact open mean. The ideal endpoints are 0% and 100%.

| Motion blend | Fast error | Slow error | Closed | Reopened |
| --- | ---: | ---: | ---: | ---: |
| Fixed 34% | 37.45% | 21.28% | 8.13% | 91.33% |
| Fixed 20% | 49.09% | 17.88% | 24.75% | 76.49% |
| Tile agreement, 20–92% | 31.98% | 17.37% | 1.66% | 92.48% |
| **Tile agreement and alignment, 16–95%** | **26.45%** | **15.51%** | 2.19% | **94.63%** |

The agreement-only variant used a smooth transition from 0.25 to 0.65 for the ratio. With the additional per-texel alignment check we could start responding sooner, from 0.08 to 0.42. This configuration kept more residual light at closure than the agreement-only version. We selected it because both speeds showed lower errors across the entire cycle, and reopening recovered more of the light.

### Reducing work during object motion

The [two motion passes](renderer.md#diffuse-feedback) reuse the repair queue to communicate changes within a tile. Once the last visibility job has read the queue, its storage can hold four floats per texel. This let us split the variable-length gather from the tile reduction without allocating another buffer.

We tested two gather widths at 48 directions per texel. Each error pair in the table gives the lighting error and the error in frame-to-frame change over the same [twelve object edits](validation.md#continuous-edits) at reduced density. The shorter gather makes the result noisier. Lowering the minimum blend from 16% to 14% compensated for some of that noise.

| Scene | 24 links, 16% | 16 links, 16% | 16 links, 14% | Motion passes, 24 → 16 links |
| --- | ---: | ---: | ---: | ---: |
| The Atrium | 8.27% / 2.80% | 8.25% / 3.17% | 8.22% / 2.89% | 131.02 → 99.58 ms |
| Color Study | 4.87% / 1.71% | 4.98% / 1.99% | 4.94% / 1.76% | 37.05 → 33.89 ms |
| After Hours | 8.24% / 2.46% | 8.17% / 2.97% | 8.13% / 2.66% | 183.45 → 121.29 ms |

The last column isolates the cost of gather width in two prototypes with a fixed width and a 16% minimum blend. It gives the median sum of the two pass times on SwiftShader at Performance density, over 15 alternating measurements after four warmups. We accepted the slightly higher change error in Performance. Balanced and High retain the wider gather. The released shader selects the width at runtime. See the [paired measurements](validation.md#measure-performance) for complete frames.

### When a wall comes into view

What happens to a patch of wall while the camera cannot see it? [Hong et al., SIGGRAPH 2026](https://research.nvidia.com/labs/rtr/publication/hong2026multilayer/) store path samples at multiple depths. Depth ranges and a set of active domains let the renderer retain useful samples behind an occluder. Solstice already keeps the diffuse lighting of that wall in its surface atlas. The camera needs only the correct surface coordinates to retrieve it. A view-dependent highlight can still change. The [display pass](../src/shaders/post.wgsl) checks each history tap against the projected surface plane, rejects stale color and shortens history on reflective objects. The [moving camera test](validation.md#camera-motion-and-disocclusion) counts trails in newly revealed pixels.

Spatial reuse has a related problem. A nearby point can see a different set of lights. [Junkins et al., HPG 2026](https://research.nvidia.com/labs/rtr/publication/junkins2026compatibility/) rank candidate neighbors using position and normal compatibility. [Hedstrom et al., Eurographics 2026](https://research.nvidia.com/labs/rtr/publication/hedstrom2026stochastic/) use stochastic pairwise multiple importance sampling to draw from a large set of useful candidates. Both methods operate on reservoirs of weighted path samples. Solstice stores packed hit coordinates and a few flags per direction. It cannot recover the required path weights from those coordinates. The [reflection filter](../src/shaders/gloss.wgsl) instead combines already shaded samples using depth, normal, object identity and reflected distance. That reconstruction can blur a narrow highlight.

### Learned light transport

[Xu et al., SIGGRAPH 2026](https://research.nvidia.com/labs/rtr/publication/xu2026generalizable/) use a transformer to encode scene points and attention over nearby features to answer light queries. They train on 13,900 procedural interiors. A comparison in this gallery would need to include encoding time after scene changes, weight storage and inference for every shaded point. For three small scenes we can afford to store explicit connections and validate their energy directly against [independent paths](validation.md#independent-path-tracing).

[Ren et al., OctaOctree, SIGGRAPH Asia 2026](https://jieruijerry.github.io/octaoctree/) give fine spatial levels and coarse spatial levels different roles when storing directional radiance. An octahedral map at a coarse octree node can share angular detail across many nearby points. Their scene-specific representation is attractive for glossy objects in a static interior. The moving chrome sphere in After Hours changes where a reflected ray lands. Solstice traces that ray from the current surface on every shading update and looks up the diffuse field at the new hit.

[Attimont, Subr and Soler, Gaussian Light Transport, SIGGRAPH Asia 2026](https://patrick-attimont.com/projects/gaussian-light-transport/) fit an explicit mixture over position, direction, normal and material parameters by minimizing the rendering equation residual. A fitted solution can be compact and quick to evaluate. For an editable gallery, the comparison would also have to include updating the fit after a light or geometry change. Solstice stores the visibility graph independently of emitted energy so a light slider can reuse that work immediately.

The [Lumen comparison](lumen.md) describes the production renderer. The measurements here concern the supplied scenes and WebGPU implementation. The papers and production renderers use different scenes, hardware, representations and objectives.

## Avoid redundant bounding boxes

[Ylitie, Karras and Laine, HPG 2017](https://research.nvidia.com/publication/2017-07_efficient-incoherent-ray-traversal-gpus-through-compressed-wide-bvhs) convert a binary bounding volume hierarchy to a wide one by dynamic programming. [Barbier and Paulin, Computer Graphics Forum 2025](https://wbrbr.org/publications/FusedCollapsing/) integrate collapse into GPU construction. [Bauer and Li, SIGGRAPH 2026 Talks](https://www.yiningkarlli.com/projects/hybridbvh.html) partition complex production scenes by instancing and geometry type. [Liao et al., CoPaCT, December 2026 preprint](https://arxiv.org/abs/2612.34975) explore prefetching inside traversal hardware. WebGPU exposes no control over such a prefetcher.

The gallery has small trees of analytic primitives and its WGSL traversal tests one box at a time. The useful question here is whether testing a particular interior box saves enough visits to justify the test itself. The [builder](../src/geometry.js) first constructs a binary tree with a surface-area heuristic and then runs a dynamic program that permits any number of children. It can remove a node when the ancestor already rejects most of the same rays. The result still uses full-precision bounds and the original depth-first leaf order.

The [CPU test](../test/geometry.test.js) enumerates all 256 subsets of interior boxes on a small tree. The [GPU comparison](validation.md#traversal) counts actual box visits in the gallery and checks that the two trees return identical light paths. The cost model makes a decision once at load time. Motion refits the chosen ranges, so a large pose change can make the choice less efficient.
