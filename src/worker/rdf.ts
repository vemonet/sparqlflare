// Serializers for RDF graphs (Turtle, RDF/XML, JSON-LD, N-Triples) and SPARQL
// results (JSON, XML, CSV, TSV). The rete engine has none, so they are written
// here as pure functions over the plain Term objects it returns.

import type { RdfMediaType } from "../shared";
import { type Term, type Triple, termToken } from "./terms";

const RDF_NS = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDF_TYPE = `${RDF_NS}type`;

/** Serialize triples to Turtle, RDF/XML, JSON-LD or N-Triples. */
export function serializeRdf(triples: Triple[], mediaType: RdfMediaType, prefixes: Record<string, string>): string {
  switch (mediaType) {
    case "text/turtle":
      return toTurtle(triples, prefixes);
    case "application/rdf+xml":
      return toRdfXml(triples, prefixes);
    case "application/ld+json":
      return toJsonLd(triples);
    case "application/n-triples":
      return triples.map(([s, p, o]) => `${termToken(s)} ${termToken(p)} ${termToken(o)} .\n`).join("");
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

// Escapes a string for a double-quoted Turtle or N-Triples literal.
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

// ---------------------------------------------------------------------------
// Turtle

const PN_PREFIX = /^([A-Za-z]([A-Za-z0-9_.-]*[A-Za-z0-9_-])?)?$/;
const SAFE_LOCAL = /^([A-Za-z_][A-Za-z0-9_-]*)?$/;

function toTurtle(triples: Triple[], prefixes: Record<string, string>): string {
  // Usable prefixes, longest namespace first so the most specific one wins.
  const candidates = Object.entries(prefixes)
    .filter(([name, ns]) => PN_PREFIX.test(name) && ns)
    .sort((a, b) => b[1].length - a[1].length);
  const used = new Set<string>();

  // An IRI as a prefixed name when the local part is safe, else as <iri>.
  const iriToken = (value: string): string => {
    for (const [name, ns] of candidates) {
      if (value.startsWith(ns) && SAFE_LOCAL.test(value.slice(ns.length))) {
        used.add(name);
        return `${name}:${value.slice(ns.length)}`;
      }
    }
    return escapeIri(value);
  };
  const token = (term: Term): string => {
    if (term.kind === "iri") return iriToken(term.value);
    if (term.kind !== "literal") return term.value;
    const body = `"${escapeLiteral(term.value)}"`;
    if (term.lang) return `${body}@${term.lang}`;
    if (term.datatype) return `${body}^^${iriToken(term.datatype)}`;
    return body;
  };

  // Body first, so that the prefixes actually used are known for the header.
  const blocks = groupTriples(triples).map(({ subject, predicates }) => {
    const lines = predicates.map(({ predicate, objects }) => {
      const p = predicate.value === RDF_TYPE ? "a" : token(predicate);
      return `${p} ${objects.map(token).join(", ")}`;
    });
    return `${token(subject)} ${lines.join(" ;\n    ")} .\n`;
  });
  const header = candidates
    .filter(([name]) => used.has(name))
    .map(([name, ns]) => `@prefix ${name}: ${escapeIri(ns)} .\n`)
    .join("");
  return [header, ...blocks].filter(Boolean).join("\n");
}

// An IRI as an IRIREF token, with characters it forbids written as \u escapes.
function escapeIri(value: string): string {
  const body = value.replace(
    // oxlint-disable-next-line no-control-regex
    /[\u0000-\u0020<>"{}|^`\\]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}`,
  );
  return `<${body}>`;
}

// ---------------------------------------------------------------------------
// JSON-LD (expanded form)

function toJsonLd(triples: Triple[]): string {
  const nodes = new Map<string, Record<string, unknown>>();
  for (const [s, p, o] of triples) {
    if (s.kind === "triple" || o.kind === "triple") continue;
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

// TSV: terms in N-Triples syntax, with tabs and line breaks escaped in literals.
function tsvValue(term: Term | undefined): string {
  if (!term) return "";
  if (term.kind !== "literal") return termToken(term);
  const body = `"${escapeLiteral(term.value)}"`;
  if (term.lang) return `${body}@${term.lang}`;
  if (term.datatype) return `${body}^^<${term.datatype}>`;
  return body;
}
