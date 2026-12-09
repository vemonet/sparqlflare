// The SPARQL endpoint (SPARQL 1.1 Protocol, queries only), answered by the
// rete engine. A browser opening it without a query gets the editor page.

import { RDF_FORMATS } from "../shared";
import { acceptsHtml, negotiate } from "./conneg";
import { CORS_HEADERS, getSite, message, text, type Env } from "./env";
import { getGraph } from "./graph";
import { sparqlPage } from "./html";
import { RESULTS_FORMATS, serializeRdf, serializeResults } from "./rdf";
import { parseTerm, type Triple } from "./terms";

// The engine's result envelope: terms are N-Triples tokens.
type Envelope =
  | { kind: "select"; vars: string[]; rows: Record<string, string>[] }
  | { kind: "ask"; boolean: boolean }
  | { kind: "construct"; triples: [string, string, string][] };

const RDF_TYPES = RDF_FORMATS.map((format) => format.mediaType);

export async function handleSparql(request: Request, url: URL, env: Env): Promise<Response> {
  const accept = request.headers.get("Accept");
  const query = await extractQuery(request, url);
  if (query === undefined) {
    if (env.SPARQLFLARE.sparql.editor && acceptsHtml(accept)) {
      const page = sparqlPage({ site: await getSite(env), config: env.SPARQLFLARE, origin: url.origin });
      return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", Vary: "Accept" } });
    }
    return text("Missing SPARQL query. Pass ?query=... or POST a SPARQL query body.\n", 400);
  }

  const graph = await getGraph(env);
  let result: Envelope;
  try {
    result = graph.queryRaw(query) as Envelope;
  } catch (error) {
    return text(`SPARQL query failed: ${message(error)}\n`, 400);
  }

  // SELECT and ASK answer in a results format, CONSTRUCT and DESCRIBE in RDF.
  let body: string;
  let contentType: string;
  if (result.kind === "construct") {
    contentType = negotiate(accept, RDF_TYPES);
    const triples = result.triples.map((triple) => triple.map(parseTerm) as Triple);
    body = serializeRdf(triples, contentType as (typeof RDF_TYPES)[number], (await getSite(env)).prefixes);
  } else {
    contentType = negotiate(accept, RESULTS_FORMATS);
    const rows =
      result.kind === "select"
        ? result.rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, token]) => [name, parseTerm(token)])))
        : [];
    body = serializeResults(
      result.kind === "select" ? { kind: "select", vars: result.vars, rows } : result,
      contentType as (typeof RESULTS_FORMATS)[number],
    );
  }
  return new Response(body, {
    headers: { ...CORS_HEADERS, "Content-Type": `${contentType}; charset=utf-8`, Vary: "Accept" },
  });
}

// The query, from wherever the SPARQL 1.1 Protocol puts it: the URL of a
// GET, the body of a POST application/sparql-query, or the form of a POST
// application/x-www-form-urlencoded. A POST without one falls back to the URL.
async function extractQuery(request: Request, url: URL): Promise<string | undefined> {
  if (request.method === "POST") {
    const contentType = request.headers.get("Content-Type") ?? "";
    if (contentType.includes("application/sparql-query")) {
      // Not request.text(): workerd warns for content types it does not
      // know to be text.
      return new TextDecoder().decode(await request.arrayBuffer());
    }
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const query = new URLSearchParams(await request.text()).get("query");
      if (query !== null) return query;
    }
  }
  return url.searchParams.get("query") ?? undefined;
}
