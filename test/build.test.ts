// The build pipeline on the small bike ontology (example/bike.ttl): term extraction, the rete
// file, IRI descriptions read back from it, and the search index.

import { resolve } from "node:path";
import { create, load, search } from "@orama/orama";
import { build as buildRete, open, type Graph } from "rete-graph";
import { beforeAll, describe as suite, expect, it } from "vitest";
import { readOntology, type Ontology } from "../src/build/ontology";
import { buildSearchIndex, quantize } from "../src/build/search";
import { cloudflareConfig, htaccess } from "../src/build/cloudflare";
import { resolveConfig } from "../src/config";
import { searchOptions } from "../src/shared";
import { describe } from "../src/worker/describe";
import { serializeRdf } from "../src/worker/rdf";
import { iriToPath, pathToIri } from "../src/worker/terms";
import { loadVectors, mergeScores, nearest } from "../src/worker/vectors";

const NS = "https://w3id.org/ontopub-example/";
const config = resolveConfig(
  {
    name: "ontopub-example",
    namespace: NS,
    baseUrl: "https://example.workers.dev/",
    ontology: "bike.ttl",
    search: { semantic: false },
  },
  resolve(import.meta.dirname, "../example"),
);

let ontology: Ontology;
let graph: Graph;

beforeAll(async () => {
  ontology = readOntology(config);
  graph = await open(await buildRete(serializeRdf(ontology.triples, "application/n-triples", {}), "nt"));
});

suite("config", () => {
  it("fills in defaults and requires baseUrl for a w3id.org namespace", () => {
    expect(config.baseUrl).toBe("https://example.workers.dev");
    expect(config.sparql).toEqual({ enabled: true, editor: true, examples: [] });
    // Semantic search is opt-in
    expect(resolveConfig({ name: "x", namespace: "https://onto.example.org/", ontology: "o.ttl" }, ".").search.semantic).toBe(
      false,
    );
    expect(() => resolveConfig({ name: "x", namespace: NS, ontology: "o.ttl" }, ".")).toThrow(/baseUrl/);
    expect(resolveConfig({ name: "x", namespace: "https://onto.example.org/", ontology: "o.ttl" }, ".").baseUrl).toBe(
      "https://onto.example.org",
    );
    expect(() => resolveConfig({ name: "x", namespace: "https://example.org/onto", ontology: "o.ttl" }, ".")).toThrow(
      /ending in/,
    );
  });

  it("writes the Worker config for the cf CLI", () => {
    const runtime = { search: { enabled: true, limit: 10 } } as Parameters<typeof cloudflareConfig>[1];
    const file = cloudflareConfig({ ...config, worker: { domains: ["onto.example.org"] } }, runtime, "../worker.js");
    expect(file).toContain('"name":"ontopub-example","entrypoint":"../worker.js"');
    expect(file).toContain('"domains":["onto.example.org"]');
    expect(file).toContain("ASSETS: bindings.assets()");
    // Workers AI is bound only when the index holds embeddings.
    expect(file).not.toContain("bindings.ai");
    runtime.search.embeddingModel = "@cf/baai/bge-small-en-v1.5";
    expect(cloudflareConfig(config, runtime, "../worker.js")).toContain("AI: bindings.ai(");
  });

  it("reads the page layout and styles the config points to", () => {
    expect(ontology.site.layout).toContain("{{content}}");
    expect(ontology.site.css).toBeUndefined();
    const custom = readOntology({ ...config, ui: { css: resolve(config.root, "style.css"), layout: resolve(config.root, "layout.html") } });
    expect(custom.site.css).toContain("--accent");
    expect(custom.site.layout).toContain("<footer");
  });

  it("writes the .htaccess redirect to the site", () => {
    const file = htaccess(config);
    expect(file).toContain("RewriteRule ^(.*)$ https://example.workers.dev/$1 [R=303,NE,L]");
    expect(file).toContain("ontopub-example/.htaccess");
  });
});

suite("readOntology", () => {
  it("reads the ontology metadata", () => {
    expect(ontology.site.title).toBe("Bike Ontology");
    expect(ontology.site.version).toBe("1.0.0");
    expect(ontology.site.ontologyIri).toBe("https://w3id.org/ontopub-example");
    expect(ontology.site.prefixes["ontopub-example"]).toBe(NS);
    expect(ontology.site.tripleCount).toBe(ontology.triples.length);
  });

  it("lists the terms of the namespace with kind, label and synonyms", () => {
    const byIri = Object.fromEntries(ontology.docs.map((doc) => [doc.iri, doc]));
    expect(ontology.docs).toHaveLength(20);
    expect(byIri[`${NS}Bicycle`]).toMatchObject({ kind: "Class", label: "Bicycle" });
    expect(byIri[`${NS}Bicycle`]?.synonyms.split(", ").sort()).toEqual(["Bike", "Cycle", "Velo"]);
    expect(byIri[`${NS}hasPart`]?.kind).toBe("ObjectProperty");
    expect(byIri[`${NS}weight`]?.kind).toBe("DatatypeProperty");
    expect(byIri[`${NS}Steel`]?.kind).toBe("Individual");
    expect(ontology.site.terms[0]).not.toHaveProperty("synonyms");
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

  it("includes uses as predicate, and nothing for an unknown IRI", async () => {
    expect(tokens(await describe(graph, `${NS}hasPart`))).toContainEqual([`${NS}hasPart`, "inverseOf", `${NS}partOf`]);
    expect(await describe(graph, `${NS}Nope`)).toEqual([]);
  });
});

suite("search index", () => {
  it("finds terms by label, synonym and description", async () => {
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
  const runtime = { namespace: NS, basePath: "/onto" } as Parameters<typeof pathToIri>[0];

  it("maps site paths to IRIs and back", () => {
    expect(pathToIri(runtime, "/onto/Bicycle")).toBe(`${NS}Bicycle`);
    expect(pathToIri(runtime, "/onto/a%20b")).toBe(`${NS}a b`);
    expect(pathToIri(runtime, "/other/Bicycle")).toBeUndefined();
    expect(iriToPath(runtime, `${NS}Bicycle`)).toBe("/onto/Bicycle");
    expect(iriToPath(runtime, "http://www.w3.org/2002/07/owl#Class")).toBeUndefined();
  });
});
