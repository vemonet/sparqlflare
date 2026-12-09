import { defineConfig } from "@vemonet/sparqlflare";

// Example site: the UniProt core ontology (CC BY 4.0), as published with
// UniProt release 2026_04 (the file itself declares version 2026_03):
// https://ftp.uniprot.org/pub/databases/uniprot/current_release/rdf/core.owl
// Ontologies are one use of sparqlflare: any RDF knowledge graph works.
// bike.ttl is a small ontology kept for reference, used by the tests.
export default defineConfig({
  // Name of the Cloudflare Worker: https://uniprot-ontology.<your-subdomain>.workers.dev
  name: "uniprot-ontology",
  // IRI prefix of the entities: http://purl.uniprot.org/core/Protein gets the
  // page <baseUrl>/entity/Protein.
  namespace: "http://purl.uniprot.org/core/",
  // Path the entities are served under (this is the default; "/" for the root).
  entityPath: "/entity",
  // Where the site is deployed.
  baseUrl: "https://uniprot-ontology.vemonet.workers.dev",
  graph: "./core.owl",
  sparql: {
    examples: [
      {
        comment: "Classes with their label and parent class",
        query: `PREFIX owl: <http://www.w3.org/2002/07/owl#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?class ?label ?parent WHERE {
  ?class a owl:Class ; rdfs:label ?label .
  OPTIONAL { ?class rdfs:subClassOf ?parent . FILTER(isIRI(?parent)) }
} ORDER BY ?label`,
      },
      {
        comment: "Properties that describe a protein, with their range",
        query: `PREFIX up: <http://purl.uniprot.org/core/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?property ?label ?range WHERE {
  ?property rdfs:domain up:Protein .
  OPTIONAL { ?property rdfs:label ?label }
  OPTIONAL { ?property rdfs:range ?range }
} ORDER BY ?property`,
      },
      {
        comment: "All kinds of annotation, direct or indirect subclasses of up:Annotation",
        query: `PREFIX up: <http://purl.uniprot.org/core/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?annotation ?label WHERE {
  ?annotation rdfs:subClassOf+ up:Annotation .
  OPTIONAL { ?annotation rdfs:label ?label }
} ORDER BY ?label`,
      },
    ],
  },
  // The look of the pages: extra styles, and the default layout plus a WebVOWL
  // view and a footer. public/ holds the OOPS! report written by oops.ts,
  // served at /oops.
  ui: { css: "./style.css", layout: "./layout.html", public: "./public" },
  search: {
    // Predicates whose values are indexed (these two are the default).
    predicates: ["http://www.w3.org/2000/01/rdf-schema#label", "http://www.w3.org/2000/01/rdf-schema#comment"],
    // Off by default. Semantic search embeds the entities with Workers AI at
    // build time, which needs a `npx cf auth login`. Without it the index is
    // full-text only.
    semantic: true,
  },
});
