# Method notes

How Take estimates a move, what the numbers mean, and where the
method breaks. Written for the person who has to decide whether to
trust a path on a real shot — not as a sales pitch.

## The estimator, step by step

Everything below is `estimateMotion` / `estimateFrameMotion` in
[`src/core/tracker.ts`](../src/core/tracker.ts), over the estimators in
`blockmatch.ts`, `lucas-kanade.ts`, and `homography.ts`. There is no
second, secret stage.

**Conventions first, because everything hangs on them.** A frame is
grayscale, one float per pixel, 0..1, row-major. The returned path is
camera displacement relative to frame 0: `+x` camera right, `+y`
camera down, `rotation` roll in radians clockwise as seen by the
viewer, `scale` the size ratio against frame 0. The estimators
measure image content, which moves the opposite way; the negation
happens once, at accumulation. `estimateFrameMotion` exposes the raw
content displacement (`dx`/`dy`) — negate it if you accumulate your
own path. Its `rotation` is already camera roll.

**1. Grayscale and pyramid.** Frames are converted once to 0..255
luminance internally, where the error thresholds read as familiar
grey levels, then built into a Gaussian pyramid (5-tap binomial
reduce, up to 5 levels, stopping before the smaller dimension drops
below ~32px). Coarse levels are what make a fast move findable: a
24px shift is a 3px shift three levels up.

**2. Block matching.** Blocks (16px by default) are searched
coarse-to-fine: exhaustive at the top of the pyramid, then a small
refinement window at each finer level around the propagated estimate,
out to a 32px search radius at full resolution by default. Cost is
mean absolute difference. Flat blocks — standard deviation under the
floor — are skipped: sky, fog, a black frame match anywhere, and a
vote from a block that cannot see anything is worse than no vote.
Matches whose error is too high are dropped outright; a block that
matches nothing well was probably occluded, and its best match is a
coincidence. Surviving matches get parabolic sub-pixel refinement.

**3. Lucas-Kanade.** Shi-Tomasi corners in the previous frame are
tracked pyramidal LK (15px windows, Gauss-Newton to a hundredth of a
pixel), seeded with the block estimate when block matching is
confident, so corners refine rather than search. Tracks that leave
the frame, sit on an edge where motion is unobservable, or land with
high patch error are reported lost, not guessed.

**4. Pooling.** Every displacement vector from both methods goes into
one pool. The per-axis median decides which vectors are the
background; vectors within 1.25px of it are the agreeing set. For the
value itself: when block matching and LK agree within 2px, their
estimates are averaged with LK weighted double (corners are the more
precise instrument; block matches carry a small parabolic bias). When
they disagree outright, the more confident one wins alone. The median
is the robustness story: it tolerates just under half the vectors
moving differently — an actor crossing, traffic, water, trees in
wind — before it follows them. A mean would be dragged by every one
of those.

**5. Roll and push-in.** When at least 12 LK tracks agree, a RANSAC
homography is fit over their correspondences. If at least half are
inliers and the implied per-frame roll and scale are inside sanity
bounds (|roll| < 0.2rad, scale 0.8–1.25), the sample carries that
rotation and scale; otherwise it reports 0 and 1. A wild homography
from near-degenerate corners must not bend the path, and a push-in
with no corners to measure it from is reported as nothing, honestly.

**6. Confidence.** Per step: the estimators' own confidences (inlier
agreement × match quality, with support scaling for LK), scaled by
how much of the pool agreed and by whether the two methods agreed
with each other. Read it as "how much of the frame agreed, and how
well", not as a probability. Above ~0.8, trust the step. 0.5–0.8, the
shape is probably right and the exact pixels are negotiable. Below
0.5, look at the frame yourself before keying anything. 0 means
nothing was trackable and the position was held — "nothing moved"
and "nothing to measure" are different statements, and the export
does not confuse them.

**7. Accumulation.** The path is the running sum of per-frame steps,
content displacement negated into camera displacement, roll summed,
scale multiplied. Each frame is measured against its neighbour, never
against frame 0, so a subject that slowly takes over the frame does
not break the track — but small consistent biases do add up. See
"Drift" below.

## What the synthetic tests do and do not prove

The accuracy numbers in the README come from `generateSyntheticShot`:
a textured scene sampled with bilinear interpolation at fractional
offsets, so fractional-pixel ground truth is real, not assumed.
Measured: integer shifts exact, sub-pixel shifts 0.039px RMS per
step, a 40-frame handheld path at 160×90 recovered at 0.095px path
RMS (0.021px per step), 60 frames at 320×240 at 0.15px path RMS. The
known weak case is a steady sub-pixel pan, biased roughly 0.05px per
step.

It does not prove anything about:

- **Parallax.** A real camera move is not a translation of the whole
  image. Near objects move more than far ones. The pooled estimate
  lands somewhere in the depth range that dominates the frame,
  weighted by texture, not by what the shot is about. On a dolly past
  foreground pillars, expect the path to breathe as pillars enter and
  leave.
- **Motion blur.** A blurred frame matches its neighbour worse and
  less precisely, and the blur direction biases the match. Fast
  handheld at 180° shutter is the worst case.
- **Compression.** Block artefacts are texture that moves with the
  codec's decisions, not the camera's. At low bitrates this is a
  real, if usually sub-pixel, pull.
- **Exposure and focus changes.** Auto-exposure ramps and focus pulls
  change pixel values everywhere at once. Mean-absolute-difference
  tolerates a global brightness shift better than squared error
  would, but a hard exposure step mid-take will cost confidence, and
  breathing will read as scale change the estimator cannot separate
  from a push-in.

Treat the synthetic numbers as a floor on error, not a promise.

## Failure modes, in order of how often they bite

**The subject wins the vote.** If one moving thing covers more than
half the textured blocks and corners — a face filling frame, a
tracking shot locked to a car — the median follows it. The path then
describes the subject's motion, not the camera's. Sometimes that is
exactly the track you want. Just know which one you got: check
whether the path looks like the camera move or like its opposite.

**Moves beyond the search radius.** 32px per frame at analysis
resolution by default. At 320 wide that is 10% of frame width per
frame — a whip pan crosses it easily, and the pyramid does not save
you past the radius. The estimate does not fail loudly; it saturates
short of the truth. If a take contains a whip, track that section at
higher resolution, raise `searchRadius`, split the take at the whip
and re-anchor, or throw those frames away. Do not key them.

**Low texture.** Fog, night exteriors, soft backgrounds, a wall. Flat
blocks are dropped, corners are absent, the vote shrinks, confidence
falls. Below a handful of vectors there is no estimate worth having,
and the frame reports confidence 0 with the position held.
Interpolate across short gaps by hand; a long gap means the shot
needs a different method.

**Roll and zoom without corners.** Rotation and scale come only from
the homography fit over LK tracks. A smooth, cornerless shot that
rolls will report rotation 0 — the translation estimate still reads
the centre's motion, so the path is not corrupted, just missing the
roll. If confidence sags while the picture is clearly moving, suspect
scale the corners could not support.

**Rolling shutter.** Not modelled. On a fast pan each row was
exposed at a different time, so the frame is sheared and no single
shift is true. Take reports the pooled estimate of the sheared field,
which is roughly the shift at mid-frame. The path will look like a
slightly softened version of the move, and the jello in the plate
stays in the plate. Nothing in the export warns you this happened;
if the camera is known for slow readout and the pan is fast, assume
it did.

**Lens behaviour.** Not modelled. Focus breathing is a scale change
locked to the focus pull; distortion makes the same physical move
measure differently at the edges than at centre. Both leak into the
estimate as small biases. If you need breathing numbers, shoot a
chart and measure scale directly — that is a different tool.

**Drift.** Accumulation means a consistent 0.05px/frame bias — the
steady sub-pixel pan case — is 3px after a minute at 24fps. Biases
come from parallax settling, compression, and slow constant drift
itself. For long takes, anchor: pick frames where the camera is
known to be back at a reference framing and distribute the
discrepancy, or accept the wander as part of the hand. For shots
under ~15 seconds this is noise next to the move itself.

## Choosing analysis resolution

Track at about 320px wide unless you have a reason not to.

- The search radius is in pixels, so resolution sets the fastest
  measurable move as a fraction of frame width: at 320 wide, 32px is
  10% of frame per frame; at 960 wide it is 3.3%, and fast pans
  saturate sooner in shot terms, not later. Counter-intuitive, but
  the cap is in pixels.
- Cost grows roughly with area. The lab analyses at 320×180; the
  tracker tests run at 160×90 and 320×240. Full-res tracking buys a
  slower path your eye cannot tell apart.
- The path records the `width`/`height` it was measured at. Whatever
  you choose, write it down next to the export. A path without its
  reference width is a number without units.

## Smoothing, and when not to

`smoothPath` is two-band. The slow move (the pan the operator meant)
and the tremor (the hand they couldn't help) live at different
frequencies, so `amount` smooths the slow band while
`preserveJitter` puts a fraction of the high-frequency band back on
top. `preserveJitter: 1` keeps the hand at full strength while the
slow wander is taken out; `0` removes both.

The test is `computeStats`: `jitterRMS` is how much wobble there is
above a smoothed copy of the path, and `dominantFrequency` is where
it lives. If that number is the performance, keep it. If the shot was
on sticks and jitterRMS is 0.3px, that is measurement noise and
smoothing is honest. What smoothing cannot do is tell estimation
noise from a real correction at the same frequency — nobody's can.
