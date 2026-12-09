// Types and constants shared by the build (Node) and the Worker.

import { stopwords } from "@orama/stopwords/english";

export type EntityKind =
  | "Class"
  | "ObjectProperty"
  | "DatatypeProperty"
  | "AnnotationProperty"
  | "Property"
  | "Individual"
  | "Datatype";

/** An entity of the graph, as listed on the home page and indexed for search. */
export interface EntitySummary {
  iri: string;
  kind: EntityKind;
  label: string;
  description?: string;
}

/** Static asset `site.json`: what the HTML pages need besides the triples. */
export interface SiteData {
  title: string;
  description?: string;
  /** IRI of the owl:Ontology resource, when the file declares one. */
  ontologyIri?: string;
  version?: string;
  license?: string;
  /** prefix -> namespace, from the graph file plus common vocabularies. */
  prefixes: Record<string, string>;
  /** Labels of every IRI that has one, for rendering links. */
  labels: Record<string, string>;
  /**
   * IRIs outside the namespace that the graph describes (subjects of
   * triples): pages link them to their page on the site.
   */
  described: string[];
  entities: EntitySummary[];
  tripleCount: number;
  /**
   * The page layout: HTML with `{{placeholders}}`, from `ui.layout` or the
   * default `templates/layout.html`.
   */
  layout: string;
  /** Extra styles, from `ui.css`. */
  css?: string;
}

/** The part of the config the Worker needs, passed as the SPARQLFLARE var. */
export interface RuntimeConfig {
  namespace: string;
  /** Path the site is mounted at: "" or "/some/path". */
  basePath: string;
  /**
   * Absolute path the entities are served under, base path included:
   * "/entity", "/some/path/entity", or "" for the root of the host.
   */
  entityPath: string;
  baseUrl: string;
  lang: string;
  sparql: { enabled: boolean; editor: boolean };
  search: {
    enabled: boolean;
    /** Embedding model, set only when the index holds vectors. */
    embeddingModel?: string;
    dimensions?: number;
    limit: number;
  };
}

/** A search result of /search. */
export interface SearchHit {
  iri: string;
  kind: EntityKind;
  label: string;
  description?: string;
  score: number;
}

// Directory of the static assets the Worker reads, under the base path.
export const DATA_DIR = "_sparqlflare";

// The graph in each RDF format: media type -> asset file extension.
export const RDF_FORMATS = [
  { mediaType: "text/turtle", extension: "ttl", name: "Turtle" },
  { mediaType: "application/rdf+xml", extension: "rdf", name: "RDF/XML" },
  { mediaType: "application/ld+json", extension: "jsonld", name: "JSON-LD" },
  { mediaType: "application/n-triples", extension: "nt", name: "N-Triples" },
] as const;

export type RdfMediaType = (typeof RDF_FORMATS)[number]["mediaType"];

// File of the term embeddings, beside the search index: one int8 row per
// term, in the order of the document ids.
export const VECTORS_FILE = "search.vec";

// How the Orama full-text index is created, the same way in the build and
// in the Worker. Kept small, since it is parsed at every cold start: the IRI
// and the description shown in results are stored with each document but
// not indexed, and there is no sort index
// (results are ranked by score). The tokenizer drops English stop words, so
// that a question in plain words does not match every description on "a"
// or "with".
export function searchOptions() {
  return {
    // label: the name of the entity. text: the other indexed values.
    schema: { kind: "enum", label: "string", text: "string" } as const,
    // The English list has "an" and "the" but lacks "a".
    components: { tokenizer: { stopWords: [...stopwords, "a"] } },
    sort: { enabled: false },
  };
}
