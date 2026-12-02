# semantic-plant server (README.md).
#
# Debian slim, not alpine: transformers.js runs the embedding model through
# onnxruntime-node, whose prebuilt binaries are glibc-only.
# The model is downloaded at BUILD time into /app/models, so the container
# starts (and restarts) without reaching Hugging Face.
FROM node:22-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/tdoolittle3/semantic-plant"
LABEL org.opencontainers.image.description="Semantic plant: type text, grow a 3D plant from its embeddings"

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY semantics ./semantics
ENV PLANT_MODEL=Xenova/bge-small-en-v1.5 PLANT_MODEL_CACHE=/app/models
RUN node -e "import('./semantics/embedder.mjs').then(async m => { const e = await m.createEmbedder({ model: process.env.PLANT_MODEL, cacheDir: process.env.PLANT_MODEL_CACHE }); const [v] = await e.embed(['warm up']); console.log('model ok, dims', v.length); })" \
  && chown -R node:node /app/models

COPY server.mjs ./
COPY engine ./engine
COPY profiles ./profiles
COPY samples ./samples
COPY web ./web

# node = uid 1000 = ladybird's admin user, who owns ./data on the host.
# /data must exist and be writable even when no volume is mounted.
RUN mkdir -p /data && chown node:node /data
USER node
ENV PORT=8774 PLANT_DATA=/data NODE_ENV=production
EXPOSE 8774
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8774/api/health').then(r=>r.json()).then(h=>process.exit(h.ready?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
