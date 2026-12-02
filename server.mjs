// Semantic plant server: static UI + plant API, embeddings computed locally.
//
//   GET  /api/health                      { ready, model, calib }
//   GET  /api/profiles                    [{ id, version, description }]
//   GET  /api/plant/:id                   { meta, calib, segments }
//   POST /api/plant/:id/preview  {text}   what committing this text would do (live bud)
//   POST /api/plant/:id/chunks   {text}   commit a chunk → new segment
//   PUT  /api/plant/:id/profile  {profile} switch profile (regrow, no data change)
//
// Static: / → web/, /engine/, /profiles/, /samples/, /vendor/three/
// Env: PORT (8774), PLANT_DATA (./data), PLANT_MODEL (bge-small), PLANT_MODEL_CACHE
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCalibration } from "./semantics/calibrate.mjs";
import { PlantStore, httpError } from "./semantics/store.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".json": "application/json", ".css": "text/css", ".svg": "image/svg+xml" };
const MOUNTS = [
  ["/engine/", join(ROOT, "engine")],
  ["/profiles/", join(ROOT, "profiles")],
  ["/samples/", join(ROOT, "samples")],
  ["/vendor/three/", join(ROOT, "node_modules", "three")],
  ["/", join(ROOT, "web")],
];
const MAX_BODY = 16 * 1024;

export function createApp({ dataDir, profilesDir = join(ROOT, "profiles"), ready }) {
  // ready: Promise<{ embed, modelName }> — the server answers static + health while it loads.
  let store = null, info = { ready: false, model: null, calib: null, error: null };
  const boot = (async () => {
    try {
      const { embed, modelName } = await ready;
      const cal = await buildCalibration(embed, modelName);
      store = await new PlantStore({ dataDir, profilesDir, embed, cal }).init();
      info = { ready: true, model: modelName, calib: cal.hash, error: null };
    } catch (e) {
      info = { ...info, error: String(e.message || e) };
      console.error("plant: model/calibration failed:", e);
    }
  })();

  async function api(req, url) {
    const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
    if (parts[1] === "health") return info;
    if (!store) throw httpError(503, info.error ? `embedder failed: ${info.error}` : "warming up");
    if (parts[1] === "profiles" && req.method === "GET") return store.listProfiles();
    if (parts[1] === "plant" && parts[2]) {
      const id = parts[2];
      if (parts.length === 3 && req.method === "GET") return store.view(id);
      const body = req.method === "GET" ? {} : await readJson(req);
      if (parts[3] === "preview" && req.method === "POST") return store.preview(id, body.text);
      if (parts[3] === "chunks" && req.method === "POST") return store.commit(id, body.text);
      if (parts[3] === "profile" && req.method === "PUT") return store.setProfile(id, String(body.profile || ""));
    }
    throw httpError(404, "no such endpoint");
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    try {
      if (url.pathname.startsWith("/api/")) {
        const out = await api(req, url);
        return send(res, 200, JSON.stringify(out ?? null), "application/json");
      }
      if (req.method !== "GET" && req.method !== "HEAD") throw httpError(405, "method not allowed");
      return await serveStatic(res, decodeURIComponent(url.pathname));
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      return send(res, status, JSON.stringify({ error: e.message }), "application/json");
    }
  });
  server.boot = boot;
  return server;
}

async function serveStatic(res, path) {
  for (const [prefix, dir] of MOUNTS) {
    if (!path.startsWith(prefix)) continue;
    const file = normalize(join(dir, path.slice(prefix.length) || "index.html"));
    if (!file.startsWith(dir)) break;
    try {
      const body = await readFile(file);
      return send(res, 200, body, TYPES[extname(file)] || "application/octet-stream");
    } catch { break; }
  }
  throw httpError(404, "not found");
}

function send(res, status, body, type) {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(httpError(413, "body too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(httpError(400, "bad json")); } });
    req.on("error", reject);
  });
}

// ---------- main ----------
if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(process.env.PORT || 8774);
  const dataDir = process.env.PLANT_DATA || join(ROOT, "data");
  const ready = (async () => {
    const { createEmbedder, DEFAULT_MODEL } = await import("./semantics/embedder.mjs");
    const modelName = process.env.PLANT_MODEL || DEFAULT_MODEL;
    const t0 = Date.now();
    const { embed } = await createEmbedder({ model: modelName, cacheDir: process.env.PLANT_MODEL_CACHE || join(dataDir, "models") });
    console.log(`plant: embedder ${modelName} ready in ${Date.now() - t0} ms`);
    return { embed, modelName };
  })();
  const server = createApp({ dataDir, ready });
  server.listen(port, () => console.log(`plant: http://localhost:${port}/`));
  server.boot.then(() => console.log("plant: calibrated, API ready"));
}
