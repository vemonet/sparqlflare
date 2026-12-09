// The build: turns the RDF file into the directory the cf CLI deploys.
//
//   .sparqlflare/
//     cloudflare.config.ts              generated Worker config, for the cf CLI
//     wrangler.config.ts, package.json  what cf needs to bundle the Worker
//     .htaccess                         redirect from the namespace, if needed
//     assets/<base path>/               the static files of `ui.public`, if any
//     assets/<base path>/_sparqlflare/
//       graph.rete                      the triples, for the SPARQL engine
//       graph.{ttl,rdf,jsonld,nt}.gz    the graph to download, gzipped
//       site.json                       entities, labels and metadata for the pages
//       search.json                     the Orama full-text search index
//       search.vec                      the entity embeddings, for semantic search

import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build as buildRete } from "rete-graph";
import type { ResolvedConfig } from "../config";
import { DATA_DIR, RDF_FORMATS, VECTORS_FILE, type RuntimeConfig } from "../shared";
import { serializeRdf } from "../worker/rdf";
import { iri, type Term, type Triple } from "../worker/terms";
import { readGraph } from "./graph";
import { buildSearchIndex } from "./search";
import { entityUrl, htaccess, writeCloudflareProject } from "./cloudflare";

const SH = "http://www.w3.org/ns/shacl#";
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const RDFS_COMMENT = "http://www.w3.org/2000/01/rdf-schema#comment";
const XSD_ANY_URI = "http://www.w3.org/2001/XMLSchema#anyURI";

// Builds the site of `config` and returns the output directory.
export async function build(config: ResolvedConfig): Promise<string> {
  const outDir = join(config.root, ".sparqlflare");
  const { basePath } = config;
  const dataDir = join(outDir, "assets", basePath, DATA_DIR);
  rmSync(join(outDir, "assets"), { recursive: true, force: true });
  // The deployer's static files, at the root of the site. Copied first, so
  // the files of the build win.
  if (config.ui.public) cpSync(config.ui.public, join(outDir, "assets", basePath), { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  // 1. Read the graph and list its entities.
  const { site, triples, docs } = readGraph(config);
  console.log(`- ${site.title}: ${triples.length} triples, ${docs.length} entities in ${config.namespace}`);
  if (docs.length === 0) {
    console.warn(
      `! No typed IRI of the graph starts with the namespace ${config.namespace}: ` +
        "no IRI will resolve. Check the namespace in the config.",
    );
  }

  // 2. The graph in every RDF format, for download and content negotiation.
  //    Gzipped, about 10 times smaller, to fit larger graphs in the size
  //    limit of a static asset: the Worker serves them with that encoding.
  for (const format of RDF_FORMATS) {
    const dump = gzipSync(serializeRdf(triples, format.mediaType, site.prefixes), { level: 9 });
    writeFileSync(join(dataDir, `graph.${format.extension}.gz`), dump);
  }

  // 3. The rete file queried by the Worker: the graph, plus the prefixes
  //    and example queries the SPARQL editor reads from the endpoint.
  const metadata = config.sparql.enabled ? sparqlMetadata(config, site.prefixes) : [];
  const rete = await buildRete(serializeRdf([...triples, ...metadata], "application/n-triples", {}), "nt");
  writeFileSync(join(dataDir, "graph.rete"), rete);
  console.log(`- graph.rete: ${(rete.length / 1024).toFixed(1)} kB`);

  // 4. The search index.
  let dimensions: number | undefined;
  if (config.search.enabled) {
    const index = buildSearchIndex(docs, config);
    dimensions = index.dimensions;
    writeFileSync(join(dataDir, "search.json"), index.json);
    console.log(`- search.json: ${(index.json.length / 1024).toFixed(1)} kB, full-text index`);
    if (index.vectors) {
      writeFileSync(join(dataDir, VECTORS_FILE), index.vectors);
      console.log(
        `- ${VECTORS_FILE}: ${(index.vectors.length / 1024).toFixed(1)} kB, ${config.search.embeddingModel} embeddings`,
      );
    }
  }

  // 5. Page data, asset headers, Cloudflare project files.
  writeFileSync(join(dataDir, "site.json"), JSON.stringify(site));
  writeFileSync(
    join(outDir, "assets", "_headers"),
    `${basePath}/${DATA_DIR}/*\n  Access-Control-Allow-Origin: *\n`,
  );
  const runtime: RuntimeConfig = {
    namespace: config.namespace,
    basePath,
    entityPath: config.entityPath,
    baseUrl: config.baseUrl,
    lang: config.lang,
    sparql: { enabled: config.sparql.enabled, editor: config.sparql.editor },
    search: {
      enabled: config.search.enabled,
      ...(dimensions && { embeddingModel: config.search.embeddingModel, dimensions }),
      limit: config.search.limit,
    },
  };
  writeCloudflareProject(config, runtime, outDir);

  // 6. The redirect from a namespace hosted elsewhere (w3id.org, purl.org...).
  if (!config.namespace.startsWith(config.baseUrl)) {
    writeFileSync(join(outDir, ".htaccess"), htaccess(config));
    console.log(
      `- .htaccess: redirects ${config.namespace} to ${entityUrl(config)}/ (see the file for how to use it)`,
    );
  }
  return outDir;
}

// SHACL prefix declarations and example queries, as the SIB SPARQL editor
// looks for them in the endpoint (https://github.com/sib-swiss/sparql-examples).
function sparqlMetadata(config: ResolvedConfig, prefixes: Record<string, string>): Triple[] {
  const base = `${config.baseUrl}/.well-known/sparql-examples/`;
  const literal = (value: string, datatype: string | null = null): Term => ({ kind: "literal", value, datatype, lang: null });
  const triples: Triple[] = [];

  Object.entries(prefixes).forEach(([prefix, namespace], i) => {
    const declaration: Term = { kind: "bnode", value: `_:prefix${i}`, datatype: null, lang: null };
    triples.push(
      [iri(`${base}prefixes`), iri(`${SH}declare`), declaration],
      [declaration, iri(`${SH}prefix`), literal(prefix)],
      [declaration, iri(`${SH}namespace`), literal(namespace, XSD_ANY_URI)],
    );
  });

  config.sparql.examples.forEach((example, i) => {
    // The query form decides the SHACL property: sh:select, sh:ask...
    const form = example.query.match(/\b(select|ask|construct|describe)\b/i)?.[1]?.toLowerCase() ?? "select";
    const subject = iri(`${base}${i + 1}`);
    triples.push(
      [subject, iri(RDF_TYPE), iri(`${SH}SPARQLExecutable`)],
      [subject, iri(RDFS_COMMENT), literal(example.comment)],
      [subject, iri(`${SH}${form}`), literal(example.query)],
    );
  });
  return triples;
}
