# Semantic plant — design (draft, nothing built yet)

An experiment in mapping meaning into 3D space. A blank page holds a 3D pot of
soil and a text input. What you type is embedded as you type, and the
**relations between your text chunks** grow a plant-like structure that evolves:
related thoughts extend and thicken the same limbs, new topics sprout, and
sprouts that become related grow into each other. Hovering any part shows the
text that grew it.

**v1 is an embedding project — no LLM.** Everything runs inside the plant
container: a small text-embedding model (plus, if the probe favours it, a small
emotion classifier) via transformers.js. No dependency on snibbly; the same
text always grows the same plant. An LLM is an optional later layer (§8).

Style follows the world app's vibe mode (`stacks/world`): swept tubes, gentle
shader sway, low-poly soft lighting. Hermes is not involved in v1.

## 1. Pipeline

```
keystrokes ──debounce ~150ms──> embed(running chunk text) ──> growing tip sways toward it (provisional)
chunk commit ──> embed(chunk) ──> compare to all segments ──> growth action + traits ──> segment grows (~3 s)
```

- Server: thin Node service holding the plant state and the models
  (`@huggingface/transformers`, ONNX, CPU). Embedding a chunk ≈ milliseconds.
- Client: three.js page. All geometry is deterministic code.
- Comparisons are brute-force cosine over all segments (few thousand × 384
  dims ≈ 1 ms) — no vector DB needed.

### Chunk commit rule
A chunk commits on any of: sentence punctuation (`.` `!` `?` `;`), Enter, or
~20 words without punctuation. Within a chunk, each word adds a path control
point; the delta between consecutive running embeddings bends the tube slightly
(word-level detail without whole-plant lurching).

## 2. Growth actions

Each committed chunk is compared (cosine) to all existing segments. Thresholds
are **percentiles of this plant's own pairwise similarity history**, not fixed
numbers (raw cosine scales differ per model); the probe calibrates them.

| Relation to existing growth | Action |
|---|---|
| Near-repeat of a branch | **Thicken** — growth ring on that branch, girth propagates to the root |
| Continues a branch's tip | **Extend** that tip |
| Related to mid-branch, but new | **Branch** — side shoot from the closest point |
| Unrelated to everything | **Sprout** — new stem from the soil |
| Strongly related to a *different* sprout than its own | **Bridge** — the sprout's tip turns toward that plant and fuses into it as a smooth limb, joined at both ends |

Implemented (`semantics/actions.mjs`, thresholds in `profile.actions`, percentiles of the
frozen reference-corpus pairwise cosine): best match < `related` (p0.70) → sprout;
≥ `thicken` (p0.995) → thicken; else extend/branch on the best-matching segment.
Bridge: each other sprout's affinity = its best-matching segment; the most similar
sprout not yet joined to ours bridges if it is a strong match (≥ `bridge`, p0.95) **or**
the chunk is about as close to it as to its own plant (≥ `bridgeTie` (0.9) × home
affinity and ≥ `bridgeTieMin`, p0.85) — a sentence that joins two topics. One bridge per
sprout pair. (v3 profiles; v2 used related p0.85 and strong-only bridges, which gave
8 sprouts from 10 short chunks and no bridges on the showcase texts.)

Modifiers on top of the action: `?` → tendril, `!` → flower bud, strong
emotion score → glow, strongly negative → thorn cluster / dead twig.
Separate sprouts merge over time as topics connect; tips that grow within
touching distance also fuse at a knot.

### Pot
Wide, shallow planter bowl; capacity **~50 sprouts**. When full, a new topic
becomes a low branch on the nearest plant.

Sprout soil position (`semantics/placement.mjs`, computed server-side at commit
and for `/preview`, stored on the sprout segment as `soil: [x, z]`):
- The first sprout of a pot goes in the centre (0, 0).
- Each later sprout solves an incremental MDS / trilateration: minimise
  Σ wᵢ (|p − pᵢ| − Dᵢ)² over p inside the usable soil (0.82 × `potRadius`), with every
  existing sprout **fixed** (never moved), plus a steep penalty inside `minSproutGap`.
  Dᵢ comes from the cosine between the two founding chunks: its percentile among
  reference-corpus pairs, rescaled against the sprout cut — a founder that only just
  missed joining sprout i wants to stand `minSproutGap` away, a founder as unlike it
  as the least similar reference pairs a full usable radius away. wᵢ = 1/Dᵢ², so close
  relatives dominate. Search: a ring around the most similar sprout (starting at the
  chunk's PCA heading angle, which breaks symmetry deterministically) plus a grid
  over the soil, then a pattern search. Same history → same layout.
- The engine only reads `seg.soil`; it never sees embeddings. Without `soil` (static
  samples, data that predates placement) it falls back to the PCA-heading placement.
- Pots stored before placement existed: on load the store places their sprouts in
  growth order from the stored embeddings (in memory only, marked `soilDerived`; the
  JSONL stays append-only). Deterministic, so every load gives the same layout; new
  sprouts committed afterwards are stored with `soil` and placed around them.
  Stored `soil` is never recomputed, so later algorithm changes cannot move old sprouts.

## 3. Plant-likeness rules (always on)

1. Pipe model: stem cross-section ≈ sum of its children's → trunks thicken as the plant gets busy.
2. Secondary growth: older segments slowly gain girth and rougher bark.
3. Branch order: children shorter and thinner, leaving the parent at 20–70°.
4. Phyllotaxis: successive branches rotate ~137.5° around the parent (no columns).
5. Apical dominance: the most recently fed tip leads; unfed tips go dormant → bud / leaf cluster.
6. Weak upward tropism; an anti-stem cone forbids heading downward within radius R
   of a stem's base. Self-crossing is otherwise allowed. Soft crowding pushes growth toward open space.
7. Rendering: every stem tube gets a rounded end cap at both ends, so a joint where
   one segment ends and the next starts reads as one continuous limb (open tube ends
   showed the background through the joint as white seams).

## 4. Traits (alien dials, constrained by §3)

Two candidate sources for tone-like traits; **the probe picks per trait**:

- **Anchor axes** (SemAxis-style): ~20 example sentences per pole;
  axis = mean(pole A) − mean(pole B); score = dot product, normalised by
  percentiles over a frozen reference corpus. Tunable by editing sentences.
- **Pretrained classifier** (sentiment / GoEmotions-style, ONNX via transformers.js):
  usually more accurate on tone; fixed label set.

| Trait | Driver | Source |
|---|---|---|
| Heading | frozen 3D projection of the chunk embedding | embedding |
| Turn angle at joint | semantic distance from parent chunk | embedding |
| Droop ↔ upright, hue, brightness | positive ↔ negative, calm ↔ excited | axis / classifier |
| Thorns (density, length, curl) | hostile / negative | axis / classifier |
| Bark smooth ↔ gnarled | simple ↔ complex | axis + text stats |
| Curl / spiral | abstract ↔ concrete | axis |
| Growth length, sway speed | energy | axis / classifier |
| Thickness wobble | uncertainty / hedging | axis + text stats |
| Leaf density, shape, size | positive ↔ negative, warm ↔ cold | axes |
| Tendril / flower / glow | question, exclamation, emotion strength | text stats + classifier |
| Cross-section, translucency, emissive tips | strangeness dial | global knob |

Hover label without an LLM: KeyBERT-style — the words/phrases in the chunk whose
embeddings are closest to the chunk's own embedding.

## 4b. Tunable mapping: signals → profile → traits (with a trace)

Goal: how text shapes the plant must be **swappable and inspectable** — eventually
editable in a UI so other people can tune "their" plant and then feed it text.
So the text→plant link is three explicit layers, never hard-coded in the engine:

1. **Signals** (per chunk, computed once, stored): numbers derived from text only.
   `valence`, `energy`, other anchor axes, `pc1…pc8` (frozen PCA components — more
   dimensions = more variety), `parentSim`, `novelty`, `words`, `punct`, hedge count…
   Signals are model-dependent and versioned with the embedding model + axis set.
2. **Profile** (JSON, versioned, swappable): declares, for every plant **trait**,
   which signals drive it and how. Each mapping entry:
   ```json
   { "trait": "leafShape", "scope": "sprout",
     "inputs": [{ "signal": "pc4", "weight": 1.0 }, { "signal": "valence", "weight": -0.4 }],
     "curve": "smoothstep", "range": [0.0, 1.0] }
   ```
   plus the rule constants (§3: pipe exponent, tropism, branch angles, thresholds)
   and the action thresholds (§2). A profile is the whole "genetic code" of a plant style.
3. **Traits** (engine input): the engine only ever reads resolved traits, never
   raw signals. Same text + different profile → a different-looking plant.

**Trace.** Resolving a profile also records, per segment and trait, the value and
each input's contribution (`leafShape 0.71 = pc4 0.9×1.0 + valence 0.45×−0.4 → smoothstep`).
Stored alongside the segment; the hover card can show "why does this look like
this", and a future tuning UI can show which slider moved what.

**Scopes = uniqueness.** Two levels of traits:
- **Sprout scope ("species genome")** — resolved once from a sprout's founding
  chunk: leaf shape, phyllotaxis angle, base branch angle, internode length,
  cross-section, palette hue offset, curl handedness, glow colour. Every plant in the
  pot becomes its own species, and different texts give different species.
  Optional colour species traits (engine treats a missing one as 0): `speciesSat`,
  `speciesLight` (shift the whole plant's saturation / lightness) and `bark` (0..1,
  mixes the stem toward woody brown; leaves stay green). The `default` profile (v3)
  uses them with a species hue of 70–175 (yellow-green → blue-green) so plants in one
  pot read as different species; `wild` leaves them out and stays the alien palette.
- **Segment scope** — modulates within the species per chunk: droop, thorns, colour
  shift, leaf density, flowers, wobble.
With 8+ PCA components feeding sprout-scope traits, two texts rarely produce the
same species; the strangeness dial widens every range at once.

**Regrow, don't migrate.** Changing the profile never edits stored data: segments
keep text + signals, and the plant is re-resolved and regrown from them. A plant
file records which profile (id + version) it was grown with; "try this plant
with another profile" is just a regrow.

Later UI (not v1): profile picker, sliders on mapping weights/ranges, a
"species preview" from sample text, export/share a profile as JSON.

## 5. Stability and storage

- Projections are frozen: seeded random projection or PCA fitted once on a
  reference corpus and saved (not refit as data grows — that would move existing
  branches). UMAP only if fitted once and frozen.
- One JSONL per plant. Per segment: id, chunk text, keywords, traits, action,
  parent id, sprout id, timestamp, model + axis versions. Embeddings cached but
  recomputable; layout is seeded so a reload regrows identically.
- Changing the embedding model or axes = regrow from stored text.

## 6. UI

- Blank background, pot centred, orbit camera, text input bottom.
- States: typing (bud swells, tip sways toward the running embedding) →
  committed (segment grows ~3 s, action named briefly: "branch", "bridge"…).
- Hover segment → card: chunk text, keywords, top traits, action.
  Click limb → highlight every chunk on that branch.
- Rendering: tubes merged into few meshes (+ segment-id attribute for picking)
  to keep 50 plants / few-thousand segments fast.

## 7. Plan

1. **Probe** (`stacks/plant/probe`, script only, no UI):
   1. Embedding model loads and runs on CPU in Node; latency per chunk.
   2. Tone: anchor axes vs pretrained classifier against ~40 hand-labelled sentences.
   3. Action mix on a few paragraphs of real-ish writing: believable split
      (mostly extend/branch, some thicken, rare sprout/bridge)?
   4. One static render of the resulting tree: plant-like but strange?
2. Growth engine (pure JS module, testable headless) + static render. ✅
3. **Signals / profile / traits split (§4b)** ✅ — `engine/profile.mjs`, `profiles/default.json` + `wild.json`, trace in hover card. Before the live server: default profile
   JSON reproducing today's look, trace per segment in the hover card, sprout-scope
   species traits fed by pc1…pc8. Cheap now, painful once data is stored.
4. Server + live UI + storage (stores signals + profile id, never resolved traits). ✅ — `server.mjs`, `semantics/`, `web/app.mjs` + `scene.mjs`; live ghost preview while typing.
5. Container on ladybird (port next to world's 8770/8772), ansible role, Kuma monitor.

## 8. Later

LLM layer (optional): branch-summary "fruit", better labels, sarcasm-aware
tone, with a "snibbly is thinking…" state. Hermes MCP/skill (feed Hermes memory
into a plant). Seasons / time-lapse / pruning, compost, export a plant as a
world asset.
