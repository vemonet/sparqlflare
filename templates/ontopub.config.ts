import { defineConfig } from "@vemonet/ontopub";

export default defineConfig({
  // Name of the Cloudflare Worker: https://my-ontology.<your-subdomain>.workers.dev
  name: "my-ontology",
  // IRI prefix of the ontology's terms, ending in / or #. A persistent one is
  // recommended: w3id.org redirects it to baseUrl with the generated .htaccess.
  // To try things out first, use your baseUrl followed by /.
  namespace: "https://w3id.org/my-ontology/",
  // Where the site is deployed, without trailing slash.
  baseUrl: "https://my-ontology.<your-subdomain>.workers.dev",
  // The ontology file: RDF/XML (.owl, .rdf), Turtle, N-Triples or JSON-LD.
  ontology: "./ontology.owl",
  sparql: {
    examples: [
      {
        comment: "Classes with their label",
        query: `PREFIX owl: <http://www.w3.org/2002/07/owl#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?class ?label WHERE {
  ?class a owl:Class ; rdfs:label ?label .
} ORDER BY ?label`,
      },
    ],
  },
  // The look of the pages: extra styles, and optionally your own page layout
  // (start from node_modules/@vemonet/ontopub/templates/layout.html).
  // ui: { css: "./style.css", layout: "./layout.html" },
  search: {
    // Search is full-text by default. Uncomment to add semantic search with
    // Workers AI embeddings (free allocation): building then needs a
    // `npx cf auth login`, or CLOUDFLARE_API_TOKEN in the environment.
    // semantic: true,
  },
});
