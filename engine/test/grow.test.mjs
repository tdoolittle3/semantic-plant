import { test } from "node:test";
import assert from "node:assert/strict";
import { grow, traitColor } from "../grow.mjs";

// Small hand-built stream exercising every action.
function seg(id, action, parent, sprout, extra = {}) {
  return { id, text: `chunk ${id}`, action, parent, sprout, valence: 0.2, energy: 0, pos3: [0.3, 0.1, -0.2], parentSim: 0.7, words: 10, punct: ".", ...extra };
}
const STREAM = [
  seg(0, "sprout", null, 0),
  seg(1, "extend", 0, 0),
  seg(2, "branch", 0, 0, { valence: -0.8, parentSim: 0.55 }),
  seg(3, "thicken", 1, 0),
  seg(4, "sprout", null, 1, { pos3: [-1.2, 0, 0.9] }),
  seg(5, "extend", 4, 1, { punct: "!" }),
  seg(6, "branch", 3, 0, { punct: "?" }),         // parent is a thicken → resolves to 1
  seg(7, "extend", 5, 1, { bridgeTo: 1 }),
];

test("deterministic: same input, same plant", () => {
  assert.deepEqual(grow(STREAM), grow(STREAM));
});

test("every geometric segment gets a stem; thicken adds a ring instead", () => {
  const g = grow(STREAM);
  const stemSegs = g.stems.filter((s) => s.kind === "stem").map((s) => s.seg).sort((a, b) => a - b);
  assert.deepEqual(stemSegs, [0, 1, 2, 4, 5, 6, 7]);
  assert.equal(g.stems.find((s) => s.seg === 1).rings, 2);
  assert.deepEqual(g.stems.find((s) => s.seg === 1).thickenedBy, [3]);
});

test("pipe model: a stem is at least as thick at its base as any child", () => {
  const g = grow(STREAM);
  const r0 = (id) => g.stems.find((s) => s.seg === id && s.kind === "stem").radii[0];
  assert.ok(r0(0) >= r0(1) && r0(0) >= r0(2));
  assert.ok(r0(4) >= r0(5));
});

test("sprouts start on the soil, inside the pot, apart from each other", () => {
  const g = grow(STREAM);
  assert.equal(g.sprouts.length, 2);
  for (const s of g.sprouts) {
    assert.equal(s.base[1], 0);
    assert.ok(Math.hypot(s.base[0], s.base[2]) <= g.pot.radius);
  }
  const [a, b] = g.sprouts;
  assert.ok(Math.hypot(a.base[0] - b.base[0], a.base[2] - b.base[2]) >= 0.4);
});

test("nothing grows below the soil", () => {
  const g = grow(STREAM);
  for (const s of g.stems) for (const p of s.points) assert.ok(p[1] >= -1e-9, `seg ${s.seg} at y=${p[1]}`);
});

test("modifiers and bridges", () => {
  const g = grow(STREAM);
  assert.ok(g.flowers.some((f) => f.seg === 5), "! → flower");
  assert.ok(g.stems.some((s) => s.kind === "tendril" && s.seg === 6), "? → tendril");
  assert.ok(g.thorns.some((t) => t.seg === 2), "negative → thorns");
  const br = g.stems.find((s) => s.kind === "bridge");
  assert.ok(br && br.seg === 7 && br.to === 1);
});

test("colour: positive is greener than negative", () => {
  const [, gp] = traitColor(0.9, 0);
  const [rn, gn] = traitColor(-0.9, 0);
  assert.ok(gp > gn);
  assert.ok(rn > gn);
});

test("long monotone stream does not become a column", () => {
  const segs = [seg(0, "sprout", null, 0)];
  for (let i = 1; i < 40; i++) segs.push(seg(i, i % 3 ? "extend" : "branch", i - 1, 0, { parentSim: 0.9 }));
  const g = grow(segs);
  const xs = g.stems.flatMap((s) => s.points.map((p) => Math.hypot(p[0], p[2])));
  const ys = g.stems.flatMap((s) => s.points.map((p) => p[1]));
  const spread = Math.max(...xs), height = Math.max(...ys);
  assert.ok(spread > height * 0.2, `spread ${spread.toFixed(2)} vs height ${height.toFixed(2)}`);
});
