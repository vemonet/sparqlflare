# ontopub

Publish an ontology as a complete website on the Cloudflare free plan, from one config file.

Given an OWL ontology file, `ontopub` deploys a Cloudflare Worker that serves:

- **Resolvable IRIs with content negotiation** · every IRI of the ontology answers with an HTML page in a browser, and with its triples in Turtle, RDF/XML, JSON-LD or N-Triples for RDF clients. Works behind a [w3id.org](https://w3id.org) or [purl.org](https://purl.org) redirect.
- **A SPARQL endpoint** · answered in the Worker by the [rete](https://github.com/caviri/rete) engine, with the [SIB SPARQL editor](https://github.com/sib-swiss/sparql-editor) for browsers.
- **A search endpoint** · full-text search over classes, properties and individuals with [Orama](https://github.com/oramasearch/orama), and optionally hybrid search (full-text + semantic) with Workers AI embeddings.

## Quick start

Requires Node.js 20.19 or later and a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```bash
npm install --save-dev @vemonet/ontopub
```

```bash
npx ontopub init
```

Edit the generated `ontopub.config.ts`, then try the site locally:

```bash
npx ontopub dev
```

Deploy it (the first time, `npx cf auth login` opens a browser to authorize):

```bash
npx ontopub deploy
```

Add `.ontopub/` to your `.gitignore`: it is the build output.

## Configuration

`ontopub.config.ts` (or `.js`, `.mjs`) at the root of your project:

```ts
import { defineConfig } from "@vemonet/ontopub";

export default defineConfig({
  name: "my-ontology",
  namespace: "https://w3id.org/my-ontology/",
  baseUrl: "https://my-ontology.<your-subdomain>.workers.dev",
  ontology: "./ontology.owl",
  sparql: {
    examples: [{ comment: "All classes", query: "SELECT ?c WHERE { ?c a <http://www.w3.org/2002/07/owl#Class> }" }],
  },
  // Optional: adds semantic search with Workers AI embeddings.
  search: {
    semantic: true,
  },
});
```

| Field | Default | Description |
| --- | --- | --- |
| `name` | required | Name of the Cloudflare Worker. Decides the address `https://<name>.<your-subdomain>.workers.dev`. |
| `namespace` | required | IRI prefix shared by the terms of the ontology, ending in `/` or `#`. |
| `baseUrl` | `namespace` | Public URL the site is deployed at. Required when the namespace is on w3id.org or purl.org. |
| `ontology` | required | Path to the ontology file: RDF/XML (`.owl`, `.rdf`), Turtle, N-Triples, N3 or JSON-LD. |
| `lang` | `"en"` | Preferred language of labels and descriptions. |
| `title`, `description` | from the ontology | Override the `owl:Ontology` title and description. |
| `sparql.enabled` | `true` | Serve the SPARQL endpoint at `/sparql`. |
| `sparql.editor` | `true` | Show the query editor to browsers opening `/sparql`. |
| `sparql.examples` | `[]` | Example queries (`{ comment, query }`) listed in the editor. |
| `search.enabled` | `true` | Serve the search endpoint at `/search`. |
| `search.semantic` | `false` | Add vector search with Workers AI embeddings to full-text search. |
| `search.embeddingModel` | `@cf/baai/bge-small-en-v1.5` | Workers AI embedding model, for the index and for queries. |
| `search.limit` | `10` | Results returned when a request gives no `limit`. |
| `ui.css` | none | Path to a CSS file added to every page after the default styles. |
| `ui.layout` | built-in | Path to an HTML file that replaces the page layout. |
| `worker` | `{}` | Extra Worker configuration, merged over the `worker` of the generated [`cloudflare.config.ts`](https://developers.cloudflare.com/cf/projects/cloudflare-config/). Plain JSON values only. |

OWL/XML and OWL functional syntax are not RDF: convert them first, for example with
[ROBOT](https://robot.obolibrary.org): `robot convert --input onto.owl --format ttl --output onto.ttl`.

### Namespace and persistent IRIs

The site maps paths to IRIs: `<baseUrl>/Thing` is the page of `<namespace>Thing`, whatever host it is reached at.

- **To try things out**, set `namespace` to your workers.dev address followed by `/` and leave `baseUrl` out. The IRIs
  of the ontology file must then start with that address.
- **Recommended**: use a persistent namespace such as `https://w3id.org/my-ontology/`, and set `baseUrl` to where the
  site is deployed. The build writes `.ontopub/.htaccess` (from [`templates/htaccess`](templates/htaccess)), which
  redirects the namespace to the site. Save it as `my-ontology/.htaccess` in a fork of
  [perma-id/w3id.org](https://github.com/perma-id/w3id.org) and open a pull request. Clients send their `Accept`
  header again after the redirect, so content negotiation happens on the site.
- **purl.org**: create a *partial* PURL for `/my-ontology/` with type 303 and target `<baseUrl>/`.
- **Hash namespaces** (`https://w3id.org/my-ontology#`) work too: the home page has an anchor per term, and RDF
  clients get the whole ontology from the namespace IRI.

### Custom look

`ui.css` adds your styles after the default ones. The defaults take their colors and fonts from CSS variables, so a
few lines change the whole site:

```css
:root {
  --accent: #b5179e; /* links */
  --font: Georgia, serif;
}
```

The variables are `--bg`, `--fg`, `--muted`, `--border`, `--accent`, `--code-bg`, `--badge-bg`, `--badge-fg`, `--kw`,
`--font` and `--mono`. Dark mode sets them again under `@media (prefers-color-scheme: dark)`.

`ui.layout` replaces the HTML around the page content, to add a logo, a footer or scripts. Copy
[`templates/layout.html`](templates/layout.html) and edit it. Each `{{placeholder}}` is filled in for the page:

| Placeholder | Content |
| --- | --- |
| `{{content}}` | The page itself: home, term, SPARQL editor or not found. |
| `{{title}}` | Page title, with the site title. |
| `{{siteTitle}}` | Title of the ontology. |
| `{{styles}}` | The default styles, then `ui.css`. Leave it out to style everything yourself. |
| `{{head}}` | Description meta tag and what the page needs in `<head>` (the SPARQL editor script). |
| `{{nav}}` | Links to the SPARQL editor and the downloads. |
| `{{base}}` | Path the site is mounted at, empty at the root: link to `{{base}}/` for the home page. |
| `{{lang}}` | Language of the site. |
| `{{mainClass}}` | Classes of the default `<main>` element. |

Both files are read at build time and stored with the site data: there is no extra request.

```ts
export default defineConfig({
  name: "my-ontology",
  namespace: "https://w3id.org/my-ontology/",
  baseUrl: "https://my-ontology.example.workers.dev",
  ontology: "./ontology.ttl",
  ui: { css: "./style.css", layout: "./layout.html" },
});
```

### Custom domain

Set `baseUrl` to your domain and route the Worker to it:

```ts
export default defineConfig({
  name: "my-ontology",
  namespace: "https://onto.example.org/",
  ontology: "./ontology.ttl",
  worker: { domains: ["onto.example.org"] },
});
```

## What the site serves

| Path | Answer |
| --- | --- |
| `/` | Home page with search and the list of terms. With an RDF `Accept` header: the whole ontology. |
| `/<local name>` | The term `<namespace><local name>`: HTML page, or the triples that mention it. |
| `/<local name>.ttl` `.rdf` `.jsonld` `.nt` `.html` | The same in a fixed format, without content negotiation. |
| `/sparql` | SPARQL 1.1 Protocol endpoint (GET and POST, queries only). Editor page for browsers. |
| `/search?q=<text>` | JSON `{ mode, hits: [{ iri, kind, label, description, score }] }`. |
| `/_ontopub/ontology.ttl` `.rdf` `.jsonld` `.nt` `.rete` | The ontology file in each format, as static assets. |

Content negotiation picks the format with the highest `q` in the `Accept` header among `text/html`, `text/turtle`,
`application/rdf+xml`, `application/ld+json` and `application/n-triples`. HTML wins a bare `*/*`.

```bash
curl -L -H "Accept: text/turtle" https://w3id.org/my-ontology/Thing
```

The RDF description of an IRI holds every triple with the IRI as subject, predicate or object. Blank nodes are
followed in both directions, so OWL restrictions and RDF lists that mention the IRI come complete, up to the named
class they belong to.

Search parameters: `q`, `limit` (max 100), `kind` (`Class`, `ObjectProperty`, `DatatypeProperty`,
`AnnotationProperty`, `Property`, `Individual`, `Datatype`), and `mode=fulltext` to skip the semantic part when
`search.semantic` is on. Answers can be cached by browsers for 10 minutes. The search box of the home page sends
one request after a pause in typing, from 2 characters, and none for a query it already has the answer to.

```bash
curl "https://my-ontology.example.workers.dev/search?q=vehicle+with+a+motor&limit=5"
```

## How it works

`ontopub build` runs in Node and writes `.ontopub/`:

1. [Oxigraph](https://github.com/oxigraph/oxigraph) parses the ontology file.
2. The triples are compiled to a `.rete` file: an immutable, indexed graph file that opens without parsing.
3. Terms of the namespace (classes, properties, individuals) are indexed in an Orama full-text index, with their
   label, synonyms and description. With `search.semantic`, each term is also embedded with Workers AI, and the
   vectors are written to a binary file, 1 byte per dimension.
4. The ontology is serialized to Turtle, RDF/XML, JSON-LD and N-Triples.
5. A `cloudflare.config.ts` is generated for the [Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`),
   which `ontopub dev` and `ontopub deploy` run in `.ontopub/`. `cf` hands the bundling and the local server to
   Wrangler, which stays a dependency. All files above become
   [static assets](https://developers.cloudflare.com/workers/static-assets/) of the Worker, the storage closest to it.

The Worker is prebuilt in this package (`dist/worker.js` + the rete engine in WebAssembly). On the first request an
isolate fetches the `.rete` file from its static assets and keeps it open in memory. SPARQL queries and IRI
descriptions are answered by the rete engine, full-text search by Orama, semantic search by a scan of the term
vectors, and query embeddings by the Workers AI binding.

Oxigraph is used at build time only. Its WebAssembly build and rete's do not fit together in the 3 MB limit of a
Worker on the free plan (1.4 MB and 2.0 MB gzipped), and rete needs no parsing at cold start.

### Free plan limits

- Worker size: 3 MB gzipped. The Worker is about 2.1 MB.
- CPU time: 10 ms per request, with tolerance for a Worker that exceeds it infrequently. Enough for lookups and
  simple queries, heavy SPARQL queries can be cut off (a scan of all triples takes about 0.1 ms per 1,000 triples).
  The first search of an isolate parses the search index, about 15 ms per 1,000 terms.
- Workers AI, with `search.semantic`: 10,000 neurons per day for free. One search embeds one short text.
- Static assets: 25 MiB per file. The `.rete` file takes about 55 bytes per triple, so it fits up to about 450,000
  triples. The JSON-LD and N-Triples downloads reach the limit first, near 200,000 triples.
- Memory: 128 MB per isolate, for the `.rete` file and the search index, both loaded whole. The search index is the
  larger one: about 1.3 kB per term in `search.json` and 7 kB once loaded, plus 0.4 kB per term for the vectors.

In practice this suits ontologies up to about 10,000 terms and 200,000 triples, not large knowledge graphs. These
figures were measured in Node on synthetic ontologies with 10 triples and 30 words of text per term.

### Semantic search credentials

Search is full-text unless `search.semantic` is `true`. Embedding the terms at build time then runs `cf ai run`. `cf` uses `CLOUDFLARE_API_TOKEN` (with Workers AI permission)
and `CLOUDFLARE_ACCOUNT_ID` from the environment when set, else the `cf auth login` session. Without credentials the
build prints a warning and makes a full-text only index. `ontopub dev` also needs the login for the Workers AI
binding when the index has embeddings.

## Development

```bash
npm install
```

Build the package (CLI and Worker bundle) into `dist/`:

```bash
npm run build
```

Serve the example in [`example/`](example/) locally. It publishes the
[UniProt core ontology](https://purl.uniprot.org/core/) (`core.owl`); `bike.ttl` is a small
ontology kept for reference and used by the tests. `style.css` and `layout.html` show how to change the look:

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run lint && npm run typecheck
```

Layout:

- `src/config.ts` · config schema and defaults
- `src/cli.ts` · the `ontopub` command
- `src/build/` · build pipeline (Node): ontology parsing, search index, Wrangler config
- `src/worker/` · the Worker: routing, content negotiation, IRI description, SPARQL, search, RDF serializers, HTML pages
- `templates/` · the config and `.htaccess` templates

## Credits

The SPARQL endpoint started from
[oxigraph-cloudflare-webworker](https://github.com/JervenBolleman/oxigraph-cloudflare-webworker).
