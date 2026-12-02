# Semantic plant — design (draft, nothing built yet)

An experiment in mapping meaning into 3D space. A blank page holds a 3D pot of
soil and a text input. What you type grows plants: each chunk of text becomes a
piece of growth, its position and look derived from a text embedding plus a
small LLM read of it. Hovering any part shows the text that grew it.

Style follows the world app's vibe mode (`stacks/world`): swept tubes, gentle
shader sway, low-poly soft lighting. Hermes is **not** involved in v1.

## 1. Pipeline

```
keystrokes ──debounce 150ms──> /api/embed (running text)  ──> tip sways toward it (provisional)
chunk commit ──> /api/embed (chunk) ──> growth action + embedding traits ──> segment grows (pale)
             └─> /api/read (LLM JSON) ──"snibbly is thinking…"──> segment "ripens" (colour, thorns, flowers, re-parent)
```

- Server: thin Node service, calls LiteLLM on snibbly directly (embedding model +
  a small fast chat model, NOT coder-30b — too slow for interactive use).
- Client: three.js page; all geometry is deterministic code, the LLM never writes geometry.

### Chunk commit rule
A chunk commits on any of: sentence punctuation (`.` `!` `?` `;`), Enter, or
~20 words without punctuation. Within a chunk, each word adds a path control
point; the delta between consecutive running embeddings bends the tube slightly
(word-level detail without whole-plant lurching).

## 2. Growth actions

Each committed chunk is compared (cosine) to all existing segments. Thresholds
are **percentiles of this plant's own pairwise similarity history**, not fixed
numbers (raw cosine scales differ per embedding model); the probe calibrates them.

| Relation to existing growth | Action |
|---|---|
| Near-repeat of a branch | **Thicken** — growth ring on that branch, girth propagates to the root |
| Continues a branch's tip | **Extend** that tip |
| Related to mid-branch, but new | **Branch** — side shoot from the closest point |
| Unrelated to everything | **Sprout** — new stem from the soil |
| Strongly related to a *different* sprout than its own | **Bridge** — the sprout's tip turns toward that plant and fuses into it as a smooth limb, joined at both ends |

Modifiers on top of the action: `?` → tendril, `!` → flower bud, LLM-flagged
strong emotion → glow, strongly negative → thorn cluster / dead twig.
Separate sprouts merge over time as topics connect; tips that grow within
touching distance also fuse at a knot.

### Pot
Wide, shallow planter bowl; capacity **~50 sprouts**. Sprout soil position =
(x, z) of the frozen topic projection, nudged apart for minimum spacing, so
related topics come up near each other. When full, a new topic becomes a low
branch on the nearest plant.

## 3. Plant-likeness rules (always on)

1. Pipe model: stem cross-section ≈ sum of its children's → trunks thicken as the plant gets busy.
2. Secondary growth: older segments slowly gain girth and rougher bark.
3. Branch order: children shorter and thinner, leaving the parent at 20–70°.
4. Phyllotaxis: successive branches rotate ~137.5° around the parent (no columns).
5. Apical dominance: the most recently fed tip leads; unfed tips go dormant → bud / leaf cluster.
6. Weak upward tropism; an anti-stem cone forbids heading downward within radius R
   of a stem's base. Self-crossing is otherwise allowed. Soft crowding pushes growth toward open space.

## 4. Traits (alien dials, constrained by §3)

Embedding → traits via **anchor axes**: ~20 example sentences per pole; axis =
mean(pole A) − mean(pole B); score = dot product, normalised by percentiles over
a frozen reference corpus. Later: distil the LLM into per-trait linear heads
(LLM labels ~2k sentences offline → ridge regression → runtime is just dot products).

| Trait | Driver | Source |
|---|---|---|
| Heading | frozen 3D projection of the topic | embedding |
| Turn angle at joint | semantic distance from parent chunk | embedding |
| Droop ↔ upright, hue, brightness | positive ↔ negative, calm ↔ excited | axes |
| Thorns (density, length, curl) | hostile / negative | axis |
| Bark smooth ↔ gnarled | simple ↔ complex | axis + text stats |
| Curl / spiral | abstract ↔ concrete | axis |
| Growth length, sway speed | energy | axis |
| Thickness wobble | uncertainty / hedging | axis + text stats |
| Leaf density, shape, size | positive ↔ negative, warm ↔ cold | axes |
| Tendril / flower / glow | question, exclamation, strong emotion | text stats + LLM |
| Cross-section, translucency, emissive tips | strangeness dial | global knob |

LLM JSON per chunk (small, fixed schema), e.g.
`{"label":"worry about work","valence":-0.4,"energy":0.6,"emotion":"anxious","flower":false}`.
The **label** is also embedded: a cleaner topic vector used to re-parent the
segment when it ripens.

## 5. Stability and storage

- Projections are frozen: seeded projection / once-fitted PCA, versioned anchor sets, versioned normalisation.
- One JSON (or JSONL) per plant. Per segment: id, chunk text, LLM label + JSON,
  traits, action, parent id, sprout id, timestamp, model + axis versions.
  Embeddings are cached but recomputable; layout is seeded so a reload regrows identically.
- Changing the embedding model or axes = regrow from stored text.

## 6. UI

- Blank background, pot centred, orbit camera, text input bottom.
- States: typing (bud swells, tip sways) → committed (pale segment grows ~3 s) →
  "🌱 snibbly is thinking…" label + pulse → ripened.
- Hover segment → card: chunk text, label, top traits ("valence −0.6 → thorns, rust leaves").
  Click limb → highlight every chunk on that branch.
- Rendering: tubes merged into few meshes (+ segment-id attribute for picking) to keep 50 plants / few-thousand segments fast.

## 7. Plan

1. **Probe** (no UI, script only):
   1. Is an embedding model available via LiteLLM/llama-swap on snibbly? If not, add a small one.
   2. Anchor axes: do valence/energy scores track ~40 hand-labelled sentences?
   3. Small chat model: valid JSON consistently? latency?
   4. Action mix on ~3 paragraphs of real-ish writing: believable split (mostly extend/branch, some thicken, rare sprout/bridge)?
   5. One static render of the resulting tree: plant-like but strange?
2. Growth engine (pure JS module, testable headless) + static render.
3. Server + live UI + storage.
4. Container on ladybird (port next to world's 8770/8772), ansible role, Kuma monitor.

## Later

Hermes MCP/skill (feed Hermes memory into a plant), branch-summary fruit,
seasons/time-lapse/pruning, compost (dropped negative leaves feed new sprouts),
export a plant as a world asset.
