import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import oxigraph from "oxigraph";
import { describe, expect, it } from "vitest";
import type { EntitySummary, RuntimeConfig, SiteData } from "../src/shared";
import { type Description, escapeHtml, homePage, notFoundPage, type PageContext, sparqlPage, entityPage } from "../src/worker/html";
import type { Term, Triple } from "../src/worker/terms";

const NS = "https://w3id.org/sparqlflare-example/";
const EVIL = `<script>alert("x")</script>`;
const PREVIEW_DIR = "/private/tmp/claude-503/s/785887965336/scratchpad/html-preview";

// Parse the example ontology into our Triple shape
function toTerm(t: oxigraph.Term): Term {
  if (t.termType === "BlankNode") return { kind: "bnode", value: `_:${t.value}`, datatype: null, lang: null };
  if (t.termType === "Literal") {
    const dt = t.datatype.value;
    const plain = dt === "http://www.w3.org/2001/XMLSchema#string" || dt.endsWith("#langString");
    return { kind: "literal", value: t.value, datatype: plain ? null : dt, lang: t.language || null };
  }
  return { kind: "iri", value: t.value, datatype: null, lang: null };
}

const store = new oxigraph.Store();
store.load(readFileSync(resolve(__dirname, "../example/bike.ttl"), "utf8"), { format: "text/turtle" });
const ALL: Triple[] = store.match().map((q) => [toTerm(q.subject), toTerm(q.predicate), toTerm(q.object)]);

// Build a Description as the worker does: direct triples, reachable bnodes, owners of bnodes
function describeIri(iri: string, all: Triple[] = ALL): Description {
  const out = new Set<Triple>(all.filter((t) => [t[0], t[1], t[2]].some((x) => x.kind === "iri" && x.value === iri)));
  const queue = [...out].flatMap((t) => [t[0], t[2]]).filter((x) => x.kind === "bnode");
  const seen = new Set<string>();
  // Down: all triples of reachable blank nodes
  while (queue.length > 0) {
    const b = queue.pop() as Term;
    if (seen.has(b.value)) continue;
    seen.add(b.value);
    for (const t of all.filter((t) => t[0].value === b.value)) {
      out.add(t);
      if (t[2].kind === "bnode") queue.push(t[2]);
    }
  }
  // Up: from blank nodes mentioning the IRI to their named owner
  for (const t of [...out].filter((t) => t[0].kind === "bnode")) {
    let current = t[0].value;
    for (let i = 0; i < 20; i++) {
      const parent = all.find((p) => p[2].value === current);
      if (!parent) break;
      out.add(parent);
      if (parent[0].kind !== "bnode") break;
      current = parent[0].value;
    }
  }
  return { iri, triples: [...out] };
}

const labels: Record<string, string> = {};
for (const t of ALL) {
  if (t[1].value === "http://www.w3.org/2000/01/rdf-schema#label" && t[2].lang === "en") labels[t[0].value] = t[2].value;
}

// The entities of the home page, with their labels
function makeEntities(): EntitySummary[] {
  const kinds: Record<string, EntitySummary["kind"]> = {
    "http://www.w3.org/2002/07/owl#Class": "Class",
    "http://www.w3.org/2002/07/owl#ObjectProperty": "ObjectProperty",
    "http://www.w3.org/2002/07/owl#DatatypeProperty": "DatatypeProperty",
    "http://www.w3.org/2002/07/owl#NamedIndividual": "Individual",
  };
  return ALL.flatMap((t) => {
    const kind = kinds[t[2].value];
    if (!t[1].value.endsWith("#type") || !kind || !t[0].value.startsWith(NS)) return [];
    // Named parents, as the build reads them
    const parents = ALL.filter((p) => p[0].value === t[0].value && /#sub(Class|Property)Of$/.test(p[1].value) && p[2].kind === "iri").map((p) => p[2].value);
    return [{ iri: t[0].value, kind, label: labels[t[0].value] ?? t[0].value, ...(parents.length > 0 && { parents }) }];
  });
}

function makeSite(): SiteData {
  const entityCounts: SiteData["entityCounts"] = {};
  for (const { kind } of makeEntities()) entityCounts[kind] = (entityCounts[kind] ?? 0) + 1;
  return {
    title: "Bike Ontology",
    description: "A small example ontology about bicycles.",
    ontologyIri: "https://w3id.org/sparqlflare-example",
    version: "1.0.0",
    license: "https://creativecommons.org/publicdomain/zero/1.0/",
    prefixes: {
      "": NS,
      owl: "http://www.w3.org/2002/07/owl#",
      rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
      rdfs: "http://www.w3.org/2000/01/rdf-schema#",
      xsd: "http://www.w3.org/2001/XMLSchema#",
      skos: "http://www.w3.org/2004/02/skos/core#",
      dcterms: "http://purl.org/dc/terms/",
    },
    entityCounts,
    tripleCount: ALL.length,
    layout: readFileSync(resolve(__dirname, "../templates/layout.html"), "utf8"),
  };
}

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    namespace: NS,
    basePath: "",
    entityPath: "/entity",
    baseUrl: "http://localhost:8787",
    lang: "en",
    sparql: { enabled: true, editor: true },
    search: { enabled: true, limit: 10 },
    ...overrides,
  };
}

// A page context, with the labels the Worker would read from the graph
const ctx = (overrides: Partial<RuntimeConfig> = {}, site = makeSite(), extra: Partial<PageContext> = {}): PageContext => ({
  site,
  config: makeConfig(overrides),
  origin: "http://localhost:8787",
  labels: { ...labels },
  described: new Set(),
  ...extra,
});
const home = (context: PageContext, entities = makeEntities()) => homePage(context, entities);

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1] ?? "");

const expectDocument = (html: string) => {
  expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
  expect(html).toContain('<meta name="viewport"');
  expect(html).toContain("<title>");
  expect(html.trimEnd().endsWith("</html>")).toBe(true);
  // ASCII only, except the middle dot
  expect(new RegExp("[^\\t\\n\\r -~\\u00b7]").test(html)).toBe(false);
};

describe("html pages", () => {
  it("renders complete documents and writes previews", () => {
    const pages = {
      home: home(ctx()),
      Bicycle: entityPage(ctx(), describeIri(`${NS}Bicycle`)),
      Frame: entityPage(ctx(), describeIri(`${NS}Frame`)),
    };
    mkdirSync(PREVIEW_DIR, { recursive: true });
    for (const [name, html] of Object.entries(pages)) {
      expectDocument(html);
      writeFileSync(`${PREVIEW_DIR}/${name}.html`, html);
    }
    expectDocument(sparqlPage(ctx()));
    expectDocument(notFoundPage(ctx(), `${NS}Nope`));
  });

  it("home page groups terms by kind with anchors", () => {
    const html = home(ctx());
    expect(html).toContain('<details class="group" id="classes" open><summary><h2>Classes</h2>');
    expect(html).toContain('<details class="group" id="object-properties" open><summary><h2>Object properties</h2>');
    expect(html).toContain('<details class="group" id="individuals" open><summary><h2>Individuals</h2>');
    expect(html).not.toContain('id="datatypes"');
    expect(html).toContain('<li id="Steel"><a class="name" href="/entity/Steel">Steel</a>');
    expect(html).toContain("1.0.0");
    // Counts come from the site data, the list only holds the first entities
    const site = makeSite();
    site.entityCounts.Class = 1200;
    const capped = home(ctx({}, site));
    expect(capped).toContain('<a href="#classes">Classes</a> <span class="muted">(1200)</span>');
    expect(capped).toMatch(/Showing \d+ of 1200\. Use the search/);
  });

  it("home page nests the classes and the properties under their parents", () => {
    const html = home(ctx());
    // A class with subclasses folds, with its subclasses nested under it
    expect(html).toMatch(/<li id="Bicycle"><details open><summary><a class="name" href="\/entity\/Bicycle">Bicycle<\/a>.*<\/summary><ul>\n<li id="[^"]+"><a class="name"/);
    // Under several parents: listed under each, with one anchor. Cycles and
    // parents that are not listed do not hide a class.
    const cls = (name: string, ...parents: string[]): EntitySummary => ({ iri: `${NS}${name}`, kind: "Class", label: name, parents: parents.map((p) => `${NS}${p}`) });
    const tree = home(ctx(), [cls("A"), cls("B"), cls("C", "A", "B"), cls("D", "Unlisted"), cls("X", "Y"), cls("Y", "X")]);
    expect(tree.match(/href="\/entity\/C"/g)).toHaveLength(2);
    expect(tree.match(/<li id="C">/g)).toHaveLength(1);
    expect(tree).toContain('<li id="D"><a class="name"');
    expect(tree).toContain('<li id="X"><details open>');
    expect(tree.match(/href="\/entity\/Y"/g)).toHaveLength(1);
    // Properties nest within their kind; a group without hierarchy stays a flat list
    const prop = (name: string, kind: EntitySummary["kind"], ...parents: string[]): EntitySummary => ({ iri: `${NS}${name}`, kind, label: name, parents: parents.map((p) => `${NS}${p}`) });
    const props = home(ctx(), [prop("p", "ObjectProperty"), prop("q", "ObjectProperty", "p"), prop("d", "DatatypeProperty", "p"), cls("A")]);
    expect(props).toMatch(/<li id="p"><details open><summary>.*<\/summary><ul>\n<li id="q">/);
    expect(props).toMatch(/id="datatype-properties" open><summary><h2>Datatype properties<\/h2> <span class="muted">\(\d+\)<\/span><\/summary>\n<ul class="entities">\n<li id="d">/);
    expect(props).toMatch(/id="classes" open><summary><h2>Classes<\/h2>.*<\/summary>\n<ul class="entities">/);
    // Only a tree gets the button that folds its branches
    expect(props.match(/<button type="button" class="fold">/g)).toHaveLength(1);
    expect(home(ctx(), [cls("A")])).not.toContain("button.fold");
  });

  it("renders OWL restrictions in Manchester syntax on the term page", () => {
    const html = entityPage(ctx(), describeIri(`${NS}Bicycle`));
    expect(html).toMatch(/<a href="\/entity\/hasPart"[^>]*>has part<\/a> <span class="kw">some<\/span> <a href="\/entity\/Frame"/);
    expect(html).toContain('<link rel="alternate" type="text/turtle" href="/entity/Bicycle.ttl">');
    expect(html).toContain("A human-powered vehicle");
    expect(html).toContain(">owl:Class</span>");
    // Labels come first in the properties table
    expect(html.indexOf("rdfs:label")).toBeLessThan(html.indexOf("rdfs:comment"));
  });

  it("lists the owner of a restriction under Referenced by", () => {
    const html = entityPage(ctx(), describeIri(`${NS}Frame`));
    const ref = html.slice(html.indexOf('id="referenced-by"'));
    expect(ref).toMatch(/<a href="\/entity\/Bicycle"[^>]*>Bicycle<\/a> &middot; <a [^>]*>rdfs:subClassOf<\/a> &middot; /);
    expect(ref).toContain('<span class="kw">some</span> <a href="/entity/Frame"');
  });

  it("renders unions, cardinalities, lists and other blank nodes", () => {
    const b = (v: string): Term => ({ kind: "bnode", value: v, datatype: null, lang: null });
    const i = (v: string): Term => ({ kind: "iri", value: v, datatype: null, lang: null });
    const n = (v: string): Term => ({ kind: "literal", value: v, datatype: "http://www.w3.org/2001/XMLSchema#nonNegativeInteger", lang: null });
    const owl = (l: string) => i(`http://www.w3.org/2002/07/owl#${l}`);
    const rdf = (l: string) => i(`http://www.w3.org/1999/02/22-rdf-syntax-ns#${l}`);
    const triples: Triple[] = [
      [i(`${NS}X`), owl("equivalentClass"), b("_:u")],
      [b("_:u"), owl("unionOf"), b("_:l1")],
      [b("_:l1"), rdf("first"), i(`${NS}A`)],
      [b("_:l1"), rdf("rest"), b("_:l2")],
      [b("_:l2"), rdf("first"), b("_:r")],
      [b("_:l2"), rdf("rest"), rdf("nil")],
      [b("_:r"), owl("onProperty"), i(`${NS}p`)],
      [b("_:r"), owl("minQualifiedCardinality"), n("1")],
      [b("_:r"), owl("onClass"), i(`${NS}B`)],
      [i(`${NS}X`), i(`${NS}other`), b("_:o")],
      [b("_:o"), i(`${NS}note`), b("_:o")],
      [i(`${NS}X`), owl("disjointWith"), b("_:c")],
      [b("_:c"), owl("complementOf"), i(`${NS}A`)],
    ];
    const html = entityPage(ctx(), { iri: `${NS}X`, triples });
    expect(html).toContain('(<a href="/entity/A" title=":A">:A</a> <span class="kw">or</span> (<a href="/entity/p"');
    expect(html).toContain('<span class="kw">min</span> 1 <a href="/entity/B"');
    expect(html).toContain('<span class="kw">not</span> <a href="/entity/A"');
    // The self-referencing blank node ends instead of looping
    expect(html).toContain('<ul class="bnode">');
    expect(html).toContain('<span class="muted">...</span>');
  });

  it("escapes labels everywhere, including script data", () => {
    const site = makeSite();
    site.title = EVIL;
    const evilLabels = { ...labels, [`${NS}Frame`]: EVIL };
    const entities = makeEntities();
    entities.find((t) => t.iri === `${NS}Frame`)!.label = EVIL;
    const evilNs = `https://x.org/"</script><script>alert(1)</script>/`;
    const pages = [
      home(ctx({}, site), entities),
      home(ctx({ namespace: evilNs }, site), entities),
      entityPage(ctx({}, site, { labels: evilLabels }), describeIri(`${NS}Frame`)),
      entityPage(ctx({}, site, { labels: evilLabels }), describeIri(`${NS}Bicycle`)),
      notFoundPage(ctx({}, site), EVIL),
    ];
    for (const html of pages) {
      expect(html).not.toContain(EVIL);
      expect(html).not.toContain("<script>alert");
      expect(html).not.toContain('"x")');
    }
    expect(pages[0]).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    // The JSON data block stays a single script element
    const json = /<script type="application\/json" id="sparqlflare-data">(.*?)<\/script>/.exec(pages[1] ?? "");
    expect(JSON.parse(json?.[1] ?? "{}").namespace).toBe(evilNs);
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });

  it("links external IRIs to themselves and never emits non-http hrefs", () => {
    const i = (v: string): Term => ({ kind: "iri", value: v, datatype: null, lang: null });
    const triples: Triple[] = [
      [i(`${NS}X`), i("http://www.w3.org/2000/01/rdf-schema#seeAlso"), i("https://example.org/Thing")],
      [i(`${NS}X`), i("http://www.w3.org/2000/01/rdf-schema#seeAlso"), i("javascript:alert(1)")],
      [i(`${NS}X`), i("http://www.w3.org/2000/01/rdf-schema#seeAlso"), i("urn:x")],
      [i("urn:y"), i(`${NS}X`), i("javascript:void(0)")],
    ];
    const site = makeSite();
    site.license = "javascript:alert(1)";
    const html = entityPage(ctx({}, site), { iri: `${NS}X`, triples });
    expect(html).toContain('<a href="https://example.org/Thing" title="https://example.org/Thing" rel="noopener">');
    expect(html).toContain("urn:x");
    const pages = [html, home(ctx({}, site))];
    for (const page of pages) {
      for (const href of hrefs(page)) expect(href).toMatch(/^(\/|https?:\/\/|#)/);
    }
  });

  it("gives an IRI outside the namespace a page, linked when the graph describes it", () => {
    const i = (v: string): Term => ({ kind: "iri", value: v, datatype: null, lang: null });
    const OUT = "https://example.org/Thing?a=1";
    const triples: Triple[] = [
      [i(`${NS}X`), i("http://www.w3.org/2000/01/rdf-schema#seeAlso"), i(OUT)],
      [i(OUT), i("http://www.w3.org/2000/01/rdf-schema#seeAlso"), i(`${NS}X`)],
    ];
    const site = makeSite();
    const described = { described: new Set([OUT]) };
    const local = "/entity?iri=https%3A%2F%2Fexample.org%2FThing%3Fa%3D1";
    // Linked to its page on the site from the page of X
    expect(entityPage(ctx({}, site, described), { iri: `${NS}X`, triples })).toContain(`<a href="${local}"`);
    // Not linked to the site when the graph does not describe it
    expect(entityPage(ctx({}, site), { iri: `${NS}X`, triples })).not.toContain(`<a href="${local}"`);
    // Its own page: fixed formats, and a link to where the IRI lives
    const page = entityPage(ctx({}, site, described), { iri: OUT, triples });
    expect(page).toContain('href="/entity.ttl?iri=https%3A%2F%2Fexample.org%2FThing%3Fa%3D1"');
    expect(page).toContain('<span class="iri"><a href="https://example.org/Thing?a=1" rel="noopener">');
    // With entities at the root of the site
    expect(entityPage(ctx({ entityPath: "" }, site, described), { iri: OUT, triples })).toContain('href="/.ttl?iri=https%3A');
  });

  it("prefixes every internal link with the base path", () => {
    const pages = [
      home(ctx({ basePath: "/onto", entityPath: "/onto/entity" })),
      entityPage(ctx({ basePath: "/onto", entityPath: "/onto/entity" }), describeIri(`${NS}Bicycle`)),
      sparqlPage(ctx({ basePath: "/onto", entityPath: "/onto/entity" })),
      notFoundPage(ctx({ basePath: "/onto", entityPath: "/onto/entity" }), `${NS}Nope`),
    ];
    for (const page of pages) {
      for (const href of hrefs(page).filter((h) => h.startsWith("/"))) expect(href).toMatch(/^\/onto\//);
    }
    expect(pages[0]).toContain('href="/onto/_sparqlflare/graph.ttl"');
    expect(pages[1]).toContain('href="/onto/entity/Frame"');
    expect(pages[2]).toContain('<sparql-editor endpoint="http://localhost:8787/onto/sparql"');
    expect(pages[0]).toContain('"basePath":"/onto","entityPath":"/onto/entity"');
  });

  it("hides search and SPARQL when disabled", () => {
    const on = home(ctx());
    expect(on).toContain('id="search"');
    expect(on).toContain('href="/sparql"');
    const off = home(
      ctx({ search: { enabled: false, limit: 10 }, sparql: { enabled: false, editor: true } }),
    );
    expect(off).not.toContain('id="search"');
    expect(off).not.toContain("sparqlflare-data");
    expect(off).not.toContain('href="/sparql"');
    const noEditor = home(ctx({ sparql: { enabled: true, editor: false } }));
    expect(noEditor).not.toContain('href="/sparql"');
  });

  it("adds the deployer's styles and fills in a custom layout", () => {
    const site = makeSite();
    site.css = ":root { --accent: #b5179e; }";
    expect(home(ctx({}, site))).toContain("<style>:root { --accent: #b5179e; }</style>");

    site.layout = '<html lang="{{lang}}"><title>{{title}}</title>{{styles}}<a href="{{base}}/">{{siteTitle}}</a>{{content}}<footer>Mine {{unknown}}</footer></html>';
    const page = entityPage(ctx({ basePath: "/onto", entityPath: "/onto/entity" }, site), describeIri(`${NS}Frame`));
    expect(page).toMatch(/^<html lang="en"><title>Frame &middot; Bike Ontology<\/title><style>/);
    expect(page).toContain('<a href="/onto/">Bike Ontology</a>');
    expect(page).toContain("<h1>Frame");
    // Unknown placeholders are dropped, and the default header is gone.
    expect(page).toContain("<footer>Mine </footer>");
    expect(page).not.toContain('class="wrap bar"');
  });
});
