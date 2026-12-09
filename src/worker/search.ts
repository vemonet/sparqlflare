// The search endpoint: the Orama index the build made, queried by full
// text, and the term embeddings, queried by meaning when the build made them.

import { create, getByID, load, search, type AnyOrama, type RawData } from "@orama/orama";
import { searchOptions, VECTORS_FILE, type SearchHit, type TermSummary } from "../shared";
import { CORS_HEADERS, fetchData, once, type Env } from "./env";
import { loadVectors, mergeScores, nearest } from "./vectors";

// Minimum cosine similarity for a term to count as a semantic match. With
// bge-small-en-v1.5, related texts score 0.6 to 0.8, unrelated ones up to 0.55.
const SIMILARITY = 0.6;
const MAX_LIMIT = 100;

// Restores the saved index once per isolate.
const getIndex = once(async (env): Promise<AnyOrama> => {
  const db = create(searchOptions());
  load(db, (await (await fetchData(env, "search.json")).json()) as RawData);
  return db;
});

// Loads the embeddings once per isolate, at the first semantic search.
const getVectors = once(async (env) =>
  loadVectors(await (await fetchData(env, VECTORS_FILE)).arrayBuffer(), env.ONTOPUB.search.dimensions!),
);

// GET /search?q=<text>&limit=<n>&kind=<Class|ObjectProperty|...>&mode=fulltext
export async function handleSearch(url: URL, env: Env): Promise<Response> {
  const config = env.ONTOPUB.search;
  const term = (url.searchParams.get("q") ?? "").trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || config.limit, 1), MAX_LIMIT);
  const kind = url.searchParams.get("kind");
  if (!term) return json({ mode: "fulltext", hits: [] });

  // Embed the query with the model the index was built with. If Workers AI
  // is unavailable, full-text search still answers.
  let vector: number[] | undefined;
  let degraded = false;
  if (config.embeddingModel && env.AI && url.searchParams.get("mode") !== "fulltext") {
    try {
      vector = (await env.AI.run(config.embeddingModel, { text: [term] })).data[0];
    } catch (error) {
      degraded = true;
      console.warn("Query embedding failed, falling back to full-text search:", error);
    }
  }

  const db = await getIndex(env);
  const fulltext = {
    term,
    properties: ["label", "synonyms", "description"],
    boost: { label: 3, synonyms: 2 },
    ...(kind && { where: { kind: { eq: kind } } }),
  };
  const document = (id: string) => getByID(db, id) as TermSummary | undefined;

  // [document id, score] of the results, best first. Hybrid: the full-text
  // matches and the terms close in meaning, ranked together.
  let ranked: [string, number][];
  if (vector) {
    const text = await search(db, { ...fulltext, limit: MAX_LIMIT });
    const semantic = nearest(await getVectors(env), vector, SIMILARITY)
      .map(([row, similarity]): [string, number] => [String(row), similarity])
      .filter(([id]) => !kind || document(id)?.kind === kind);
    ranked = mergeScores(
      text.hits.map((hit) => [hit.id, hit.score]),
      semantic,
    );
  } else {
    const text = await search(db, { ...fulltext, limit, tolerance: 1 });
    ranked = text.hits.map((hit) => [hit.id, hit.score]);
  }

  const hits: SearchHit[] = ranked.slice(0, limit).flatMap(([id, score]) => {
    const term = document(id);
    if (!term) return [];
    const { iri, kind, label, description } = term;
    return [{ iri, kind, label, ...(description ? { description } : {}), score }];
  });
  return json({ mode: vector ? "hybrid" : "fulltext", hits }, !degraded);
}

// Browsers may reuse an answer for 10 minutes, like the pages: the index
// only changes with a deploy. An answer that fell back to full-text is not
// kept.
function json(body: unknown, cache = true): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache ? "public, max-age=600" : "no-cache",
    },
  });
}
