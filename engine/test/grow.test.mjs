import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grow } from "../grow.mjs";
import { resolveAll, resolveTrait, validateProfile, signalsOf, explain } from "../profile.mjs";

const load = (name) => JSON.parse(readFileSync(new URL(`../../profiles/${name}.json`, import.meta.url), "utf8"));
const DEFAULT = load("default");
const WILD = load("wild");

function seg(id, action, parent, sprout, sig = {}, extra = {}) {
  return {
    id, text: `chunk ${id}`, action, parent, sprout, words: 10, punct: ".",
    signals: { valence: 0.2, energy: 0, pc1: 0.3, pc2: 0.1, pc3: -0.2, pc4: 0, pc5: 0, pc6: 0, pc7: 0, pc8: 0, parentSim: 0.7, ...sig },
    ...extra,
  };
}
const STREAM = [
  seg(0, "sprout", null, 0),
  seg(1, "extend", 0, 0),
  seg(2, "branch", 0, 0, { valence: -0.8, parentSim: 0.55 }),
  seg(3, "thicken", 1, 0),
  seg(4, "sprout", null, 1, { pc1: -1.2, pc3: 0.9, pc4: 1.5, pc6: -1.2, pc7: 1.1 }),
  seg(5, "extend", 4, 1, {}, { punct: "!" }),
  seg(6, "branch", 3, 0, {}, { punct: "?" }),
  seg(7, "extend", 5, 1, {}, { bridgeTo: 1 }),
];

// ---------- engine ----------
test("deterministic: same input + profile, same plant", () => {
  assert.deepEqual(grow(STREAM, DEFAULT).stems, grow(STREAM, DEFAULT).stems);
});

test("profile is required", () => {
  assert.throws(() => grow(STREAM), /profile required/);
});

test("every geometric segment gets a stem; thicken adds a ring instead", () => {
  const g = grow(STREAM, DEFAULT);
  const stemSegs = g.stems.filter((s) => s.kind === "stem").map((s) => s.seg).sort((a, b) => a - b);
  assert.deepEqual(stemSegs, [0, 1, 2, 4, 5, 6, 7]);
  assert.equal(g.stems.find((s) => s.seg === 1).rings, 2);
  assert.deepEqual(g.stems.find((s) => s.seg === 1).thickenedBy, [3]);
});

test("pipe model: a stem is at least as thick at its base as any child", () => {
  const g = grow(STREAM, DEFAULT);
  const r0 = (id) => g.stems.find((s) => s.seg === id && s.kind === "stem").radii[0];
  // compare without the knobbly wobble: radius ratio must hold within wobble tolerance
  assert.ok(r0(0) * 1.2 >= r0(1) && r0(0) * 1.2 >= r0(2));
});

test("sprouts start on the soil, inside the pot, apart from each other", () => {
  const g = grow(STREAM, DEFAULT);
  assert.equal(g.sprouts.length, 2);
  for (const s of g.sprouts) {
    assert.equal(s.base[1], 0);
    assert.ok(Math.hypot(s.base[0], s.base[2]) <= g.pot.radius);
  }
  const [a, b] = g.sprouts;
  assert.ok(Math.hypot(a.base[0] - b.base[0], a.base[2] - b.base[2]) >= 0.4);
});

test("nothing grows below the soil (both profiles)", () => {
  for (const p of [DEFAULT, WILD]) {
    const g = grow(STREAM, p);
    for (const s of g.stems) for (const q of s.points) assert.ok(q[1] >= -1e-9, `${p.id} seg ${s.seg} y=${q[1]}`);
  }
});

test("modifiers and bridges", () => {
  const g = grow(STREAM, DEFAULT);
  assert.ok(g.flowers.some((f) => f.seg === 5), "! → flower");
  assert.ok(g.stems.some((s) => s.kind === "tendril" && s.seg === 6), "? → tendril");
  assert.ok(g.thorns.some((t) => t.seg === 2), "negative → thorns");
  assert.ok(!g.thorns.some((t) => t.seg === 0), "mild positive → no thorns");
  const br = g.stems.find((s) => s.kind === "bridge");
  assert.ok(br && br.seg === 7 && br.to === 1);
});

test("long monotone stream does not become a column", () => {
  const segs = [seg(0, "sprout", null, 0)];
  for (let i = 1; i < 40; i++) segs.push(seg(i, i % 3 ? "extend" : "branch", i - 1, 0, { parentSim: 0.9 }));
  const g = grow(segs, DEFAULT);
  const xs = g.stems.flatMap((s) => s.points.map((p) => Math.hypot(p[0], p[2])));
  const ys = g.stems.flatMap((s) => s.points.map((p) => p[1]));
  assert.ok(Math.max(...xs) > Math.max(...ys) * 0.2);
});

// ---------- profile layer ----------
test("shipped profiles validate; bad profiles are rejected with reasons", () => {
  assert.deepEqual(validateProfile(DEFAULT), []);
  assert.deepEqual(validateProfile(WILD), []);
  const bad = { id: "x", traits: { a: { range: [0], inputs: [{ signal: "nope", weight: 1 }], curve: "zig" } } };
  const errs = validateProfile(bad);
  assert.ok(errs.some((e) => /range/.test(e)) && errs.some((e) => /unknown signal nope/.test(e)) && errs.some((e) => /unknown curve/.test(e)));
});

test("trace: contributions add up to the pre-curve input", () => {
  const r = resolveTrait("t", { inputs: [{ signal: "valence", weight: 2 }, { signal: "energy", weight: -1 }], bias: 0.1, range: [0, 10] }, { valence: 0.3, energy: 0.5 });
  assert.equal(r.x, +(0.1 + 0.6 - 0.5).toFixed(3));
  assert.deepEqual(r.inputs.map((i) => i.contrib), [0.6, -0.5]);
  assert.match(explain("t", r), /valence 0.3×2 \+ energy 0.5×-1/);
});

test("species traits are fixed per sprout, from its founding chunk", () => {
  const res = resolveAll(STREAM, DEFAULT);
  const a = res.bySeg.get(0).traits, b = res.bySeg.get(2).traits, c = res.bySeg.get(4).traits;
  assert.equal(a.leafShape, b.leafShape);          // same sprout, different chunk
  assert.equal(res.bySeg.get(2).speciesFounder, 0);
  assert.notEqual(a.leafShape, c.leafShape);       // different sprout → different species
  assert.notEqual(a.droop, b.droop);               // segment trait varies within sprout
});

test("swapping the profile changes the look, not the structure", () => {
  const d = grow(STREAM, DEFAULT), w = grow(STREAM, WILD);
  const kinds = (g) => g.stems.map((s) => `${s.seg}:${s.kind}`).sort();
  assert.deepEqual(kinds(d), kinds(w));
  assert.notDeepEqual(d.stems.map((s) => s.color), w.stems.map((s) => s.color));
});

test("strangeness widens trait ranges", () => {
  const def = { inputs: [{ signal: "valence", weight: 1 }], range: [0, 1] };
  const lo = resolveTrait("t", def, { valence: 1 }, 0.0).value;
  const hi = resolveTrait("t", def, { valence: 1 }, 1.0).value;
  assert.ok(hi > lo);
});

test("text-stat signals are derived from the text", () => {
  const s = signalsOf({ text: "Maybe I think it might work?", signals: {} });
  assert.equal(s.question, 1);
  assert.equal(s.exclaim, -1);
  assert.equal(s.hedge, 1);
});

test("default profile: sprouts from different text get clearly different stem colours", () => {
  const a = seg(0, "sprout", null, 0, { pc1: -1.5, pc2: -1, pc5: 1.2, pc7: -1 });
  const b = seg(1, "sprout", null, 1, { pc1: 1.5, pc2: 1, pc5: -1.2, pc7: 1, pc3: 1 });
  const g = grow([a, b], DEFAULT);
  const [ca, cb] = [0, 1].map((id) => g.stems.find((s) => s.seg === id).color);
  const diff = Math.hypot(...ca.map((x, i) => x - cb[i]));
  assert.ok(diff > 0.12, `stem colours too close: ${ca} vs ${cb}`);
  for (const c of [ca, cb]) for (const x of c) assert.ok(x >= 0 && x <= 1);
});
