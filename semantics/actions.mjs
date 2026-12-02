// Growth-action choice for a new chunk (DESIGN §2). Pure: no model, no I/O.
//   existing: [{ id, sprout, emb, action, parent, bridgeTo? }] in growth order
//   v:        embedding of the new chunk
//   T:        thresholds(cal, profile.actions)
// Returns { action, parent, sprout, bridgeTo, best, parentSim, bridgeSim }.
import { dot } from "./calibrate.mjs";

export function decideAction(existing, v, T, bridgedPairs = bridgedFrom(existing)) {
  if (!existing.length) return { action: "sprout", parent: null, sprout: 0, bridgeTo: null, best: null, parentSim: null, bridgeSim: null };

  // Affinity to each sprout = its best-matching segment (any limb of that plant).
  const aff = new Map(); // sprout → { sim, seg }
  let best = null;
  for (const g of existing) {
    const c = dot(v, g.emb);
    const a = aff.get(g.sprout);
    if (!a || c > a.sim) aff.set(g.sprout, { sim: c, seg: g });
    if (!best || c > best.sim) best = { sim: c, seg: g };
  }
  const nextSprout = Math.max(...aff.keys()) + 1;
  const s = best.sim, b = best.seg;
  let out;
  if (s < T.related && aff.size < T.maxSprouts) {
    out = { action: "sprout", parent: null, sprout: nextSprout };
  } else if (s >= T.thicken) {
    out = { action: "thicken", parent: b.id, sprout: b.sprout };
  } else {
    // Pot full and unrelated → low branch on the nearest plant. Otherwise extend
    // a free tip, or branch off a segment that already has a continuation.
    const hasKids = existing.some((g) => g.parent === b.id && g.action !== "thicken" && g.action !== "sprout");
    out = { action: hasKids ? "branch" : "extend", parent: b.id, sprout: b.sprout };
  }
  out.best = +s.toFixed(4);
  out.parentSim = out.parent != null ? +dot(v, existing.find((g) => g.id === out.parent).emb).toFixed(4) : null;

  // Bridge to the most similar OTHER sprout not yet joined to ours, when the
  // chunk is either strongly related to it (≥ T.bridge), or — for a chunk that
  // grows on an existing plant — about as related to it as to its own plant
  // (a sentence that joins two topics: other ≥ T.bridgeTieMin and ≥ bridgeTie × home).
  out.bridgeTo = null; out.bridgeSim = null;
  const home = out.action === "sprout" ? null : aff.get(out.sprout).sim;
  let cand = null;
  for (const [sp, a] of aff) {
    if (sp === out.sprout || bridgedPairs.has(pairKey(out.sprout, sp))) continue;
    if (!cand || a.sim > cand.sim) cand = a;
  }
  if (cand) {
    const strong = cand.sim >= T.bridge;
    const tie = home != null && cand.sim >= (T.bridgeTieMin ?? T.bridge) && cand.sim >= (T.bridgeTie ?? 2) * home;
    if (strong || tie) { out.bridgeTo = cand.seg.id; out.bridgeSim = +cand.sim.toFixed(4); }
  }
  return out;
}

const pairKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
export function bridgedFrom(existing) {
  const byId = new Map(existing.map((g) => [g.id, g]));
  const set = new Set();
  for (const g of existing) if (g.bridgeTo != null && byId.has(g.bridgeTo)) set.add(pairKey(g.sprout, byId.get(g.bridgeTo).sprout));
  return set;
}
