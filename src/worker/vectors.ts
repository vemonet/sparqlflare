// Semantic search over the entity embeddings: the int8 rows the build wrote,
// compared to the query embedding with a plain scan. At 384 dimensions a
// scan of 10,000 entities takes a few milliseconds, so no index is needed.

export interface Vectors {
  /** One row of `dimensions` components per entity, in document id order. */
  rows: Int8Array;
  /** Length of each row, computed once. */
  norms: Float32Array;
  dimensions: number;
}

export function loadVectors(bytes: ArrayBuffer, dimensions: number): Vectors {
  const rows = new Int8Array(bytes);
  const norms = new Float32Array(rows.length / dimensions);
  for (let i = 0; i < norms.length; i++) {
    let sum = 0;
    for (let j = i * dimensions, end = j + dimensions; j < end; j++) sum += rows[j]! * rows[j]!;
    norms[i] = Math.sqrt(sum);
  }
  return { rows, norms, dimensions };
}

// The rows whose cosine similarity to the query is at least `threshold`,
// as [row, similarity].
export function nearest({ rows, norms, dimensions }: Vectors, query: number[], threshold: number): [number, number][] {
  const q = Float32Array.from(query);
  const qNorm = Math.sqrt(q.reduce((sum, x) => sum + x * x, 0));
  const hits: [number, number][] = [];
  for (let i = 0; i < norms.length; i++) {
    let dot = 0;
    for (let j = 0, offset = i * dimensions; j < dimensions; j++) dot += q[j]! * rows[offset + j]!;
    const similarity = dot / (qNorm * norms[i]!);
    if (similarity >= threshold) hits.push([i, similarity]);
  }
  return hits;
}

// Ranks the results of both searches together, as Orama's hybrid mode does:
// each side's scores are divided by its best one, then summed with equal
// weights. Returns [id, score], best first.
export function mergeScores(text: [string, number][], semantic: [string, number][]): [string, number][] {
  const merged = new Map<string, number>();
  for (const side of [text, semantic]) {
    const best = Math.max(...side.map(([, score]) => score));
    for (const [id, score] of side) merged.set(id, (merged.get(id) ?? 0) + (0.5 * score) / best);
  }
  return [...merged].sort((a, b) => b[1] - a[1]);
}
