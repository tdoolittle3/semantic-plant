// Plant app.
//   Live:   /?plant=main            type → preview ghost while typing → commit chunks → grow
//   Static: /?tree=/samples/stream.tree.json&profile=wild   (no server state)
// Optional: &strangeness=0.9 (else the profile's own), &frame=plant (close-up), &az=<deg>
import { createScene } from "./scene.mjs";
import { grow } from "/engine/grow.mjs";
import { explain } from "/engine/profile.mjs";
import { takeChunks } from "/engine/chunk.mjs";

const params = new URLSearchParams(location.search);
const staticTree = params.get("tree");
const plantId = (params.get("plant") || "main").toLowerCase();
const strangeness = params.has("strangeness") ? Number(params.get("strangeness")) : undefined;
const $ = (id) => document.getElementById(id);

const sc = createScene($("stage"), { frame: params.get("frame") || "pot", az: Number(params.get("az") || 0) });
let segs = [], profile = null, plant = null;

async function getJson(url, opts) {
  const r = await fetch(url, opts);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || r.statusText), { status: r.status });
  return body;
}
const send = (url, method, body) => getJson(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function loadProfile(id) { profile = await getJson(id.includes("/") ? id : `/profiles/${id}.json`); }
function regrow(growSeg = null) {
  plant = grow(segs, profile, { strangeness });
  sc.setPlant(plant, { growSeg });
  window.__plant = { plant, segs, profile };
}

// ---------- hover card: which text grew this, and why does it look like this ----------
const bySeg = () => new Map(segs.map((s) => [s.id, s]));
function describe(id) {
  const m = bySeg(), s = m.get(id);
  if (!s || !plant) return null;
  const r = plant.resolved.bySeg.get(id);
  const st = plant.stems.find((x) => x.seg === id && x.kind === "stem");
  const lines = [`#${s.id} ${s.action}${s.bridgeTo != null ? ` + bridge→#${s.bridgeTo}` : ""} · plant ${s.sprout} (species from #${r.speciesFounder}) · ${plant.resolved.profile.id} v${plant.resolved.profile.version}`];
  if (s.parent != null && m.get(s.parent)) lines.push(`grew from: “${clip(m.get(s.parent).text, 60)}”`);
  if (st?.thickenedBy?.length) lines.push(`thickened by: “${st.thickenedBy.map((t) => clip(m.get(t)?.text, 50)).join("”, “")}”`);
  const top = Object.entries(r.trace)
    .filter(([name, t]) => t.inputs.length && !(["step", "smoothstep"].includes(profile.traits[name]?.curve) && t.t === 0))
    .sort((a, b) => Math.abs(b[1].t - 0.5) - Math.abs(a[1].t - 0.5)).slice(0, 5);
  for (const [name, t] of top) lines.push(explain(name, t));
  return { text: s.text, meta: lines.join("\n") };
}
window.__describe = describe;
window.__sc = sc;
const clip = (t = "", n) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

const card = $("card");
addEventListener("pointermove", (e) => {
  if (e.target.closest?.("#ui")) { card.hidden = true; return; }
  const id = sc.pick(e.clientX, e.clientY);
  const d = id != null ? describe(id) : null;
  if (!d) { card.hidden = true; return; }
  card.querySelector(".text").textContent = d.text;
  card.querySelector(".meta").textContent = d.meta;
  card.hidden = false;
  card.style.left = Math.min(e.clientX + 14, innerWidth - 440) + "px";
  card.style.top = Math.min(e.clientY + 14, innerHeight - card.offsetHeight - 90) + "px";
});

// ---------- toast ----------
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 3200);
}
function actionText(d, m = bySeg()) {
  const p = d.parent != null ? m.get(d.parent) : null;
  const what = {
    sprout: "a new plant sprouts",
    extend: `extends “${clip(p?.text, 40)}”`,
    branch: `branches from “${clip(p?.text, 40)}”`,
    thicken: `thickens “${clip(p?.text, 40)}”`,
  }[d.action] || d.action;
  const br = d.bridgeTo != null && m.get(d.bridgeTo) ? ` and reaches over to “${clip(m.get(d.bridgeTo).text, 30)}”` : "";
  return what + br;
}

// ---------- static mode ----------
async function startStatic() {
  $("ui").hidden = true;
  $("profile").hidden = true;
  const tree = await getJson(staticTree);
  segs = tree.segments;
  await loadProfile(params.get("profile") || "default");
  regrow();
  $("status").textContent = `${staticTree} · ${profile.id}`;
  window.__ready = true;
}

// ---------- live mode ----------
let previewSeq = 0, previewTimer = null, commitChain = Promise.resolve();

async function startLive() {
  const status = $("status");
  for (;;) {
    try {
      const h = await getJson("/api/health");
      if (h.ready) { status.textContent = `${plantId} · ${h.model.split("/").pop()} · calib ${h.calib}`; break; }
      status.textContent = h.error ? `embedder failed: ${h.error}` : "waking the roots…";
    } catch { status.textContent = "server unreachable…"; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const view = await getJson(`/api/plant/${encodeURIComponent(plantId)}`);
  segs = view.segments;
  await loadProfile(params.get("profile") || view.meta.profile || "default");
  regrow();

  const sel = $("profile");
  for (const p of await getJson("/api/profiles")) sel.add(new Option(`${p.id} v${p.version}`, p.id, false, p.id === profile.id));
  sel.title = "How text shapes the plant (regrows from the same text)";
  sel.addEventListener("change", async () => {
    await send(`/api/plant/${encodeURIComponent(plantId)}/profile`, "PUT", { profile: sel.value });
    await loadProfile(sel.value);
    regrow();
    toast(`regrown with profile “${profile.id}” — same text, different genetics`);
  });

  const input = $("say");
  input.addEventListener("input", () => {
    const { chunks, rest } = takeChunks(input.value);
    if (chunks.length) { input.value = rest; chunks.forEach(commit); }
    schedulePreview(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    const { chunks } = takeChunks(input.value, { force: true });
    input.value = "";
    chunks.forEach(commit);
    schedulePreview("");
  });
  input.focus();
  window.__ready = true;
}

function commit(text) {
  commitChain = commitChain.then(async () => {
    setThinking(true);
    try {
      const seg = await send(`/api/plant/${encodeURIComponent(plantId)}/chunks`, "POST", { text });
      segs.push(seg);
      regrow(seg.id);
      toast(actionText(seg));
    } catch (e) {
      toast(`couldn't grow that: ${e.message}`);
    } finally { setThinking(false); }
  });
  return commitChain;
}
function setThinking(on) { $("dot").classList.toggle("busy", on); }

function schedulePreview(text) {
  clearTimeout(previewTimer);
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  sc.setBudSize(words);
  if (words < 2) { sc.setGhost(null); $("hint").textContent = ""; return; }
  previewTimer = setTimeout(() => preview(text, ++previewSeq), 150);
}

// Grow the hypothetical segment with the real engine and show it as a ghost.
async function preview(text, seq) {
  let d;
  try { d = await send(`/api/plant/${encodeURIComponent(plantId)}/preview`, "POST", { text }); } catch { return; }
  if (seq !== previewSeq || !d) return; // stale
  const id = segs.length ? segs[segs.length - 1].id + 1 : 0;
  const hyp = { id, text, words: text.trim().split(/\s+/).length, punct: "", action: d.action, parent: d.parent, sprout: d.sprout, bridgeTo: d.bridgeTo, soil: d.soil, signals: d.signals };
  const g = grow([...segs, hyp], profile, { strangeness });
  const mine = g.stems.filter((s) => s.seg === id);
  let budAt = null, color = [0.55, 0.75, 0.45];
  const main = mine.find((s) => s.kind === "stem");
  if (main) { budAt = main.points[main.points.length - 1]; color = main.color; }
  else if (d.parent != null) {
    // thicken: ghost = a fattened copy of the limb it would thicken. Thicken
    // segments have no geometry of their own, so walk up to a real stem.
    const m = bySeg();
    let pid = d.parent, p = null;
    while (pid != null && !(p = plant.stems.find((s) => s.seg === pid && s.kind === "stem"))) pid = m.get(pid)?.parent ?? null;
    if (p) {
      budAt = p.points[Math.floor(p.points.length / 2)]; color = p.color;
      mine.push({ ...p, radii: p.radii.map((r) => r * 1.8) });
    }
  }
  sc.setGhost(mine, budAt, color);
  $("hint").textContent = "→ " + actionText(d);
}

(staticTree ? startStatic() : startLive()).catch((e) => { $("status").textContent = `error: ${e.message}`; console.error(e); });
