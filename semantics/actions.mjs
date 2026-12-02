// Growth-action choice for a new chunk (DESIGN §2). Pure: no model, no I/O.
//   existing: [{ id, sprout, emb, action, parent }] in growth order
//   v:        embedding of the new chunk
//   T:        thresholds(cal, profile.actions)
// Returns { action, parent, sprout, bridgeTo, best, parentSim }.
import { dot } from "./calibrate.mjs";

export function decideAction(existing, v, T, bridgedPairs = bridgedFrom(existing)) {
  const sprouts = new Set(existing.map((s) => s.sprout));
  const nextSprout = sprouts.size ? Math.max(...sprouts) + 1 : 0;
  if (!existing.length) return { action: "sprout", parent: null, sprout: 0, bridgeTo: null, best: null, parentSim: null };

  let best = -1, s = -2;
  existing.forEach((g, k) => { const c = dot(v, g.emb); if (c > s) { s = c; best = k; } });
  const b = existing[best];
  let out;
  if (s < T.related && sprouts.size < T.maxSprouts) {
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

  // Bridge: strong match on a different sprout than the one we grow on.
  let bs = -2, bk = null;
  for (const g of existing) if (g.sprout !== out.sprout) { const c = dot(v, g.emb); if (c > bs) { bs = c; bk = g; } }
  out.bridgeTo = null;
  if (bk && bs >= T.bridge) {
    const key = pairKey(out.sprout, bk.sprout);
    if (!bridgedPairs.has(key)) out.bridgeTo = bk.id;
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
