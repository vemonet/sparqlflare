// The labels of the IRIs a page shows, and which of them the graph
// describes, read from the graph for each page: two lookups by subject,
// about 1 ms for 50 IRIs, instead of a site-wide table loaded whole.

import type { Graph } from "rete-graph";
import { LABEL_PREDICATES, pickLabel, type LabelValue } from "../shared";
import { parseTerm } from "./terms";

export interface PageTerms {
  /** IRI -> label, for the IRIs that have one. */
  labels: Record<string, string>;
  /** IRIs that are the subject of a triple, among those asked about. */
  described: Set<string>;
}

// IRIs per query: keeps each query text small.
const CHUNK = 1000;
// An IRI that can be written in a query between < and >.
const SAFE_IRI = /^[^\s<>"{}|\\^`]+$/;
const LABEL_VALUES = LABEL_PREDICATES.map((predicate) => `<${predicate}>`).join(" ");

type Rows = { rows: Record<string, string>[] };

// Runs a query over the IRIs, a chunk at a time, and returns all the rows.
function select(graph: Graph, iris: string[], query: (values: string) => string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  for (let i = 0; i < iris.length; i += CHUNK) {
    const values = iris.slice(i, i + CHUNK).map((iri) => `<${iri}>`).join(" ");
    rows.push(...(graph.queryRaw(query(values)) as Rows).rows);
  }
  return rows;
}

// Labels of `iris`, by the same rule as the build, and which of
// `maybeDescribed` the graph has triples about.
export function lookupTerms(graph: Graph, iris: Iterable<string>, maybeDescribed: Iterable<string>, lang: string): PageTerms {
  const safe = (list: Iterable<string>) => [...new Set(list)].filter((iri) => SAFE_IRI.test(iri));

  // Every literal of a label predicate, grouped by subject
  const values = new Map<string, LabelValue[]>();
  const labelRows = select(
    graph,
    safe(iris),
    (list) => `SELECT ?s ?p ?l WHERE { VALUES ?s { ${list} } VALUES ?p { ${LABEL_VALUES} } ?s ?p ?l FILTER(isLiteral(?l)) }`,
  );
  for (const row of labelRows) {
    const [subject, predicate, literal] = [row.s, row.p, row.l].map((token) => parseTerm(token ?? ""));
    const list = values.get(subject!.value) ?? [];
    list.push({ predicate: predicate!.value, value: literal!.value, lang: literal!.lang });
    values.set(subject!.value, list);
  }
  const labels: Record<string, string> = {};
  for (const [iri, list] of values) {
    const label = pickLabel(list, lang);
    if (label) labels[iri] = label;
  }

  const describedRows = select(graph, safe(maybeDescribed), (list) => `SELECT DISTINCT ?s WHERE { VALUES ?s { ${list} } ?s ?p ?o }`);
  const described = new Set(describedRows.map((row) => parseTerm(row.s ?? "").value));
  return { labels, described };
}
