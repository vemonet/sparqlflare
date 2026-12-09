// RDF terms as the Worker handles them, and the mapping between the IRIs of
// the namespace and the paths of the site.

import type { RuntimeConfig } from "../shared";

// Same shape as the Term of rete-graph.
export interface Term {
  kind: "iri" | "literal" | "bnode" | "triple";
  /** IRI, lexical form, or blank node label including its `_:` prefix. */
  value: string;
  /** Datatype IRI of a typed literal; null for plain and language strings. */
  datatype: string | null;
  lang: string | null;
}

export type Triple = [subject: Term, predicate: Term, object: Term];

export const iri = (value: string): Term => ({ kind: "iri", value, datatype: null, lang: null });

// Parses an N-Triples term token, as the rete engine returns them.
export function parseTerm(token: string): Term {
  if (token.startsWith("<<")) return { kind: "triple", value: token, datatype: null, lang: null };
  if (token.startsWith("<")) return iri(token.slice(1, -1));
  if (token.startsWith("_:")) return { kind: "bnode", value: token, datatype: null, lang: null };
  // Literal: find the closing quote, skipping escaped characters.
  let end = 1;
  while (end < token.length && token[end] !== '"') end += token[end] === "\\" ? 2 : 1;
  const value = unescape(token.slice(1, end));
  const rest = token.slice(end + 1);
  if (rest.startsWith("@")) return { kind: "literal", value, datatype: null, lang: rest.slice(1) };
  if (rest.startsWith("^^<")) return { kind: "literal", value, datatype: rest.slice(3, -1), lang: null };
  return { kind: "literal", value, datatype: null, lang: null };
}

const ESCAPES: Record<string, string> = { t: "\t", b: "\b", n: "\n", r: "\r", f: "\f" };

function unescape(text: string): string {
  if (!text.includes("\\")) return text;
  return text.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, code: string) =>
    code.length > 1 ? String.fromCodePoint(Number.parseInt(code.slice(1), 16)) : (ESCAPES[code] ?? code),
  );
}

// The term as an N-Triples token.
export function termToken(term: Term): string {
  if (term.kind === "iri") return `<${term.value}>`;
  if (term.kind !== "literal") return term.value;
  const body = term.value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");
  if (term.lang) return `"${body}"@${term.lang}`;
  if (term.datatype) return `"${body}"^^<${term.datatype}>`;
  return `"${body}"`;
}

// The IRI a site path stands for: the namespace followed by the path below
// the entity path. Undefined for a path outside the entity path.
export function pathToIri(config: RuntimeConfig, pathname: string): string | undefined {
  if (!pathname.startsWith(`${config.entityPath}/`)) return undefined;
  const local = pathname.slice(config.entityPath.length + 1);
  try {
    return config.namespace + decodeURIComponent(local);
  } catch {
    return undefined;
  }
}

// The site URL of an IRI outside the namespace: the entity path with the
// IRI as a query parameter, and the extension that forces a format.
export function outsideIriPath(config: RuntimeConfig, value: string, extension?: string): string {
  return `${config.entityPath || "/"}${extension ? `.${extension}` : ""}?iri=${encodeURIComponent(value)}`;
}

// The site path of an IRI of the namespace; undefined for others.
export function iriToPath(config: RuntimeConfig, value: string): string | undefined {
  if (!value.startsWith(config.namespace)) return undefined;
  return `${config.entityPath}/${encodeURI(value.slice(config.namespace.length)).replaceAll("#", "%23").replaceAll("?", "%3F")}`;
}
