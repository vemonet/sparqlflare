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
  /** IRIs of the rdfs:subClassOf parents of a class, or rdfs:subPropertyOf parents of a property, for the trees of the home page. */
  parents?: string[];
}

/**
 * Static asset `site.json`: what the HTML pages need besides the triples.
 * Its size does not grow with the graph: labels are read from the graph
 * for each page, and the entities listed on the home page are in
 * `entities.json`.
 */
export interface SiteData {
  title: string;
  description?: string;
  /** IRI of the owl:Ontology resource, when the file declares one. */
  ontologyIri?: string;
  version?: string;
  license?: string;
  /** Label of the license IRI, when the graph gives one. */
  licenseLabel?: string;
  /** prefix -> namespace, from the graph file plus common vocabularies. */
  prefixes: Record<string, string>;
  /** Number of entities of each kind. */
  entityCounts: Partial<Record<EntityKind, number>>;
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

// Entities of each kind listed on the home page, first by label: the
// others are found with the search. Static asset `entities.json` holds
// these only, so that its size does not grow with the graph.
export const HOME_ENTITIES_PER_KIND = 500;

// Where the name of a resource comes from, in order of preference.
export const LABEL_PREDICATES = [
  "http://www.w3.org/2000/01/rdf-schema#label",
  "http://www.w3.org/2004/02/skos/core#prefLabel",
  "http://purl.org/dc/terms/title",
  "http://purl.org/dc/elements/1.1/title",
  "https://schema.org/name",
  "http://schema.org/name",
  "http://xmlns.com/foaf/0.1/name",
];

/** A literal value of a resource, as read to pick its label. */
export interface LabelValue {
  predicate: string;
  value: string;
  lang: string | null;
}

// 0 for the preferred language, 1 for no language, 2 for any other.
export function languageRank(language: string | null, preferred: string): number {
  if (language && (language === preferred || language.startsWith(`${preferred}-`))) return 0;
  return language ? 2 : 1;
}

// The label of a resource, from its literal values: the first predicate of
// LABEL_PREDICATES that has a non-empty value, in the preferred language
// if it has one. The build and the Worker pick labels with this same rule.
export function pickLabel(values: LabelValue[], lang: string): string | undefined {
  for (const predicate of LABEL_PREDICATES) {
    const best = values
      .filter((value) => value.predicate === predicate && value.value.trim())
      .sort((a, b) => languageRank(a.lang, lang) - languageRank(b.lang, lang))[0];
    if (best) return best.value.trim();
  }
  return undefined;
}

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
