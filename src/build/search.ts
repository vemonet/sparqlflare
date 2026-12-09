// Builds the search index of the ontology's terms: an Orama full-text
// index, plus Workers AI embeddings for semantic search when credentials
// are available.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create, insertMultiple, save, type RawData } from "@orama/orama";
import type { ResolvedConfig } from "../config";
import { searchOptions } from "../shared";
import type { TermDoc } from "./ontology";
import { cfOutput } from "./cloudflare";

// Texts per embedding request: the Workers AI limit.
const BATCH_SIZE = 100;

export interface SearchIndex {
  /** The saved Orama full-text index, as JSON. */
  json: string;
  /** The term embeddings, see `quantize`; undefined for a full-text only index. */
  vectors?: Int8Array;
  /** Size of the embeddings. */
  dimensions?: number;
}

export function buildSearchIndex(docs: TermDoc[], config: ResolvedConfig): SearchIndex {
  let vectors: number[][] | undefined;
  if (config.search.semantic && docs.length > 0) {
    try {
      vectors = embed(
        docs.map((doc) => [doc.label, doc.synonyms, doc.description].filter(Boolean).join(". ")),
        config.search.embeddingModel,
        config.root,
      );
    } catch (error) {
      console.warn(
        `! Semantic search skipped, the index is full-text only: ${(error as Error).message}\n` +
          '  Log in with "npx cf auth login", or set CLOUDFLARE_API_TOKEN (with Workers AI permission)\n' +
          "  and CLOUDFLARE_ACCOUNT_ID. Set search.semantic to false to silence this warning.",
      );
    }
  }

  // The document id is the term's position, which is also its row in the
  // vectors file.
  const db = create(searchOptions());
  insertMultiple(
    db,
    docs.map((doc, i) => ({ ...doc, id: String(i), description: doc.description ?? "" })),
  );
  return {
    json: JSON.stringify(slim(save(db))),
    ...(vectors && { vectors: quantize(vectors), dimensions: vectors[0]!.length }),
  };
}

// Packs embeddings as one int8 row per vector, each scaled so that its
// largest component is 127: 1 byte per dimension instead of the 9 or so of
// JSON. Cosine similarity ignores the scale, and the rounding moves it by
// less than 0.01.
export function quantize(vectors: number[][]): Int8Array {
  const dimensions = vectors[0]?.length ?? 0;
  const rows = new Int8Array(vectors.length * dimensions);
  vectors.forEach((vector, i) => {
    const scale = 127 / (Math.max(...vector.map(Math.abs)) || 1);
    vector.forEach((x, j) => (rows[i * dimensions + j] = Math.round(x * scale)));
  });
  return rows;
}

// Shortens the term frequencies of a saved index, which Orama writes with
// 16 digits: 4 decimals rank the same.
function slim(raw: RawData): RawData {
  const { frequencies } = raw.index as { frequencies: Record<string, Record<string, Record<string, number>>> };
  for (const property of Object.values(frequencies)) {
    for (const tokens of Object.values(property)) {
      for (const token in tokens) tokens[token] = Math.round(tokens[token]! * 1e4) / 1e4;
    }
  }
  return raw;
}

// Embeds texts with a Workers AI model, through `cf ai run`: cf holds the
// credentials, from CLOUDFLARE_API_TOKEN or from a `cf auth login`.
function embed(texts: string[], model: string, cwd: string): number[][] {
  const dir = mkdtempSync(join(tmpdir(), "ontopub-"));
  const body = join(dir, "body.json");
  try {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      writeFileSync(body, JSON.stringify({ text: texts.slice(i, i + BATCH_SIZE) }));
      const output = JSON.parse(cfOutput(cwd, ["ai", "run", model, "--body", `@${body}`])) as EmbeddingOutput;
      const data = output.data ?? output.result?.data;
      if (!data) throw new Error(`Workers AI ${model} returned no embeddings`);
      vectors.push(...data);
    }
    return vectors;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// What an embedding model answers, with or without the API envelope.
interface EmbeddingOutput {
  data?: number[][];
  result?: { data?: number[][] };
}
