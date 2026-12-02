// Semantic plant probe (stacks/plant/DESIGN.md §7 step 1).
//   1. embedding models load + run on CPU in Node; latency
//   2. tone: anchor axes vs pretrained classifiers vs hand labels
//   3. growth-action mix on a real-ish writing stream
// Writes out/<model>.tree.json for a later static render.
//
//   node probe.mjs            (all embedding models)
//   node probe.mjs minilm     (one)
import { pipeline, env } from "@huggingface/transformers";
import { mkdirSync, writeFileSync } from "node:fs";
import { ANCHORS, LABELLED, STREAM } from "./data.mjs";
import { readFileSync } from "node:fs";

// Action thresholds (percentiles) live in the profile, not here.
const PROFILE = JSON.parse(readFileSync(new URL("../profiles/default.json", import.meta.url), "utf8"));

env.cacheDir = new URL("./.cache/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const EMBED_MODELS = {
  minilm: "Xenova/all-MiniLM-L6-v2",
  bge: "Xenova/bge-small-en-v1.5",
};
const SENTIMENT_MODEL = "Xenova/distilbert-base-uncased-finetuned-sst-2-english";
const EMOTION_MODEL = "SamLowe/roberta-base-go_emotions-onnx";

// Rough valence / arousal per GoEmotions label (hand-set, -1..1).
const EMO_VA = {
  admiration: [0.7, 0.3], amusement: [0.8, 0.5], anger: [-0.8, 0.8], annoyance: [-0.6, 0.5],
  approval: [0.5, 0.1], caring: [0.6, 0.1], confusion: [-0.3, 0.3], curiosity: [0.3, 0.4],
  desire: [0.5, 0.6], disappointment: [-0.6, -0.2], disapproval: [-0.5, 0.2], disgust: [-0.8, 0.5],
  embarrassment: [-0.5, 0.4], excitement: [0.8, 0.9], fear: [-0.8, 0.7], gratitude: [0.8, 0.1],
  grief: [-0.9, -0.3], joy: [0.9, 0.6], love: [0.9, 0.4], nervousness: [-0.5, 0.6],
  optimism: [0.7, 0.3], pride: [0.7, 0.4], realization: [0.1, 0.2], relief: [0.6, -0.4],
  remorse: [-0.6, -0.1], sadness: [-0.8, -0.5], surprise: [0.2, 0.8], neutral: [0, -0.3],
};

const STOP = new Set(("a an the and or but if so to of in on at for with from by is are was were be been am i me my we our you your he she it its they them this that these those " +
  "have has had do does did not no just very really maybe still about into out up down over again then than too also every some more most much like would could should will can").split(" "));

// ---------- math ----------
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mean = (vs) => vs[0].map((_, i) => vs.reduce((s, v) => s + v[i], 0) / vs.length);
const norm = (a) => { const n = Math.sqrt(dot(a, a)) || 1; return a.map((v) => v / n); };
const pearson = (x, y) => {
  const mx = x.reduce((a, b) => a + b) / x.length, my = y.reduce((a, b) => a + b) / y.length;
  let n = 0, dx = 0, dy = 0;
  for (let i = 0; i < x.length; i++) { n += (x[i] - mx) * (y[i] - my); dx += (x[i] - mx) ** 2; dy += (y[i] - my) ** 2; }
  return n / Math.sqrt(dx * dy);
};
const ranks = (x) => { const idx = x.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]); const r = []; idx.forEach(([, i], k) => (r[i] = k)); return r; };
const spearman = (x, y) => pearson(ranks(x), ranks(y));
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
const rankOf = (sorted, v) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; sorted[m] < v ? (lo = m + 1) : (hi = m); } return lo / sorted.length; };
const f2 = (v) => (v >= 0 ? " " : "") + v.toFixed(2);

// Frozen 3D projection: top-3 principal components of the (centred) reference
// corpus, via power iteration with deflation. Fitted ONCE, never refit on user text.
function fitPCA(vs, k = 3) {
  const mu = mean(vs);
  const X = vs.map((v) => sub(v, mu));
  const comps = [];
  for (let c = 0; c < k; c++) {
    let w = mu.map((_, i) => Math.sin(i * 12.9898 + c * 78.233)); // deterministic start
    for (let it = 0; it < 200; it++) {
      const nw = new Array(w.length).fill(0);
      for (const x of X) { const s = dot(x, w); for (let i = 0; i < x.length; i++) nw[i] += s * x[i]; }
      for (const p of comps) { const s = dot(nw, p); for (let i = 0; i < nw.length; i++) nw[i] -= s * p[i]; }
      w = norm(nw);
    }
    comps.push(w);
  }
  const proj = (v) => comps.map((p) => dot(sub(v, mu), p));
  const sd = comps.map((_, c) => Math.sqrt(X.reduce((s, x) => s + dot(x, comps[c]) ** 2, 0) / X.length));
  return { proj: (v) => proj(v).map((x, c) => x / sd[c]) }; // ~unit std per axis
}
// Map a raw axis score to -1..1 by its percentile rank in the reference corpus.
const pctNorm = (sortedRef, v) => 2 * rankOf(sortedRef, v) - 1;

// ---------- chunking (DESIGN §1 commit rule) ----------
function chunk(text, maxWords = 20) {
  const out = [];
  for (const line of text.split(/\n+/).map((l) => l.trim()).filter(Boolean)) {
    for (const sent of line.match(/[^.!?;]+[.!?;]?/g) || []) {
      const words = sent.trim().split(/\s+/).filter(Boolean);
      // Long sentence: split at the last comma before maxWords (if not too early), else hard split.
      let rest = words;
      while (rest.length > maxWords) {
        let cut = maxWords;
        for (let k = maxWords - 1; k >= 6; k--) if (/,$/.test(rest[k - 1])) { cut = k; break; }
        out.push(rest.slice(0, cut).join(" "));
        rest = rest.slice(cut);
      }
      if (rest.length) out.push(rest.join(" "));
    }
  }
  return out.filter((c) => c.replace(/[^a-z]/gi, "").length > 1);
}

async function embedder(model) {
  const t0 = performance.now();
  const fe = await pipeline("feature-extraction", model, { dtype: "q8" });
  const loadMs = performance.now() - t0;
  const embed = async (texts) => {
    const out = await fe(texts, { pooling: "mean", normalize: true });
    return out.tolist();
  };
  return { embed, loadMs };
}

// ---------- 2. tone ----------
async function toneEval(embed, label) {
  const axes = {};
  for (const [name, { pos, neg }] of Object.entries(ANCHORS)) {
    axes[name] = norm(sub(mean(await embed(pos)), mean(await embed(neg))));
  }
  const vecs = await embed(LABELLED.map((r) => r[0]));
  const val = vecs.map((v) => dot(v, axes.valence));
  const eng = vecs.map((v) => dot(v, axes.energy));
  const yv = LABELLED.map((r) => r[1]), ye = LABELLED.map((r) => r[2]);
  console.log(`  [${label}] anchor axes   valence  r=${f2(pearson(val, yv))} rho=${f2(spearman(val, yv))}   energy  r=${f2(pearson(eng, ye))} rho=${f2(spearman(eng, ye))}`);
  return axes;
}

async function classifierTone() {
  const yv = LABELLED.map((r) => r[1]), ye = LABELLED.map((r) => r[2]);
  const texts = LABELLED.map((r) => r[0]);
  try {
    const t0 = performance.now();
    const clf = await pipeline("text-classification", SENTIMENT_MODEL, { dtype: "q8" });
    const t1 = performance.now();
    const res = [];
    for (const t of texts) res.push((await clf(t))[0]);
    const ms = (performance.now() - t1) / texts.length;
    const v = res.map((r) => (r.label === "POSITIVE" ? r.score : -r.score));
    console.log(`  [sst-2 classifier] valence  r=${f2(pearson(v, yv))} rho=${f2(spearman(v, yv))}   (load ${(t1 - t0).toFixed(0)} ms, ${ms.toFixed(1)} ms/sentence; no energy output)`);
  } catch (e) { console.log(`  [sst-2 classifier] FAILED: ${e.message}`); }
  try {
    const t0 = performance.now();
    const clf = await pipeline("text-classification", EMOTION_MODEL, { dtype: "q8" });
    const t1 = performance.now();
    const v = [], a = [], top = [];
    for (const t of texts) {
      const scores = await clf(t, { top_k: null });
      let sv = 0, sa = 0, tot = 0;
      for (const { label, score } of scores) { const [ev, ea] = EMO_VA[label] || [0, 0]; sv += ev * score; sa += ea * score; tot += score; }
      v.push(sv / tot); a.push(sa / tot); top.push(scores[0].label);
    }
    const ms = (performance.now() - t1) / texts.length;
    console.log(`  [go_emotions classifier] valence  r=${f2(pearson(v, yv))} rho=${f2(spearman(v, yv))}   energy  r=${f2(pearson(a, ye))} rho=${f2(spearman(a, ye))}   (load ${(t1 - t0).toFixed(0)} ms, ${ms.toFixed(1)} ms/sentence)`);
    console.log(`     sample top labels: ${texts.slice(0, 6).map((t, i) => `"${t.slice(0, 28)}…"→${top[i]}`).join(", ")}`);
  } catch (e) { console.log(`  [go_emotions classifier] FAILED: ${e.message}`); }
}

// ---------- 3. growth actions ----------
async function grow(embed, label, axes) {
  // Frozen calibration: pairwise cosine distribution over a reference corpus.
  const ref = [...Object.values(ANCHORS).flatMap((a) => [...a.pos, ...a.neg]), ...LABELLED.map((r) => r[0])];
  const rv = await embed(ref);
  const pairs = [];
  for (let i = 0; i < rv.length; i++) for (let j = i + 1; j < rv.length; j++) pairs.push(dot(rv[i], rv[j]));
  pairs.sort((a, b) => a - b);
  const A = PROFILE.actions;
  const T = { thicken: pct(pairs, A.thicken), related: pct(pairs, A.related), bridge: pct(pairs, A.bridge) };
  console.log(`  [${label}] reference pairwise cosine: p50=${f2(pct(pairs, 0.5))} p85=${f2(T.related)} p95=${f2(T.bridge)} p99.5=${f2(T.thicken)}`);

  const pca = fitPCA(rv, 8);
  const refVal = rv.map((v) => dot(v, axes.valence)).sort((a, b) => a - b);
  const refEng = rv.map((v) => dot(v, axes.energy)).sort((a, b) => a - b);

  const chunks = chunk(STREAM);
  const t0 = performance.now();
  const vecs = await embed(chunks);
  const embMs = (performance.now() - t0) / chunks.length;

  const segs = []; // {id, text, sprout, parent, children, action, best, pctl, bridgeTo}
  const counts = { sprout: 0, extend: 0, branch: 0, thicken: 0, bridge: 0 };
  let sprouts = 0;
  const bridged = new Set();
  for (let i = 0; i < chunks.length; i++) {
    const v = vecs[i];
    let best = -1, s = -2;
    segs.forEach((g, k) => { const c = dot(v, vecs[g.vi]); if (c > s) { s = c; best = k; } });
    const seg = { id: i, vi: i, text: chunks[i], children: [], best: s, pctl: best < 0 ? 0 : rankOf(pairs, s), thick: 1 };
    if (best < 0 || s < T.related) {
      seg.action = "sprout"; seg.sprout = sprouts++; seg.parent = null;
    } else if (s >= T.thicken) {
      seg.action = "thicken"; seg.sprout = segs[best].sprout; seg.parent = best; segs[best].thick++;
    } else {
      seg.parent = best; seg.sprout = segs[best].sprout;
      seg.action = segs[best].children.length === 0 ? "extend" : "branch";
      segs[best].children.push(i);
    }
    // Bridge: strong match on a different sprout than the one we attached to.
    let bs = -2, bk = -1;
    segs.forEach((g, k) => { if (g.sprout !== seg.sprout) { const c = dot(v, vecs[g.vi]); if (c > bs) { bs = c; bk = k; } } });
    const key = [seg.sprout, bk >= 0 ? segs[bk].sprout : -1].sort().join("-");
    if (bk >= 0 && bs >= T.bridge && !bridged.has(key)) { seg.bridgeTo = bk; bridged.add(key); counts.bridge++; }
    seg.valence = pctNorm(refVal, dot(v, axes.valence));
    seg.energy = pctNorm(refEng, dot(v, axes.energy));
    const pcs = pca.proj(v);
    seg.signals = {
      valence: +seg.valence.toFixed(3), energy: +seg.energy.toFixed(3),
      ...Object.fromEntries(pcs.map((x, k) => [`pc${k + 1}`, +x.toFixed(3)])),
      parentSim: seg.parent != null ? +dot(v, vecs[segs[seg.parent].vi]).toFixed(3) : null,
    };
    seg.words = chunks[i].split(/\s+/).length;
    seg.punct = (chunks[i].match(/[.!?;]$/) || [""])[0];
    counts[seg.action]++;
    segs.push(seg);
  }

  console.log(`  [${label}] ${chunks.length} chunks, ${embMs.toFixed(1)} ms/chunk embed (batched)`);
  for (const g of segs) {
    const par = g.parent == null ? "  -" : String(g.parent).padStart(3);
    const br = g.bridgeTo != null ? `  ⇄ bridge→#${g.bridgeTo} (sprout ${segs[g.bridgeTo].sprout})` : "";
    console.log(`   #${String(g.id).padStart(2)} ${g.action.padEnd(7)} sprout ${String(g.sprout).padStart(2)} parent ${par}  cos ${f2(g.best)} p${(g.pctl * 100).toFixed(0).padStart(3)}  val ${f2(g.valence)}  "${g.text.slice(0, 60)}"${br}`);
  }
  console.log(`  [${label}] action mix: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(", ")}  (sprouts total ${sprouts})`);
  return { model: label, embedModel: EMBED_MODELS[label], profileActions: A, thresholds: T, segments: segs.map(({ vi, children, best, pctl, thick, valence, energy, ...g }) => g) };
}

// ---------- main ----------
const pick = process.argv[2];
const models = Object.entries(EMBED_MODELS).filter(([k]) => !pick || k === pick);
mkdirSync(new URL("./out/", import.meta.url), { recursive: true });

for (const [key, model] of models) {
  console.log(`\n=== embedding model ${key} (${model}) ===`);
  const { embed, loadMs } = await embedder(model);
  const t0 = performance.now(); await embed(["warm up"]);
  const t1 = performance.now(); await embed(["The basil is already sprouting new leaves!"]);
  console.log(`  load ${loadMs.toFixed(0)} ms, single-chunk embed ${(performance.now() - t1).toFixed(1)} ms (first call ${(t1 - t0).toFixed(0)} ms), dims ${(await embed(["x"]))[0].length}`);
  const axes = await toneEval(embed, key);
  const tree = await grow(embed, key, axes);
  writeFileSync(new URL(`./out/${key}.tree.json`, import.meta.url), JSON.stringify(tree, null, 1));
}
console.log("\n=== tone classifiers ===");
await classifierTone();
