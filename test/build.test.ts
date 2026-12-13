// The build pipeline on the small bike ontology (example/bike.ttl): term extraction, the rete
// file, IRI descriptions read back from it, and the search index.

import { resolve } from "node:path";
import { create, load, search } from "@orama/orama";
import { build as buildRete, open, type Graph } from "rete-graph";
import { beforeAll, describe as suite, expect, it } from "vitest";
import { readGraph, type GraphData } from "../src/build/graph";
import { buildSearchIndex, quantize } from "../src/build/search";
import { cloudflareConfig, htaccess, workerdConfig } from "../src/build/cloudflare";
import { resolveConfig } from "../src/config";
import { searchOptions } from "../src/shared";
import { describe } from "../src/worker/describe";
import { lookupTerms } from "../src/worker/labels";
import { serializeRdf } from "../src/worker/rdf";
import { iriToPath, pathToIri } from "../src/worker/terms";
import { loadVectors, mergeScores, nearest } from "../src/worker/vectors";

const NS = "https://w3id.org/sparqlflare-example/";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const config = resolveConfig(
  {
    name: "sparqlflare-example",
    namespace: NS,
    baseUrl: "https://example.workers.dev/",
    graph: "bike.ttl",
    // The default predicates, plus the alternative labels
    search: { predicates: [`${RDFS}label`, `${RDFS}comment`, "http://www.w3.org/2004/02/skos/core#altLabel"] },
  },
  resolve(import.meta.dirname, "../example"),
);

let ontology: GraphData;
let graph: Graph;

beforeAll(async () => {
  ontology = readGraph(config);
  graph = await open(await buildRete(serializeRdf(ontology.triples, "application/n-triples", {}), "nt"));
});

suite("config", () => {
  it("fills in defaults and requires baseUrl for a w3id.org namespace", () => {
    expect(config.baseUrl).toBe("https://example.workers.dev");
    expect(config.sparql).toEqual({ enabled: true, editor: true, examples: [] });
    // Semantic search is opt-in
    expect(resolveConfig({ name: "x", namespace: "https://onto.example.org/", graph: "o.ttl" }, ".").search.semantic).toBe(
      false,
    );
    expect(() => resolveConfig({ name: "x", namespace: NS, graph: "o.ttl" }, ".")).toThrow(/baseUrl/);
    // Search indexes rdfs:label and rdfs:comment unless told otherwise
    const defaults = resolveConfig({ name: "x", namespace: "https://onto.example.org/", graph: "o.ttl", search: { predicates: [] } }, ".");
    expect(defaults.search.predicates).toEqual([`${RDFS}label`, `${RDFS}comment`]);
    expect(resolveConfig({ name: "x", namespace: "https://onto.example.org/", graph: "o.ttl" }, ".").baseUrl).toBe(
      "https://onto.example.org",
    );
    expect(() => resolveConfig({ name: "x", namespace: "https://example.org/onto", graph: "o.ttl" }, ".")).toThrow(
      /ending in/,
    );
  });

  it("serves entities under entityPath, or at the namespace path when the site hosts it", () => {
    const at = (namespace: string, baseUrl?: string, entityPath?: string) =>
      resolveConfig({ name: "x", namespace, graph: "o.ttl", ...(baseUrl && { baseUrl }), ...(entityPath && { entityPath }) }, ".")
        .entityPath;
    // The configured path, at the root with "/"
    expect(at(NS, "https://example.org", "/resolve/")).toBe("/resolve");
    expect(at(NS, "https://example.org", "id/thing")).toBe("/id/thing");
    expect(at(NS, "https://example.org", "/")).toBe("");
    expect(at(NS, "https://example.org/site", "/")).toBe("/site");
    expect(() => at(NS, "https://example.org", "/sparql")).toThrow(/entityPath/);
    expect(() => at(NS, "https://example.org", "/a b")).toThrow(/entityPath/);
    expect(htaccess(resolveConfig({ ...config, entityPath: "/" }, config.root))).toContain(
      "RewriteRule ^(.*)$ https://example.workers.dev/$1 [R=303,NE,L]",
    );
    // Namespace hosted elsewhere, or a hash namespace: a path of the site
    expect(config.entityPath).toBe("/entity");
    expect(at("https://w3id.org/kg/", "https://example.org/site")).toBe("/site/entity");
    expect(at("https://example.org/onto#", "https://example.org/onto")).toBe("/onto/entity");
    // Namespace on the site: its IRIs are the URLs
    expect(at("https://kg.example.org/id/", "https://kg.example.org")).toBe("/id");
    expect(at("https://onto.example.org/")).toBe("");
  });

  it("writes the Worker config for the cf CLI", () => {
    const runtime = { search: { enabled: true, limit: 10 } } as Parameters<typeof cloudflareConfig>[1];
    const file = cloudflareConfig({ ...config, worker: { domains: ["onto.example.org"] } }, runtime, "../worker.js");
    expect(file).toContain('"name":"sparqlflare-example","entrypoint":"../worker.js"');
    expect(file).toContain('"domains":["onto.example.org"]');
    expect(file).toContain("ASSETS: bindings.assets()");
    // Workers AI is bound only when the index holds embeddings.
    expect(file).not.toContain("bindings.ai");
    runtime.search.embeddingModel = "@cf/baai/bge-small-en-v1.5";
    expect(cloudflareConfig(config, runtime, "../worker.js")).toContain("AI: bindings.ai(");
  });

  it("writes the Worker config for a self-hosted workerd", () => {
    const runtime = { search: { enabled: true, limit: 10, embeddingModel: "@cf/baai/bge-small-en-v1.5" } };
    const project = JSON.parse(
      workerdConfig({ ...config, worker: { domains: ["onto.example.org"] } }, runtime as Parameters<typeof workerdConfig>[1]),
    );
    expect(project.vars.SPARQLFLARE).toEqual(runtime);
    expect(project.assets).toEqual({ directory: "../assets", binding: "ASSETS" });
    // workerd refuses the fields it does not know: no AI binding, no Cloudflare routing.
    expect(Object.keys(project)).toEqual(["name", "main", "compatibility_date", "no_bundle", "assets", "vars"]);
  });

  it("reads the page layout and styles the config points to", () => {
    expect(ontology.site.layout).toContain("{{content}}");
    expect(ontology.site.css).toBeUndefined();
    const custom = readGraph({ ...config, ui: { css: resolve(config.root, "style.css"), layout: resolve(config.root, "layout.html") } });
    expect(custom.site.css).toContain("--accent");
    expect(custom.site.layout).toContain("<footer");
  });

  it("writes the .htaccess redirect to the site", () => {
    const file = htaccess(config);
    expect(file).toContain("RewriteRule ^(.*)$ https://example.workers.dev/entity/$1 [R=303,NE,L]");
    expect(file).toContain("sparqlflare-example/.htaccess");
  });
});

suite("readGraph", () => {
  it("reads the ontology metadata", () => {
    expect(ontology.site.title).toBe("Bike Ontology");
    expect(ontology.site.version).toBe("1.0.0");
    expect(ontology.site.ontologyIri).toBe("https://w3id.org/sparqlflare-example");
    expect(ontology.site.prefixes["sparqlflare-example"]).toBe(NS);
    expect(ontology.site.tripleCount).toBe(ontology.triples.length);
  });

  it("uses the vann:preferredNamespacePrefix of the ontology", () => {
    // core.owl declares xmlns:core for its namespace, and prefers "up"
    const uniprot = resolveConfig(
      { name: "uniprot", namespace: "http://purl.uniprot.org/core/", baseUrl: "https://example.workers.dev", graph: "core.owl" },
      resolve(import.meta.dirname, "../example"),
    );
    const { prefixes } = readGraph(uniprot).site;
    expect(prefixes.up).toBe("http://purl.uniprot.org/core/");
    expect(prefixes.core).toBeUndefined();
  });

  it("lists the entities of the namespace with kind, label and indexed text", () => {
    const byIri = Object.fromEntries(ontology.docs.map((doc) => [doc.iri, doc]));
    expect(ontology.docs).toHaveLength(20);
    expect(byIri[`${NS}Bicycle`]).toMatchObject({ kind: "Class", label: "Bicycle" });
    // Values of the configured predicates, without the name itself
    expect(byIri[`${NS}Bicycle`]?.text.split("\n").sort()).toEqual([
      "A human-powered vehicle with two wheels, steered with handlebars.",
      "Bike",
      "Cycle",
      "Velo",
    ]);
    // With the default predicates, alternative labels are not indexed
    const defaults = readGraph({ ...config, search: { ...config.search, predicates: [`${RDFS}label`, `${RDFS}comment`] } });
    expect(defaults.docs.find((doc) => doc.iri === `${NS}Rider`)?.text).toBe("A person who rides a vehicle.");
    expect(byIri[`${NS}hasPart`]?.kind).toBe("ObjectProperty");
    expect(byIri[`${NS}weight`]?.kind).toBe("DatatypeProperty");
    expect(byIri[`${NS}Steel`]?.kind).toBe("Individual");
    // The home page list and the counts, without the indexed text
    expect(ontology.home).toHaveLength(20);
    expect(ontology.home[0]).not.toHaveProperty("text");
    // Classes carry their named superclasses, for the tree of the home page
    expect(ontology.home.find((entity) => entity.iri === `${NS}Bicycle`)?.parents).toEqual([`${NS}Vehicle`]);
    expect(ontology.home.find((entity) => entity.iri === `${NS}Vehicle`)).not.toHaveProperty("parents");
    expect(ontology.site.entityCounts).toMatchObject({ Class: 10, ObjectProperty: 4, Individual: 3 });
  });
});

suite("describe", () => {
  const tokens = (triples: Awaited<ReturnType<typeof describe>>) =>
    triples.map(([s, p, o]) => [s.value, p.value.replace(/^.*[#/]/, ""), o.value]);

  it("returns the triples of an IRI with its blank node restrictions", async () => {
    const triples = tokens(await describe(graph, `${NS}Bicycle`));
    expect(triples).toContainEqual([`${NS}Bicycle`, "label", "Bicycle"]);
    // Both restrictions, complete.
    expect(triples.filter(([, p, o]) => p === "someValuesFrom" && [`${NS}Frame`, `${NS}Wheel`].includes(o!))).toHaveLength(2);
    // Subclasses point to it.
    expect(triples).toContainEqual([`${NS}CargoBicycle`, "subClassOf", `${NS}Bicycle`]);
  });

  it("follows a blank node that mentions the IRI up to its named owner", async () => {
    const triples = tokens(await describe(graph, `${NS}Frame`));
    const restriction = triples.find(([, p, o]) => p === "someValuesFrom" && o === `${NS}Frame`)![0];
    expect(triples).toContainEqual([`${NS}Bicycle`, "subClassOf", restriction]);
    expect(triples).toContainEqual([restriction, "onProperty", `${NS}hasPart`]);
  });

  it("describes any IRI the graph mentions, not only the listed entities", async () => {
    // Untyped and only ever an object: not an entity, still resolvable
    expect(ontology.docs.some((doc) => doc.iri === `${NS}BicycleGuide`)).toBe(false);
    expect(tokens(await describe(graph, `${NS}BicycleGuide`))).toEqual([[`${NS}Bicycle`, "seeAlso", `${NS}BicycleGuide`]]);
    // An IRI outside the namespace too
    const uses = tokens(await describe(graph, "http://www.w3.org/2004/02/skos/core#altLabel"));
    expect(uses).toContainEqual([`${NS}Rider`, "altLabel", "Cyclist"]);
  });

  it("includes uses as predicate, and nothing for an unknown IRI", async () => {
    expect(tokens(await describe(graph, `${NS}hasPart`))).toContainEqual([`${NS}hasPart`, "inverseOf", `${NS}partOf`]);
    expect(await describe(graph, `${NS}Nope`)).toEqual([]);
  });
});

suite("page labels", () => {
  it("reads labels with the same rule as the build, and which IRIs the graph describes", () => {
    const iris = ontology.docs.map((doc) => doc.iri);
    const { labels } = lookupTerms(graph, [...iris, `${NS}Nope`], [], "en");
    for (const doc of ontology.docs) {
      if (labels[doc.iri]) expect(labels[doc.iri]).toBe(doc.label);
    }
    expect(labels[`${NS}Bicycle`]).toBe("Bicycle");
    expect(labels[`${NS}Nope`]).toBeUndefined();
    // Only subjects of a triple are described: BicycleGuide is an object only
    const { described } = lookupTerms(graph, [], [`${NS}Bicycle`, `${NS}BicycleGuide`, "bad iri>"], "en");
    expect([...described]).toEqual([`${NS}Bicycle`]);
  });
});

suite("search index", () => {
  it("finds entities by name and by the values of the indexed predicates", async () => {
    const index = buildSearchIndex(ontology.docs, config);
    expect(index.vectors).toBeUndefined();
    const db = create(searchOptions());
    load(db, JSON.parse(index.json));
    const find = async (term: string) => (await search(db, { term })).hits.map((hit) => hit.document.label);
    expect(await find("battery")).toContain("Battery");
    expect(await find("cyclist")).toEqual(["Rider"]);
    expect(await find("kilograms")).toEqual(["weight"]);
    // Stop words are ignored: they do not match every description.
    expect(await find("what is a cyclist")).toEqual(["Rider"]);
  });

  it("keeps cosine similarity through the int8 vectors file", () => {
    // Pseudo-random vectors, the size of the default model's.
    let seed = 7;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) - 0.5;
    const vectors = Array.from({ length: 50 }, () => Array.from({ length: 384 }, random));
    const cosine = (a: number[], b: number[]) =>
      a.reduce((sum, x, i) => sum + x * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));

    const rows = quantize(vectors);
    expect(rows.length).toBe(50 * 384);
    const loaded = loadVectors(rows.buffer as ArrayBuffer, 384);
    const query = vectors[3]!.map((x, i) => x + 0.5 * vectors[8]![i]!);
    const all = nearest(loaded, query, -1);
    expect(all).toHaveLength(50);
    for (const [row, similarity] of all) expect(similarity).toBeCloseTo(cosine(query, vectors[row]!), 2);
    // Only the two vectors the query is made of are close to it.
    expect(nearest(loaded, query, 0.3).map(([row]) => row)).toEqual([3, 8]);
  });

  it("ranks full-text and semantic results together", () => {
    const ranked = mergeScores(
      [["a", 8], ["b", 4]],
      [["b", 0.9], ["c", 0.6]],
    );
    expect(ranked.map(([id]) => id)).toEqual(["b", "a", "c"]);
    expect(ranked[0]![1]).toBeCloseTo(0.75);
    expect(mergeScores([], [["c", 0.7]])).toEqual([["c", 0.5]]);
  });
});

suite("paths", () => {
  const runtime = { namespace: NS, basePath: "/onto", entityPath: "/onto/entity" } as Parameters<typeof pathToIri>[0];

  it("maps site paths to IRIs and back", () => {
    expect(pathToIri(runtime, "/onto/entity/Bicycle")).toBe(`${NS}Bicycle`);
    expect(pathToIri(runtime, "/onto/entity/a%20b")).toBe(`${NS}a b`);
    expect(pathToIri(runtime, "/onto/Bicycle")).toBeUndefined();
    expect(pathToIri(runtime, "/onto/sparql")).toBeUndefined();
    expect(iriToPath(runtime, `${NS}Bicycle`)).toBe("/onto/entity/Bicycle");
    expect(iriToPath(runtime, "http://www.w3.org/2002/07/owl#Class")).toBeUndefined();
  });
});
