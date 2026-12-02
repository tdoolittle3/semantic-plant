# plant — semantic plant

Type text; a 3D plant grows from the **embeddings** of what you write.
Related thoughts extend and thicken the same limbs, new topics sprout, sprouts
that become related grow into each other. Hover any part to see the text that
grew it and which signals shaped it. Design: [DESIGN.md](DESIGN.md).

## Deploy

Every merge to `main` runs the tests, builds the image, smoke-tests it and
publishes `ghcr.io/tdoolittle3/semantic-plant:{latest,sha-<12>}`. The home
server runs it through the `home-automation` repo, whose `stacks/plant`
compose pins the image by digest (Renovate opens the bump PR).

## Run (dev)

```sh
npm install
npm start            # http://localhost:8774/   (first start downloads the model, ~35 MB)
npm test
```

- `/?plant=<name>` — one pot per name (default `main`), stored in `data/plants/<name>.jsonl`.
- Profile picker (top right) regrows the same text with other "genetics"; or `&profile=wild`.
- `&strangeness=0.9` — widen every trait range.
- Static sample (no state): `/?tree=/samples/stream.tree.json&profile=wild`.

Env: `PORT` (8774), `PLANT_DATA` (`./data`), `PLANT_MODEL` (`Xenova/bge-small-en-v1.5`), `PLANT_MODEL_CACHE`.

## Layout

| Path | What |
|---|---|
| `server.mjs` | static UI + API (`/api/health`, `/api/profiles`, `/api/plant/:id`, `…/preview`, `…/chunks`, `…/profile`) |
| `semantics/` | embedder (transformers.js), frozen calibration (axes, PCA, percentiles), growth-action choice, sprout soil placement, JSONL store |
| `engine/` | pure JS, shared by server tests and browser: `chunk.mjs` (commit rule), `profile.mjs` (signals → traits + trace), `grow.mjs` (traits → geometry) |
| `profiles/*.json` | the tunable text → plant mapping (see DESIGN §4b) |
| `web/` | `scene.mjs` (three.js: pot, sway, growth animation, ghost preview, picking), `app.mjs` (typing, preview, commits, hover card) |
| `probe/` | the original research probe + `RESULTS.md` |

Stored per segment: text, action/links, signals, embedding, calibration hash, and
for sprouts their soil spot `soil: [x, z]` (placed from embeddings, DESIGN §2 "Pot") —
never resolved traits, so changing a profile or the calibration regrows from the same data.
Pots from before soil placement are placed on load from their stored embeddings (not rewritten).
