// Evaluates the ontology with OOPS!, the OntOlogy Pitfall Scanner
// (https://oops.linkeddata.es), and writes its report as a static page of
// the site: public/oops.html, served at /oops.
//
//   npm run example:oops
//
// The ontology file is sent to the OOPS! web service, which wants RDF/XML.
// Run it again when the ontology changes.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ONTOLOGY = join(import.meta.dirname, "core.owl");
const REPORT = join(import.meta.dirname, "public", "oops.html");
const SERVICE = "https://oops.linkeddata.es/rest";
// The namespace and entityPath of the config: the IRIs the site has a page
// for, and where it serves them, relative to the report.
const NAMESPACE = "http://purl.uniprot.org/core/";
const ENTITY_PATH = "entity";

/** A pitfall, suggestion or warning of the OOPS! answer. */
interface Finding {
  kind: string;
  code?: string;
  name: string;
  description: string;
  /** Critical, Important or Minor: pitfalls only. */
  importance?: string;
  count: number;
  /** Affected IRIs, alone or in groups such as "MightBeInverse". */
  affected: { relation?: string; iris: string[] }[];
}

const IMPORTANCE = ["Critical", "Important", "Minor"];

// ---------------------------------------------------------------------------
// The OOPS! web service

// Sends the ontology and returns the XML answer.
async function evaluate(ontology: string): Promise<string> {
  const body =
    `<?xml version="1.0" encoding="UTF-8"?><OOPSRequest><OntologyUrl></OntologyUrl>` +
    `<OntologyContent><![CDATA[${ontology.replaceAll("]]>", "]]]]><![CDATA[>")}]]></OntologyContent>` +
    `<Pitfalls></Pitfalls><OutputFormat>XML</OutputFormat></OOPSRequest>`;
  const response = await fetch(SERVICE, {
    method: "POST",
    headers: { "Content-Type": "application/xml" },
    body,
    signal: AbortSignal.timeout(180_000),
  });
  const answer = await response.text();
  if (!response.ok || !answer.includes("<oops:OOPSResponse")) {
    throw new Error(`OOPS! answered ${response.status}: ${answer.slice(0, 300)}`);
  }
  return answer;
}

const decodeXml = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

// Elements <oops:name> of a piece of the answer, as [name, content]. The
// answer is flat enough for this: an element never holds one of its own name.
function elements(xml: string, name = "\\w+"): [string, string][] {
  const pattern = new RegExp(`<oops:(${name})>([\\s\\S]*?)</oops:\\1>`, "g");
  return [...xml.matchAll(pattern)].map((match) => [match[1]!, match[2]!]);
}

// Reads the findings of the answer, the most important first.
function parse(answer: string): Finding[] {
  const findings = elements(answer, "Pitfall|Suggestion|Warning").map(([kind, xml]): Finding => {
    const field = (name: string) => decodeXml(elements(xml, name)[0]?.[1] ?? "").trim();
    // Children of <Affects>: an IRI, or a group of IRIs that go together
    const affected: Finding["affected"] = [];
    const alone: string[] = [];
    for (const [name, content] of elements(elements(xml, "Affects")[0]?.[1] ?? "")) {
      if (name === "AffectedElement") alone.push(decodeXml(content).trim());
      else affected.push({ relation: name, iris: elements(content, "AffectedElement").map(([, iri]) => decodeXml(iri).trim()) });
    }
    if (alone.length > 0) affected.unshift({ iris: alone });
    return {
      kind,
      code: field("Code") || undefined,
      name: field("Name"),
      description: field("Description"),
      importance: field("Importance") || undefined,
      count: Number(field("NumberAffectedElements")) || 0,
      affected,
    };
  });
  const rank = (finding: Finding) => {
    const i = IMPORTANCE.indexOf(finding.importance ?? "");
    return i < 0 ? IMPORTANCE.length : i;
  };
  return findings.sort((a, b) => rank(a) - rank(b));
}

// ---------------------------------------------------------------------------
// The report page

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

// Look of the example site (style.css): white page, blue headings, navy boxes.
const STYLE = `
body { margin: 0; padding: 1.5rem 1em 2rem 70px; color: #000000; background: #ffffff; font: 16px/1.4 sans-serif; }
a { color: #0000cc; }
a:visited { color: #660099; }
h1, h2 { color: #005a9c; font-weight: normal; }
h1 { font-size: 170%; margin: 0.5em 0; }
h2 { font-size: 120%; margin: 0; }
.muted { color: #555555; }
.ribbon { position: fixed; top: 0; left: 0; width: 25px; height: 325px; background: #005a9c; opacity: 0.78; }
.ribbon span { display: block; padding: 12px 0; writing-mode: vertical-rl; transform: rotate(180deg);
  color: #ffffff; font: 1.1em/25px Georgia, "Times New Roman", serif; }
.summary { display: flex; flex-wrap: wrap; gap: 0.5em 1.5em; margin: 1em 0; padding: 0; list-style: none; }
.badge { display: inline-block; padding: 1px 8px; border: 1px solid; border-radius: 999px; font-size: 0.75rem; font-weight: 500;
  vertical-align: middle; }
.critical { color: #a40e26; background: #fdeef0; }
.important { color: #8a4600; background: #fff4e5; }
.minor { color: #005a9c; background: #f5f9fc; }
.suggestion, .warning { color: #555555; background: #f6f6f6; }
section { margin: 8px 0; padding: 8px 10px; border: 1px solid navy; }
section p { margin: 6px 0; }
summary { cursor: pointer; }
section ul { margin: 6px 0 2px; padding: 0; list-style: none; columns: 28rem; font-size: 0.85em; word-break: break-all; }
section li { padding: 1px 0; break-inside: avoid; }
footer { margin-top: 2em; padding-top: 0.5rem; border-top: 1px solid gray; font-size: 83%; }
@media (max-width: 40rem) { body { padding-left: 40px; } }
`;

// "MightBeInverse" -> "Might be inverse"
const words = (name: string) => name.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);

// A link to an IRI: its page on the site when in the namespace, else the
// IRI itself (OOPS! also evaluates the terms of the imported ontologies).
function link(iri: string): string {
  if (!/^https?:\/\//i.test(iri)) return escapeHtml(iri);
  const href = iri.startsWith(NAMESPACE) ? `${ENTITY_PATH}?iri=${encodeURIComponent(iri)}` : iri;
  return `<a href="${escapeHtml(href)}">${escapeHtml(iri)}</a>`;
}

function renderFinding(finding: Finding): string {
  const level = (finding.importance ?? finding.kind).toLowerCase();
  const heading = [finding.code, finding.name.replace(/^SUGGESTION:\s*/i, "")].filter(Boolean).join(" · ");
  // One line per IRI, or per group of IRIs with what relates them
  const lines = finding.affected.flatMap(({ relation, iris }) =>
    relation ? [`<span class="muted">${escapeHtml(words(relation))}:</span> ${iris.map(link).join(" · ")}`] : iris.map(link),
  );
  const cases = `${finding.count} ${finding.count === 1 ? "case" : "cases"}`;
  const affected =
    lines.length > 0
      ? `<details><summary>${cases}</summary><ul>${lines.map((line) => `<li>${line}</li>`).join("")}</ul></details>`
      : `<p class="muted">${cases}, on the ontology as a whole</p>`;
  return `<section>
<h2>${escapeHtml(heading)} <span class="badge ${escapeHtml(level)}">${escapeHtml(finding.importance ?? finding.kind)}</span></h2>
<p>${escapeHtml(finding.description)}</p>
${affected}
</section>`;
}

function renderReport(findings: Finding[]): string {
  const pitfalls = findings.filter((finding) => finding.kind === "Pitfall");
  const summary = IMPORTANCE.map((importance) => {
    const count = pitfalls.filter((pitfall) => pitfall.importance === importance).length;
    return `<li><span class="badge ${importance.toLowerCase()}">${importance}</span> ${count}</li>`;
  });
  const date = new Date().toISOString().slice(0, 10);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OOPS! evaluation report</title>
<style>${STYLE}</style>
</head>
<body>
<div class="ribbon"><span>evaluation</span></div>
<p><a href="./">Back to the ontology</a></p>
<h1>OOPS! evaluation report</h1>
<p>Pitfalls found in the ontology by <a href="https://oops.linkeddata.es/">OOPS!</a>, the OntOlogy Pitfall Scanner,
on ${date}. A pitfall is a hint of a possible modelling problem, to review case by case: see the
<a href="https://oops.linkeddata.es/catalogue.jsp">catalogue of pitfalls</a>, which holds the references cited below.</p>
<ul class="summary"><li>${pitfalls.length} pitfalls</li>${summary.join("")}</ul>
${findings.map(renderFinding).join("\n")}
<footer>Report built from the answer of the OOPS! web service.</footer>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------

console.log(`Evaluating ${ONTOLOGY} with OOPS!, this can take a minute...`);
const findings = parse(await evaluate(readFileSync(ONTOLOGY, "utf8")));
mkdirSync(dirname(REPORT), { recursive: true });
writeFileSync(REPORT, renderReport(findings));
console.log(`Wrote ${REPORT}: ${findings.length} findings`);
