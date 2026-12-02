// Local text embedder (transformers.js, ONNX on CPU). Imported lazily so tests
// and tools that inject a fake embedder never load the model runtime.
export const DEFAULT_MODEL = "Xenova/bge-small-en-v1.5";

export async function createEmbedder({ model = DEFAULT_MODEL, cacheDir } = {}) {
  const { pipeline, env } = await import("@huggingface/transformers");
  if (cacheDir) env.cacheDir = cacheDir;
  const fe = await pipeline("feature-extraction", model, { dtype: "q8" });
  let chain = Promise.resolve();
  // Serialise inference calls: one ONNX session, avoid oversubscribing the CPU.
  const embed = (texts) => {
    const run = chain.then(async () => (await fe(texts, { pooling: "mean", normalize: true })).tolist());
    chain = run.catch(() => {});
    return run;
  };
  return { embed, model };
}
