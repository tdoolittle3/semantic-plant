import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { placeSprout, soilDistance, solvePlacement, innerRadius } from "../placement.mjs";
import { decideAction } from "../actions.mjs";
import { buildCalibration } from "../calibrate.mjs";
import { PlantStore } from "../store.mjs";
import { grow } from "../../engine/grow.mjs";

const PROFILES = fileURLToPath(new URL("../../profiles/", import.meta.url));
const DEFAULT = JSON.parse(readFileSync(join(PROFILES, "default.json"), "utf8"));
const RULES = DEFAULT.rules;
// Reference "corpus" cosines spread evenly over -0.2..1 → percentile = (cos + 0.2) / 1.2.
const CAL = { pairs: Array.from({ length: 1201 }, (_, i) => -0.2 + i / 1000) };
const unit = (a) => { const n = Math.hypot(...a); return a.map((x) => x / n); };
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
// k-th basis-ish unit vector in 16 dims, optionally mixed with another.
const e = (k) => { const v = new Array(16).fill(0); v[k] = 1; return v; };
const mix = (a, b, t) => unit(a.map((x, i) => x * (1 - t) + b[i] * t));

test("placement: the first sprout goes to the pot centre", () => {
  assert.deepEqual(placeSprout(CAL, [], e(0), RULES), [0, 0]);
});

test("placement: target distance shrinks as founders get more similar", () => {
  const ds = [-0.1, 0.1, 0.3, 0.5].map((c) => soilDistance(CAL, c, RULES, 0.7));
  for (let i = 1; i < ds.length; i++) assert.ok(ds[i] < ds[i - 1], `${ds}`);
  assert.ok(ds[0] <= innerRadius(RULES) + 1e-9 && ds.at(-1) >= RULES.minSproutGap - 1e-9);
});

test("placement: nearer to the more similar sprout, inside the pot, apart by the min gap", () => {
  const A = e(0), B = e(1);
  const founders = [{ emb: A, soil: [0, 0] }, { emb: B, soil: [1.6, 0] }];
  const nearA = placeSprout(CAL, founders, mix(A, e(2), 0.35), RULES);
  const nearB = placeSprout(CAL, founders, mix(B, e(2), 0.35), RULES);
  assert.ok(dist(nearA, [0, 0]) < dist(nearA, [1.6, 0]), `nearA ${nearA}`);
  assert.ok(dist(nearB, [1.6, 0]) < dist(nearB, [0, 0]), `nearB ${nearB}`);
  for (const p of [nearA, nearB]) {
    assert.ok(Math.hypot(...p) <= innerRadius(RULES) + 1e-6);
    for (const f of founders) assert.ok(dist(p, f.soil) >= RULES.minSproutGap - 0.02, `gap ${p}`);
  }
});

test("placement: crowded pot still lands every sprout inside, deterministically", () => {
  const founders = [];
  for (let k = 0; k < 40; k++) {
    const v = unit(Array.from({ length: 16 }, (_, i) => Math.sin(k * 7.1 + i * 3.3)));
    const soil = placeSprout(CAL, founders, v, RULES, { seedAngle: k });
    assert.deepEqual(soil, placeSprout(CAL, founders, v, RULES, { seedAngle: k }), "deterministic");
    assert.ok(Math.hypot(...soil) <= innerRadius(RULES) + 1e-6);
    founders.push({ emb: v, soil });
  }
  // Spread out over the pot, not piled up.
  const minPair = Math.min(...founders.flatMap((a, i) => founders.slice(i + 1).map((b) => dist(a.soil, b.soil))));
  assert.ok(minPair > 0.1, `min pair distance ${minPair}`);
});

test("placement: solver honours exact targets when they are satisfiable", () => {
  const p = solvePlacement([{ soil: [0, 0], D: 1 }, { soil: [2, 0], D: 1 }], { radius: 2.1, gap: 0.4 });
  assert.ok(Math.abs(dist(p, [0, 0]) - 1) < 0.01 && Math.abs(dist(p, [2, 0]) - 1) < 0.01, `${p}`);
});

test("engine: uses the stored soil spot, falls back to PCA placement without it", () => {
  const sig = { valence: 0, energy: 0, pc1: 0.9, pc2: 0, pc3: 0.4, pc4: 0, pc5: 0, pc6: 0, pc7: 0, pc8: 0, parentSim: null };
  const s = (id, sprout, extra) => ({ id, text: `t${id}`, action: "sprout", parent: null, sprout, words: 6, punct: ".", signals: sig, ...extra });
  const g = grow([s(0, 0, { soil: [0, 0] }), s(1, 1, { soil: [-1.2, 0.5] })], DEFAULT);
  assert.deepEqual(g.sprouts.map((x) => x.base), [[0, 0, 0], [-1.2, 0, 0.5]]);
  const old = grow([s(0, 0)], DEFAULT);
  assert.notDeepEqual(old.sprouts[0].base, [0, 0, 0], "no soil → PCA heading");
});

// ---------- actions: bridges ----------
test("actions: a chunk about as close to another sprout as to its own bridges (tie rule)", () => {
  const T = { thicken: 0.99, related: 0.4, bridge: 0.95, bridgeTie: 0.9, bridgeTieMin: 0.5, maxSprouts: 50 };
  const ex = [
    { id: 0, sprout: 0, emb: [1, 0, 0], action: "sprout", parent: null },
    { id: 1, sprout: 1, emb: [0, 1, 0], action: "sprout", parent: null },
  ];
  const v = unit([0.72, 0.69, 0.05]);
  const d = decideAction(ex, v, T);
  assert.equal(d.action, "extend");
  assert.equal(d.bridgeTo, d.sprout === 0 ? 1 : 0);
  // Lopsided match: no bridge.
  assert.equal(decideAction(ex, unit([0.9, 0.45, 0.05]), T).bridgeTo, null);
  // Without the tie rule (bridgeTie > 1) the same chunk does not bridge.
  assert.equal(decideAction(ex, v, { ...T, bridgeTie: 2 }).bridgeTo, null);
});

test("actions: an already-bridged pair does not block a bridge to a third sprout", () => {
  const T = { thicken: 0.99, related: 0.3, bridge: 0.5, bridgeTie: 2, bridgeTieMin: 0.5, maxSprouts: 50 };
  const ex = [
    { id: 0, sprout: 0, emb: [1, 0, 0], action: "sprout", parent: null },
    { id: 1, sprout: 1, emb: [0, 1, 0], action: "sprout", parent: null },
    { id: 2, sprout: 2, emb: [0, 0, 1], action: "sprout", parent: null },
    { id: 3, sprout: 0, emb: unit([1, 0.8, 0]), action: "extend", parent: 0, bridgeTo: 1 },
  ];
  const d = decideAction(ex, unit([1, 0.9, 0.85]), T);
  assert.equal(d.sprout, 0);
  assert.equal(d.bridgeTo, 2);
});

// ---------- store ----------
function fakeEmbed(texts) {
  return Promise.resolve(texts.map((t) => {
    const v = new Array(64).fill(0.02);
    for (const w of t.toLowerCase().match(/[a-z]+/g) || []) {
      let h = 2166136261; for (const c of w) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
      v[h % 64] += 1; v[(h >>> 8) % 64] += 0.5;
    }
    const n = Math.hypot(...v); return v.map((x) => x / n);
  }));
}
const TEXTS = ["Tomatoes and basil in the garden.", "Purple quantum xylophones.", "Deploy script broke the release.", "Whales sing under glass oceans.", "Taxes are due on Friday."];

test("store: sprouts get soil at commit; existing sprouts never move; old pots are placed on load", async () => {
  const dir = await mkdtemp(join(tmpdir(), "plant-place-"));
  try {
    const cal = await buildCalibration(fakeEmbed, "fake");
    const mk = () => new PlantStore({ dataDir: dir, profilesDir: PROFILES, embed: fakeEmbed, cal }).init();
    const s = await mk();
    const soils = [];
    for (const t of TEXTS) {
      const seg = await s.commit("pot", t);
      if (seg.action === "sprout") {
        soils.push(seg.soil);
        const now = (await s.view("pot")).segments.filter((x) => x.action === "sprout").map((x) => x.soil);
        assert.deepEqual(now, soils, "earlier sprouts keep their spot");
      } else assert.equal(seg.soil, undefined);
    }
    assert.ok(soils.length >= 3);
    assert.deepEqual(soils[0], [0, 0]);
    const pre = await s.preview("pot", "Mountains and lanterns and ferries.");
    if (pre.action === "sprout") assert.ok(Array.isArray(pre.soil));

    // Simulate a pot from before placement: strip soil from the file, reload.
    const f = join(dir, "plants", "pot.jsonl");
    const lines = (await readFile(f, "utf8")).trim().split("\n").map((l) => { const o = JSON.parse(l); delete o.soil; return JSON.stringify(o); });
    await writeFile(f, lines.join("\n") + "\n");
    const old = (await (await mk()).view("pot")).segments.filter((x) => x.action === "sprout");
    assert.ok(old.every((x) => x.soilDerived));
    assert.deepEqual(old[0].soil, [0, 0]);
    for (let i = 0; i < soils.length; i++) for (let k = 0; k < 2; k++) assert.ok(Math.abs(old[i].soil[k] - soils[i][k]) < 0.05, "recomputed ≈ committed");
    assert.equal(!(await readFile(f, "utf8")).includes("soil"), true, "load never rewrites the file");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
