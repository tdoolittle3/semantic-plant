// Semantic plant growth engine (stacks/plant/DESIGN.md §2–§4b).
// Pure JS, no dependencies: segments + profile in → plain geometry description out.
// Deterministic: the same segments + profile always produce the same plant.
//
// The engine never reads raw text signals for looks: everything visual comes
// from traits resolved by profile.mjs (resolveAll). The only structural inputs
// taken from segments are the growth action / parent / sprout / bridge links
// (chosen by the semantics layer), a sprout's soil spot (seg.soil, also chosen by
// the semantics layer from embeddings) and the heading signals named in profile.heading.
//
// Input segment: { id, text, action: sprout|extend|branch|thicken, parent, sprout,
//                  bridgeTo?, soil?: [x, z] (sprouts), signals: { valence, energy, pc1…pc8, parentSim }, words?, punct? }
// Output: { stems, leaves, thorns, flowers, glows, sprouts, pot, resolved }

import { resolveAll } from "./profile.mjs";

const GOLDEN_DEG = 137.507764;

// ---------- small vector helpers ----------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const nrm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const UPV = [0, 1, 0];

function rotate(v, k, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
}
function anyPerp(d) {
  const t = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return nrm(cross(d, t));
}
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hsl(hDeg, s, l) {
  const h = ((((hDeg % 360) + 360) % 360) / 360);
  s = clamp(s, 0, 1); l = clamp(l, 0, 1);
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)].map((x) => +x.toFixed(4));
}
// Optional species traits (absent in a profile → 0): speciesSat / speciesLight
// shift a whole plant's saturation / lightness; bark (0..1) mixes the stem toward
// woody brown so species read as herbaceous vs woody. Leaves keep their own green.
const BARK = [28, 0.32, 0.3];
function stemColor(T, dl = 0) {
  const s = T.saturation + (T.speciesSat ?? 0), l = T.lightness + (T.speciesLight ?? 0) + dl;
  const k = clamp(T.bark ?? 0, 0, 1);
  if (!k) return hsl(T.hue + T.moodHue, s, l);
  const g = hsl(T.hue + T.moodHue, s, l), b = hsl(BARK[0], BARK[1], BARK[2] + (T.speciesLight ?? 0) * 0.5 + dl);
  return g.map((x, i) => +(x + (b[i] - x) * k).toFixed(4));
}
const leafColor = (T) => hsl(T.hue + T.moodHue * 0.8 + T.leafHueOffset, T.saturation + (T.speciesSat ?? 0) + 0.08, T.lightness + (T.speciesLight ?? 0) + 0.1);

// ---------- main ----------
export function grow(segments, profile, { strangeness } = {}) {
  if (!profile?.traits) throw new Error("grow(segments, profile): profile required");
  const o = profile.rules;
  const resolved = resolveAll(segments, profile, { strangeness });
  const TR = (id) => resolved.bySeg.get(id).traits;
  const headingOf = (id) => {
    const sig = resolved.bySeg.get(id).signals;
    return (profile.heading || ["pc1", "pc2", "pc3"]).map((k) => sig[k] || 0);
  };

  const byId = new Map();
  const out = { stems: [], leaves: [], thorns: [], flowers: [], glows: [], sprouts: [], pot: { radius: o.potRadius, soilY: o.soilY }, resolved };
  const allPts = [];
  const sproutBase = new Map();
  const n = segments.length;

  // Fallback for sprouts without a stored soil spot (old data, static samples):
  // the frozen PCA heading, nudged apart from the sprouts already placed.
  function placeSprout(h) {
    const R = o.potRadius * 0.82, k = o.sproutSpread ?? 0.8;
    let p = [clamp(h[0] * k * R, -R, R), o.soilY, clamp(h[2] * k * R, -R, R)];
    for (let it = 0; it < 40; it++) {
      let moved = false;
      for (const b of sproutBase.values()) {
        const d = [p[0] - b[0], 0, p[2] - b[2]];
        const dl = Math.hypot(d[0], d[2]);
        if (dl < o.minSproutGap) {
          const push = dl < 1e-6 ? [1, 0, 0] : mul(d, 1 / dl);
          p = add(p, mul(push, (o.minSproutGap - dl) * 0.6 + 0.01));
          moved = true;
        }
      }
      const rr = Math.hypot(p[0], p[2]);
      if (rr > R) p = [p[0] * R / rr, o.soilY, p[2] * R / rr];
      if (!moved) break;
    }
    return p;
  }

  function crowd(p, selfId) {
    let push = [0, 0, 0];
    for (const q of allPts) {
      if (q[3] === selfId) continue;
      const d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      const dl = len(d);
      if (dl > 1e-6 && dl < o.crowdRadius) push = add(push, mul(d, (o.crowdRadius - dl) / (dl * o.crowdRadius)));
    }
    return push;
  }

  function antiCone(p, dir, sproutId) {
    const b = sproutBase.get(sproutId);
    if (b) {
      const radial = Math.hypot(p[0] - b[0], p[2] - b[2]);
      if (radial < o.stemCone && p[1] < o.stemConeHeight && dir[1] < 0.15) {
        const away = radial > 1e-6 ? [(p[0] - b[0]) / radial, 0, (p[2] - b[2]) / radial] : [1, 0, 0];
        return nrm(add([dir[0], Math.max(0.25, Math.abs(dir[1])), dir[2]], mul(away, 0.6)));
      }
    }
    if (p[1] < o.soilY + 0.08 && dir[1] < 0.1) return nrm([dir[0], 0.35, dir[2]]);
    return dir;
  }

  // March a tube; one control point per ~2 words. Looks come from traits T.
  function march(seg, T, start, dir, length, rand) {
    const steps = clamp(Math.round((seg.words ?? 10) / 2) + 3, 4, 14);
    const stepLen = length / steps;
    const heading = nrm(headingOf(seg.id));
    const pts = [start];
    let p = start, d = dir;
    for (let i = 1; i <= steps; i++) {
      const wob = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
      const up = [0, T.upright - T.droop * (i / steps), 0];
      d = nrm(add(add(add(d, mul(wob, T.wobble)), up), add(mul(heading, 0.08), mul(crowd(p, seg.id), o.crowdPush))));
      if (T.spiral) d = nrm(rotate(d, UPV, T.spiral * 0.35)); // species corkscrew
      d = antiCone(p, d, seg.sprout);
      p = add(p, mul(d, stepLen));
      pts.push(p);
    }
    for (const q of pts) allPts.push([q[0], q[1], q[2], seg.id]);
    return pts;
  }

  const childCount = new Map();

  for (let i = 0; i < n; i++) {
    let seg = segments[i];
    const T = TR(seg.id);
    const rand = rng(hashStr(`${seg.id}:${seg.text}`));
    const node = { seg, T, rings: 1, children: [], pts: null, ord: 0, idx: i };
    byId.set(seg.id, node);

    if (seg.action === "thicken") {
      let par = byId.get(seg.parent);
      while (par && !par.pts && par.seg.parent != null) par = byId.get(par.seg.parent);
      if (par && par.pts) { par.rings += 1; par.thickenedBy = (par.thickenedBy || []).concat(seg.id); }
      continue;
    }

    let parentId = seg.parent;
    while (parentId != null && byId.get(parentId) && !byId.get(parentId).pts) parentId = byId.get(parentId).seg.parent;
    if (seg.action !== "sprout" && parentId != null && byId.get(parentId)) { seg = { ...seg, parent: parentId }; node.seg = seg; }

    const baseLen = o.baseLength * T.internode * T.growth;
    if (seg.action === "sprout" || seg.parent == null || !byId.get(seg.parent)?.pts) {
      const h = headingOf(seg.id);
      const base = Array.isArray(seg.soil) && seg.action === "sprout" ? [seg.soil[0], o.soilY, seg.soil[1]] : placeSprout(h);
      sproutBase.set(seg.sprout, base);
      out.sprouts.push({ id: seg.sprout, base, seg: seg.id });
      node.pts = march(seg, T, base, nrm([h[0] * 0.25, 1, h[2] * 0.25]), baseLen * 1.3, rand);
    } else {
      const par = byId.get(seg.parent);
      par.children.push(node);
      const pp = par.pts;
      const pd = nrm(sub(pp[pp.length - 1], pp[pp.length - 2]));
      if (seg.action === "extend" && !par.extended) {
        par.extended = true;
        const az = rand() * Math.PI * 2;
        const d = rotate(pd, rotate(anyPerp(pd), pd, az), T.turn);
        node.ord = par.ord;
        node.pts = march(seg, T, pp[pp.length - 1], d, baseLen * Math.pow(o.orderDecay, node.ord), rand);
      } else {
        const k = childCount.get(par.seg.id) || 0;
        childCount.set(par.seg.id, k + 1);
        const t = 0.35 + 0.55 * ((k * 0.618 + rand() * 0.3) % 1);
        const fi = Math.min(pp.length - 2, Math.floor(t * (pp.length - 1)));
        const start = lerp(pp[fi], pp[fi + 1], 0.5);
        const ld = nrm(sub(pp[fi + 1], pp[fi]));
        const angle = clamp(T.branchAngle + 25 * (T.turn - 0.5), 10, 85) * Math.PI / 180;
        const azAxis = rotate(anyPerp(ld), ld, (k * T.phyllotaxis + par.idx * GOLDEN_DEG) * Math.PI / 180);
        node.ord = par.ord + 1;
        node.attachT = fi / (pp.length - 1);
        node.pts = march(seg, T, start, rotate(ld, azAxis, angle), baseLen * 0.85 * Math.pow(o.orderDecay, node.ord), rand);
      }
    }
  }

  // ---------- pipe model radii ----------
  const nodes = [...byId.values()].filter((nd) => nd.pts);
  const endR = new Map(), startR = new Map();
  function radiusOf(nd) {
    if (startR.has(nd)) return startR.get(nd);
    const own = o.tipRadius * nd.T.girth * (1 + o.ringGain * (nd.rings - 1)) * (1 + o.ageGain * (n - nd.idx));
    let sum = Math.pow(own, o.pipeExp);
    for (const c of nd.children) sum += Math.pow(radiusOf(c), o.pipeExp);
    const start = Math.pow(sum, 1 / o.pipeExp);
    let end = own;
    const tipKids = nd.children.filter((c) => c.attachT == null);
    if (tipKids.length) end = Math.pow(tipKids.reduce((s, c) => s + Math.pow(radiusOf(c), o.pipeExp), Math.pow(own, o.pipeExp) * 0.3), 1 / o.pipeExp);
    endR.set(nd, end); startR.set(nd, start);
    return start;
  }
  nodes.forEach(radiusOf);

  for (const nd of nodes) {
    const { seg, T } = nd;
    const r0 = startR.get(nd), r1 = endR.get(nd);
    const radii = nd.pts.map((_, i) => {
      const t = i / (nd.pts.length - 1);
      return (r0 + (r1 - r0) * t) * (1 + T.knobbly * Math.sin(i * 2.3 + seg.id));
    });
    out.stems.push({ seg: seg.id, kind: "stem", points: nd.pts, radii, color: stemColor(T), lobes: T.lobes, lobeDepth: T.lobeDepth, rings: nd.rings, thickenedBy: nd.thickenedBy || [] });

    const rand = rng(hashStr(`decor:${seg.id}`));
    const tip = nd.pts[nd.pts.length - 1];
    const tipDir = nrm(sub(tip, nd.pts[nd.pts.length - 2]));
    const isTip = nd.children.every((c) => c.attachT != null);

    const nLeaves = Math.round(clamp(T.leafDensity * 5 + (isTip ? 3 : 0), 0, 9));
    for (let k = 0; k < nLeaves; k++) {
      const t = isTip && k >= nLeaves - 3 ? 0.92 + 0.08 * rand() : 0.25 + 0.6 * rand();
      const fi = Math.min(nd.pts.length - 2, Math.floor(t * (nd.pts.length - 1)));
      const pos = lerp(nd.pts[fi], nd.pts[fi + 1], rand());
      const ld = nrm(sub(nd.pts[fi + 1], nd.pts[fi]));
      const outDir = rotate(anyPerp(ld), ld, (k * T.phyllotaxis + seg.id * 31) * Math.PI / 180);
      const dir = nrm(add(outDir, [0, 0.4 - T.droop * 0.8, 0]));
      out.leaves.push({ seg: seg.id, pos, dir, size: 0.11 * T.leafSize * (0.85 + 0.3 * rand()), color: leafColor(T), spiky: T.leafShape });
    }

    const nThorns = Math.round(T.thorns * 14);
    for (let k = 0; k < nThorns; k++) {
      const fi = Math.floor(rand() * (nd.pts.length - 1));
      const pos = lerp(nd.pts[fi], nd.pts[fi + 1], rand());
      const ld = nrm(sub(nd.pts[fi + 1], nd.pts[fi]));
      const dir = nrm(add(rotate(anyPerp(ld), ld, rand() * Math.PI * 2), mul(ld, 0.3)));
      out.thorns.push({ seg: seg.id, pos, dir, length: T.thornLength, color: stemColor(T, -0.08) });
    }

    if (T.flower >= 0.5) {
      const fdir = isTip ? tipDir : nrm(add(anyPerp(tipDir), [0, 0.5, 0]));
      const fpos = isTip ? tip : add(tip, mul(fdir, r1 * 1.5));
      out.flowers.push({ seg: seg.id, pos: fpos, dir: fdir, size: 0.08 + 0.05 * T.growth, hue: ((T.flowerHue % 360) + 360) % 360, petals: T.petals });
    }
    if (T.tendril >= 0.5) {
      const pts = [];
      const ax = tipDir, p1 = anyPerp(ax), p2 = cross(ax, p1);
      const hand = T.spiral < 0 ? -1 : 1;
      for (let i = 0; i <= 24; i++) {
        const a = hand * i * 0.55, rr = 0.05 * (1 - i / 30);
        pts.push(add(add(tip, mul(ax, i * 0.018)), add(mul(p1, Math.cos(a) * rr), mul(p2, Math.sin(a) * rr))));
      }
      out.stems.push({ seg: seg.id, kind: "tendril", points: pts, radii: pts.map((_, i) => 0.008 * (1 - i / 26)), color: stemColor(T, 0.08), lobes: 0, lobeDepth: 0 });
    }
    if (T.glow > 0.05 && isTip) out.glows.push({ seg: seg.id, pos: tip, size: 0.03 + 0.05 * T.glow, strength: T.glow, color: hsl(T.hue + T.moodHue + 180, 0.9, 0.65) });
  }

  // ---------- bridges: smooth limb fused at both ends ----------
  for (const seg of segments) {
    if (seg.bridgeTo == null) continue;
    const solid = (nd) => { while (nd && !nd.pts && nd.seg.parent != null) nd = byId.get(nd.seg.parent); return nd; };
    const a = solid(byId.get(seg.id)), b = solid(byId.get(seg.bridgeTo));
    if (!a?.pts || !b?.pts) continue;
    const from = a.pts[a.pts.length - 1];
    let to = b.pts[0], best = Infinity;
    for (const q of b.pts) { const d = len(sub(q, from)); if (d < best) { best = d; to = q; } }
    const mid = add(lerp(from, to, 0.5), [0, 0.25 + 0.15 * best, 0]);
    const pts = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      pts.push(add(add(mul(from, (1 - t) ** 2), mul(mid, 2 * t * (1 - t))), mul(to, t * t)));
    }
    const T = TR(seg.id);
    const r = o.tipRadius * 1.3 * T.girth;
    out.stems.push({ seg: seg.id, kind: "bridge", to: seg.bridgeTo, points: pts, radii: pts.map((_, i) => r * (1 + 0.6 * (i === 0 || i === 16 ? 1 : 0))), color: stemColor(T), lobes: 0, lobeDepth: 0 });
  }

  return out;
}
