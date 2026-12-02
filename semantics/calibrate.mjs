// Frozen calibration: anchor axes, PCA projection, percentile normalisation,
// and the pairwise-similarity distribution the action thresholds are taken from.
// Fitted once from semantics/corpus.mjs with a given embedding model; the
// result is deterministic, and its hash is stored with every segment.
import { createHash } from "node:crypto";
import { ANCHORS, LABELLED } from "./corpus.mjs";

export const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mean = (vs) => vs[0].map((_, i) => vs.reduce((s, v) => s + v[i], 0) / vs.length);
const norm = (a) => { const n = Math.sqrt(dot(a, a)) || 1; return a.map((v) => v / n); };
export const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
export const rankOf = (sorted, v) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; sorted[m] < v ? (lo = m + 1) : (hi = m); } return lo / sorted.length; };

export const PCA_DIMS = 8;

// Top-k principal components of the centred corpus (power iteration + deflation).
export function fitPCA(vs, k = PCA_DIMS) {
  const mu = mean(vs);
  const X = vs.map((v) => sub(v, mu));
  const comps = [];
  for (let c = 0; c < k; c++) {
    let w = norm(mu.map((_, i) => Math.sin(i * 12.9898 + c * 78.233)));
    for (let it = 0; it < 200; it++) {
      const nw = new Array(w.length).fill(0);
      for (const x of X) { const s = dot(x, w); for (let i = 0; i < x.length; i++) nw[i] += s * x[i]; }
      for (const p of comps) { const s = dot(nw, p); for (let i = 0; i < nw.length; i++) nw[i] -= s * p[i]; }
      w = norm(nw);
    }
    // Deterministic sign: largest-magnitude coordinate positive.
    let big = 0; for (let i = 1; i < w.length; i++) if (Math.abs(w[i]) > Math.abs(w[big])) big = i;
    if (w[big] < 0) w = w.map((x) => -x);
    comps.push(w);
  }
  const sd = comps.map((p) => Math.sqrt(X.reduce((s, x) => s + dot(x, p) ** 2, 0) / X.length) || 1);
  return { mu, comps, sd };
}

export function corpusTexts() {
  return [...Object.values(ANCHORS).flatMap((a) => [...a.pos, ...a.neg]), ...LABELLED.map((r) => r[0])];
}

// embed: async (texts: string[]) => number[][] (L2-normalised)
export async function buildCalibration(embed, modelName) {
  const axes = {};
  for (const [name, { pos, neg }] of Object.entries(ANCHORS)) {
    axes[name] = norm(sub(mean(await embed(pos)), mean(await embed(neg))));
  }
  const texts = corpusTexts();
  const rv = await embed(texts);
  const pairs = [];
  for (let i = 0; i < rv.length; i++) for (let j = i + 1; j < rv.length; j++) pairs.push(dot(rv[i], rv[j]));
  pairs.sort((a, b) => a - b);
  const pca = fitPCA(rv);
  const refAxis = Object.fromEntries(Object.entries(axes).map(([k, ax]) => [k, rv.map((v) => dot(v, ax)).sort((a, b) => a - b)]));
  const hash = createHash("sha256").update(JSON.stringify({ modelName, texts, ANCHORS })).digest("hex").slice(0, 12);
  return { modelName, hash, axes, pca, pairs, refAxis, dims: rv[0].length };
}

// Per-chunk signals from its embedding (DESIGN §4b layer 1).
export function signalsFromVec(cal, v, parentVec = null) {
  const s = {};
  for (const [k, ax] of Object.entries(cal.axes)) s[k] = +(2 * rankOf(cal.refAxis[k], dot(v, ax)) - 1).toFixed(3);
  const { mu, comps, sd } = cal.pca;
  const c = v.map((x, i) => x - mu[i]);
  comps.forEach((p, k) => { s[`pc${k + 1}`] = +(dot(c, p) / sd[k]).toFixed(3); });
  s.parentSim = parentVec ? +dot(v, parentVec).toFixed(3) : null;
  return s;
}

// Percentile thresholds → cosine values, from the profile's `actions`.
export function thresholds(cal, actions) {
  return {
    thicken: pct(cal.pairs, actions.thicken),
    related: pct(cal.pairs, actions.related),
    bridge: pct(cal.pairs, actions.bridge),
    // Ratio, not a percentile: bridge when the other sprout matches ≥ bridgeTie × the home sprout.
    bridgeTie: actions.bridgeTie ?? 2,
    bridgeTieMin: pct(cal.pairs, actions.bridgeTieMin ?? actions.bridge),
    maxSprouts: actions.maxSprouts ?? 50,
  };
}
