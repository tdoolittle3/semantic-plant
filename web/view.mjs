// Static viewer: loads a tree (segments) + a profile, runs the growth engine, renders it.
//   /?tree=/samples/stream.tree.json&profile=default|wild|/path.json&strangeness=0.5
//   (tree may also be /trees/<model>.tree.json from the probe)
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { grow } from "/engine/grow.mjs";
import { explain } from "/engine/profile.mjs";

const params = new URLSearchParams(location.search);
const treeUrl = params.get("tree") || "/samples/stream.tree.json";
const profileArg = params.get("profile") || "default";
const profileUrl = profileArg.includes("/") ? profileArg : `/profiles/${profileArg}.json`;
const strangeness = params.has("strangeness") ? Number(params.get("strangeness")) : undefined; // undefined → profile's own

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf3f1ec);
const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.05, 200);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

scene.add(new THREE.HemisphereLight(0xfffaf0, 0xb8a990, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(4, 9, 5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 8, bottom: -3, near: 1, far: 30 });
scene.add(sun);

// ---------- pot + soil ----------
function buildPot(pot) {
  const R = pot.radius + 0.18, H = 0.85;
  const prof = [
    [R * 0.72, -H], [R * 0.78, -H * 0.97], [R * 0.95, -H * 0.4], [R, -0.02], [R + 0.12, 0.02], [R + 0.12, 0.1], [R - 0.02, 0.1], [R - 0.06, 0.0],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const potMesh = new THREE.Mesh(
    new THREE.LatheGeometry(prof, 96),
    new THREE.MeshStandardMaterial({ color: 0xb8673f, roughness: 0.85, side: THREE.DoubleSide }),
  );
  potMesh.receiveShadow = true;
  potMesh.castShadow = true;
  const soilGeo = new THREE.CircleGeometry(R - 0.05, 96, 0, Math.PI * 2);
  soilGeo.rotateX(-Math.PI / 2);
  const pos = soilGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const r = Math.hypot(x, z) / R;
    pos.setY(i, pot.soilY - 0.01 + 0.025 * Math.sin(x * 9.1) * Math.cos(z * 7.3) * (1 - r) + 0.03 * (1 - r * r));
  }
  soilGeo.computeVertexNormals();
  const soil = new THREE.Mesh(soilGeo, new THREE.MeshStandardMaterial({ color: 0x3d2a1e, roughness: 1 }));
  soil.receiveShadow = true;
  const g = new THREE.Group();
  g.add(potMesh, soil);
  return g;
}

// ---------- variable-radius tubes, merged into one mesh ----------
function buildStems(stems) {
  const P = [], N = [], C = [], SEG = [], IDX = [];
  const RADIAL = 20;
  let base = 0;
  for (const st of stems) {
    const curve = new THREE.CatmullRomCurve3(st.points.map((p) => new THREE.Vector3(...p)), false, "centripetal");
    const M = Math.max(8, st.points.length * 4);
    const frames = curve.computeFrenetFrames(M, false);
    const col = new THREE.Color(...st.color);
    for (let i = 0; i <= M; i++) {
      const t = i / M;
      const p = curve.getPointAt(t);
      const ri = t * (st.radii.length - 1);
      const r = st.radii[Math.floor(ri)] + (st.radii[Math.min(st.radii.length - 1, Math.floor(ri) + 1)] - st.radii[Math.floor(ri)]) * (ri % 1);
      const n = frames.normals[i], b = frames.binormals[i];
      for (let j = 0; j <= RADIAL; j++) {
        const a = (j / RADIAL) * Math.PI * 2;
        const rl = r * (1 + (st.lobeDepth || 0) * Math.cos((st.lobes || 0) * a));
        const nx = Math.cos(a) * n.x + Math.sin(a) * b.x, ny = Math.cos(a) * n.y + Math.sin(a) * b.y, nz = Math.cos(a) * n.z + Math.sin(a) * b.z;
        P.push(p.x + nx * rl, p.y + ny * rl, p.z + nz * rl);
        N.push(nx, ny, nz);
        const shade = 0.92 + 0.08 * Math.sin(a * 3 + i);
        C.push(col.r * shade, col.g * shade, col.b * shade);
        SEG.push(st.seg);
      }
    }
    for (let i = 0; i < M; i++) for (let j = 0; j < RADIAL; j++) {
      const a = base + i * (RADIAL + 1) + j, b = a + RADIAL + 1;
      IDX.push(a, b, a + 1, b, b + 1, a + 1);
    }
    base += (M + 1) * (RADIAL + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(C, 3));
  g.setAttribute("segId", new THREE.Float32BufferAttribute(SEG, 1));
  g.setIndex(IDX);
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }));
  m.castShadow = m.receiveShadow = true;
  return m;
}

// ---------- instanced decorations ----------
function leafGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(0.45, 0.25, 0.4, 0.75, 0, 1);
  s.bezierCurveTo(-0.4, 0.75, -0.45, 0.25, 0, 0);
  const g = new THREE.ShapeGeometry(s, 8);
  const pos = g.attributes.position; // gentle fold along the midrib
  for (let i = 0; i < pos.count; i++) pos.setZ(i, Math.abs(pos.getX(i)) * 0.35);
  g.computeVertexNormals();
  return g;
}
const UP = new THREE.Vector3(0, 1, 0);
function instanced(geo, mat, items, place) {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  mesh.count = items.length;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), c = new THREE.Color();
  items.forEach((it, i) => {
    const { pos, dir, scale, color, roll = 0 } = place(it, i);
    q.setFromUnitVectors(UP, new THREE.Vector3(...dir).normalize());
    q.multiply(new THREE.Quaternion().setFromAxisAngle(UP, roll));
    s.set(...scale);
    m.compose(new THREE.Vector3(...pos), q, s);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.setRGB(...color));
  });
  mesh.castShadow = true;
  mesh.userData.items = items;
  return mesh;
}

// ---------- load + build ----------
const tree = await (await fetch(treeUrl)).json();
const segs = tree.segments;
const bySeg = new Map(segs.map((s) => [s.id, s]));
const profile = await (await fetch(profileUrl)).json();
const plant = grow(segs, profile, { strangeness });
window.__plant = { tree, plant };

scene.add(buildPot(plant.pot));
const stemMesh = buildStems(plant.stems);
scene.add(stemMesh);
const leafMesh = instanced(leafGeometry(), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.6 }), plant.leaves,
  (l, i) => ({ pos: l.pos, dir: l.dir, scale: [l.size * (1 - 0.45 * l.spiky), l.size * 1.6, l.size], color: l.color, roll: i * 2.4 }));
scene.add(leafMesh);
const thornMesh = instanced(new THREE.ConeGeometry(0.012, 1, 5).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ roughness: 0.5 }), plant.thorns,
  (t) => ({ pos: t.pos, dir: t.dir, scale: [1, t.length, 1], color: t.color }));
scene.add(thornMesh);
const petals = plant.flowers.flatMap((f) => Array.from({ length: f.petals }, (_, k) => ({ ...f, k })));
const petalMesh = instanced(leafGeometry(), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.4 }), petals, (p) => {
  const d = new THREE.Vector3(...p.dir).normalize();
  const side = new THREE.Vector3().crossVectors(d, Math.abs(d.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize();
  side.applyAxisAngle(d, (p.k / p.petals) * Math.PI * 2).add(d.clone().multiplyScalar(0.5)).normalize();
  const c = new THREE.Color().setHSL(p.hue / 360, 0.75, 0.68);
  return { pos: p.pos, dir: side.toArray(), scale: [p.size * 0.7, p.size * 1.3, p.size], color: [c.r, c.g, c.b] };
});
scene.add(petalMesh);
const centreMesh = instanced(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: 0.6 }), plant.flowers,
  (f) => ({ pos: f.pos, dir: f.dir, scale: [f.size * 0.35, f.size * 0.35, f.size * 0.35], color: [0.95, 0.78, 0.25] }));
scene.add(centreMesh);
const glowMesh = instanced(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85 }), plant.glows,
  (g) => ({ pos: g.pos, dir: [0, 1, 0], scale: [g.size, g.size, g.size], color: g.color }));
glowMesh.castShadow = false;
scene.add(glowMesh);

// Frame the plant.
const view = params.get("view") || "plant"; // "plant" = frame the growth, "pot" = whole pot
const box = new THREE.Box3().setFromObject(stemMesh).union(new THREE.Box3(new THREE.Vector3(-0.3, -0.1, -0.3), new THREE.Vector3(0.3, 0.1, 0.3)));
if (view === "pot") box.union(new THREE.Box3(new THREE.Vector3(-plant.pot.radius, -0.8, -plant.pot.radius), new THREE.Vector3(plant.pot.radius, 0.2, plant.pot.radius)));
const az = Number(params.get("az") ?? 0) * Math.PI / 180;
const centre = box.getCenter(new THREE.Vector3());
const size = box.getSize(new THREE.Vector3()).length();
controls.target.copy(centre);
camera.position.copy(centre).add(new THREE.Vector3(0.55, 0.35, 1).normalize().applyAxisAngle(UP, az).multiplyScalar(size * (view === "pot" ? 1.05 : 1.25)));
controls.update();

// ---------- hover card: which text grew this? ----------
const card = document.getElementById("card");
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
// The trace: which signals produced the most extreme traits of this segment.
function describe(id) {
  const s = bySeg.get(id);
  if (!s) return null;
  const r = plant.resolved.bySeg.get(id);
  const st = plant.stems.find((x) => x.seg === id && x.kind === "stem");
  const lines = [`#${s.id} ${s.action}${s.bridgeTo != null ? ` + bridge→#${s.bridgeTo}` : ""} · sprout ${s.sprout} (species from #${r.speciesFounder}) · profile ${plant.resolved.profile.id} v${plant.resolved.profile.version}`];
  if (st?.thickenedBy?.length) lines.push(`thickened by: “${st.thickenedBy.map((t) => bySeg.get(t)?.text).join("”, “")}”`);
  const top = Object.entries(r.trace).filter(([name, t]) => t.inputs.length && !(profile.traits[name]?.curve === "step" && t.t === 0)).sort((a, b) => Math.abs(b[1].t - 0.5) - Math.abs(a[1].t - 0.5)).slice(0, 5);
  for (const [name, t] of top) lines.push(explain(name, t));
  return { text: s.text, meta: lines.join("\n") };
}
renderer.domElement.addEventListener("pointermove", (e) => {
  mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const hit = ray.intersectObjects([stemMesh, leafMesh, thornMesh, petalMesh], false)[0];
  let id = null;
  if (hit?.object === stemMesh) id = stemMesh.geometry.attributes.segId.getX(hit.face.a);
  else if (hit?.instanceId != null) id = hit.object.userData.items[hit.instanceId]?.seg;
  const d = id != null ? describe(id) : null;
  if (!d) { card.style.display = "none"; return; }
  card.querySelector(".text").textContent = d.text;
  card.querySelector(".meta").textContent = d.meta;
  card.style.display = "block";
  card.style.left = Math.min(e.clientX + 14, innerWidth - 340) + "px";
  card.style.top = e.clientY + 14 + "px";
});

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
window.__ready = true;

window.__describe = describe;
