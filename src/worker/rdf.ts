// Serializers for RDF graphs (Turtle, RDF/XML, JSON-LD, N-Triples) and SPARQL
// results (JSON, XML, CSV, TSV). The rete engine has none. Turtle and
// N-Triples are written by N3.js, from the RDF/JS community. The rest is
// written here: RDF/JS has no RDF/XML serializer, and its JSON-LD one would
// double the size of the Worker script.

import { DataFactory, Writer, type Quad, type Quad_Object, type Quad_Predicate, type Quad_Subject } from "n3";
import type { RdfMediaType } from "../shared";
import { type Term, type Triple, termToken } from "./terms";

const RDF_NS = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDF_TYPE = `${RDF_NS}type`;

/** Serialize triples to Turtle, RDF/XML, JSON-LD or N-Triples. */
export function serializeRdf(triples: Triple[], mediaType: RdfMediaType, prefixes: Record<string, string>): string {
  // RDF-star triple terms, which a query can return, are left out.
  const plain = triples.filter(([s, , o]) => s.kind !== "triple" && o.kind !== "triple");
  switch (mediaType) {
    case "text/turtle":
      return writeN3(toQuads(bySubject(plain)), { prefixes: usedPrefixes(plain, prefixes) });
    case "application/rdf+xml":
      return toRdfXml(plain, prefixes);
    case "application/ld+json":
      return toJsonLd(plain);
    case "application/n-triples":
      return writeN3(toQuads(plain), { format: "N-Triples" });
  }
}

// Groups triples by subject then predicate, keeping the order of first appearance.
function groupTriples(triples: Triple[]): { subject: Term; predicates: { predicate: Term; objects: Term[] }[] }[] {
  const subjects = new Map<string, { subject: Term; predicates: Map<string, { predicate: Term; objects: Term[] }> }>();
  for (const [s, p, o] of triples) {
    const sKey = termToken(s);
    let group = subjects.get(sKey);
    if (!group) subjects.set(sKey, (group = { subject: s, predicates: new Map() }));
    let pGroup = group.predicates.get(p.value);
    if (!pGroup) group.predicates.set(p.value, (pGroup = { predicate: p, objects: [] }));
    pGroup.objects.push(o);
  }
  return [...subjects.values()].map((g) => ({ subject: g.subject, predicates: [...g.predicates.values()] }));
}

// The triples with those of a subject, then of a predicate, side by side:
// the Turtle writer only groups what follows each other.
function bySubject(triples: Triple[]): Triple[] {
  return groupTriples(triples).flatMap(({ subject, predicates }) =>
    predicates.flatMap(({ predicate, objects }) => objects.map((object): Triple => [subject, predicate, object])),
  );
}

// ---------------------------------------------------------------------------
// Turtle and N-Triples, with N3.js

// A term of the rete engine as an RDF/JS term.
function toRdfJs(term: Term) {
  if (term.kind === "iri") return DataFactory.namedNode(term.value);
  if (term.kind === "bnode") return DataFactory.blankNode(term.value.replace(/^_:/, ""));
  return DataFactory.literal(term.value, term.lang || (term.datatype ? DataFactory.namedNode(term.datatype) : undefined));
}

function toQuads(triples: Triple[]): Quad[] {
  return triples.map(([s, p, o]) =>
    DataFactory.quad(toRdfJs(s) as Quad_Subject, toRdfJs(p) as Quad_Predicate, toRdfJs(o) as Quad_Object),
  );
}

const PN_PREFIX = /^([A-Za-z]([A-Za-z0-9_.-]*[A-Za-z0-9_-])?)?$/;

// The prefixes whose namespace starts an IRI of the triples: the Turtle
// writer declares every prefix it is given, used or not.
function usedPrefixes(triples: Triple[], prefixes: Record<string, string>): Record<string, string> {
  const iris = new Set<string>();
  for (const [s, p, o] of triples) {
    // rdf:type is written "a"
    for (const term of p.value === RDF_TYPE ? [s, o] : [s, p, o]) {
      if (term.kind === "iri") iris.add(term.value);
      else if (term.datatype) iris.add(term.datatype);
    }
  }
  const values = [...iris];
  return Object.fromEntries(
    Object.entries(prefixes).filter(([name, ns]) => PN_PREFIX.test(name) && ns && values.some((iri) => iri.startsWith(ns))),
  );
}

// Turtle or N-Triples. Without an output stream the N3.js writer is
// synchronous: it calls back before end() returns.
function writeN3(quads: Quad[], options: { format?: string; prefixes?: Record<string, string> }): string {
  let text = "";
  const writer = new Writer(options);
  writer.addQuads(quads);
  writer.end((error, result) => {
    if (error) throw error;
    text = result ?? "";
  });
  return text;
}

// ---------------------------------------------------------------------------
// JSON-LD

// Expanded form, no context: one node object per subject.
function toJsonLd(triples: Triple[]): string {
  const nodes = new Map<string, Record<string, unknown>>();
  for (const [s, p, o] of triples) {
    let node = nodes.get(s.value);
    if (!node) nodes.set(s.value, (node = { "@id": s.value }));
    // rdf:type with a resource object goes to @type, everything else under the predicate IRI.
    const [key, value] =
      p.value === RDF_TYPE && o.kind !== "literal" ? ["@type", o.value] : [p.value, jsonLdValue(o)];
    ((node[key] ??= []) as unknown[]).push(value);
  }
  return JSON.stringify([...nodes.values()], null, 2);
}

function jsonLdValue(term: Term): Record<string, string> {
  if (term.kind !== "literal") return { "@id": term.value };
  if (term.lang) return { "@value": term.value, "@language": term.lang };
  if (term.datatype) return { "@value": term.value, "@type": term.datatype };
  return { "@value": term.value };
}

// ---------------------------------------------------------------------------
// RDF/XML

const NCNAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function escapeXml(text: string): string {
  return text.replace(/[&<>"\r\n\t]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : `&#${c.charCodeAt(0)};`,
  );
}

// Text content keeps newlines and tabs as is, but \r would be normalized away.
function escapeXmlText(text: string): string {
  return text.replace(/[&<>\r]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&#13;"));
}

// Splits an IRI into namespace and the longest suffix that is a valid NCName.
function splitIri(value: string): [string, string] | undefined {
  let start = value.length;
  while (start > 0 && /[A-Za-z0-9_.-]/.test(value[start - 1]!)) start--;
  while (start < value.length && !/[A-Za-z_]/.test(value[start]!)) start++;
  if (start === 0 || start === value.length) return undefined;
  return [value.slice(0, start), value.slice(start)];
}

// A blank node label as an NCName: "b" followed by the label without "_:",
// characters outside [A-Za-z0-9.-] written as _hex_ so distinct labels stay distinct.
function nodeId(term: Term): string {
  const label = term.value.replace(/^_:/, "");
  return `b${label.replace(/[^A-Za-z0-9.-]/g, (c) => `_${c.codePointAt(0)?.toString(16)}_`)}`;
}

function toRdfXml(triples: Triple[], prefixes: Record<string, string>): string {
  // Namespace -> prefix name, reusing the given prefixes when they are valid NCNames.
  const names = new Map<string, string>([[RDF_NS, "rdf"]]);
  const known = new Map<string, string>();
  for (const [name, ns] of Object.entries(prefixes)) {
    if (NCNAME.test(name) && !name.toLowerCase().startsWith("xml") && name !== "rdf" && !known.has(ns)) {
      known.set(ns, name);
    }
  }
  const taken = new Set(Object.keys(prefixes));
  let counter = 0;
  const qname = (iri: string): string => {
    const parts = splitIri(iri);
    if (!parts) throw new Error(`Cannot write predicate <${iri}> in RDF/XML: no valid XML local name`);
    const [ns, local] = parts;
    let name = names.get(ns) ?? known.get(ns);
    if (!name) {
      do name = `ns${++counter}`;
      while (taken.has(name));
    }
    names.set(ns, name);
    return `${name}:${local}`;
  };

  // One rdf:Description per subject, then the namespace declarations it needed.
  const body: string[] = [];
  const filtered = triples.filter(([s, , o]) => s.kind !== "triple" && o.kind !== "triple");
  for (const { subject, predicates } of groupTriples(filtered)) {
    const about =
      subject.kind === "bnode" ? `rdf:nodeID="${nodeId(subject)}"` : `rdf:about="${escapeXml(subject.value)}"`;
    body.push(`  <rdf:Description ${about}>`);
    for (const { predicate, objects } of predicates) {
      const tag = qname(predicate.value);
      for (const o of objects) {
        if (o.kind === "iri") body.push(`    <${tag} rdf:resource="${escapeXml(o.value)}"/>`);
        else if (o.kind === "bnode") body.push(`    <${tag} rdf:nodeID="${nodeId(o)}"/>`);
        else {
          const attr = o.lang
            ? ` xml:lang="${escapeXml(o.lang)}"`
            : o.datatype
              ? ` rdf:datatype="${escapeXml(o.datatype)}"`
              : "";
          body.push(`    <${tag}${attr}>${escapeXmlText(o.value)}</${tag}>`);
        }
      }
    }
    body.push("  </rdf:Description>");
  }
  const xmlns = [...names].map(([ns, name]) => `\n    xmlns:${name}="${escapeXml(ns)}"`).join("");
  return `<?xml version="1.0" encoding="utf-8"?>\n<rdf:RDF${xmlns}>\n${body.map((l) => `${l}\n`).join("")}</rdf:RDF>\n`;
}

// ---------------------------------------------------------------------------
// SPARQL results

export type SparqlResult =
  | { kind: "select"; vars: string[]; rows: Record<string, Term>[] } // an unbound variable is absent from its row
  | { kind: "ask"; boolean: boolean };

export const RESULTS_FORMATS = [
  "application/sparql-results+json",
  "application/sparql-results+xml",
  "text/csv",
  "text/tab-separated-values",
] as const;
export type ResultsMediaType = (typeof RESULTS_FORMATS)[number];

/** Serialize SELECT/ASK results per the W3C SPARQL 1.1 results formats. */
export function serializeResults(result: SparqlResult, mediaType: ResultsMediaType): string {
  switch (mediaType) {
    case "application/sparql-results+json":
      return resultsJson(result);
    case "application/sparql-results+xml":
      return resultsXml(result);
    case "text/csv":
      if (result.kind === "ask") return `${result.boolean}\n`;
      return [result.vars.map(csvField), ...result.rows.map((row) => result.vars.map((v) => csvField(csvValue(row[v]))))]
        .map((fields) => `${fields.join(",")}\n`)
        .join("");
    case "text/tab-separated-values":
      if (result.kind === "ask") return `${result.boolean}\n`;
      return [result.vars.map((v) => `?${v}`), ...result.rows.map((row) => result.vars.map((v) => tsvValue(row[v])))]
        .map((fields) => `${fields.join("\t")}\n`)
        .join("");
  }
}

function resultsJson(result: SparqlResult): string {
  if (result.kind === "ask") return JSON.stringify({ head: {}, boolean: result.boolean });
  const bindings = result.rows.map((row) => {
    const binding: Record<string, Record<string, string>> = {};
    for (const v of result.vars) if (row[v]) binding[v] = jsonTerm(row[v]);
    return binding;
  });
  return JSON.stringify({ head: { vars: result.vars }, results: { bindings } });
}

function jsonTerm(term: Term): Record<string, string> {
  if (term.kind === "iri") return { type: "uri", value: term.value };
  if (term.kind === "bnode") return { type: "bnode", value: term.value.replace(/^_:/, "") };
  if (term.kind === "triple") return { type: "triple", value: term.value };
  if (term.lang) return { type: "literal", value: term.value, "xml:lang": term.lang };
  if (term.datatype) return { type: "literal", value: term.value, datatype: term.datatype };
  return { type: "literal", value: term.value };
}

function resultsXml(result: SparqlResult): string {
  const open = '<?xml version="1.0"?>\n<sparql xmlns="http://www.w3.org/2005/sparql-results#">\n';
  if (result.kind === "ask") return `${open}  <head/>\n  <boolean>${result.boolean}</boolean>\n</sparql>\n`;
  const head = result.vars.map((v) => `    <variable name="${escapeXml(v)}"/>\n`).join("");
  const rows = result.rows.map((row) => {
    const bindings = result.vars
      .filter((v) => row[v])
      .map((v) => `      <binding name="${escapeXml(v)}">${xmlTerm(row[v]!)}</binding>\n`)
      .join("");
    return `    <result>\n${bindings}    </result>\n`;
  });
  return `${open}  <head>\n${head}  </head>\n  <results>\n${rows.join("")}  </results>\n</sparql>\n`;
}

function xmlTerm(term: Term): string {
  if (term.kind === "iri") return `<uri>${escapeXmlText(term.value)}</uri>`;
  if (term.kind === "bnode") return `<bnode>${escapeXmlText(term.value.replace(/^_:/, ""))}</bnode>`;
  // Triple terms have no standard XML form: written as their N-Triples token.
  if (term.kind === "triple") return `<literal>${escapeXmlText(term.value)}</literal>`;
  const attr = term.lang
    ? ` xml:lang="${escapeXml(term.lang)}"`
    : term.datatype
      ? ` datatype="${escapeXml(term.datatype)}"`
      : "";
  return `<literal${attr}>${escapeXmlText(term.value)}</literal>`;
}

// CSV: raw values, quoted when they contain a quote, comma or line break.
function csvValue(term: Term | undefined): string {
  return term ? term.value : "";
}

function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// Escapes a string for a double-quoted N-Triples literal.
function escapeLiteral(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return text.replace(/["\\\u0000-\u001f\u007f]/g, (c) => {
    if (c === '"') return '\\"';
    if (c === "\\") return "\\\\";
    if (c === "\n") return "\\n";
    if (c === "\r") return "\\r";
    if (c === "\t") return "\\t";
    return `\\u${c.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}`;
  });
}

// TSV: terms in N-Triples syntax, with tabs and line breaks escaped in literals.
function tsvValue(term: Term | undefined): string {
  if (!term) return "";
  if (term.kind !== "literal") return termToken(term);
  const body = `"${escapeLiteral(term.value)}"`;
  if (term.lang) return `${body}@${term.lang}`;
  if (term.datatype) return `${body}^^<${term.datatype}>`;
  return body;
}
