// Signals → profile → traits, with a trace (stacks/plant/DESIGN.md §4b).
// Pure JS. The growth engine reads ONLY the traits this module resolves.

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));

// Curves map a weighted sum x (roughly -1..1) to t in 0..1.
export const CURVES = {
  linear: (x) => clamp((x + 1) / 2),
  smoothstep: (x) => { const t = clamp((x + 1) / 2); return t * t * (3 - 2 * t); },
  sigmoid: (x) => 1 / (1 + Math.exp(-2.5 * x)),
  step: (x) => (x > 0 ? 1 : 0),
  // Gentle S-curve that never clips: use for unbounded signals like PCA components.
  soft: (x) => 0.5 + 0.5 * Math.tanh(0.8 * x),
};

const HEDGES = /\b(maybe|perhaps|probably|might|think|guess|kind of|sort of|possibly|not sure|i suppose)\b/gi;

// Every signal a profile may reference. Embedding-derived ones come stored with
// the segment (seg.signals); text statistics are derived here from the text.
export const SIGNALS = {
  valence: "positive ↔ negative tone (anchor axis, -1..1)",
  energy: "calm ↔ excited (anchor axis, -1..1)",
  pc1: "frozen PCA component 1 of the embedding (~unit std)",
  pc2: "PCA 2", pc3: "PCA 3", pc4: "PCA 4", pc5: "PCA 5", pc6: "PCA 6", pc7: "PCA 7", pc8: "PCA 8",
  parentSim: "cosine similarity to the parent chunk (0..1)",
  novelty: "1 - parentSim, scaled to -1..1",
  words: "chunk length, (words - 10) / 10, -1..1",
  question: "1 if the chunk ends with ?, else -1",
  exclaim: "1 if the chunk ends with !, else -1",
  hedge: "hedging words (maybe, I think…), 0 → -1, 2+ → 1",
  one: "constant 1 (use for a fixed bias)",
};

export function signalsOf(seg) {
  const s = { ...(seg.signals || {}) };
  // Back-compat with probe output that predates `signals`.
  if (s.valence == null && seg.valence != null) s.valence = seg.valence;
  if (s.energy == null && seg.energy != null) s.energy = seg.energy;
  if (seg.pos3 && s.pc1 == null) [s.pc1, s.pc2, s.pc3] = seg.pos3;
  if (s.parentSim == null) s.parentSim = seg.parentSim ?? null;
  const text = seg.text || "";
  const punct = seg.punct ?? (text.trim().match(/[.!?;]$/) || [""])[0];
  const words = seg.words ?? text.split(/\s+/).filter(Boolean).length;
  s.novelty = s.parentSim == null ? 0 : clamp(1 - s.parentSim, 0, 1) * 4 - 1; // typical sims 0.5–1 → spread
  s.words = clamp((words - 10) / 10, -1, 1);
  s.question = punct === "?" ? 1 : -1;
  s.exclaim = punct === "!" ? 1 : -1;
  s.hedge = clamp(((text.match(HEDGES) || []).length) - 1, -1, 1);
  s.one = 1;
  for (const k of Object.keys(SIGNALS)) if (s[k] == null || Number.isNaN(s[k])) s[k] = 0;
  return s;
}

export function resolveTrait(name, def, signals, strangeness = 0.5) {
  let x = def.bias ?? 0;
  const inputs = [];
  for (const inp of def.inputs || []) {
    const v = signals[inp.signal] ?? 0;
    x += v * inp.weight;
    inputs.push({ signal: inp.signal, value: +v.toFixed(3), weight: inp.weight, contrib: +(v * inp.weight).toFixed(3) });
  }
  const curve = CURVES[def.curve || "linear"];
  if (!curve) throw new Error(`trait ${name}: unknown curve ${def.curve}`);
  const t = curve(x);
  let [lo, hi] = def.range;
  if (def.widen !== false) {
    // Strangeness widens every range around its midpoint (0.5 = as written).
    const mid = (lo + hi) / 2, half = ((hi - lo) / 2) * (0.5 + strangeness);
    lo = mid - half; hi = mid + half;
    if (def.limit) { lo = Math.max(lo, def.limit[0]); hi = Math.min(hi, def.limit[1]); }
  }
  let value = lo + t * (hi - lo);
  if (def.round) value = Math.round(value);
  return { value: +value.toFixed(4), x: +x.toFixed(3), t: +t.toFixed(3), inputs, scope: def.scope || "segment" };
}

export function validateProfile(p) {
  const errs = [];
  if (!p || typeof p !== "object") return ["profile is not an object"];
  if (!p.id) errs.push("missing id");
  if (!p.traits || typeof p.traits !== "object") errs.push("missing traits");
  for (const [name, d] of Object.entries(p.traits || {})) {
    if (!Array.isArray(d.range) || d.range.length !== 2) errs.push(`${name}: range must be [lo, hi]`);
    if (d.curve && !CURVES[d.curve]) errs.push(`${name}: unknown curve ${d.curve}`);
    if (d.scope && !["sprout", "segment"].includes(d.scope)) errs.push(`${name}: scope must be sprout|segment`);
    for (const i of d.inputs || []) if (!(i.signal in SIGNALS)) errs.push(`${name}: unknown signal ${i.signal}`);
  }
  return errs;
}

// Resolve every segment. Sprout-scope traits ("species genome") come from the
// chunk that founded the sprout; segment-scope traits from the chunk itself.
export function resolveAll(segments, profile, { strangeness } = {}) {
  const errs = validateProfile(profile);
  if (errs.length) throw new Error(`invalid profile: ${errs.join("; ")}`);
  const S = strangeness ?? profile.strangeness ?? 0.5;
  const defs = Object.entries(profile.traits);
  const species = new Map(); // sprout id → { traits, trace, founder }
  const out = new Map();
  for (const seg of segments) {
    const sig = signalsOf(seg);
    if (!species.has(seg.sprout)) {
      const traits = {}, trace = {};
      for (const [name, d] of defs) if (d.scope === "sprout") {
        const r = resolveTrait(name, d, sig, S);
        traits[name] = r.value; trace[name] = r;
      }
      species.set(seg.sprout, { traits, trace, founder: seg.id });
    }
    const sp = species.get(seg.sprout);
    const traits = { ...sp.traits }, trace = { ...sp.trace };
    for (const [name, d] of defs) if (d.scope !== "sprout") {
      const r = resolveTrait(name, d, sig, S);
      traits[name] = r.value; trace[name] = r;
    }
    out.set(seg.id, { traits, trace, signals: sig, speciesFounder: sp.founder });
  }
  return { bySeg: out, species, strangeness: S, profile: { id: profile.id, version: profile.version } };
}

// Human-readable one-liner for a trace entry.
export function explain(name, r) {
  const parts = r.inputs.filter((i) => i.signal !== "one" || i.weight).map((i) => `${i.signal} ${i.value}×${i.weight}`);
  return `${name} ${+r.value.toFixed(2)} ← ${parts.join(" + ") || "constant"}${r.scope === "sprout" ? " (species)" : ""}`;
}
