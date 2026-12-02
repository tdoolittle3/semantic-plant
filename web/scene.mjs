// three.js scene for the plant: pot, merged stems, instanced leaves/thorns/
// flowers/glows, gentle sway, growth animation, a translucent "ghost" preview
// of what the text being typed would grow, and hover picking.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const UP = new THREE.Vector3(0, 1, 0);
const GROW_MS = 2600;

// Sway: bend geometry in world space, more with height (meshes sit at the origin).
const sway = { value: 0 };
function addSway(mat, amount = 1) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = sway;
    sh.vertexShader = "uniform float uTime;\n" + sh.vertexShader.replace(
      "mvPosition = modelViewMatrix * mvPosition;",
      `float hy = max(mvPosition.y, 0.0);
       mvPosition.xz += vec2(sin(uTime * 0.9 + mvPosition.y * 1.7 + mvPosition.x),
                             cos(uTime * 0.7 + mvPosition.y * 1.3 + mvPosition.z)) * ${(0.012 * amount).toFixed(4)} * hy * hy;
       mvPosition = modelViewMatrix * mvPosition;`,
    );
  };
  return mat;
}

// opts.frame: "pot" (default, whole pot) | "plant" (close on the growth); opts.az: orbit degrees.
export function createScene(parent = document.body, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  parent.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf3f1ec);
  const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.05, 200);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.49;
  let userMoved = false;
  controls.addEventListener("start", () => { userMoved = true; });

  scene.add(new THREE.HemisphereLight(0xfffaf0, 0xb8a990, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(4, 9, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 8, bottom: -3, near: 1, far: 30 });
  scene.add(sun);

  const mats = {
    stem: addSway(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 })),
    leaf: addSway(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.6 })),
    thorn: addSway(new THREE.MeshStandardMaterial({ roughness: 0.5 })),
    petal: addSway(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.4 })),
    centre: addSway(new THREE.MeshStandardMaterial({ roughness: 0.6 })),
    glow: addSway(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85 })),
    ghost: addSway(new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, roughness: 0.5, emissive: 0x3a3a3a }), 1.6),
  };
  const leafGeo = leafGeometry();
  const thornGeo = new THREE.ConeGeometry(0.012, 1, 5).translate(0, 0.5, 0);
  const sphereGeo = new THREE.IcosahedronGeometry(1, 2);

  let potGroup = null, plantGroup = null, growGroup = null, ghostGroup = null, bud = null;
  let current = null;        // { plant, segs }
  let growing = null;        // { seg, t0 }
  let pickables = [];
  let lastPotR = null;

  // ---------- builders ----------
  function buildPot(pot) {
    const R = pot.radius + 0.18, H = 0.85;
    const prof = [[R * 0.72, -H], [R * 0.78, -H * 0.97], [R * 0.95, -H * 0.4], [R, -0.02], [R + 0.12, 0.02], [R + 0.12, 0.1], [R - 0.02, 0.1], [R - 0.06, 0.0]]
      .map(([x, y]) => new THREE.Vector2(x, y));
    const potMesh = new THREE.Mesh(new THREE.LatheGeometry(prof, 96), new THREE.MeshStandardMaterial({ color: 0xb8673f, roughness: 0.85, side: THREE.DoubleSide }));
    potMesh.receiveShadow = potMesh.castShadow = true;
    const soilGeo = new THREE.CircleGeometry(R - 0.05, 96);
    soilGeo.rotateX(-Math.PI / 2);
    const pos = soilGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i), r = Math.hypot(x, z) / R;
      pos.setY(i, pot.soilY - 0.01 + 0.025 * Math.sin(x * 9.1) * Math.cos(z * 7.3) * (1 - r) + 0.03 * (1 - r * r));
    }
    soilGeo.computeVertexNormals();
    const soil = new THREE.Mesh(soilGeo, new THREE.MeshStandardMaterial({ color: 0x3d2a1e, roughness: 1 }));
    soil.receiveShadow = true;
    const g = new THREE.Group();
    g.add(potMesh, soil);
    return g;
  }

  // stems: [{ points, radii, color, lobes, lobeDepth, seg }]; reveal 0..1 truncates along the curve.
  function stemMesh(stems, mat, reveal = 1) {
    const P = [], N = [], C = [], SEG = [], IDX = [];
    const RADIAL = 20;
    let base = 0;
    for (const st of stems) {
      if (st.points.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(st.points.map((p) => new THREE.Vector3(...p)), false, "centripetal");
      const M = Math.max(8, st.points.length * 4);
      const frames = curve.computeFrenetFrames(M, false);
      const col = new THREE.Color(...st.color);
      // Rings along the tube: { p, n, b, tg, r, along, i }. along ∈ [-1, 1] bends
      // a ring of an end cap: the normal tilts toward ±tangent and the ring moves
      // past the end by r·along, shrinking to a pole — a rounded dome on each end,
      // so where one segment's tube ends and the next starts the joint reads as a
      // continuous ball instead of two open (see-through) ends with a wedge gap.
      const rings = [];
      for (let i = 0; i <= M; i++) {
        const t = (i / M) * reveal;
        const p = curve.getPointAt(t);
        const ri = t * (st.radii.length - 1), r0 = Math.floor(ri);
        let r = st.radii[r0] + ((st.radii[Math.min(st.radii.length - 1, r0 + 1)] ?? st.radii[r0]) - st.radii[r0]) * (ri - r0);
        if (reveal < 1) r *= 0.4 + 0.6 * reveal * (1 - 0.6 * (i / M)); // young growth is thinner, thinnest at the tip
        const fi = Math.min(M, Math.round(t * M));
        rings.push({ p, n: frames.normals[fi], b: frames.binormals[fi], tg: curve.getTangentAt(t), r, along: 0, i });
      }
      const CAP = 4;
      const cap = (end, sign) => Array.from({ length: CAP }, (_, k) => {
        const phi = ((CAP - k) / CAP) * (Math.PI / 2); // pole first
        return { ...end, along: sign * Math.sin(phi), rs: Math.cos(phi) };
      });
      const all = [...cap(rings[0], -1), ...rings, ...cap(rings[M], 1).reverse()];
      for (const ring of all) {
        const { p, n, b, tg, r, along, i } = ring, rs = ring.rs ?? 1;
        for (let j = 0; j <= RADIAL; j++) {
          const a = (j / RADIAL) * Math.PI * 2;
          const rl = r * (1 + (st.lobeDepth || 0) * Math.cos((st.lobes || 0) * a));
          const nx = Math.cos(a) * n.x + Math.sin(a) * b.x, ny = Math.cos(a) * n.y + Math.sin(a) * b.y, nz = Math.cos(a) * n.z + Math.sin(a) * b.z;
          P.push(p.x + nx * rl * rs + tg.x * r * along, p.y + ny * rl * rs + tg.y * r * along, p.z + nz * rl * rs + tg.z * r * along);
          N.push(nx * rs + tg.x * along, ny * rs + tg.y * along, nz * rs + tg.z * along);
          const shade = 0.92 + 0.08 * Math.sin(a * 3 + i);
          C.push(col.r * shade, col.g * shade, col.b * shade);
          SEG.push(st.seg);
        }
      }
      for (let i = 0; i < all.length - 1; i++) for (let j = 0; j < RADIAL; j++) {
        const a = base + i * (RADIAL + 1) + j, b = a + RADIAL + 1;
        IDX.push(a, b, a + 1, b, b + 1, a + 1);
      }
      base += all.length * (RADIAL + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(C, 3));
    g.setAttribute("segId", new THREE.Float32BufferAttribute(SEG, 1));
    g.setIndex(IDX);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = m.receiveShadow = mat.transparent !== true;
    return m;
  }

  function instanced(geo, mat, items, place) {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
    mesh.count = items.length;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), c = new THREE.Color(), roll = new THREE.Quaternion();
    items.forEach((it, i) => {
      const r = place(it, i);
      q.setFromUnitVectors(UP, new THREE.Vector3(...r.dir).normalize());
      q.multiply(roll.setFromAxisAngle(UP, r.roll || 0));
      s.set(...r.scale);
      m.compose(new THREE.Vector3(...r.pos), q, s);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c.setRGB(...r.color));
    });
    mesh.castShadow = !mat.transparent;
    mesh.userData.items = items;
    return mesh;
  }

  // Decorations; k(seg) = scale factor per segment (growth animation).
  function decorations(plant, k = () => 1) {
    const g = new THREE.Group();
    const leaves = plant.leaves.filter((l) => k(l.seg) > 0.01);
    const leafM = instanced(leafGeo, mats.leaf, leaves, (l, i) => {
      const f = k(l.seg);
      return { pos: l.pos, dir: l.dir, scale: [l.size * (1 - 0.45 * l.spiky) * f, l.size * 1.6 * f, l.size * f], color: l.color, roll: i * 2.4 };
    });
    const thorns = plant.thorns.filter((t) => k(t.seg) > 0.01);
    const thornM = instanced(thornGeo, mats.thorn, thorns, (t) => ({ pos: t.pos, dir: t.dir, scale: [k(t.seg), t.length * k(t.seg), k(t.seg)], color: t.color }));
    const flowers = plant.flowers.filter((f) => k(f.seg) > 0.01);
    const petals = flowers.flatMap((f) => Array.from({ length: f.petals }, (_, j) => ({ ...f, j })));
    const petalM = instanced(leafGeo, mats.petal, petals, (p) => {
      const d = new THREE.Vector3(...p.dir).normalize();
      const side = new THREE.Vector3().crossVectors(d, Math.abs(d.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize();
      side.applyAxisAngle(d, (p.j / p.petals) * Math.PI * 2).add(d.clone().multiplyScalar(0.5)).normalize();
      const c = new THREE.Color().setHSL(p.hue / 360, 0.75, 0.68), f = k(p.seg);
      return { pos: p.pos, dir: side.toArray(), scale: [p.size * 0.7 * f, p.size * 1.3 * f, p.size * f], color: [c.r, c.g, c.b] };
    });
    const centreM = instanced(sphereGeo, mats.centre, flowers, (f) => ({ pos: f.pos, dir: f.dir, scale: Array(3).fill(f.size * 0.35 * k(f.seg)), color: [0.95, 0.78, 0.25] }));
    const glows = plant.glows.filter((x) => k(x.seg) > 0.01);
    const glowM = instanced(sphereGeo, mats.glow, glows, (x) => ({ pos: x.pos, dir: [0, 1, 0], scale: Array(3).fill(x.size * k(x.seg)), color: x.color }));
    g.add(leafM, thornM, petalM, centreM, glowM);
    g.userData.pickables = [leafM, thornM, petalM];
    return g;
  }

  function dispose(obj) {
    if (!obj) return;
    obj.traverse((o) => { if (o.geometry && o.geometry !== leafGeo && o.geometry !== thornGeo && o.geometry !== sphereGeo) o.geometry.dispose(); o.dispose?.(); });
    obj.parent?.remove(obj);
  }

  // ---------- public ----------
  // plant: grow() output. growSeg: id of a just-committed segment to animate in.
  function setPlant(plant, { growSeg = null } = {}) {
    current = { plant };
    if (lastPotR !== plant.pot.radius) { dispose(potGroup); potGroup = buildPot(plant.pot); scene.add(potGroup); lastPotR = plant.pot.radius; }
    dispose(plantGroup); dispose(growGroup); growGroup = null;
    const animate = growSeg != null && plant.stems.some((s) => s.seg === growSeg);
    plantGroup = new THREE.Group();
    const still = plant.stems.filter((s) => !(animate && s.seg === growSeg));
    const stems = stemMesh(still, mats.stem);
    plantGroup.add(stems);
    const deco = decorations(plant, (id) => (animate && id === growSeg ? 0 : 1));
    plantGroup.add(deco);
    scene.add(plantGroup);
    pickables = [stems, ...deco.userData.pickables];
    growing = animate ? { seg: growSeg, t0: performance.now() } : null;
    autoFrame(plant);
  }

  function stepGrowth(now) {
    if (!growing || !current) return;
    const t = Math.min(1, (now - growing.t0) / GROW_MS);
    const e = 1 - Math.pow(1 - t, 3);
    dispose(growGroup);
    growGroup = new THREE.Group();
    const mine = current.plant.stems.filter((s) => s.seg === growing.seg);
    growGroup.add(stemMesh(mine.filter((s) => s.kind === "stem"), mats.stem, Math.max(0.02, e)));
    const late = Math.max(0, (e - 0.55) / 0.45);
    if (late > 0) {
      const rest = mine.filter((s) => s.kind !== "stem");
      if (rest.length) growGroup.add(stemMesh(rest, mats.stem, late));
      growGroup.add(decorations(current.plant, (id) => (id === growing.seg ? late : 0)));
    }
    scene.add(growGroup);
    if (t >= 1) { const p = current.plant; growing = null; setPlant(p); }
  }

  // Ghost: translucent preview of the hypothetical segment (stems) + a pulsing bud.
  function setGhost(stems, budAt = null, color = [0.5, 0.7, 0.4]) {
    dispose(ghostGroup); ghostGroup = null;
    mats.ghost.emissive.setRGB(...color.map((x) => 0.2 + x * 0.6)); // ghost glows in its own colour
    if (stems?.length) { ghostGroup = new THREE.Group(); ghostGroup.add(stemMesh(stems, mats.ghost)); scene.add(ghostGroup); }
    if (!bud) { bud = new THREE.Mesh(sphereGeo, new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.85, roughness: 0.4 })); scene.add(bud); }
    bud.visible = !!budAt;
    if (budAt) { bud.position.set(...budAt); bud.material.color.setRGB(...color); bud.material.emissive.setRGB(...color.map((x) => x * 0.35)); }
  }
  let budPulse = 0;
  function setBudSize(words) { budPulse = Math.min(1, words / 20); }

  // Frame the pot + plant until the user orbits; then leave the camera alone.
  function autoFrame(plant) {
    if (userMoved) return;
    const R = plant.pot.radius;
    const close = opts.frame === "plant" && plant.stems.length;
    const box = close ? new THREE.Box3(new THREE.Vector3(-0.2, 0, -0.2), new THREE.Vector3(0.2, 0.3, 0.2))
      : new THREE.Box3(new THREE.Vector3(-R * 0.7, -0.4, -R * 0.7), new THREE.Vector3(R * 0.7, 0.6, R * 0.7));
    if (close) box.makeEmpty();
    for (const s of plant.stems) for (const p of s.points) box.expandByPoint(new THREE.Vector3(...p));
    if (close) box.expandByScalar(0.15);
    const centre = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    controls.target.copy(centre);
    const dir = new THREE.Vector3(0.55, close ? 0.3 : 0.42, 1).normalize().applyAxisAngle(UP, ((opts.az || 0) * Math.PI) / 180);
    camera.position.copy(centre).add(dir.multiplyScalar(size * (close ? 1.25 : 1.15)));
    controls.update();
  }

  // ---------- hover ----------
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  function pick(clientX, clientY) {
    mouse.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObjects(pickables, false)[0];
    if (!hit) return null;
    if (hit.object.geometry.attributes.segId) return hit.object.geometry.attributes.segId.getX(hit.face.a);
    return hit.instanceId != null ? hit.object.userData.items[hit.instanceId]?.seg ?? null : null;
  }

  addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });
  renderer.setAnimationLoop((now) => {
    sway.value = now / 1000;
    stepGrowth(now);
    if (bud?.visible) bud.scale.setScalar(0.05 + 0.05 * budPulse + 0.012 * Math.sin(now / 180));
    controls.update();
    renderer.render(scene, camera);
  });

  const ghostInfo = () => {
    const box = ghostGroup ? new THREE.Box3().setFromObject(ghostGroup) : null;
    return { ghostMeshes: ghostGroup?.children.length || 0, verts: ghostGroup?.children[0]?.geometry.attributes.position.count || 0,
      box: box && [box.min.toArray().map((x) => +x.toFixed(2)), box.max.toArray().map((x) => +x.toFixed(2))],
      bud: !!bud?.visible, budPos: bud?.position.toArray().map((x) => +x.toFixed(2)), budScale: +(bud?.scale.x || 0).toFixed(3) };
  };
  return { setPlant, setGhost, setBudSize, pick, ghostInfo, isGrowing: () => !!growing, renderer };
}

function leafGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(0.45, 0.25, 0.4, 0.75, 0, 1);
  s.bezierCurveTo(-0.4, 0.75, -0.45, 0.25, 0, 0);
  const g = new THREE.ShapeGeometry(s, 8);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, Math.abs(pos.getX(i)) * 0.35);
  g.computeVertexNormals();
  return g;
}
