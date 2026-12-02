// Local dev/static server for the viewer (no deps).
//   /            → web/
//   /engine/     → engine/
//   /vendor/three/ → node_modules/three/
//   /trees/      → probe/out/   (probe output trees)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8799);
const MOUNTS = [
  ["/engine/", join(ROOT, "engine")],
  ["/vendor/three/", join(ROOT, "node_modules", "three")],
  ["/trees/", join(ROOT, "probe", "out")],
  ["/samples/", join(ROOT, "samples")],
  ["/profiles/", join(ROOT, "profiles")],
  ["/", join(ROOT, "web")],
];
const TYPES = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };

createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  for (const [prefix, dir] of MOUNTS) {
    if (!url.startsWith(prefix)) continue;
    let rel = url.slice(prefix.length) || "index.html";
    const file = normalize(join(dir, rel));
    if (!file.startsWith(dir)) break;
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      return res.end(body);
    } catch { break; }
  }
  res.writeHead(404).end("not found");
}).listen(PORT, () => console.log(`plant dev server http://localhost:${PORT}/`));
