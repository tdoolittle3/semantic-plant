# Probe results — 2026-12-01 (Windows desktop, Node 24, CPU, q8 ONNX)

Run: `npm install && node probe.mjs` (models download to `.cache/` on first run).

## Embedding models

| | all-MiniLM-L6-v2 | bge-small-en-v1.5 |
|---|---|---|
| Load | 5.5 s | 7.2 s |
| Embed, single chunk | 4.5 ms | 5.1 ms |
| Dims | 384 | 384 |
| Valence axis vs 40 hand labels (r / rho) | 0.78 / 0.74 | **0.86 / 0.83** |
| Energy axis vs hand labels (r / rho) | 0.76 / 0.74 | **0.83 / 0.85** |
| Action mix, 27-chunk stream | sprout 6, extend 11, branch 5, thicken 5, bridge 2 | sprout 4, extend 12, branch 10, thicken 1, bridge 1 |

bge's tree matches the topics: sprouts = garden / work-server / mountain trip /
forest book; the "forest… under the soil" sentence bridged garden ↔ forest.
MiniLM split "work is stressful" from "server crashed" and lumped dog, mountains
and forest under the garden.

## Tone classifiers (same 40 sentences)

| | valence r / rho | energy r / rho | load | per sentence |
|---|---|---|---|---|
| distilbert sst-2 | 0.68 / 0.73 | — | 12 s | 17 ms |
| roberta go_emotions | 0.83 / 0.83 | 0.46 / 0.44 | 29 s | 9.6 ms |

## Conclusions

- **Use bge-small + anchor axes.** As good as or better than both classifiers on
  valence, much better on energy, no extra model. Classifiers dropped for v1.
- Live-typing latency is a non-issue (~5 ms per embed on CPU).
- Percentile calibration against a frozen reference corpus works.
- Tuning to do in the engine:
  - thicken threshold (p99.8) too strict for bge: only "I'm tired / really tired" thickened; "basil is getting bushy" (cos 0.78) just missed.
  - raw axis scores on a stream are small (±0.2) → normalise to percentiles of the reference corpus before mapping to traits.
  - the 20-word split cut "…under the soil." into a fragment → prefer splitting at the nearest comma.
- Not yet done: static render of the tree (probe step 4) — `out/bge.tree.json` is the input for it.

## Update — growth engine + first render

- Probe now writes frozen-PCA `pos3`, percentile-normalised valence/energy, `parentSim`,
  words, punctuation; long sentences split at a comma; thicken p99.5, bridge p95.
  Mix: sprout 5, extend 11, branch 7, thicken 4, bridge 1.
- `engine/grow.mjs` (pure JS, 8 node tests) + `web/` viewer render the stream as five
  plant-like sprouts: garden plants green with flowers on "!" lines, the server/work
  plant olive with thorns, a tendril on the "?" line, one bridge arc (garden ↔ forest).
- Sample tree committed at `samples/stream.tree.json`; `npm run dev` → http://localhost:8799/ (hover shows source text).

## Update — profiles (DESIGN §4b)

- Probe emits `signals` {valence, energy, pc1…pc8, parentSim}; action percentiles read from `profiles/default.json`.
- `engine/profile.mjs` resolves signals → traits with a per-trait trace; species (sprout-scope) traits
  use a non-clipping `soft` curve so PCA values spread instead of saturating.
- `?profile=default` = garden-like, subtle species differences; `?profile=wild` = same text, distinct
  alien species per sprout (colour families, lobed corkscrew stems, glowing tips). 14 tests pass.
