// The description of one IRI, read from the rete graph.

import type { Graph } from "rete-graph";
import { parseTerm, type Triple } from "./terms";

// Triples with the IRI as predicate can be most of the ontology (think
// rdfs:label): a description keeps this many at most.
const MAX_PREDICATE_TRIPLES = 1000;

type Pattern = { subject?: string; predicate?: string; object?: string };

// Triples matching a pattern, as N-Triples tokens, straight from the indexes.
async function match(graph: Graph, pattern: Pattern, limit = Infinity): Promise<[string, string, string][]> {
  const triples: [string, string, string][] = [];
  for await (const [s, p, o] of graph.dump({ ...pattern, raw: true })) {
    triples.push([s, p, o]);
    if (triples.length >= limit) break;
  }
  return triples;
}

// Everything the ontology says about an IRI: the triples that have it as
// subject, predicate or object. Blank nodes are followed, so that class
// expressions (OWL restrictions, RDF lists) come whole: downwards to all
// they are made of, and upwards to the named resource they belong to.
export async function describe(graph: Graph, iri: string): Promise<Triple[]> {
  const triples = new Map<string, [string, string, string]>();
  const add = (triple: [string, string, string]) => triples.set(triple.join(" "), triple);
  const isBlank = (token: string) => token.startsWith("_:");
  const expanded = new Set<string>();
  const ascended = new Set<string>();

  // Adds the triples of a blank node, and of the blank nodes it points to.
  const expand = async (bnode: string): Promise<void> => {
    if (expanded.has(bnode)) return;
    expanded.add(bnode);
    for (const triple of await match(graph, { subject: bnode })) {
      add(triple);
      if (isBlank(triple[2])) await expand(triple[2]);
    }
  };
  // Adds the triples pointing to a blank node, up to a named subject.
  const ascend = async (bnode: string): Promise<void> => {
    if (ascended.has(bnode)) return;
    ascended.add(bnode);
    for (const triple of await match(graph, { object: bnode })) {
      add(triple);
      if (isBlank(triple[0])) {
        await expand(triple[0]);
        await ascend(triple[0]);
      }
    }
  };

  const token = `<${iri}>`;
  const direct = [
    ...(await match(graph, { subject: token })),
    ...(await match(graph, { object: token })),
    ...(await match(graph, { predicate: token }, MAX_PREDICATE_TRIPLES)),
  ];
  for (const triple of direct) {
    add(triple);
    if (isBlank(triple[2])) await expand(triple[2]);
    if (isBlank(triple[0])) {
      await expand(triple[0]);
      await ascend(triple[0]);
    }
  }
  return [...triples.values()].map(([s, p, o]) => [parseTerm(s), parseTerm(p), parseTerm(o)]);
}
