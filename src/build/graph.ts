// Reads the RDF file with Oxigraph and extracts what the site needs: its
// triples, its entities, their labels, and the metadata of its owl:Ontology.

import { readFileSync } from "node:fs";
import { extname } from "node:path";
import * as oxigraph from "oxigraph";
import type { ResolvedConfig } from "../config";
import type { SiteData, EntityKind, EntitySummary } from "../shared";
import type { Term, Triple } from "../worker/terms";
import { templatePath } from "./cloudflare";

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const OWL = "http://www.w3.org/2002/07/owl#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const DCTERMS = "http://purl.org/dc/terms/";
const DC = "http://purl.org/dc/elements/1.1/";
const VANN = "http://purl.org/vocab/vann/";
const SCHEMA = ["https://schema.org/", "http://schema.org/"];
const IAO_DEFINITION = "http://purl.obolibrary.org/obo/IAO_0000115";

// Prefixes offered in the SPARQL editor and used in Turtle output, on top of
// those the file declares.
const COMMON_PREFIXES: Record<string, string> = {
  rdf: RDF,
  rdfs: RDFS,
  owl: OWL,
  xsd: XSD,
  skos: SKOS,
  dcterms: DCTERMS,
  dc: DC,
};

const FORMATS: Record<string, string> = {
  ".ttl": "text/turtle",
  ".owl": "application/rdf+xml",
  ".rdf": "application/rdf+xml",
  ".xml": "application/rdf+xml",
  ".nt": "application/n-triples",
  ".jsonld": "application/ld+json",
  ".json": "application/ld+json",
  ".n3": "text/n3",
};

// rdf:type values that give an entity its kind. When a resource has
// several, the first one listed here wins; any other type is an individual.
const ENTITY_TYPES: [string, EntityKind][] = [
  [`${OWL}Class`, "Class"],
  [`${RDFS}Class`, "Class"],
  [`${OWL}ObjectProperty`, "ObjectProperty"],
  [`${OWL}DatatypeProperty`, "DatatypeProperty"],
  [`${OWL}AnnotationProperty`, "AnnotationProperty"],
  [`${RDF}Property`, "Property"],
  [`${RDFS}Datatype`, "Datatype"],
  [`${OWL}NamedIndividual`, "Individual"],
];

// Where the name and the description shown for a resource come from.
const LABEL_PROPERTIES = [
  `${RDFS}label`,
  `${SKOS}prefLabel`,
  `${DCTERMS}title`,
  `${DC}title`,
  ...SCHEMA.map((schema) => `${schema}name`),
  "http://xmlns.com/foaf/0.1/name",
];
const DESCRIPTION_PROPERTIES = [
  `${SKOS}definition`,
  IAO_DEFINITION,
  `${RDFS}comment`,
  `${DCTERMS}description`,
  `${DC}description`,
  ...SCHEMA.map((schema) => `${schema}description`),
];

/**
 * An entity as indexed for search: its summary, plus the other values of
 * the predicates of `search.predicates`.
 */
export interface EntityDoc extends EntitySummary {
  text: string;
}

export interface GraphData {
  site: SiteData;
  /** The triples of the file, default graph only. */
  triples: Triple[];
  docs: EntityDoc[];
}

export function readGraph(config: ResolvedConfig): GraphData {
  const text = readFileSync(config.graph, "utf8");
  const format = detectFormat(config.graph, text);
  const store = new oxigraph.Store();
  try {
    store.load(text, { format, base_iri: config.namespace, to_graph_name: oxigraph.defaultGraph() });
  } catch (error) {
    throw new Error(`Could not parse ${config.graph} as ${format}: ${(error as Error).message}`, { cause: error });
  }
  const triples = store
    .match(null, null, null, oxigraph.defaultGraph())
    .map((quad): Triple => [toTerm(quad.subject), toTerm(quad.predicate), toTerm(quad.object)]);
  if (triples.length === 0) {
    throw new Error(`No triples found in ${config.graph}`);
  }

  // Literal values of a property of a subject, preferred language first.
  const literals = (subject: oxigraph.Term, properties: string[]): string[] =>
    properties.flatMap((property) =>
      store
        .match(subject, oxigraph.namedNode(property), null, null)
        .map((quad) => quad.object)
        .filter((object): object is oxigraph.Literal => object.termType === "Literal")
        .sort((a, b) => languageRank(a.language, config.lang) - languageRank(b.language, config.lang))
        .map((literal) => literal.value.trim())
        .filter(Boolean),
    );
  const types = (subject: oxigraph.Term): string[] =>
    store.match(subject, oxigraph.namedNode(`${RDF}type`), null, null).map((quad) => quad.object.value);

  // Labels of every labelled IRI, in or out of the namespace, for link texts.
  const labels: Record<string, string> = {};
  for (const property of [...LABEL_PROPERTIES].reverse()) {
    for (const quad of store.match(null, oxigraph.namedNode(property), null, null)) {
      if (quad.subject.termType === "NamedNode") {
        const label = literals(quad.subject, [property])[0];
        if (label) labels[quad.subject.value] = label;
      }
    }
  }

  // Entities: typed IRIs in the namespace. Anything typed otherwise (e.g.
  // with a class of the graph) is an individual.
  const docs: EntityDoc[] = [];
  const subjects = new Set(
    triples.filter(([subject]) => subject.kind === "iri").map(([subject]) => subject.value),
  );
  for (const value of subjects) {
    if (!value.startsWith(config.namespace) || value === config.namespace) continue;
    const subject = oxigraph.namedNode(value);
    const subjectTypes = types(subject);
    if (subjectTypes.includes(`${OWL}Ontology`)) continue;
    const kind = ENTITY_TYPES.find(([type]) => subjectTypes.includes(type))?.[1] ?? (subjectTypes.length ? "Individual" : undefined);
    if (!kind) continue;
    const description = literals(subject, DESCRIPTION_PROPERTIES)[0];
    const label = labels[value] ?? value.slice(config.namespace.length);
    docs.push({
      iri: value,
      kind,
      label,
      ...(description && { description }),
      // What search indexes besides the name
      text: [...new Set(literals(subject, config.search.predicates))].filter((text) => text !== label).join("\n"),
    });
  }
  docs.sort((a, b) => a.label.localeCompare(b.label));

  // The metadata of the graph, from its owl:Ontology resource.
  const ontology = store.match(null, oxigraph.namedNode(`${RDF}type`), oxigraph.namedNode(`${OWL}Ontology`), null)[0]?.subject;
  const first = (properties: string[]) => (ontology ? literals(ontology, properties)[0] : undefined);
  const license =
    ontology &&
    [`${DCTERMS}license`, "http://creativecommons.org/ns#license", "http://schema.org/license"]
      .flatMap((property) => store.match(ontology, oxigraph.namedNode(property), null, null))
      .map((quad) => quad.object.value)[0];

  // The prefix the ontology asks for (vann:preferredNamespacePrefix), for
  // its vann:preferredNamespaceUri or else the configured namespace.
  const vann = (name: string) =>
    ontology && store.match(ontology, oxigraph.namedNode(`${VANN}${name}`), null, null)[0]?.object.value;
  const preferredPrefix = vann("preferredNamespacePrefix");
  const preferred: [string, string] | undefined =
    preferredPrefix && /^[A-Za-z][\w-]*$/.test(preferredPrefix)
      ? [preferredPrefix, vann("preferredNamespaceUri") ?? config.namespace]
      : undefined;

  const site: SiteData = {
    title: config.title ?? first(LABEL_PROPERTIES) ?? config.name,
    description: config.description ?? first(DESCRIPTION_PROPERTIES),
    ontologyIri: ontology?.termType === "NamedNode" ? ontology.value : undefined,
    version: first([`${OWL}versionInfo`]),
    license,
    prefixes: collectPrefixes(text, format, config, preferred),
    labels,
    described: [...subjects].filter((value) => !value.startsWith(config.namespace)),
    entities: docs.map(({ iri, kind, label, description }) => ({ iri, kind, label, ...(description && { description }) })),
    tripleCount: triples.length,
    // The look of the pages: the deployer's layout and styles, or the defaults.
    layout: readFileSync(config.ui.layout ?? templatePath("layout.html"), "utf8"),
    ...(config.ui.css && { css: readFileSync(config.ui.css, "utf8") }),
  };
  return { site, triples, docs };
}

// The RDF format of the file, from its extension and, for the
// ambiguous .owl, from its content.
function detectFormat(path: string, text: string): string {
  const start = text.slice(0, 2000);
  if (/<Ontology\s[^>]*xmlns="http:\/\/www\.w3\.org\/2002\/07\/owl#"/.test(start) || /^\s*Prefix\(/m.test(start)) {
    throw new Error(
      `${path} is in OWL/XML or OWL functional syntax, which are not RDF. Convert it first, e.g. with ` +
        "ROBOT: robot convert --input onto.owl --format ttl --output onto.ttl",
    );
  }
  const extension = extname(path).toLowerCase();
  if (extension === ".owl" && !/^\s*<(\?xml|rdf:RDF|!--|!DOCTYPE)/.test(start)) {
    return "text/turtle";
  }
  const format = FORMATS[extension];
  if (!format) {
    throw new Error(`Unknown ontology file extension ${extension}: expected one of ${Object.keys(FORMATS).join(" ")}`);
  }
  return format;
}

// 0 for the preferred language, 1 for no language, 2 for any other.
function languageRank(language: string, preferred: string): number {
  if (language === preferred || language.startsWith(`${preferred}-`)) return 0;
  return language ? 2 : 1;
}

function toTerm(term: oxigraph.Term): Term {
  switch (term.termType) {
    case "NamedNode":
      return { kind: "iri", value: term.value, datatype: null, lang: null };
    case "BlankNode":
      return { kind: "bnode", value: `_:${term.value}`, datatype: null, lang: null };
    case "Literal": {
      const plain = term.language || term.datatype.value === `${XSD}string`;
      return { kind: "literal", value: term.value, datatype: plain ? null : term.datatype.value, lang: term.language || null };
    }
    default:
      throw new Error(`Unsupported RDF term in the graph: ${term.termType}`);
  }
}

// Turtle-family `@prefix ex: <...>` / `PREFIX ex: <...>` directives, and
// RDF/XML `xmlns:ex="..."` declarations.
const TURTLE_PREFIX = /^[ \t]*(?:@prefix|PREFIX)[ \t]+([A-Za-z][\w.-]*)?:[ \t]*<([^>\s]*)>/gim;
const XMLNS = /\bxmlns:([A-Za-z_][\w.-]*)\s*=\s*["']([^"'&]*)["']/g;

// Prefixes the file declares, then the common ones, plus one for the
// ontology namespace when the file gives it none (or only the empty prefix).
// The preferred [prefix, namespace] of the ontology replaces any other
// prefix of that namespace.
function collectPrefixes(
  text: string,
  format: string,
  config: ResolvedConfig,
  preferred?: [string, string],
): Record<string, string> {
  const prefixes: Record<string, string> = {};
  const declared = format === "application/rdf+xml" ? XMLNS : /turtle|n3/.test(format) ? TURTLE_PREFIX : undefined;
  for (const match of declared ? text.matchAll(declared) : []) {
    if (match[1] && match[1] !== "xml" && match[2]) prefixes[match[1]] = match[2];
  }
  if (preferred) {
    for (const [prefix, namespace] of Object.entries(prefixes)) {
      if (namespace === preferred[1]) delete prefixes[prefix];
    }
    prefixes[preferred[0]] = preferred[1];
  }
  for (const [prefix, namespace] of Object.entries(COMMON_PREFIXES)) {
    if (!Object.values(prefixes).includes(namespace)) prefixes[prefix] ??= namespace;
  }
  if (!Object.values(prefixes).includes(config.namespace)) {
    const segment = config.namespace.replace(/[/#]+$/, "").split("/").pop() ?? "";
    const prefix = /^[A-Za-z][\w-]*$/.test(segment) && !(segment in prefixes) ? segment : "onto";
    prefixes[prefix] = config.namespace;
  }
  return prefixes;
}
