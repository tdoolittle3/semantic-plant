// Sprout placement in the pot (DESIGN §2 "Pot"). Pure: no model, no I/O.
//
// The first sprout of a pot goes in the centre. Every later sprout is placed so
// its soil distance to each existing sprout matches the semantic distance
// between their founding chunks — incremental MDS / trilateration:
//
//   minimise  Σ w_i (|p − p_i| − D_i)²   over p inside the pot,
//
// existing sprouts FIXED (they never move), D_i from the cosine between the new
// founder and founder i, w_i = 1 / D_i² (close relatives count more), plus a
// hard-ish penalty for coming closer than rules.minSproutGap. Deterministic:
// same founders + same new embedding → same spot.
import { dot, rankOf } from "./calibrate.mjs";

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// Usable soil radius: keep stems off the rim.
export const innerRadius = (rules) => rules.potRadius * 0.82;

// Cosine between two founders → target soil distance. The cosine is first turned
// into its percentile among the frozen reference-corpus pairs (model-independent
// scale), then rescaled against the sprout cut: a founder that only just missed
// joining the other sprout (percentile ≈ actions.related) wants to stand at the
// minimum gap; a founder as unlike it as the least similar reference pairs wants
// to stand a full pot radius away.
export function soilDistance(cal, cos, rules, relatedPct = 0.7) {
  const near = rules.minSproutGap, far = innerRadius(rules);
  const q = rankOf(cal.pairs, cos);
  const t = clamp(1 - q / relatedPct, 0, 1);
  return near + (far - near) * t;
}

// fixed: [{ soil: [x, z], D }] (D = target distance); opts: { radius, gap, seedAngle }
// Returns [x, z].
export function solvePlacement(fixed, { radius, gap, seedAngle = 0 }) {
  if (!fixed.length) return [0, 0];
  const w = fixed.map((f) => 1 / Math.max(f.D, 0.05) ** 2);
  const lam = 50 * Math.max(...w);
  const f = (x, z) => {
    let s = 0;
    for (let i = 0; i < fixed.length; i++) {
      const d = Math.hypot(x - fixed[i].soil[0], z - fixed[i].soil[1]);
      s += w[i] * (d - fixed[i].D) ** 2;
      if (d < gap) s += lam * (gap - d) ** 2;
    }
    return s;
  };
  const inPot = (x, z) => {
    const r = Math.hypot(x, z);
    return r > radius ? [(x * radius) / r, (z * radius) / r] : [x, z];
  };

  // Candidates: a ring around the most similar sprout at its target distance,
  // starting at the seed angle (listed first, so it wins ties), then a grid.
  const near = fixed.reduce((a, b) => (b.D < a.D ? b : a));
  const cands = [];
  for (let k = 0; k < 36; k++) {
    const a = seedAngle + (k * Math.PI * 2) / 36;
    cands.push(inPot(near.soil[0] + near.D * Math.cos(a), near.soil[1] + near.D * Math.sin(a)));
  }
  const step = radius / 12;
  for (let x = -radius; x <= radius + 1e-9; x += step) for (let z = -radius; z <= radius + 1e-9; z += step) {
    if (Math.hypot(x, z) <= radius) cands.push([x, z]);
  }
  let best = cands[0], bv = f(...best);
  for (const c of cands) { const v = f(...c); if (v < bv - 1e-12) { bv = v; best = c; } }

  // Pattern search from the best candidate.
  const dirs = Array.from({ length: 8 }, (_, k) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)]);
  for (let h = step / 2; h > 1e-3; ) {
    let moved = false;
    for (const [dx, dz] of dirs) {
      const c = inPot(best[0] + dx * h, best[1] + dz * h);
      const v = f(...c);
      if (v < bv - 1e-12) { bv = v; best = c; moved = true; break; }
    }
    if (!moved) h /= 2;
  }
  // Round for storage, staying inside the pot after rounding.
  const r = Math.hypot(best[0], best[1]), k = r > radius - 1e-3 ? (radius - 1e-3) / r : 1;
  return [+(best[0] * k).toFixed(3), +(best[1] * k).toFixed(3)];
}

// Soil spot for a new sprout founded by embedding v.
//   founders: [{ emb, soil: [x, z] }] — founding segments of existing sprouts
//   seedAngle: deterministic tie-breaker for the direction (from the PCA heading)
export function placeSprout(cal, founders, v, rules, { relatedPct = 0.7, seedAngle = 0 } = {}) {
  const fixed = founders.filter((f) => Array.isArray(f.soil)).map((f) => ({ soil: f.soil, D: soilDistance(cal, dot(v, f.emb), rules, relatedPct) }));
  return solvePlacement(fixed, { radius: innerRadius(rules), gap: rules.minSproutGap, seedAngle });
}

// Founding segment of every sprout, in growth order.
export function foundersOf(segs) {
  const seen = new Map();
  for (const s of segs) if (!seen.has(s.sprout) && s.action === "sprout") seen.set(s.sprout, s);
  return [...seen.values()];
}

export const seedAngleOf = (signals) => Math.atan2(signals?.pc3 || 0, signals?.pc1 || 0);
