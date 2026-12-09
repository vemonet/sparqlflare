// Content negotiation: picking a response format from the Accept header.

// The media type among `offered` that the Accept header prefers: the one
// with the highest q, and among equals the first in `offered`. The most
// specific range that matches a type sets its q (text/html over text/*
// over */*). Without a header, or when nothing offered is acceptable, the
// first offered type.
export function negotiate<T extends string>(accept: string | null, offered: readonly T[]): T {
  const ranges = (accept ?? "")
    .split(",")
    .map((part) => {
      const [type, ...params] = part.split(";").map((piece) => piece.trim().toLowerCase());
      const q = params.find((param) => param.startsWith("q="));
      return { type, q: q ? Number(q.slice(2)) : 1 };
    })
    .filter((range) => range.type && !Number.isNaN(range.q));

  let best = offered[0]!;
  let bestQ = 0;
  for (const type of offered) {
    const range =
      ranges.find((r) => r.type === type) ??
      ranges.find((r) => r.type === `${type.split("/")[0]}/*`) ??
      ranges.find((r) => r.type === "*/*");
    if (range && range.q > bestQ) {
      best = type;
      bestQ = range.q;
    }
  }
  return best;
}

// True when the Accept-Encoding header takes gzip. Without a header it does
// not: curl and some RDF libraries send none and do not decompress.
export function acceptsGzip(acceptEncoding: string | null): boolean {
  return /(^|[\s,])(gzip|\*)(?!\s*;\s*q=0(\.0*)?\s*(,|$))/i.test(acceptEncoding ?? "");
}

// True when the Accept header names HTML, as a browser's page load does. A
// bare */* (curl, most SPARQL clients) does not count.
export function acceptsHtml(accept: string | null): boolean {
  return /\b(text\/html|application\/xhtml\+xml)\b(?!\s*;\s*q=0(\.0*)?\s*(,|$))/i.test(accept ?? "");
}
