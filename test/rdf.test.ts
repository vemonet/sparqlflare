import { readFileSync } from "node:fs";
import oxigraph from "oxigraph";
import { describe, expect, it } from "vitest";
import { RDF_FORMATS } from "../src/shared";
import { type SparqlResult, serializeRdf, serializeResults } from "../src/worker/rdf";
import { iri, type Term, type Triple, termToken } from "../src/worker/terms";

const XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";
const RDF_LANG_STRING = "http://www.w3.org/1999/02/22-rdf-syntax-ns#langString";
const EX = "http://example.org/";

const PREFIXES: Record<string, string> = {
  ex: EX,
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  xsd: "http://www.w3.org/2001/XMLSchema#",
  owl: "http://www.w3.org/2002/07/owl#",
  "": "https://w3id.org/sparqlflare-example/",
  dcterms: "http://purl.org/dc/terms/",
  skos: "http://www.w3.org/2004/02/skos/core#",
};

// Converts an oxigraph term to the Worker's Term.
function fromOxigraph(term: oxigraph.Term): Term {
  if (term.termType === "NamedNode") return iri(term.value);
  if (term.termType === "BlankNode") return { kind: "bnode", value: `_:${term.value}`, datatype: null, lang: null };
  if (term.termType === "Literal") {
    const dt = term.datatype.value;
    return {
      kind: "literal",
      value: term.value,
      datatype: dt === XSD_STRING || dt === RDF_LANG_STRING ? null : dt,
      lang: term.language || null,
    };
  }
  throw new Error(`Unexpected term ${term.termType}`);
}

function storeTriples(store: oxigraph.Store): Triple[] {
  return store
    .match(null, null, null, oxigraph.defaultGraph())
    .map((q) => [fromOxigraph(q.subject), fromOxigraph(q.predicate), fromOxigraph(q.object)]);
}

// Canonical form of a graph that does not depend on blank node labels: each blank node
// gets a label refined from its neighbourhood for a few rounds, then the lines are sorted.
// Sound for the tree-shaped blank nodes of OWL restrictions used here.
function canonical(store: oxigraph.Store): string[] {
  const quads = store.match(null, null, null, oxigraph.defaultGraph());
  let labels = new Map<string, string>();
  const tok = (t: oxigraph.Term) => (t.termType === "BlankNode" ? `_:${labels.get(t.value) ?? "x"}` : t.toString());
  for (let round = 0; round < 5; round++) {
    const sigs = new Map<string, string[]>();
    const add = (b: string, sig: string) => sigs.set(b, [...(sigs.get(b) ?? []), sig]);
    for (const q of quads) {
      if (q.subject.termType === "BlankNode") add(q.subject.value, `out ${tok(q.predicate)} ${tok(q.object)}`);
      if (q.object.termType === "BlankNode") add(q.object.value, `in ${tok(q.subject)} ${tok(q.predicate)}`);
    }
    labels = new Map([...sigs].map(([b, s]) => [b, s.sort().join("|")]));
  }
  return quads.map((q) => `${tok(q.subject)} ${tok(q.predicate)} ${tok(q.object)}`).sort();
}

function roundTrip(triples: Triple[], prefixes: Record<string, string>) {
  const source = new oxigraph.Store();
  source.load(
    triples.map(([s, p, o]) => `${termToken(s)} ${termToken(p)} ${termToken(o)} .\n`).join(""),
    { format: "application/n-triples" },
  );
  for (const { mediaType } of RDF_FORMATS) {
    const text = serializeRdf(triples, mediaType, prefixes);
    const target = new oxigraph.Store();
    try {
      target.load(text, { format: mediaType });
    } catch (e) {
      throw new Error(`${mediaType} failed to parse: ${e}\n${text}`);
    }
    expect(target.size, mediaType).toBe(source.size);
    expect(canonical(target), mediaType).toEqual(canonical(source));
  }
}

const lit = (value: string, datatype: string | null = null, lang: string | null = null): Term => ({
  kind: "literal",
  value,
  datatype,
  lang,
});
const bnode = (label: string): Term => ({ kind: "bnode", value: `_:${label}`, datatype: null, lang: null });

describe("serializeRdf", () => {
  it("round trips the example ontology in every format", () => {
    const store = new oxigraph.Store();
    store.load(readFileSync(new URL("../example/bike.ttl", import.meta.url), "utf8"), { format: "text/turtle" });
    const triples = storeTriples(store);
    expect(triples.length).toBeGreaterThan(50);
    roundTrip(triples, PREFIXES);
  });

  it("round trips tricky literals, IRIs and blank nodes", () => {
    const s = iri(`${EX}thing`);
    const triples: Triple[] = [
      [s, iri(`${EX}label`), lit('say "hi" \\ back\\slash')],
      [s, iri(`${EX}label`), lit("line1\nline2\r\n\ttabbed")],
      [s, iri(`${EX}label`), lit("<tag> & 'apos' ]]>")],
      [s, iri(`${EX}label`), lit("caf\u00e9 \u4e2d\u6587 \ud83d\ude00", null, "fr")],
      [s, iri(`${EX}label`), lit("hello", null, "en-GB")],
      [s, iri(`${EX}count`), lit("42", "http://www.w3.org/2001/XMLSchema#integer")],
      [s, iri(`${EX}weird`), lit("x", `${EX}my%20type`)],
      [s, iri(`${EX}rel`), iri(`${EX}123`)],
      [s, iri(`${EX}rel`), iri(`${EX}a%20b`)],
      [s, iri(`${EX}rel`), iri(`${EX}trailing.`)],
      [s, iri(`${EX}rel`), iri(`${EX}`)],
      [iri(`${EX}123`), iri("http://other.example.com/ns#prop1"), iri(`${EX}x`)],
      [iri(`${EX}a%20b`), iri("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"), iri(`${EX}Class`)],
      [s, iri(`${EX}rel`), bnode("b1")],
      [bnode("b1"), iri(`${EX}label`), lit("blank")],
      [bnode("b1"), iri(`${EX}rel`), bnode("0weird")],
      [bnode("0weird"), iri(`${EX}label`), lit("other blank")],
    ];
    roundTrip(triples, PREFIXES);
  });

  it("writes compact Turtle with only the used prefixes", () => {
    const ttl = serializeRdf(
      [
        [iri(`${EX}a`), iri("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"), iri(`${EX}B`)],
        [iri(`${EX}a`), iri(`${EX}p`), iri(`${EX}trailing.`)],
        [iri(`${EX}a`), iri(`${EX}p`), iri(`${EX}c`)],
      ],
      "text/turtle",
      PREFIXES,
    );
    expect(ttl).toContain("@prefix ex: <http://example.org/>.");
    expect(ttl).not.toContain("@prefix owl:");
    expect(ttl).toContain("ex:a a ex:B;\n    ex:p <http://example.org/trailing.>, ex:c.");
  });

  it("declares generated namespaces in RDF/XML", () => {
    const xml = serializeRdf(
      [[iri(`${EX}a`), iri("http://other.example.com/ns#prop1"), lit("1 < 2")]],
      "application/rdf+xml",
      PREFIXES,
    );
    expect(xml).toContain('xmlns:ns1="http://other.example.com/ns#"');
    expect(xml).toContain("<ns1:prop1>1 &lt; 2</ns1:prop1>");
  });

  it("writes expanded JSON-LD and skips RDF-star triples", () => {
    const quoted: Term = { kind: "triple", value: "<< <http://a> <http://b> <http://c> >>", datatype: null, lang: null };
    const json = JSON.parse(
      serializeRdf(
        [
          [iri(`${EX}a`), iri("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"), iri(`${EX}B`)],
          [iri(`${EX}a`), iri(`${EX}p`), lit("v", null, "en")],
          [quoted, iri(`${EX}p`), lit("v")],
        ],
        "application/ld+json",
        PREFIXES,
      ),
    );
    expect(json).toEqual([
      { "@id": `${EX}a`, "@type": [`${EX}B`], [`${EX}p`]: [{ "@value": "v", "@language": "en" }] },
    ]);
  });
});

describe("serializeResults", () => {
  const select: SparqlResult = {
    kind: "select",
    vars: ["s", "o"],
    rows: [
      { s: iri(`${EX}a`), o: lit('He said "hi", then\nleft\tquickly', null, "en") },
      { s: bnode("b1"), o: lit("5", "http://www.w3.org/2001/XMLSchema#integer") },
      { s: iri(`${EX}c`) },
    ],
  };

  it("writes SPARQL JSON results", () => {
    const json = JSON.parse(serializeResults(select, "application/sparql-results+json"));
    expect(json.head.vars).toEqual(["s", "o"]);
    expect(json.results.bindings).toEqual([
      {
        s: { type: "uri", value: `${EX}a` },
        o: { type: "literal", value: 'He said "hi", then\nleft\tquickly', "xml:lang": "en" },
      },
      {
        s: { type: "bnode", value: "b1" },
        o: { type: "literal", value: "5", datatype: "http://www.w3.org/2001/XMLSchema#integer" },
      },
      { s: { type: "uri", value: `${EX}c` } },
    ]);
  });

  it("writes SPARQL XML results", () => {
    const xml = serializeResults(select, "application/sparql-results+xml");
    expect(xml).toContain('<sparql xmlns="http://www.w3.org/2005/sparql-results#">');
    expect(xml).toContain('<variable name="s"/>');
    expect(xml).toContain('<binding name="s"><uri>http://example.org/a</uri></binding>');
    expect(xml).toContain('<binding name="s"><bnode>b1</bnode></binding>');
    expect(xml).toContain('<literal datatype="http://www.w3.org/2001/XMLSchema#integer">5</literal>');
    expect(xml).toContain('<literal xml:lang="en">He said "hi", then\nleft\tquickly</literal>');
    expect(xml.match(/<result>/g)).toHaveLength(3);
    expect(xml.match(/<binding /g)).toHaveLength(5);
  });

  it("writes CSV with RFC 4180 quoting", () => {
    expect(serializeResults(select, "text/csv")).toBe(
      's,o\nhttp://example.org/a,"He said ""hi"", then\nleft\tquickly"\n_:b1,5\nhttp://example.org/c,\n',
    );
  });

  it("writes TSV with terms in N-Triples syntax", () => {
    expect(serializeResults(select, "text/tab-separated-values")).toBe(
      "?s\t?o\n" +
        '<http://example.org/a>\t"He said \\"hi\\", then\\nleft\\tquickly"@en\n' +
        '_:b1\t"5"^^<http://www.w3.org/2001/XMLSchema#integer>\n' +
        "<http://example.org/c>\t\n",
    );
  });

  it("writes ASK results in every format", () => {
    const yes: SparqlResult = { kind: "ask", boolean: true };
    const no: SparqlResult = { kind: "ask", boolean: false };
    expect(JSON.parse(serializeResults(yes, "application/sparql-results+json"))).toEqual({ head: {}, boolean: true });
    expect(serializeResults(no, "application/sparql-results+xml")).toContain("<boolean>false</boolean>");
    expect(serializeResults(yes, "text/csv")).toBe("true\n");
    expect(serializeResults(no, "text/tab-separated-values")).toBe("false\n");
  });
});
