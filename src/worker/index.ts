// The Worker: routes a request to the SPARQL endpoint, the search endpoint,
// or the resolution of an ontology IRI with content negotiation.
//
//   /sparql          SPARQL endpoint, and its editor for browsers
//   /search?q=...    search over the terms
//   /                the ontology: home page, or the whole file in RDF
//   /<local name>    the term <namespace><local name>: page, or its triples in RDF
//
// Appending .ttl, .rdf, .jsonld, .nt or .html to a path forces the format.
// The files under /_ontopub/ are static assets, served without this Worker.

import { RDF_FORMATS } from "../shared";
import { negotiate } from "./conneg";
import { describe } from "./describe";
import { CORS_HEADERS, fetchData, getSite, message, text, type Env } from "./env";
import { getGraph } from "./graph";
import { homePage, notFoundPage, termPage } from "./html";
import { serializeRdf } from "./rdf";
import { handleSearch } from "./search";
import { handleSparql } from "./sparql";
import { pathToIri } from "./terms";

const HTML = "text/html";
// What a resource can be served as; HTML first, so it wins a bare */*.
const OFFERED = [HTML, ...RDF_FORMATS.map((format) => format.mediaType)] as const;
const EXTENSION = new RegExp(`\\.(html|${RDF_FORMATS.map((format) => format.extension).join("|")})$`);

// The endpoints answer every query from scratch: keep crawlers out of them.
const ROBOTS_TXT = (basePath: string) => `User-agent: *\nDisallow: ${basePath}/sparql\nDisallow: ${basePath}/search\n`;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (error) {
      console.error(error);
      return text(`Internal error: ${message(error)}\n`, 500);
    }
  },
};

async function route(request: Request, env: Env): Promise<Response> {
  const config = env.ONTOPUB;
  const url = new URL(request.url);
  if (request.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }
  if (url.pathname !== config.basePath && !url.pathname.startsWith(`${config.basePath}/`)) {
    return text("Not found\n", 404);
  }
  // The path below the base path the site is mounted at.
  const path = url.pathname.slice(config.basePath.length) || "/";

  if (path === "/robots.txt") return text(ROBOTS_TXT(config.basePath));
  if (config.sparql.enabled && (path === "/sparql" || path === "/sparql/")) {
    return handleSparql(request, url, env);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text("Method not allowed\n", 405, { Allow: "GET, HEAD, OPTIONS" });
  }
  if (config.search.enabled && path === "/search") {
    return handleSearch(url, env);
  }
  return resolve(request, url, path, env);
}

// Serves the ontology (path "/") or one of its terms, as a page or as RDF.
async function resolve(request: Request, url: URL, path: string, env: Env): Promise<Response> {
  const config = env.ONTOPUB;
  // The format: forced by a file extension, else negotiated.
  const extension = path.match(EXTENSION)?.[1];
  const local = extension ? path.slice(0, -extension.length - 1) : path;
  const format = extension
    ? (RDF_FORMATS.find((rdf) => rdf.extension === extension)?.mediaType ?? HTML)
    : negotiate(request.headers.get("Accept"), OFFERED);
  const headers = {
    ...CORS_HEADERS,
    "Content-Type": `${format}; charset=utf-8`,
    "Cache-Control": "public, max-age=600",
    Vary: "Accept",
  };
  const site = await getSite(env);
  const context = { site, config, origin: url.origin };

  // The ontology itself: its home page, or the file the build serialized.
  if (local === "/" || local === "") {
    if (format === HTML) return new Response(homePage(context), { headers });
    const file = RDF_FORMATS.find((rdf) => rdf.mediaType === format)!;
    return new Response((await fetchData(env, `ontology.${file.extension}`)).body, { headers });
  }

  // A term: every triple that mentions its IRI.
  const iri = pathToIri(config, config.basePath + local);
  const triples = iri ? await describe(await getGraph(env), iri) : [];
  if (!iri || triples.length === 0) {
    const notFound = { ...headers, "Cache-Control": "no-cache" };
    return format === HTML
      ? new Response(notFoundPage(context, iri ?? url.href), { status: 404, headers: notFound })
      : text(`No triple mentions <${iri ?? url.href}> in this ontology\n`, 404, { Vary: "Accept" });
  }
  if (format === HTML) return new Response(termPage(context, { iri, triples }), { headers });
  return new Response(serializeRdf(triples, format, site.prefixes), { headers });
}
