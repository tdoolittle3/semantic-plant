// Chunk commit rule (DESIGN §1): a chunk commits on sentence punctuation
// (. ! ? ;), on Enter (force), or after maxWords words without punctuation —
// then split at the last comma if there is one late enough.
// Pure; used by the browser while typing and by tools/tests.

const END = /[.!?;]/;

// Returns { chunks: string[] (committed, trimmed), rest: string (still typing) }.
// A punctuation mark only commits once it is followed by whitespace (so "3.5"
// or "e.g." mid-typing do not commit on the dot) — unless force is set.
export function takeChunks(text, { maxWords = 20, force = false } = {}) {
  const chunks = [];
  let rest = text;
  for (;;) {
    const m = rest.match(/^([\s\S]*?[.!?;]+)(\s+)([\s\S]*)$/);
    if (!m) break;
    const c = m[1].trim();
    if (hasLetters(c)) chunks.push(c);
    rest = m[3];
  }
  // Long run without punctuation.
  for (;;) {
    const words = rest.trim().split(/\s+/).filter(Boolean);
    if (words.length <= maxWords) break; // commits when word maxWords+1 starts
    let cut = maxWords;
    for (let k = maxWords - 1; k >= 6; k--) if (/,$/.test(words[k - 1])) { cut = k; break; }
    chunks.push(words.slice(0, cut).join(" "));
    rest = words.slice(cut).join(" ") + (/\s$/.test(rest) ? " " : "");
  }
  if (force) {
    const c = rest.trim();
    if (hasLetters(c)) chunks.push(c);
    rest = "";
  }
  return { chunks, rest };
}

const hasLetters = (s) => s.replace(/[^\p{L}\p{N}]/gu, "").length >= 2;
export const endsSentence = (s) => END.test(s.trim().slice(-1));
