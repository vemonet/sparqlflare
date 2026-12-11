// HTML pages of the site, rendered server side as complete documents.
// Pure functions: no Node APIs, no dependencies, every dynamic string escaped.

import { RDF_FORMATS, type EntityKind, type EntitySummary, type RuntimeConfig, type SiteData } from "../shared";
import { iriToPath, outsideIriPath, type Term, type Triple } from "./terms";

export interface PageContext {
  site: SiteData;
  config: RuntimeConfig;
  /** Origin of the request, e.g. "http://localhost:8787": use it for absolute URLs. */
  origin: string;
  /** Labels of the IRIs the page shows, read from the graph for this page. */
  labels?: Record<string, string>;
  /** IRIs outside the namespace that the graph describes, among those the page shows. */
  described?: Set<string>;
}

/** Everything known about one IRI. */
export interface Description {
  iri: string;
  /**
   * Triples that have the IRI as subject, predicate or object, plus all
   * triples of the blank nodes reachable from those (so OWL restrictions
   * and RDF lists are complete), plus the triples linking a blank node
   * that mentions the IRI up to the named resource that owns it.
   */
  triples: Triple[];
}

// Vocabulary IRIs used to render the pages.
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const OWL = "http://www.w3.org/2002/07/owl#";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const RDF_TYPE = `${RDF}type`;
const RDF_FIRST = `${RDF}first`;
const RDF_REST = `${RDF}rest`;
const RDF_NIL = `${RDF}nil`;

// Predicates holding the description of an entity, in order of preference.
const DESCRIPTION_PREDICATES = [
  `${RDFS}comment`,
  `${SKOS}definition`,
  "http://purl.org/dc/terms/description",
  "http://purl.obolibrary.org/obo/IAO_0000115",
];

// Predicates shown first in the "Properties" table, in this order.
const TOP_PREDICATES = [
  `${RDFS}label`,
  `${SKOS}prefLabel`,
  `${SKOS}altLabel`,
  RDF_TYPE,
  `${RDFS}subClassOf`,
  `${RDFS}subPropertyOf`,
  `${RDFS}domain`,
  `${RDFS}range`,
  `${OWL}equivalentClass`,
  `${OWL}inverseOf`,
];

// Home page groups: entity kind -> heading and anchor.
const KIND_GROUPS: { kind: EntityKind; heading: string; id: string }[] = [
  { kind: "Class", heading: "Classes", id: "classes" },
  { kind: "ObjectProperty", heading: "Object properties", id: "object-properties" },
  { kind: "DatatypeProperty", heading: "Datatype properties", id: "datatype-properties" },
  { kind: "AnnotationProperty", heading: "Annotation properties", id: "annotation-properties" },
  { kind: "Property", heading: "Properties", id: "properties" },
  { kind: "Individual", heading: "Individuals", id: "individuals" },
  { kind: "Datatype", heading: "Datatypes", id: "datatypes" },
];
const MAX_USAGES = 50;
const MAX_DEPTH = 8;

const SPARQL_EDITOR_SCRIPT = "https://esm.sh/@sib-swiss/sparql-editor@0.2.15";

/** Escapes text for HTML content and double or single quoted attributes. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// ---------------------------------------------------------------------------
// IRIs: links, compact names and labels

const isHttp = (value: string) => /^https?:\/\//i.test(value);

// The href of an IRI: its site path when in the namespace, its page on the
// site when the graph describes it, the IRI itself otherwise. Undefined
// when not http(s) (never link javascript:, urn:, ...).
function hrefOf(ctx: PageContext, value: string): { href: string; external: boolean } | undefined {
  if (!isHttp(value)) return undefined;
  const path = iriToPath(ctx.config, value);
  if (path !== undefined) return { href: path, external: false };
  if (ctx.described?.has(value)) return { href: outsideIriPath(ctx.config, value), external: false };
  return { href: value, external: true };
}

// "prefix:local" using the longest matching namespace, undefined when none matches.
function compactIri(ctx: PageContext, value: string): string | undefined {
  let best: [string, string] | undefined;
  for (const [prefix, ns] of Object.entries(ctx.site.prefixes)) {
    if (ns && value.startsWith(ns) && value.length > ns.length && (!best || ns.length > best[1].length)) {
      best = [prefix, ns];
    }
  }
  return best ? `${best[0]}:${value.slice(best[1].length)}` : undefined;
}

// Local name of an IRI: what follows the namespace, or the last # or /.
function localName(ctx: PageContext, value: string): string {
  if (value.startsWith(ctx.config.namespace) && value.length > ctx.config.namespace.length) {
    return value.slice(ctx.config.namespace.length);
  }
  const cut = Math.max(value.lastIndexOf("#"), value.lastIndexOf("/"));
  return cut >= 0 && cut < value.length - 1 ? value.slice(cut + 1) : value;
}

const labelOf = (ctx: PageContext, value: string) => ctx.labels?.[value] ?? compactIri(ctx, value) ?? value;

// A link to an IRI: label as text, compact name or IRI as title.
function linkIri(ctx: PageContext, value: string): string {
  const label = labelOf(ctx, value);
  const title = escapeHtml(compactIri(ctx, value) ?? value);
  const target = hrefOf(ctx, value);
  if (!target) return `<span title="${title}">${escapeHtml(label)}</span>`;
  const rel = target.external ? ' rel="noopener"' : "";
  return `<a href="${escapeHtml(target.href)}" title="${title}"${rel}>${escapeHtml(label)}</a>`;
}

// A literal with its language tag or compact datatype as a badge.
function renderLiteral(ctx: PageContext, term: Term): string {
  const text = `<span class="literal">${escapeHtml(term.value)}</span>`;
  if (term.lang) return `${text} <span class="badge">@${escapeHtml(term.lang)}</span>`;
  if (term.datatype && term.datatype !== `${XSD}string`) {
    const dt = compactIri(ctx, term.datatype) ?? term.datatype;
    return `${text} <span class="badge" title="${escapeHtml(term.datatype)}">${escapeHtml(dt)}</span>`;
  }
  return text;
}

// Picks the literal in the preferred language, then untagged, then any.
function pickLiteral(ctx: PageContext, literals: Term[]): Term | undefined {
  const lang = ctx.config.lang?.toLowerCase();
  const matches = (t: Term) => t.lang && (t.lang.toLowerCase() === lang || t.lang.toLowerCase().startsWith(`${lang}-`));
  return literals.find(matches) ?? literals.find((t) => !t.lang) ?? literals[0];
}

// ---------------------------------------------------------------------------
// Blank nodes: OWL class expressions in Manchester-like syntax, RDF lists,
// or a nested property list

// Triples of the description indexed by subject, to read blank nodes.
type Index = Map<string, Triple[]>;

function indexBySubject(triples: Triple[]): Index {
  const index: Index = new Map();
  for (const t of triples) {
    const list = index.get(t[0].value);
    if (list) list.push(t);
    else index.set(t[0].value, [t]);
  }
  return index;
}

const kw = (word: string) => `<span class="kw">${word}</span>`;

// Renders any RDF term; blank nodes are expanded from the index.
function renderTerm(ctx: PageContext, index: Index, term: Term, seen: Set<string> = new Set(), depth = 0): string {
  if (term.kind === "iri") return linkIri(ctx, term.value);
  if (term.kind === "literal") return renderLiteral(ctx, term);
  if (term.kind === "bnode") return renderBnode(ctx, index, term.value, seen, depth);
  return `<code>${escapeHtml(term.value)}</code>`;
}

// Items of an RDF list starting at a node, undefined when it is not a well-formed list.
function listItems(index: Index, start: Term): Term[] | undefined {
  const items: Term[] = [];
  const visited = new Set<string>();
  let node = start;
  while (!(node.kind === "iri" && node.value === RDF_NIL)) {
    if (node.kind !== "bnode" || visited.has(node.value) || items.length > 1000) return undefined;
    visited.add(node.value);
    const props = index.get(node.value) ?? [];
    const first = props.find((t) => t[1].value === RDF_FIRST)?.[2];
    const rest = props.find((t) => t[1].value === RDF_REST)?.[2];
    if (!first || !rest) return undefined;
    items.push(first);
    node = rest;
  }
  return items;
}

function renderBnode(ctx: PageContext, index: Index, id: string, seen: Set<string>, depth: number): string {
  const props = index.get(id);
  if (!props || props.length === 0) return `<span class="muted">[blank node]</span>`;
  if (seen.has(id) || depth > MAX_DEPTH) return `<span class="muted">...</span>`;
  const inner = new Set(seen).add(id);
  const sub = (t: Term) => renderTerm(ctx, index, t, inner, depth + 1);
  const get = (p: string) => props.find((t) => t[1].value === p)?.[2];
  const list = (t: Term | undefined) => (t ? listItems(index, t) : undefined);
  // Nested expressions get parentheses so they read unambiguously
  const wrap = (s: string) => (depth > 0 ? `(${s})` : s);

  // RDF list: (a, b)
  if (get(RDF_FIRST)) {
    const items = listItems(index, { kind: "bnode", value: id, datatype: null, lang: null });
    if (items) return `(${items.map(sub).join(", ")})`;
  }

  // OWL restriction: property, keyword, filler
  const onProperty = get(`${OWL}onProperty`);
  if (onProperty) {
    const prop = sub(onProperty);
    const some = get(`${OWL}someValuesFrom`);
    if (some) return wrap(`${prop} ${kw("some")} ${sub(some)}`);
    const all = get(`${OWL}allValuesFrom`);
    if (all) return wrap(`${prop} ${kw("only")} ${sub(all)}`);
    const value = get(`${OWL}hasValue`);
    if (value) return wrap(`${prop} ${kw("value")} ${sub(value)}`);
    if (get(`${OWL}hasSelf`)) return wrap(`${prop} ${kw("Self")}`);
    const qualifier = get(`${OWL}onClass`) ?? get(`${OWL}onDataRange`);
    const cardinalities: [string, string][] = [
      ["minCardinality", "min"],
      ["maxCardinality", "max"],
      ["cardinality", "exactly"],
      ["minQualifiedCardinality", "min"],
      ["maxQualifiedCardinality", "max"],
      ["qualifiedCardinality", "exactly"],
    ];
    for (const [name, word] of cardinalities) {
      const n = get(`${OWL}${name}`);
      if (n) return wrap(`${prop} ${kw(word)} ${escapeHtml(n.value)}${qualifier ? ` ${sub(qualifier)}` : ""}`);
    }
  }

  // Boolean class expressions and enumerations
  const union = list(get(`${OWL}unionOf`));
  if (union) return `(${union.map(sub).join(` ${kw("or")} `)})`;
  const intersection = list(get(`${OWL}intersectionOf`));
  if (intersection) return `(${intersection.map(sub).join(` ${kw("and")} `)})`;
  const complement = get(`${OWL}complementOf`);
  if (complement) return wrap(`${kw("not")} ${sub(complement)}`);
  const oneOf = list(get(`${OWL}oneOf`));
  if (oneOf) return `{${oneOf.map(sub).join(", ")}}`;
  const inverse = get(`${OWL}inverseOf`);
  if (inverse && props.length <= 2) return wrap(`${kw("inverse")} ${sub(inverse)}`);

  // Anything else: a nested list of its properties
  const rows = props.map((t) => `<li>${linkIri(ctx, t[1].value)}: ${sub(t[2])}</li>`);
  return `<ul class="bnode">${rows.join("")}</ul>`;
}

// ---------------------------------------------------------------------------
// Layout shared by all pages

const STYLE = `
:root {
  --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --border: #d0d7de; --accent: #0969da;
  --code-bg: #f6f8fa; --badge-bg: #eef1f4; --badge-fg: #424a53; --kw: #8250df;
  --btn-color: #ffffff; --btn-bg-color: #0969da;
  --font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117; --fg: #e6edf3; --muted: #8d96a0; --border: #30363d; --accent: #4493f8;
    --code-bg: #161b22; --badge-bg: #21262d; --badge-fg: #c9d1d9; --kw: #d2a8ff;
    --btn-color: #ffffff; --btn-bg-color: #1f6feb;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.55 var(--font); }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code, .iri { font-family: var(--mono); font-size: 0.875em; }
header { border-bottom: 1px solid var(--border); }
header .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1.25rem; }
header .home { font-weight: 600; color: var(--fg); margin-right: auto; }
header nav { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 1rem; font-size: 0.9375rem; }
.wrap { max-width: 64rem; margin: 0 auto; padding: 0.75rem 1.25rem; }
main.wrap { padding-top: 1.5rem; padding-bottom: 3rem; }
main.wide { max-width: none; }
details.menu { position: relative; }
details.menu summary { cursor: pointer; color: var(--accent); list-style: none; }
details.menu summary::-webkit-details-marker { display: none; }
details.menu ul { position: absolute; right: 0; z-index: 10; margin: 0.25rem 0 0; padding: 0.375rem 0; list-style: none;
  background: var(--bg); border: 1px solid var(--border); border-radius: 6px; min-width: 9rem; }
details.menu li a { display: block; padding: 0.25rem 0.875rem; }
h1 { font-size: 1.75rem; line-height: 1.25; margin: 0 0 0.5rem; }
h2 { font-size: 1.25rem; margin: 2.25rem 0 0.75rem; padding-bottom: 0.25rem; border-bottom: 1px solid var(--border); }
.muted, .meta { color: var(--muted); }
.meta { font-size: 0.9375rem; }
.lead { font-size: 1.0625rem; }
.badge { display: inline-block; padding: 0 0.4rem; border-radius: 4px; background: var(--badge-bg); color: var(--badge-fg);
  font: 0.75rem/1.6 var(--mono); vertical-align: 0.1em; }
.kw { color: var(--kw); font-weight: 600; }
.iri-line { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin: 0.25rem 0 0.75rem; }
.iri-line .iri { word-break: break-all; }
button { font: inherit; font-size: 0.8125rem; padding: 0.125rem 0.5rem; cursor: pointer; color: var(--fg);
  background: var(--code-bg); border: 1px solid var(--border); border-radius: 4px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; vertical-align: top; padding: 0.5rem 0.75rem 0.5rem 0; border-bottom: 1px solid var(--border); }
th { width: 13rem; font-weight: 500; }
td ul, ul.plain { margin: 0; padding: 0; list-style: none; }
td li + li { margin-top: 0.25rem; }
ul.bnode { margin: 0.25rem 0 0; padding-left: 1rem; border-left: 2px solid var(--border); list-style: none; font-size: 0.9375rem; }
.literal { white-space: pre-wrap; }
.toc { display: flex; flex-wrap: wrap; gap: 0.25rem 1.25rem; margin: 1rem 0; padding: 0; list-style: none; }
ul.entities { margin: 0; padding: 0; list-style: none; }
ul.entities li { padding: 0.5rem 0; border-bottom: 1px solid var(--border); }
ul.entities li:target { background: var(--code-bg); }
ul.entities .name, ul.tree .name { font-weight: 500; margin-right: 0.5rem; }
ul.entities .iri, ul.tree .iri { color: var(--muted); }
ul.entities p, ul.tree p { margin: 0.125rem 0 0; color: var(--muted); font-size: 0.9375rem; }
ul.tree, ul.tree ul { margin: 0; padding: 0; list-style: none; }
ul.tree li { padding: 0.25rem 0 0.25rem 1.1rem; }
ul.tree ul { margin: 0.25rem 0 0 -0.8rem; padding-left: 0.6rem; border-left: 1px solid var(--border); }
ul.tree summary, details.group > summary { cursor: pointer; list-style: none; }
ul.tree summary { margin-left: -1.1rem; }
ul.tree summary::-webkit-details-marker, details.group > summary::-webkit-details-marker { display: none; }
ul.tree summary::before, details.group > summary::before { content: ""; display: inline-block; flex: none; width: 0; height: 0;
  margin: 0 0.5rem 0.05rem 0.2rem; border: solid transparent; border-width: 0.3rem 0 0.3rem 0.4rem;
  border-left-color: var(--muted); transition: transform 0.1s; }
ul.tree details[open] > summary::before, details.group[open] > summary::before { transform: rotate(90deg); }
details.group { margin-top: 2.5rem; }
details.group > summary { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 0.5rem;
  margin-bottom: 0.75rem; padding: 0.5rem 0.75rem; background: var(--code-bg); border: 1px solid var(--border); border-radius: 6px; }
details.group > summary h2 { margin: 0; padding: 0; border: 0; }
details.group > summary button { margin-left: auto; background: var(--bg); }
details.group li { scroll-margin-top: 3.5rem; }
ul.tree li:target > .name, ul.tree li:target > details > summary > .name { background: var(--badge-bg); }
input[type="search"] { width: 100%; padding: 0.5rem 0.75rem; font: inherit; color: var(--fg); background: var(--bg);
  border: 1px solid var(--border); border-radius: 6px; }
#search-results:empty { display: none; }
#search-results { margin-top: 0.5rem; }
.formats { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; margin: 0; padding: 0; list-style: none; font-size: 0.9375rem; }
@media (max-width: 40rem) {
  th, td { display: block; width: auto; border: 0; padding: 0.25rem 0; }
  tr { display: block; padding: 0.5rem 0; border-bottom: 1px solid var(--border); }
}
`;

interface LayoutOptions {
  title: string;
  description?: string;
  head?: string;
  body: string;
  wide?: boolean;
}

// The complete document: the site's layout (templates/layout.html unless
// the deployer gave one), with its {{placeholders}} filled in for this page.
function layout(ctx: PageContext, opts: LayoutOptions): string {
  const { site, config } = ctx;
  const base = config.basePath;
  const pageTitle = opts.title === site.title ? escapeHtml(site.title) : `${escapeHtml(opts.title)} &middot; ${escapeHtml(site.title)}`;
  const description = opts.description ?? site.description;
  // Navigation: SPARQL editor, then the whole graph in each RDF format
  const nav: string[] = [];
  if (config.sparql.enabled && config.sparql.editor) nav.push(`<a href="${escapeHtml(base)}/sparql">SPARQL</a>`);
  const downloads = RDF_FORMATS.map(
    (f) => `<li><a href="${escapeHtml(`${base}/_sparqlflare/graph.${f.extension}`)}">${f.name}</a></li>`,
  ).join("");
  nav.push(`<details class="menu"><summary>Download</summary><ul>${downloads}</ul></details>`);
  const slots: Record<string, string> = {
    lang: escapeHtml(config.lang || "en"),
    title: pageTitle,
    // Default styles, then the deployer's.
    styles: `<style>${STYLE}</style>${site.css ? `\n<style>${site.css}</style>` : ""}`,
    head: `${description ? `<meta name="description" content="${escapeHtml(description)}">\n` : ""}${opts.head ?? ""}`,
    base: escapeHtml(base),
    siteTitle: escapeHtml(site.title),
    nav: nav.join(""),
    mainClass: `wrap${opts.wide ? " wide" : ""}`,
    content: opts.body,
  };
  // One pass: a placeholder-like text inside a slot value is left as is.
  return site.layout.replace(/\{\{(\w+)\}\}/g, (_, name: string) => slots[name] ?? "");
}

// JSON safe to embed in a <script> element.
const scriptJson = (data: unknown) =>
  JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");

// ---------------------------------------------------------------------------
// Home page

// Client side search: debounced fetch of /search, results built with textContent.
const SEARCH_SCRIPT = `
(() => {
  const data = JSON.parse(document.getElementById("sparqlflare-data").textContent);
  const input = document.getElementById("search");
  const results = document.getElementById("search-results");
  // Same rule as iriToPath on the server
  const hrefOf = (iri) => {
    if (!/^https?:\\/\\//i.test(iri)) return null;
    if (!iri.startsWith(data.namespace)) return iri;
    const local = encodeURI(iri.slice(data.namespace.length)).replaceAll("#", "%23").replaceAll("?", "%3F");
    return data.entityPath + "/" + local;
  };
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  const render = (hits) => {
    results.replaceChildren();
    if (hits.length === 0) results.append(el("li", "muted", "No results"));
    for (const hit of hits) {
      const li = el("li");
      const href = hrefOf(hit.iri);
      const name = el(href ? "a" : "span", "name", hit.label || hit.iri);
      if (href) name.href = href;
      li.append(name, el("span", "badge", hit.kind), " ", el("span", "iri", hit.iri));
      if (hit.description) li.append(el("p", null, hit.description));
      results.append(li);
    }
  };
  // Few requests: one after a pause in typing, none for a single letter,
  // and none for a query already answered on this page.
  const answers = new Map();
  let timer;
  let latest = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    const id = ++latest;
    if (q.length < 2) { results.replaceChildren(); return; }
    if (answers.has(q)) { render(answers.get(q)); return; }
    timer = setTimeout(async () => {
      try {
        const res = await fetch(data.basePath + "/search?q=" + encodeURIComponent(q));
        if (!res.ok) throw new Error(res.statusText);
        const hits = (await res.json()).hits || [];
        answers.set(q, hits);
        if (id === latest) render(hits);
      } catch {
        if (id === latest) results.replaceChildren(el("li", "muted", "Search failed"));
      }
    }, 350);
  });
})();
`;

// An entity in a list of the home page: its anchor (the local name, for
// hash namespaces), its name linked to its page with its IRI, its description.
function entityAnchor(ctx: PageContext, term: EntitySummary): string {
  const ns = ctx.config.namespace;
  return term.iri.startsWith(ns) && term.iri.length > ns.length ? ` id="${escapeHtml(term.iri.slice(ns.length))}"` : "";
}
function entityHead(ctx: PageContext, term: EntitySummary): string {
  const target = hrefOf(ctx, term.iri);
  const label = escapeHtml(term.label || localName(ctx, term.iri));
  const rel = target?.external ? ' rel="noopener"' : "";
  const name = target ? `<a class="name" href="${escapeHtml(target.href)}"${rel}>${label}</a>` : `<span class="name">${label}</span>`;
  const iriText = escapeHtml(compactIri(ctx, term.iri) ?? term.iri);
  return `${name}<span class="iri" title="${escapeHtml(term.iri)}">${iriText}</span>`;
}
const entityDescription = (term: EntitySummary) => (term.description ? `<p>${escapeHtml(term.description)}</p>` : "");

// The entities of a kind as a tree, following rdfs:subClassOf or
// rdfs:subPropertyOf: each one under each of its parents listed in the same
// group, the others at the root. Undefined when none has a listed parent.
// `terms` are sorted by label.
function entityTree(ctx: PageContext, terms: EntitySummary[]): string | undefined {
  const listed = new Set(terms.map((term) => term.iri));
  const children = new Map<string, EntitySummary[]>();
  const roots: EntitySummary[] = [];
  for (const term of terms) {
    const parents = (term.parents ?? []).filter((parent) => parent !== term.iri && listed.has(parent));
    if (parents.length === 0) roots.push(term);
    for (const parent of parents) children.set(parent, [...(children.get(parent) ?? []), term]);
  }
  if (children.size === 0) return undefined;
  // An entity with several parents is shown under each: only its first
  // occurrence gets the anchor. `path` stops cycles.
  const shown = new Set<string>();
  const node = (term: EntitySummary, path: string[]): string => {
    const anchor = shown.has(term.iri) ? "" : entityAnchor(ctx, term);
    shown.add(term.iri);
    const subs = (children.get(term.iri) ?? []).filter((child) => !path.includes(child.iri));
    if (subs.length === 0) return `<li${anchor}>${entityHead(ctx, term)}${entityDescription(term)}</li>`;
    const nested = subs.map((child) => node(child, [...path, term.iri])).join("\n");
    return `<li${anchor}><details open><summary>${entityHead(ctx, term)}</summary>${entityDescription(term)}<ul>\n${nested}\n</ul></details></li>`;
  };
  const items = roots.map((root) => node(root, []));
  // Entities only reachable through a cycle have no root: list them too
  for (const term of terms) if (!shown.has(term.iri)) items.push(node(term, []));
  return `<ul class="tree">\n${items.join("\n")}\n</ul>`;
}

// Button of a group heading: folds or unfolds every branch of its tree,
// without folding the group itself.
const FOLD_SCRIPT = `
document.addEventListener("click", (event) => {
  const button = event.target.closest("button.fold");
  if (!button) return;
  event.preventDefault();
  const open = button.textContent !== "Collapse all";
  for (const node of button.closest("details").querySelectorAll("ul.tree details")) node.open = open;
  button.textContent = open ? "Collapse all" : "Expand all";
});
`;

// The home page, with `entities`: the first entities of each kind, by label.
export function homePage(ctx: PageContext, entities: EntitySummary[]): string {
  const { site, config } = ctx;
  const parts: string[] = [`<h1>${escapeHtml(site.title)}</h1>`];
  if (site.description) parts.push(`<p class="lead">${escapeHtml(site.description)}</p>`);

  // Metadata line: IRI, version, license, counts
  const meta: string[] = [`<span class="iri">${escapeHtml(site.ontologyIri ?? config.namespace)}</span>`];
  if (site.version) meta.push(`Version ${escapeHtml(site.version)}`);
  if (site.license) {
    const label = escapeHtml(site.licenseLabel ?? site.license);
    meta.push(isHttp(site.license) ? `<a href="${escapeHtml(site.license)}" rel="noopener license">License</a>` : `License: ${label}`);
  }
  const entityCount = Object.values(site.entityCounts).reduce((sum, count) => sum + count, 0);
  meta.push(`${entityCount} entities`, `${site.tripleCount} triples`);
  parts.push(`<p class="meta">${meta.join(" &middot; ")}</p>`);

  // Search box, results filled by the inline script
  if (config.search.enabled) {
    parts.push(
      `<input type="search" id="search" placeholder="Search entities" aria-label="Search entities" autocomplete="off">`,
      `<ul id="search-results" class="entities"></ul>`,
      `<script type="application/json" id="sparqlflare-data">${scriptJson({ namespace: config.namespace, basePath: config.basePath, entityPath: config.entityPath })}</script>`,
      `<script>${SEARCH_SCRIPT}</script>`,
    );
  }

  // Entities grouped by kind, sorted by label, with a table of contents
  const groups = KIND_GROUPS.map((g) => ({
    ...g,
    count: site.entityCounts[g.kind] ?? 0,
    terms: entities.filter((t) => t.kind === g.kind).sort((a, b) => a.label.localeCompare(b.label)),
  })).filter((g) => g.terms.length > 0);
  if (groups.length > 1) {
    const toc = groups.map((g) => `<li><a href="#${g.id}">${g.heading}</a> <span class="muted">(${g.count})</span></li>`);
    parts.push(`<ul class="toc">${toc.join("")}</ul>`);
  }
  // Each group folds from its heading, which stays at the top of the
  // window while its entities scroll.
  let hasTree = false;
  for (const g of groups) {
    // A tree when the group has a hierarchy, a flat list otherwise
    const tree = entityTree(ctx, g.terms);
    const fold = tree ? `<button type="button" class="fold">Collapse all</button>` : "";
    parts.push(
      `<details class="group" id="${g.id}" open><summary><h2>${g.heading}</h2> <span class="muted">(${g.count})</span>${fold}</summary>`,
    );
    if (tree) {
      hasTree = true;
      parts.push(tree);
    } else {
      const items = g.terms.map((term) => `<li${entityAnchor(ctx, term)}>${entityHead(ctx, term)}${entityDescription(term)}</li>`);
      parts.push(`<ul class="entities">`, ...items, `</ul>`);
    }
    if (g.count > g.terms.length) {
      parts.push(`<p class="muted">Showing ${g.terms.length} of ${g.count}. Use the search to find the others.</p>`);
    }
    parts.push(`</details>`);
  }
  if (hasTree) parts.push(`<script>${FOLD_SCRIPT}</script>`);
  return layout(ctx, { title: site.title, body: parts.join("\n") });
}

// ---------------------------------------------------------------------------
// Entity page

// Groups triples by a key, keeping first-seen order.
function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

// Predicates ordered: TOP_PREDICATES first, then the others by compact name.
function sortPredicates(ctx: PageContext, predicates: string[]): string[] {
  const rank = (p: string) => {
    const i = TOP_PREDICATES.indexOf(p);
    return i < 0 ? TOP_PREDICATES.length : i;
  };
  const name = (p: string) => (compactIri(ctx, p) ?? p).toLowerCase();
  return [...predicates].sort((a, b) => rank(a) - rank(b) || name(a).localeCompare(name(b)));
}

// A two-column table: predicate, list of rendered values.
function predicateTable(ctx: PageContext, rows: [string, string[]][]): string {
  const body = rows.map(([p, values]) => {
    const items = values.map((v) => `<li>${v}</li>`).join("");
    return `<tr><th scope="row">${linkIri(ctx, p)}</th><td><ul>${items}</ul></td></tr>`;
  });
  return `<table>${body.join("")}</table>`;
}

// Walks up from a blank node to the named resource that owns it: returns the
// owner IRI, the predicate linking it, and the top blank node.
function findOwner(triples: Triple[], bnode: string): { owner: Term; predicate: string; top: Term } | undefined {
  const seen = new Set<string>();
  let current = bnode;
  while (!seen.has(current) && seen.size <= MAX_DEPTH * 4) {
    seen.add(current);
    const parent = triples.find((t) => t[2].kind === "bnode" && t[2].value === current);
    if (!parent) return undefined;
    if (parent[0].kind !== "bnode") return { owner: parent[0], predicate: parent[1].value, top: parent[2] };
    current = parent[0].value;
  }
  return undefined;
}

export function entityPage(ctx: PageContext, description: Description): string {
  const { config } = ctx;
  const { iri, triples } = description;
  const index = indexBySubject(triples);
  const render = (t: Term) => renderTerm(ctx, index, t);
  const asSubject = triples.filter((t) => t[0].kind === "iri" && t[0].value === iri);
  const asObject = triples.filter((t) => t[2].kind === "iri" && t[2].value === iri);
  const asPredicate = triples.filter((t) => t[1].value === iri);

  const label = ctx.labels?.[iri] ?? localName(ctx, iri);
  const types = asSubject.filter((t) => t[1].value === RDF_TYPE && t[2].kind === "iri").map((t) => t[2].value);
  const descLiterals = DESCRIPTION_PREDICATES.flatMap((p) =>
    asSubject.filter((t) => t[1].value === p && t[2].kind === "literal").map((t) => t[2]),
  );
  const desc = pickLiteral(ctx, descLiterals)?.value;

  // RDF versions of the entity, as alternate links and visible links
  const path = iriToPath(config, iri);
  const formats = RDF_FORMATS.map((f) => ({
    ...f,
    href: path ? `${path}.${f.extension}` : outsideIriPath(config, iri, f.extension),
  }));
  const head = formats
    .map((f) => `<link rel="alternate" type="${f.mediaType}" href="${escapeHtml(f.href)}">`)
    .join("\n");

  // Heading: label, type badges, IRI with copy button, description
  const parts: string[] = [];
  const badges = types.map(
    (t) => ` <span class="badge" title="${escapeHtml(t)}">${escapeHtml(compactIri(ctx, t) ?? labelOf(ctx, t))}</span>`,
  );
  parts.push(`<h1>${escapeHtml(label)}${badges.join("")}</h1>`);
  parts.push(
    // An IRI outside the namespace links to where it lives
    `<div class="iri-line"><span class="iri">${path || !isHttp(iri) ? escapeHtml(iri) : `<a href="${escapeHtml(iri)}" rel="noopener">${escapeHtml(iri)}</a>`}</span>` +
      `<button type="button" data-copy="${escapeHtml(iri)}">Copy</button></div>`,
  );
  if (desc) parts.push(`<p class="lead">${escapeHtml(desc)}</p>`);
  if (formats.length > 0) {
    const links = formats.map((f) => `<li><a href="${escapeHtml(f.href)}" type="${f.mediaType}">${f.name}</a></li>`);
    parts.push(`<ul class="formats"><li class="muted">Download:</li>${links.join("")}</ul>`);
  }

  // Properties: triples with the IRI as subject, grouped by predicate
  if (asSubject.length > 0) {
    const groups = groupBy(asSubject, (t) => t[1].value);
    const rows = sortPredicates(ctx, [...groups.keys()]).map(
      // Named values before blank node expressions
      (p): [string, string[]] => [
        p,
        (groups.get(p) ?? [])
          .map((t) => t[2])
          .sort((a, b) => Number(a.kind === "bnode") - Number(b.kind === "bnode"))
          .map(render),
      ],
    );
    parts.push(`<h2 id="properties">Properties</h2>`, predicateTable(ctx, rows));
  }

  // Referenced by: named subjects grouped by predicate, then expressions owned by named resources
  const direct = asObject.filter((t) => t[0].kind !== "bnode");
  const viaBnode = asObject.filter((t) => t[0].kind === "bnode");
  const expressions: string[] = [];
  const seenTops = new Set<string>();
  for (const t of viaBnode) {
    const found = findOwner(triples, t[0].value);
    if (!found || seenTops.has(found.top.value)) continue;
    seenTops.add(found.top.value);
    expressions.push(`${render(found.owner)} &middot; ${linkIri(ctx, found.predicate)} &middot; ${render(found.top)}`);
  }
  if (direct.length > 0 || expressions.length > 0) {
    parts.push(`<h2 id="referenced-by">Referenced by</h2>`);
    if (direct.length > 0) {
      const groups = groupBy(direct, (t) => t[1].value);
      const rows = sortPredicates(ctx, [...groups.keys()]).map((p): [string, string[]] => [
        p,
        (groups.get(p) ?? [])
          .map((t) => t[0])
          .sort((a, b) => labelOf(ctx, a.value).localeCompare(labelOf(ctx, b.value)))
          .map(render),
      ]);
      parts.push(predicateTable(ctx, rows));
    }
    if (expressions.length > 0) {
      parts.push(`<p class="muted">In class expressions:</p>`, `<ul>${expressions.map((e) => `<li>${e}</li>`).join("")}</ul>`);
    }
  }

  // Used as property: statements with the IRI as predicate
  if (asPredicate.length > 0) {
    const shown = asPredicate.slice(0, MAX_USAGES);
    const rows = shown.map((t) => `<tr><td>${render(t[0])}</td><td>${render(t[2])}</td></tr>`);
    parts.push(`<h2 id="used-as-property">Used as property</h2>`, `<table>${rows.join("")}</table>`);
    if (asPredicate.length > shown.length) {
      parts.push(`<p class="muted">Showing ${shown.length} of ${asPredicate.length} statements.</p>`);
    }
  }

  // Copy button behaviour
  parts.push(
    `<script>document.querySelectorAll("button[data-copy]").forEach((b) => b.addEventListener("click", () => ` +
      `navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = "Copied"; })));</script>`,
  );
  return layout(ctx, { title: label, description: desc, head, body: parts.join("\n") });
}

// ---------------------------------------------------------------------------
// SPARQL editor and not found pages

export function sparqlPage(ctx: PageContext): string {
  const endpoint = `${ctx.origin}${ctx.config.basePath}/sparql`;
  const body = `<h1>SPARQL</h1>
<sparql-editor endpoint="${escapeHtml(endpoint)}" examples-on-main-page="10"></sparql-editor>`;
  const head = `<script type="module" src="${SPARQL_EDITOR_SCRIPT}"></script>\n`;
  return layout(ctx, { title: "SPARQL", head, body, wide: true });
}

export function notFoundPage(ctx: PageContext, iri: string): string {
  const body = `<h1>Not found</h1>
<p>No triples mention this IRI in the graph:</p>
<p class="iri">${escapeHtml(iri)}</p>
<p><a href="${escapeHtml(ctx.config.basePath)}/">Back to the home page</a></p>`;
  return layout(ctx, { title: "Not found", body });
}
