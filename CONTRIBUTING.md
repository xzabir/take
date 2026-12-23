# Contributing

Take is small on purpose: a readable estimator in `src/core/`, no
runtime dependencies, and a lab that runs off the same code the
library exports. Contributions that keep it that way are very
welcome. Contributions that add a framework or a model download will
get a polite no — the readability is the feature.

## Running it

```sh
npm install
npm run dev        # the lab, locally
npm test           # the test suite, synthetic ground truth, no fixtures
npm run typecheck  # strict, over src + lab + tests + examples + bench
npm run lint
npm run build      # library into dist/
npm run build:demo # lab page into dist-demo/ (what Pages deploys)
```

Node 20+ for development (CI runs Node 22). The library itself has no
runtime dependencies and runs in any modern browser.

## The ground-truth rule

Estimator changes live or die on synthetic frames with known shifts.
That is how the tests work, and how the accuracy table in the README
was produced: analytic texture shifted by an exact amount, so nobody
has to argue about what the truth was.

So, for any change to the estimator in `src/core/`:

1. Add or update a test in `test/` that would fail without your
   change. Known camera path in (via `generateSyntheticShot`),
   estimate out, tolerance stated. If the case is a failure mode
   (flat frame, subject winning the vote, move beyond the search
   radius), the test should assert the honest behaviour — low
   confidence, saturated estimate — not pretend it works.
2. Run `npm test`. All of it, not just your test. The pooled median
   means a tweak that helps one case can quietly hurt another.
3. If accuracy changes, update the numbers in the README table and
   `docs/method.md` in the same commit, and say how you measured.
   Numbers without a method are marketing.

Real footage is welcome as a sanity check — describe the shot (lens,
frame rate, what the move was) in the PR — but do not commit footage
to the repo. Takes are heavy and `.gitignore` already keeps video
files out. Link or describe; the synthetic test is the evidence.

## What makes a good change here

- **Honesty over cleverness.** If a frame cannot be measured, the
  right output is low confidence, not a plausible invention. Several
  roadmap items (drift anchoring, rolling-shutter skew, lens
  breathing) are exactly this kind of work: measure a thing that is
  currently leaking into the estimate, and report it as itself.
- **Sign convention is load-bearing.** The path is camera
  displacement: `+x` camera right, `+y` camera down, roll clockwise.
  Content displacement is negated once, at accumulation;
  `estimateFrameMotion` is the documented exception. It is written
  down in the README, the method notes, and the Blender guide, and
  people have exports that depend on it. Do not flip it. If you think
  it is wrong, open an issue and argue; do not sneak it into a
  refactor.
- **Export shapes are an interface.** Other people's scripts read
  the CSV header `frame,time,x,y,dx,dy,rotation,scale,confidence`
  and the JSON path shape. Adding a column is a discussion; renaming
  or reordering one is a breaking change and needs a changelog entry
  saying so.
- **Keep the lab honest.** It analyses at 320px wide, reports pixels
  at that width, and plots the recovered path against synthetic
  truth with the recovery error showing. If you change any of that,
  the page must still say what it did. Footage stays on the user's
  machine — no uploads, no analytics, no exceptions.

## Style

Match the file you are editing. The estimator is commented where a
decision needs defending (why median, why flat blocks are dropped,
why LK is weighted double) and terse where the code says
it itself. New comments should explain a _why_ a future reader would
otherwise have to reverse-engineer — especially anywhere a constant
(32px search radius, 1.25px agreement band, confidence weights) encodes a
trade-off. If you change a constant, the comment explaining it
changes in the same commit.

Docs are written like camera-assistant notes: plain, specific, and
willing to say "this breaks, here is when". Keep that voice. No
superlatives, no "blazing fast", no accuracy claim without the
measurement behind it.

## Pull requests

Small and single-purpose beats large and thorough. Say what the
change does, how you tested it, and — for estimator work — the
before/after numbers on the synthetic cases. Update `CHANGELOG.md`
under Unreleased if a user would notice.

Bug reports: the most useful thing you can attach is a synthetic
reproduction (frame size, true shift, what came out) or a precise
description of the shot that broke it — resolution tracked at, frame
rate, lens if known, what the camera actually did, what the path
said. "It felt wrong" is a fine starting point; help turn it into a
case someone can run.
