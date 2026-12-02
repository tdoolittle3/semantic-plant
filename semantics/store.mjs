// Plant storage + the text → segment pipeline (DESIGN §1, §5).
//   <dataDir>/plants/<id>.jsonl      one segment per line (append-only)
//   <dataDir>/plants/<id>.meta.json  { id, profile, created, model }
// Stored per segment: text, action/links, signals, embedding, calibration hash,
// and for sprouts their soil spot (structure, like the links: semantics/placement.mjs).
// Never stores resolved traits — those come from the profile at view time.
import { mkdir, readFile, writeFile, appendFile, rename, readdir } from "node:fs/promises";
import { join } from "node:path";
import { signalsFromVec, thresholds } from "./calibrate.mjs";
import { decideAction, bridgedFrom } from "./actions.mjs";
import { placeSprout, foundersOf, seedAngleOf } from "./placement.mjs";

export const PLANT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_TEXT = 600;

export class PlantStore {
  // embed: async (texts) => vectors; cal: buildCalibration result
  constructor({ dataDir, profilesDir, embed, cal }) {
    Object.assign(this, { dataDir, profilesDir, embed, cal });
    this.dir = join(dataDir, "plants");
    this.plants = new Map();   // id → { meta, segs }
    this.queues = new Map();   // id → promise chain (serialise writes per plant)
  }

  async init() { await mkdir(this.dir, { recursive: true }); return this; }

  async listProfiles() {
    const out = [];
    for (const f of (await readdir(this.profilesDir)).filter((f) => f.endsWith(".json")).sort()) {
      try {
        const p = JSON.parse(await readFile(join(this.profilesDir, f), "utf8"));
        out.push({ id: p.id, version: p.version, description: p.description || "" });
      } catch { /* skip unreadable */ }
    }
    return out;
  }
  async profile(id) {
    if (!PROFILE_ID.test(id)) throw httpError(400, "bad profile id");
    try { return JSON.parse(await readFile(join(this.profilesDir, `${id}.json`), "utf8")); }
    catch { throw httpError(404, `no profile ${id}`); }
  }

  async load(id) {
    if (!PLANT_ID.test(id)) throw httpError(400, "bad plant id");
    if (this.plants.has(id)) return this.plants.get(id);
    let meta;
    try { meta = JSON.parse(await readFile(join(this.dir, `${id}.meta.json`), "utf8")); }
    catch { meta = { id, profile: "default", created: new Date().toISOString(), model: this.cal.modelName }; }
    const segs = [];
    try {
      const lines = (await readFile(join(this.dir, `${id}.jsonl`), "utf8")).split("\n").filter(Boolean);
      for (const l of lines) { try { segs.push(JSON.parse(l)); } catch { /* torn last line */ } }
    } catch { /* new plant */ }
    // Calibration changed (corpus or model edit)? Recompute signals from stored embeddings.
    const byId = new Map(segs.map((s) => [s.id, s]));
    for (const s of segs) {
      if (s.calib !== this.cal.hash && s.emb?.length === this.cal.dims) {
        s.signals = signalsFromVec(this.cal, s.emb, s.parent != null ? byId.get(s.parent)?.emb : null);
        s.calib = this.cal.hash;
      }
    }
    // Pots from before sprout placement have no soil on their sprouts: place them
    // now, in growth order, from the stored embeddings (in memory only — the JSONL
    // stays append-only; deterministic, so every load gives the same layout).
    // Sprouts without a usable embedding keep the engine's PCA fallback.
    if (segs.some((s) => s.action === "sprout" && !s.soil)) {
      const prof = await this.profileOf(meta);
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s.action !== "sprout" || s.soil || s.emb?.length !== this.cal.dims) continue;
        s.soil = this.soilFor(segs.slice(0, i), s.emb, s.signals, prof);
        s.soilDerived = true;
      }
    }
    const st = { meta, segs };
    this.plants.set(id, st);
    return st;
  }

  // Public view of a plant: everything except embeddings.
  async view(id) {
    const { meta, segs } = await this.load(id);
    return { meta, calib: this.cal.hash, segments: segs.map(({ emb, ...s }) => s) };
  }

  profileOf(meta) { return this.profile(meta.profile).catch(() => this.profile("default")); }

  async thresholdsFor(meta) {
    return thresholds(this.cal, (await this.profileOf(meta)).actions || {});
  }

  // Soil spot [x, z] for a new sprout founded by embedding v (DESIGN §2 "Pot").
  soilFor(segs, v, signals, profile) {
    const founders = foundersOf(segs).filter((f) => f.soil && f.emb?.length === v.length);
    return placeSprout(this.cal, founders, v, profile.rules, { relatedPct: profile.actions?.related ?? 0.7, seedAngle: seedAngleOf(signals) });
  }

  // What WOULD happen if this text were committed now (for the live bud).
  async preview(id, text) {
    text = cleanText(text);
    if (!text) return null;
    const st = await this.load(id);
    const [v] = await this.embed([text]);
    const prof = await this.profileOf(st.meta);
    const T = thresholds(this.cal, prof.actions || {});
    const d = decideAction(st.segs, v, T, bridgedFrom(st.segs));
    const parentEmb = d.parent != null ? st.segs.find((s) => s.id === d.parent)?.emb : null;
    const signals = signalsFromVec(this.cal, v, parentEmb);
    const soil = d.action === "sprout" ? this.soilFor(st.segs, v, signals, prof) : undefined;
    return { ...d, signals, ...(soil && { soil }), text };
  }

  async commit(id, text) {
    text = cleanText(text);
    if (!text) throw httpError(400, "empty text");
    return this.serial(id, async () => {
      const st = await this.load(id);
      if (!st.segs.length) await this.writeMeta(st.meta);
      const [v] = await this.embed([text]);
      const prof = await this.profileOf(st.meta);
      const T = thresholds(this.cal, prof.actions || {});
      const d = decideAction(st.segs, v, T, bridgedFrom(st.segs));
      const parentEmb = d.parent != null ? st.segs.find((s) => s.id === d.parent)?.emb : null;
      const signals = signalsFromVec(this.cal, v, parentEmb);
      const words = text.split(/\s+/).filter(Boolean).length;
      const seg = {
        id: st.segs.length ? st.segs[st.segs.length - 1].id + 1 : 0,
        ts: new Date().toISOString(),
        text, words, punct: (text.match(/[.!?;]$/) || [""])[0],
        action: d.action, parent: d.parent, sprout: d.sprout, bridgeTo: d.bridgeTo,
        best: d.best,
        ...(d.action === "sprout" && { soil: this.soilFor(st.segs, v, signals, prof) }),
        signals,
        calib: this.cal.hash,
        emb: v.map((x) => +x.toFixed(5)),
      };
      await appendFile(join(this.dir, `${id}.jsonl`), JSON.stringify(seg) + "\n");
      st.segs.push(seg);
      const { emb, ...pub } = seg;
      return pub;
    });
  }

  async setProfile(id, profileId) {
    await this.profile(profileId); // must exist
    return this.serial(id, async () => {
      const st = await this.load(id);
      st.meta.profile = profileId; // regrow, never migrate: segments untouched
      await this.writeMeta(st.meta);
      return st.meta;
    });
  }

  async writeMeta(meta) {
    const f = join(this.dir, `${meta.id}.meta.json`);
    await writeFile(f + ".tmp", JSON.stringify(meta, null, 2));
    await rename(f + ".tmp", f);
  }

  serial(id, fn) {
    const prev = this.queues.get(id) || Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(id, next.catch(() => {}));
    return next;
  }
}

function cleanText(t) {
  return String(t ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}
export function httpError(status, message) { return Object.assign(new Error(message), { status }); }
