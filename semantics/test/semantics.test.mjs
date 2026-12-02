import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCalibration, signalsFromVec } from "../calibrate.mjs";
import { decideAction } from "../actions.mjs";
import { PlantStore } from "../store.mjs";
import { createApp } from "../../server.mjs";
import { takeChunks } from "../../engine/chunk.mjs";

const PROFILES = fileURLToPath(new URL("../../profiles/", import.meta.url));

// Deterministic fake embedder: hashed bag of words → 64 dims, L2-normalised.
// Shared words → higher cosine, which is all the pipeline needs to be tested.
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
const fakeReady = Promise.resolve({ embed: fakeEmbed, modelName: "fake-bow-64" });
const tmp = () => mkdtemp(join(tmpdir(), "plant-test-"));

// ---------- chunker ----------
test("chunker: punctuation commits once followed by space; rest keeps typing", () => {
  assert.deepEqual(takeChunks("I planted basil. The soil"), { chunks: ["I planted basil."], rest: "The soil" });
  assert.deepEqual(takeChunks("Pi is 3.14 today"), { chunks: [], rest: "Pi is 3.14 today" });
  assert.deepEqual(takeChunks("Wow! Really? Yes; ok"), { chunks: ["Wow!", "Really?", "Yes;"], rest: "ok" });
});
test("chunker: Enter forces the rest; long runs split at a late comma", () => {
  assert.deepEqual(takeChunks("no punctuation here", { force: true }), { chunks: ["no punctuation here"], rest: "" });
  const long = "one two three four five six seven eight, nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone";
  const r = takeChunks(long, { maxWords: 20 });
  assert.equal(r.chunks[0], "one two three four five six seven eight,");
  assert.ok(r.rest.startsWith("nine"));
  assert.deepEqual(takeChunks(". . !", { force: true }).chunks, []);
});

// ---------- calibration + actions ----------
test("calibration is deterministic and signals are in range", async () => {
  const a = await buildCalibration(fakeEmbed, "fake"), b = await buildCalibration(fakeEmbed, "fake");
  assert.equal(a.hash, b.hash);
  const [v] = await fakeEmbed(["I love this so much, wonderful"]);
  const s = signalsFromVec(a, v);
  assert.deepEqual(s, signalsFromVec(b, v));
  assert.ok(s.valence >= -1 && s.valence <= 1);
  for (let k = 1; k <= 8; k++) assert.ok(Number.isFinite(s[`pc${k}`]));
});

test("actions: first is a sprout; repeat thickens; unrelated sprouts; full pot branches", () => {
  const e = (x) => { const v = new Array(4).fill(0); v[x] = 1; return v; };
  const T = { thicken: 0.95, related: 0.5, bridge: 0.8, maxSprouts: 2 };
  assert.equal(decideAction([], e(0), T).action, "sprout");
  const ex = [{ id: 0, sprout: 0, emb: e(0), action: "sprout", parent: null }];
  assert.equal(decideAction(ex, e(0), T).action, "thicken");
  const near = [0.8, 0.6, 0, 0];
  assert.deepEqual([decideAction(ex, near, T).action, decideAction(ex, near, T).parent], ["extend", 0]);
  assert.equal(decideAction(ex, e(1), T).action, "sprout");
  const two = [...ex, { id: 1, sprout: 1, emb: e(1), action: "sprout", parent: null }];
  assert.equal(decideAction(two, e(2), T).action !== "sprout", true, "pot full → no new sprout");
});

test("actions: bridge to a strongly related other sprout, only once per pair", () => {
  const T = { thicken: 0.99, related: 0.5, bridge: 0.6, maxSprouts: 50 };
  const ex = [
    { id: 0, sprout: 0, emb: [1, 0, 0], action: "sprout", parent: null },
    { id: 1, sprout: 1, emb: [0, 1, 0], action: "sprout", parent: null },
  ];
  const v = [0.75, 0.66, 0].map((x, _, a) => x / Math.hypot(...a));
  const d = decideAction(ex, v, T);
  assert.equal(d.bridgeTo, d.sprout === 0 ? 1 : 0);
  const after = [...ex, { id: 2, sprout: d.sprout, emb: v, action: d.action, parent: d.parent, bridgeTo: d.bridgeTo }];
  assert.equal(decideAction(after, v, T).bridgeTo, null);
});

// ---------- store ----------
async function store(dir) {
  const cal = await buildCalibration(fakeEmbed, "fake");
  return new PlantStore({ dataDir: dir, profilesDir: PROFILES, embed: fakeEmbed, cal }).init();
}

test("store: commit, persist, reload identically; preview never writes", async () => {
  const dir = await tmp();
  try {
    const s = await store(dir);
    const a = await s.commit("pot", "I planted tomatoes and basil in the garden bed.");
    const b = await s.commit("pot", "The basil in the garden bed is sprouting new leaves!");
    const c = await s.commit("pot", "Quantum zebras juggle purple xylophones.");
    assert.equal(a.action, "sprout");
    assert.equal(b.parent, 0);
    assert.equal(b.punct, "!");
    assert.equal(c.action, "sprout");
    assert.ok(!("emb" in a), "embedding not exposed");
    const pre = await s.preview("pot", "more basil and tomatoes");
    assert.ok(pre.action && pre.signals);
    const lines = (await readFile(join(dir, "plants", "pot.jsonl"), "utf8")).trim().split("\n");
    assert.equal(lines.length, 3);
    const s2 = await store(dir);
    assert.deepEqual((await s2.view("pot")).segments, (await s.view("pot")).segments);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("store: profile switch changes meta only; bad ids are rejected", async () => {
  const dir = await tmp();
  try {
    const s = await store(dir);
    await s.commit("p1", "hello garden world.");
    const before = (await s.view("p1")).segments;
    assert.equal((await s.setProfile("p1", "wild")).profile, "wild");
    assert.deepEqual((await s.view("p1")).segments, before);
    await assert.rejects(s.setProfile("p1", "nope"), /no profile/);
    await assert.rejects(s.view("../etc"), /bad plant id/);
    await assert.rejects(s.commit("p1", "   "), /empty text/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("store: concurrent commits are serialised with unique ids", async () => {
  const dir = await tmp();
  try {
    const s = await store(dir);
    const segs = await Promise.all(["a one.", "b two.", "c three.", "d four.", "e five."].map((t) => s.commit("q", t)));
    assert.deepEqual(segs.map((x) => x.id).sort(), [0, 1, 2, 3, 4]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// ---------- HTTP ----------
test("server: health, commit, view, profile over HTTP; static UI served", async () => {
  const dir = await tmp();
  const server = createApp({ dataDir: dir, ready: fakeReady });
  await server.boot;
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const j = async (path, opts) => { const r = await fetch(base + path, opts); return [r.status, await r.json()]; };
  const post = (body, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.equal((await j("/api/health"))[1].ready, true);
    const [st, seg] = await j("/api/plant/test/chunks", post({ text: "A new sprout of thought." }));
    assert.equal(st, 200); assert.equal(seg.action, "sprout");
    const [, view] = await j("/api/plant/test");
    assert.equal(view.segments.length, 1);
    assert.equal(view.meta.profile, "default");
    assert.equal((await j("/api/plant/test/profile", post({ profile: "wild" }, "PUT")))[1].profile, "wild");
    assert.ok((await j("/api/profiles"))[1].some((p) => p.id === "wild"));
    assert.equal((await j("/api/plant/BAD!"))[0], 400);
    assert.equal((await j("/api/nope"))[0], 404);
    assert.equal((await fetch(base + "/")).status, 200);
    assert.equal((await fetch(base + "/engine/grow.mjs")).status, 200);
    assert.equal((await fetch(base + "/engine/../server.mjs")).status, 404);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
