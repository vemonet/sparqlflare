import { defineConfig } from "@vemonet/sparqlflare";

export default defineConfig({
  // Name of the Cloudflare Worker: https://my-graph.<your-subdomain>.workers.dev
  name: "my-graph",
  // IRI prefix of the entities to publish, ending in / or #. The entity
  // <namespace>Thing gets the page <baseUrl>/entity/Thing. A persistent
  // namespace is recommended: w3id.org redirects it to the site with the
  // generated .htaccess. To try things out first, use <baseUrl>/entity/.
  namespace: "https://w3id.org/my-graph/",
  // Path the entities are served under: "/resolve" for <baseUrl>/resolve/Thing,
  // "/" for <baseUrl>/Thing. Default: "/entity".
  // entityPath: "/entity",
  // Where the site is deployed, without trailing slash.
  baseUrl: "https://my-graph.<your-subdomain>.workers.dev",
  // The RDF file of the knowledge graph or ontology: Turtle, RDF/XML (.owl,
  // .rdf), N-Triples or JSON-LD.
  graph: "./graph.ttl",
  sparql: {
    examples: [
      {
        comment: "Entities with their type and label",
        query: `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?entity ?type ?label WHERE {
  ?entity a ?type ; rdfs:label ?label .
} ORDER BY ?label LIMIT 100`,
      },
    ],
  },
  // The look of the pages: extra styles, optionally your own page layout
  // (start from node_modules/@vemonet/sparqlflare/templates/layout.html), and
  // a directory of static files served at the root of the site.
  // ui: { css: "./style.css", layout: "./layout.html", public: "./public" },
  search: {
    // Predicates whose values are indexed, besides the name of each entity.
    // Default: rdfs:label and rdfs:comment.
    // predicates: ["http://www.w3.org/2004/02/skos/core#prefLabel", "http://www.w3.org/2004/02/skos/core#definition"],
    // Search is full-text by default. Uncomment to add semantic search with
    // Workers AI embeddings (free allocation): building then needs a
    // `npx cf auth login`, or CLOUDFLARE_API_TOKEN in the environment.
    // semantic: true,
  },
});
