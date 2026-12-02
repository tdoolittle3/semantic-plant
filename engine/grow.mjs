// Semantic plant growth engine (stacks/plant/DESIGN.md §2–§4).
// Pure JS, no dependencies: segments in → plain geometry description out.
// Deterministic: the same segments always produce the same plant.
//
// Input segment (from the semantics layer / probe out/*.tree.json):
//   { id, text, action: sprout|extend|branch|thicken, parent, sprout, bridgeTo?,
//     valence -1..1, energy -1..1, pos3 [x,y,z] (frozen PCA, ~unit std),
//     parentSim, words, punct }
//
// Output:
//   { stems: [{ seg, kind: "stem"|"bridge"|"tendril", points:[[x,y,z]], radii:[], color:[r,g,b] }],
//     leaves: [{ seg, pos, dir, size, color }], thorns: [...], flowers: [...],
//     sprouts: [{ id, base }], pot: { radius, soilY } }

export const DEFAULTS = {
  potRadius: 2.6,
  soilY: 0,
  baseLength: 0.8,      // segment length before energy/order scaling
  orderDecay: 0.82,     // child length factor per branch order
  tipRadius: 0.018,     // radius of a fresh unthickened tip
  ringGain: 0.35,       // extra radius fraction per "thicken" ring
  ageGain: 0.012,       // secondary growth: radius fraction per later segment
  pipeExp: 2.2,         // da Vinci / pipe model exponent
  tropism: 0.35,        // upward pull
  crowdRadius: 0.22,
  crowdPush: 0.35,
  stemCone: 0.55,       // anti-stem cone radius around a sprout's base axis
  stemConeHeight: 1.2,
  minSproutGap: 0.42,
  strangeness: 0.5,     // global alien dial 0..1
};

const GOLDEN = Math.PI * (3 - Math.sqrt(5)); // ~137.5°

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

// Rotate v around unit axis k by angle a (Rodrigues).
function rotate(v, k, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
}
function anyPerp(d) {
  const t = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return nrm(cross(d, t));
}

// Deterministic PRNG seeded from text (so reloads regrow identically).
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

// Colour from valence/energy: positive → spring green, neutral → olive,
// negative → rust / bruised purple. Energy brightens and saturates.
export function traitColor(valence, energy, strangeness = 0.5) {
  const v = clamp(valence, -1, 1), e = clamp(energy, -1, 1);
  let hue = v >= 0 ? 95 + 35 * v : 95 + v * (95 - 20); // 130 green … 20 rust
  if (v < -0.55) hue = 20 - (v + 0.55) * 160 * strangeness; // wraps toward purple
  hue = ((hue % 360) + 360) % 360;
  const sat = 0.35 + 0.25 * (e + 1) / 2 + 0.15 * Math.abs(v);
  const lig = 0.30 + 0.12 * (e + 1) / 2 + 0.06 * v;
  return hsl(hue / 360, clamp(sat, 0, 1), clamp(lig, 0.12, 0.7));
}
function hsl(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)].map((x) => +x.toFixed(4));
}

// ---------- main ----------
export function grow(segments, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const S = o.strangeness;
  const byId = new Map();
  const out = { stems: [], leaves: [], thorns: [], flowers: [], sprouts: [], pot: { radius: o.potRadius, soilY: o.soilY } };
  const allPts = []; // for crowding: [x,y,z,segId]
  const sproutBase = new Map();
  const n = segments.length;

  // Sprout soil positions: (x, z) of the frozen projection, relaxed for spacing.
  function placeSprout(seg) {
    const R = o.potRadius * 0.82;
    let p = [clamp(seg.pos3[0] * 0.8 * R, -R, R), o.soilY, clamp(seg.pos3[2] * 0.8 * R, -R, R)];
    const r = Math.hypot(p[0], p[2]);
    if (r > R) p = [p[0] * R / r, o.soilY, p[2] * R / r];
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

  // Anti-stem cone: no heading downward near a sprout's base axis.
  function antiCone(p, dir, sproutId) {
    const b = sproutBase.get(sproutId);
    if (!b) return dir;
    const radial = Math.hypot(p[0] - b[0], p[2] - b[2]);
    if (radial < o.stemCone && p[1] < o.stemConeHeight && dir[1] < 0.15) {
      const away = radial > 1e-6 ? [(p[0] - b[0]) / radial, 0, (p[2] - b[2]) / radial] : [1, 0, 0];
      return nrm(add([dir[0], Math.max(0.25, Math.abs(dir[1])), dir[2]], mul(away, 0.6)));
    }
    if (p[1] < o.soilY + 0.08 && dir[1] < 0.1) return nrm([dir[0], 0.35, dir[2]]); // never into the soil
    return dir;
  }

  // March a tube from start in direction dir, one control point per ~word.
  function march(seg, start, dir, length, rand) {
    const steps = clamp(Math.round(seg.words / 2) + 3, 4, 14);
    const stepLen = length / steps;
    const heading = nrm(seg.pos3);
    const e01 = (seg.energy + 1) / 2;
    const curl = (0.15 + 0.5 * S) * (0.3 + e01); // wiggle amount
    const droop = Math.max(0, -seg.valence) * 0.5;
    const pts = [start];
    let p = start, d = dir;
    for (let i = 1; i <= steps; i++) {
      const wob = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
      const up = [0, o.tropism * (0.6 + 0.4 * seg.valence) - droop * (i / steps), 0];
      d = nrm(add(add(add(d, mul(wob, curl)), up), add(mul(heading, 0.08), mul(crowd(p, seg.id), o.crowdPush))));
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
    const rand = rng(hashStr(`${seg.id}:${seg.text}`));
    const node = { seg, rings: 1, children: [], pts: null, ord: 0, idx: i, kind: "stem" };
    byId.set(seg.id, node);
    const e01 = (seg.energy + 1) / 2;

    if (seg.action === "thicken") {
      let par = byId.get(seg.parent);
      while (par && !par.pts && par.seg.parent != null) par = byId.get(par.seg.parent);
      if (par && par.pts) { par.rings += 1; par.thickenedBy = (par.thickenedBy || []).concat(seg.id); }
      node.pts = null;
      continue;
    }

    // A thicken segment has no geometry: attach to whatever it thickened.
    let parentId = seg.parent;
    while (parentId != null && byId.get(parentId) && !byId.get(parentId).pts) parentId = byId.get(parentId).seg.parent;
    if (seg.action !== "sprout" && parentId != null && byId.get(parentId)) seg = { ...seg, parent: parentId }, node.seg = seg;

    if (seg.action === "sprout" || seg.parent == null || !byId.get(seg.parent)?.pts) {
      const base = placeSprout(seg);
      sproutBase.set(seg.sprout, base);
      out.sprouts.push({ id: seg.sprout, base, seg: seg.id });
      const tilt = nrm([seg.pos3[0] * 0.25, 1, seg.pos3[2] * 0.25]);
      node.pts = march(seg, base, tilt, o.baseLength * (1.1 + 0.5 * e01), rand);
      node.ord = 0;
    } else {
      const par = byId.get(seg.parent);
      par.children.push(node);
      node.parentNode = par;
      const pp = par.pts;
      const pd = nrm(sub(pp[pp.length - 1], pp[pp.length - 2]));
      if (seg.action === "extend" && !par.extended) {
        // Continue the tip; turn by semantic distance.
        par.extended = true;
        const turn = (1 - clamp(seg.parentSim ?? 0.7, 0, 1)) * (1.1 + 0.8 * S);
        const az = rand() * Math.PI * 2;
        const d = rotate(pd, rotate(anyPerp(pd), pd, az), turn);
        node.ord = par.ord;
        node.pts = march(seg, pp[pp.length - 1], d, o.baseLength * (0.8 + 0.5 * e01) * Math.pow(o.orderDecay, node.ord), rand);
      } else {
        // Side branch: golden-angle azimuth, 20–70° by novelty.
        const k = childCount.get(par.seg.id) || 0;
        childCount.set(par.seg.id, k + 1);
        const t = 0.35 + 0.55 * ((k * 0.618 + rand() * 0.3) % 1);
        const fi = Math.min(pp.length - 2, Math.floor(t * (pp.length - 1)));
        const start = lerp(pp[fi], pp[fi + 1], 0.5);
        const ld = nrm(sub(pp[fi + 1], pp[fi]));
        const novelty = 1 - clamp(seg.parentSim ?? 0.6, 0, 1);
        const angle = (20 + 50 * clamp(novelty * 2.2, 0, 1)) * Math.PI / 180;
        const azAxis = rotate(anyPerp(ld), ld, k * GOLDEN + par.idx);
        const d = rotate(ld, azAxis, angle);
        node.ord = par.ord + 1;
        node.attachT = fi / (pp.length - 1);
        node.pts = march(seg, start, d, o.baseLength * (0.7 + 0.5 * e01) * Math.pow(o.orderDecay, node.ord), rand);
      }
    }
  }

  // ---------- pipe model radii (children first, then parents) ----------
  const nodes = [...byId.values()].filter((nd) => nd.pts);
  const endR = new Map(); // radius at the END of a node
  const startR = new Map();
  function radiusOf(nd) {
    if (startR.has(nd)) return startR.get(nd);
    const own = o.tipRadius * (1 + o.ringGain * (nd.rings - 1)) * (1 + o.ageGain * (n - nd.idx));
    let end = own;
    let sum = Math.pow(own, o.pipeExp);
    for (const c of nd.children) sum += Math.pow(radiusOf(c), o.pipeExp);
    const start = Math.pow(sum, 1 / o.pipeExp);
    // children attached at the tip (extend) set the end radius
    const tipKids = nd.children.filter((c) => c.attachT == null);
    if (tipKids.length) end = Math.pow(tipKids.reduce((s, c) => s + Math.pow(radiusOf(c), o.pipeExp), Math.pow(own, o.pipeExp) * 0.3), 1 / o.pipeExp);
    endR.set(nd, end);
    startR.set(nd, start);
    return start;
  }
  nodes.forEach(radiusOf);

  for (const nd of nodes) {
    const seg = nd.seg;
    const r0 = startR.get(nd), r1 = endR.get(nd);
    const wobAmp = 0.12 * S * (1 - seg.valence) / 2;
    const radii = nd.pts.map((_, i) => {
      const t = i / (nd.pts.length - 1);
      return +(r0 + (r1 - r0) * t) * (1 + wobAmp * Math.sin(i * 2.3 + seg.id));
    });
    const color = traitColor(seg.valence, seg.energy, S);
    out.stems.push({ seg: seg.id, kind: "stem", points: nd.pts, radii, color, rings: nd.rings, thickenedBy: nd.thickenedBy || [] });

    const rand = rng(hashStr(`decor:${seg.id}`));
    const tip = nd.pts[nd.pts.length - 1];
    const tipDir = nrm(sub(tip, nd.pts[nd.pts.length - 2]));
    const isTip = nd.children.every((c) => c.attachT != null);

    // Leaves: along the segment and clustered at free tips.
    const nLeaves = Math.round(clamp(1 + 3 * (seg.valence + 1) / 2 + (isTip ? 3 : 0), 0, 7));
    for (let k = 0; k < nLeaves; k++) {
      const t = isTip && k >= nLeaves - 3 ? 0.92 + 0.08 * rand() : 0.25 + 0.6 * rand();
      const fi = Math.min(nd.pts.length - 2, Math.floor(t * (nd.pts.length - 1)));
      const pos = lerp(nd.pts[fi], nd.pts[fi + 1], rand());
      const ld = nrm(sub(nd.pts[fi + 1], nd.pts[fi]));
      const out_ = rotate(anyPerp(ld), ld, k * GOLDEN + seg.id);
      const dir = nrm(add(mul(out_, 1), [0, 0.4 + 0.4 * seg.valence, 0]));
      const size = 0.09 + 0.07 * (seg.valence + 1) / 2 + 0.03 * rand();
      const lc = traitColor(seg.valence * 0.8 + 0.2, seg.energy, S);
      out.leaves.push({ seg: seg.id, pos, dir, size, color: lc, spiky: +((1 - seg.valence) / 2).toFixed(3) });
    }

    // Thorns on negative growth.
    if (seg.valence < -0.2) {
      const nT = Math.round(3 + 10 * (-seg.valence - 0.2));
      for (let k = 0; k < nT; k++) {
        const fi = Math.floor(rand() * (nd.pts.length - 1));
        const pos = lerp(nd.pts[fi], nd.pts[fi + 1], rand());
        const ld = nrm(sub(nd.pts[fi + 1], nd.pts[fi]));
        const dir = nrm(add(rotate(anyPerp(ld), ld, rand() * Math.PI * 2), mul(ld, 0.3)));
        out.thorns.push({ seg: seg.id, pos, dir, length: 0.05 + 0.07 * -seg.valence, color: traitColor(seg.valence - 0.3, seg.energy, S) });
      }
    }

    // Modifiers.
    if (seg.punct === "!") {
      // At a free tip it blooms on the end; if the tip was later extended, it sits on the side as a bud.
      const fdir = isTip ? tipDir : nrm(add(anyPerp(tipDir), [0, 0.5, 0]));
      const fpos = isTip ? tip : add(tip, mul(fdir, r1 * 1.5));
      out.flowers.push({ seg: seg.id, pos: fpos, dir: fdir, size: 0.08 + 0.06 * (seg.energy + 1) / 2, hue: (330 + 80 * seg.valence + 360) % 360 });
    }
    if (seg.punct === "?") {
      // Tendril: tight helix off the tip.
      const pts = [];
      const ax = tipDir, p1 = anyPerp(ax), p2 = cross(ax, p1);
      for (let i = 0; i <= 24; i++) {
        const a = i * 0.55, rr = 0.05 * (1 - i / 30);
        pts.push(add(add(tip, mul(ax, i * 0.018)), add(mul(p1, Math.cos(a) * rr), mul(p2, Math.sin(a) * rr))));
      }
      out.stems.push({ seg: seg.id, kind: "tendril", points: pts, radii: pts.map((_, i) => 0.008 * (1 - i / 26)), color: traitColor(seg.valence + 0.3, seg.energy, S) });
    }
  }

  // ---------- bridges: smooth limb fused at both ends ----------
  for (const seg of segments) {
    if (seg.bridgeTo == null) continue;
    // Thicken segments have no geometry of their own: bridge from / to what they thickened.
    const solid = (nd) => { while (nd && !nd.pts && nd.seg.parent != null) nd = byId.get(nd.seg.parent); return nd; };
    const a = solid(byId.get(seg.id)), b = solid(byId.get(seg.bridgeTo));
    const from = a?.pts ? a.pts[a.pts.length - 1] : null;
    if (!from || !b?.pts) continue;
    let to = b.pts[0], best = Infinity;
    for (const q of b.pts) { const d = len(sub(q, from)); if (d < best) { best = d; to = q; } }
    const mid = add(lerp(from, to, 0.5), [0, 0.25 + 0.15 * best, 0]);
    const pts = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      pts.push(add(add(mul(from, (1 - t) ** 2), mul(mid, 2 * t * (1 - t))), mul(to, t * t)));
    }
    const r = o.tipRadius * 1.3;
    out.stems.push({ seg: seg.id, kind: "bridge", to: seg.bridgeTo, points: pts, radii: pts.map((_, i) => r * (1 + 0.6 * Math.sin(Math.PI * i / 16) ** 8 + 0.6 * (i === 0 || i === 16 ? 1 : 0))), color: traitColor(seg.valence, seg.energy, S) });
  }

  return out;
}
