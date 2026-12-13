# sparqlflare

Publish an RDF knowledge graph as a complete website on the Cloudflare free plan, from one config file. Ideal for deploying ontologies of all size with resolvable IRIs and a SPARQL endpoint.

Given an RDF file, `sparqlflare` deploys a Cloudflare Worker that serves:

- **Resolvable IRIs with content negotiation** · every entity of the graph answers with an HTML page in a browser, and with its triples in Turtle, RDF/XML, JSON-LD or N-Triples for RDF clients. Works behind a [w3id.org](https://w3id.org) or [purl.org](https://purl.org) redirect.
- **A SPARQL endpoint** · answered in the Worker by the [rete](https://github.com/caviri/rete) engine, with the [SIB SPARQL editor](https://github.com/sib-swiss/sparql-editor) for browsers.
- **A search endpoint** · full-text search over the entities with [Orama](https://github.com/oramasearch/orama), on the predicates you choose, and optionally hybrid search (full-text + semantic) with Workers AI embeddings.

It suits graphs up to 450,000 to 1,000,000 triples (see [the limits](#free-plan-limits)): a dataset, a thesaurus, a catalogue.
The same build also runs on your own server with [workerd](#self-hosting-with-workerd), the open source Workers
runtime, where graphs of 2,000,000 triples work. Ontologies
are a very good use: classes and properties get resolvable IRIs, pages with their restrictions in Manchester syntax,
and a place to query them. The [example](example) publishes the UniProt core ontology.

## Quick start

Requires Node.js 22+ and a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```bash
npm install --save-dev @vemonet/sparqlflare
```

```bash
npx sparqlflare init
```

Edit the generated `sparqlflare.config.ts`, then try the site locally:

```bash
npx sparqlflare dev
```

Deploy it (the first time, `npx cf auth login` opens a browser to authorize):

```bash
npx sparqlflare deploy
```

Add `.sparqlflare/` to your `.gitignore`: it is the build output.

## Configuration

`sparqlflare.config.ts` at the root of your project:

```ts
import { defineConfig } from "@vemonet/sparqlflare";

export default defineConfig({
  name: "my-graph",
  namespace: "https://w3id.org/my-graph/",
  baseUrl: "https://my-graph.<your-subdomain>.workers.dev",
  graph: "./graph.ttl",
  sparql: {
    examples: [{ comment: "All classes", query: "SELECT ?c WHERE { ?c a <http://www.w3.org/2002/07/owl#Class> }" }],
  },
  search: {
    // Optional: the predicates to index, here the default ones.
    predicates: ["http://www.w3.org/2000/01/rdf-schema#label", "http://www.w3.org/2000/01/rdf-schema#comment"],
    // Optional: adds semantic search with Workers AI embeddings.
    semantic: true,
  },
});
```

| Field | Default | Description |
| --- | --- | --- |
| `name` | required | Name of the Cloudflare Worker. Decides the address `https://<name>.<your-subdomain>.workers.dev`. |
| `namespace` | required | IRI prefix shared by the entities to publish, ending in `/` or `#`. |
| `entityPath` | `"/entity"` | Path of the site the entities are served under: `"/resolve"` for `<baseUrl>/resolve/Thing`, `"/"` for `<baseUrl>/Thing`. |
| `baseUrl` | `namespace` | Public URL the site is deployed at. Required when the namespace is on w3id.org or purl.org. |
| `graph` | required | Path to the RDF file: Turtle, RDF/XML (`.owl`, `.rdf`), N-Triples, N3 or JSON-LD. |
| `lang` | `"en"` | Preferred language of labels and descriptions. |
| `title`, `description` | from the graph | Title and description of the site. Default: those of the `owl:Ontology` resource of the graph, else `name`. |
| `sparql.enabled` | `true` | Serve the SPARQL endpoint at `/sparql`. |
| `sparql.editor` | `true` | Show the query editor to browsers opening `/sparql`. |
| `sparql.examples` | `[]` | Example queries (`{ comment, query }`) listed in the editor. |
| `search.enabled` | `true` | Serve the search endpoint at `/search`. |
| `search.semantic` | `false` | Add vector search with Workers AI embeddings to full-text search. |
| `search.embeddingModel` | `@cf/baai/bge-small-en-v1.5` | Workers AI embedding model, for the index and for queries. |
| `search.limit` | `10` | Results returned when a request gives no `limit`. |
| `search.predicates` | `rdfs:label`, `rdfs:comment` | IRIs of the predicates whose literal values are indexed. The name of an entity is always indexed. |
| `ui.css` | none | Path to a CSS file added to every page after the default styles. |
| `ui.layout` | built-in | Path to an HTML file that replaces the page layout. |
| `worker` | `{}` | Extra Worker configuration, merged over the `worker` of the generated [`cloudflare.config.ts`](https://developers.cloudflare.com/cf/projects/cloudflare-config/). Plain JSON values only. |

Every IRI of the namespace that a triple mentions, as subject, predicate or object, resolves: its description is
read from the graph at request time. The home page and the search list the entities: the IRIs of the namespace that
have an `rdf:type`. Classes, properties and datatypes are listed as such, everything else as individuals.

IRIs outside the namespace have no path of their own, so they are looked up whole at `/entity?iri=<IRI>`. Pages link
such an IRI to that page when the graph describes it (it is the subject of a triple), and to its own address
otherwise. Names come from `rdfs:label`, `skos:prefLabel`, `dcterms:title`, `schema:name` or
`foaf:name`, descriptions from `skos:definition`, `rdfs:comment`, `dcterms:description` or `schema:description`.

Compact IRIs in pages, Turtle output and the SPARQL editor use the prefixes declared in the file. A
`vann:preferredNamespacePrefix` on the `owl:Ontology` sets the prefix of the namespace.

OWL/XML and OWL functional syntax are not RDF: convert them first, for example with
[ROBOT](https://robot.obolibrary.org): `robot convert --input onto.owl --format ttl --output onto.ttl`.

### Namespace and persistent IRIs

Entities have a path of their own, apart from the pages of the site: `<baseUrl>/entity/Thing` is the page of
`<namespace>Thing`, whatever host it is reached at. `entityPath` changes that path. With `"/"` entities are served
at the root of the site, beside `/sparql` and `/search`, which then win over entities of the same name.

- **Recommended**: use a persistent namespace such as `https://w3id.org/my-graph/`, and set `baseUrl` to where the
  site is deployed. The build writes `.sparqlflare/.htaccess` (from [`templates/htaccess`](templates/htaccess)), which
  redirects the namespace to `<baseUrl>/entity/`. Save it as `my-graph/.htaccess` in a fork of
  [perma-id/w3id.org](https://github.com/perma-id/w3id.org) and open a pull request. Clients send their `Accept`
  header again after the redirect, so content negotiation happens on the site.
- **purl.org**: create a *partial* PURL for `/my-graph/` with type 303 and target `<baseUrl>/entity/`.
- **To try things out**, set `namespace` to `<baseUrl>/entity/`. The IRIs of the file must then start with it.
- **Namespace on the site**: when the namespace is under `baseUrl` (`https://kg.example.org/id/` with `baseUrl`
  `https://kg.example.org`), the IRIs are URLs of the site, so entities are served at the namespace path (`/id/Thing`)
  and `entityPath` is not used. Without `baseUrl`, the site is mounted at the namespace itself and entities share its
  root with `/sparql` and `/search`: give the entities a path of their own instead.
- **Hash namespaces** (`https://w3id.org/my-graph#`) work too: the home page has an anchor per entity, and RDF
  clients get the whole graph from the namespace IRI.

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
| `{{content}}` | The page itself: home, entity, SPARQL editor or not found. |
| `{{title}}` | Page title, with the site title. |
| `{{siteTitle}}` | Title of the site. |
| `{{styles}}` | The default styles, then `ui.css`. Leave it out to style everything yourself. |
| `{{head}}` | Description meta tag and what the page needs in `<head>` (the SPARQL editor script). |
| `{{nav}}` | Links to the SPARQL editor and the downloads. |
| `{{base}}` | Path the site is mounted at, empty at the root: link to `{{base}}/` for the home page. |
| `{{lang}}` | Language of the site. |
| `{{mainClass}}` | Classes of the default `<main>` element. |

Both files are read at build time and stored with the site data: there is no extra request.

```ts
export default defineConfig({
  name: "my-graph",
  namespace: "https://w3id.org/my-graph/",
  baseUrl: "https://my-graph.example.workers.dev",
  graph: "./graph.ttl",
  ui: { css: "./style.css", layout: "./layout.html" },
});
```

### Custom domain

Set `baseUrl` to your domain and route the Worker to it. Here the namespace is on the site, so the entities are
served at its path, `https://kg.example.org/id/Thing`:

```ts
export default defineConfig({
  name: "my-graph",
  namespace: "https://kg.example.org/id/",
  baseUrl: "https://kg.example.org",
  graph: "./graph.ttl",
  worker: { domains: ["kg.example.org"] },
});
```

### Self-hosting with workerd

The site also runs without Cloudflare, on [workerd](https://github.com/cloudflare/workerd), the open source runtime
of Cloudflare Workers. The build writes `.sparqlflare/workerd/`: the Worker and a `wrangler.json` that workerd reads
as it is.

```bash
npx sparqlflare build
```

```bash
npx workerd serve --experimental .sparqlflare/workerd -s http=*:8080
```

`--experimental` is what lets workerd serve static assets. Tested with workerd 1.20261203.1, the version installed
with this package as a dependency of Wrangler.

- On a server, copy `.sparqlflare/workerd/` and `.sparqlflare/assets/`, side by side: they are all workerd needs,
  with its [binary](https://github.com/cloudflare/workerd/releases). Node is only needed for the build.
- Set `baseUrl` to the public URL of the server. workerd serves plain HTTP: put a reverse proxy in front for TLS.
- Search is full-text only: Workers AI has no self-hosted equivalent, so leave `search.semantic` off.
- The `worker` field of the config is for Cloudflare and is not used.

See [the limits when self-hosting](#self-hosted-limits).

## What the site serves

| Path | Answer |
| --- | --- |
| `/` | Home page with search and the list of entities. With an RDF `Accept` header: the whole graph. |
| `/entity/<local name>` | The entity `<namespace><local name>`: HTML page, or the triples that mention it. |
| `/entity/<local name>.ttl` `.rdf` `.jsonld` `.nt` `.html` | The same in a fixed format, without content negotiation. |
| `/entity/` | Where the namespace IRI itself lands: the same as `/`. |
| `/entity?iri=<IRI>` | An IRI outside the namespace, URL-encoded: what the graph says about it. `/entity.ttl?iri=` and the other extensions fix the format. |
| `/sparql` | SPARQL 1.1 Protocol endpoint (GET and POST, queries only). Editor page for browsers. |
| `/search?q=<text>` | JSON `{ mode, hits: [{ iri, kind, label, description, score }] }`. |
| `/_sparqlflare/graph.ttl` `.rdf` `.jsonld` `.nt` | The whole graph in each format, sent gzip-encoded to clients that accept it. |
| `/_sparqlflare/graph.ttl.gz` `.rdf.gz` `.jsonld.gz` `.nt.gz`, `graph.rete` | The files of the build, as static assets. |

`/entity` stands for the `entityPath` of the config.

Content negotiation picks the format with the highest `q` in the `Accept` header among `text/html`, `text/turtle`,
`application/rdf+xml`, `application/ld+json` and `application/n-triples`. HTML wins a bare `*/*`.

```bash
curl -L -H "Accept: text/turtle" https://w3id.org/my-graph/Thing
```

The RDF description of an IRI holds every triple with the IRI as subject, predicate or object. Blank nodes are
followed in both directions, so OWL restrictions and RDF lists that mention the IRI come complete, up to the named
class they belong to.

Search parameters: `q`, `limit` (max 100), `kind` (`Class`, `ObjectProperty`, `DatatypeProperty`,
`AnnotationProperty`, `Property`, `Individual`, `Datatype`), and `mode=fulltext` to skip the semantic part when
`search.semantic` is on. Answers can be cached by browsers for 10 minutes. The search box of the home page sends
one request after a pause in typing, from 2 characters, and none for a query it already has the answer to.

```bash
curl "https://my-graph.example.workers.dev/search?q=vehicle+with+a+motor&limit=5"
```

## How it works

`sparqlflare build` runs in Node and writes `.sparqlflare/`:

1. [Oxigraph](https://github.com/oxigraph/oxigraph) parses the RDF file.
2. The triples are compiled to a `.rete` file: an immutable, indexed graph file that opens without parsing.
3. Entities of the namespace are indexed in an Orama full-text index, with their name and the values of the
   predicates of `search.predicates`. With `search.semantic`, each entity is also embedded with Workers AI, and the
   vectors are written to a binary file, 1 byte per dimension.
4. The graph is serialized to Turtle and N-Triples with [N3.js](https://github.com/rdfjs/N3.js), and to RDF/XML and
   JSON-LD, each file gzipped. The Worker writes the description of an entity and the answer of a `CONSTRUCT` query
   the same way.
5. A `cloudflare.config.ts` is generated for the [Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`),
   which `sparqlflare dev` and `sparqlflare deploy` run in `.sparqlflare/`. `cf` hands the bundling and the local server to
   Wrangler, which stays a dependency. All files above become
   [static assets](https://developers.cloudflare.com/workers/static-assets/) of the Worker, the storage closest to it.
6. The Worker and a `wrangler.json` are written to `.sparqlflare/workerd/`, for a
   [self-hosted workerd](#self-hosting-with-workerd).

The Worker is prebuilt in this package (`dist/worker.js` + the rete engine in WebAssembly). On the first request an
isolate fetches the `.rete` file from its static assets and keeps it open in memory. SPARQL queries and IRI
descriptions are answered by the rete engine, full-text search by Orama, semantic search by a scan of the entity
vectors, and query embeddings by the Workers AI binding.

Oxigraph is used at build time only. Its WebAssembly build and rete's do not fit together in the 3 MB limit of a
Worker on the free plan (1.4 MB and 2.0 MB gzipped), and rete needs no parsing at cold start.

### Free plan limits

**Maximum size: 450,000 to 1,000,000 triples** (and about 10,000 entities with search on). The triple count
depends on the data: the `.rete` file must stay under the 25 MiB limit of a static asset.

| Limit | What it caps | Max |
| --- | --- | --- |
| 25 MiB per static asset · `graph.rete` | Triples. 25 bytes per triple for short literals, 55 for the UniProt ontology (long text, blank nodes) | 450k to 1M triples |
| 128 MB memory per isolate | The search index, loaded whole: about 7 kB per entity, plus 0.4 kB for the vectors | about 10k entities with search |
| 25 MiB per static asset · `search.json` | The search index: about 1.3 kB per entity | about 20k entities with search |
| 3 MB gzipped Worker | The Worker is about 2.1 MB | fixed |

Measured live on the free plan, on synthetic graphs (10 triples and 30 words of text per entity). The cold start is
the first request of an isolate, here with a SPARQL query that joins 4 patterns, filters, groups and sorts:

| Triples | `.rete` file | Cold start: CPU / total | Complex query, warm (CPU) | Lookup (CPU) |
| --- | --- | --- | --- | --- |
| 450k | 11.6 MB | 0.2 s / 1.2 s | 0.1 s | 2 ms |
| 600k | 15.0 MB | 0.4 s / 1.4 s | 0.2 s | 3 ms |
| 800k | 19.8 MB | 0.5 s / 2.0 s | 0.3 s | 2 ms |
| 1M | 24.3 MB | 0.4 s / 2.5 s | 0.2 s | 1 ms |

- Opening the `.rete` file costs about 2 ms, whatever its size: the cold start is mostly fetching the file from
  static assets, about 1 s per 10 MB. The engine copies the file into its memory, and a query that scans the graph
  uses about as much again: about 100 MB at 1M triples, within the 128 MB.
- CPU time: the free plan announces 10 ms per request, but in practice requests are cut at about 2 s of CPU (error
  1102). Lookups and entity pages take a few ms, a full scan about 0.2 ms per 1,000 triples. The first search of
  an isolate parses the search index, about 15 ms per 1,000 entities.
- The other data files do not grow with the graph: pages read the labels of the IRIs they show from the graph
  (about 1 ms for 50 IRIs), and the home page lists the first 500 entities of each kind (`entities.json`), the
  others being found with the search.
- Workers AI, with `search.semantic`: 10,000 neurons per day for free. One search embeds one short text.

Compared with loading the RDF into [Oxigraph](https://github.com/oxigraph/oxigraph) in the Worker at cold start
(as [oxigraph-cloudflare-webworker](https://github.com/JervenBolleman/oxigraph-cloudflare-webworker) does), on the
same graphs: Oxigraph parses the whole file on each cold start, about 1.5 s of CPU at 250k to 300k triples, and
fails above about 350k triples, when that parsing passes the 2 s CPU cut. Once loaded it answers the complex query
faster (about 25 ms of CPU). rete supports 3 times more triples, with a cold start that does not grow with the graph.

### Self-hosted limits

workerd sets none of the limits above: no maximum size for a static asset or the Worker, no memory or CPU cap per
request. What remains is the memory of the machines, the one that builds and the one that serves.

| Limit | What it caps | Max |
| --- | --- | --- |
| Memory of the build | The build holds the whole graph in Node: 2M triples build in 77 s, 3M run out of the default 4 GB heap | 2M triples tested |
| 512 MB per string in Node | The RDF file is read as one string, and so is its N-Triples form | a 512 MB file |
| Memory of the server · graph | The engine copies `graph.rete` and a scan uses about as much again: about 170 MB per 1M triples | RAM |
| Memory of the server · search | The search index, loaded whole: about 4.5 kB per entity | RAM |
| No Workers AI | Semantic search | full-text only |

Measured with workerd on a laptop, on the same synthetic graphs as above:

| Triples | Entities with search | `.rete` file | Cold start | Complex query, warm | Lookup | First search | Memory of workerd |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 500k | 50k (43 MB index) | 13.9 MB | 0.1 s | 0.05 s | 2 ms | 0.6 s | 420 MB |
| 2M | none | 49.0 MB | 0.4 s | 0.2 s | 2 ms | | 420 MB |

- The cold start is the first request after workerd starts: the assets are on the local disk, so fetching
  `graph.rete` costs milliseconds instead of 1 s per 10 MB.
- workerd alone, before the first request, takes about 85 MB.
- A query is never cut: one that scans a large graph holds a core until it ends, and the SPARQL endpoint is open to
  anyone. Limit request time and rate in the reverse proxy.

### Semantic search credentials

Search is full-text unless `search.semantic` is `true`. Embedding the entities at build time
then runs `cf ai run`. `cf` uses `CLOUDFLARE_API_TOKEN` (with Workers AI permission)
and `CLOUDFLARE_ACCOUNT_ID` from the environment when set, else the `cf auth login` session. Without credentials the
build prints a warning and makes a full-text only index. `sparqlflare dev` also needs the login for the Workers AI
binding when the index has embeddings.

## Development

```bash
npm i
```

Build the package (CLI and Worker bundle) into `dist/`:

```bash
npm run build
```

Serve the example in [`example/`](example/) locally. It publishes the
[UniProt core ontology](https://purl.uniprot.org/core/) (`core.owl`); `bike.ttl` is a small
ontology kept for reference and used by the tests. `style.css` and `layout.html` show how to change the look, with
a [WebVOWL](https://service.tib.eu/webvowl/) view of the ontology on the home page:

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
- `src/cli.ts` · the `sparqlflare` command
- `src/build/` · build pipeline (Node): RDF parsing, search index, Cloudflare config
- `src/worker/` · the Worker: routing, content negotiation, IRI description, SPARQL, search, RDF serializers, HTML pages
- `templates/` · the config and `.htaccess` templates

## Credits

The SPARQL endpoint started from
[oxigraph-cloudflare-webworker](https://github.com/JervenBolleman/oxigraph-cloudflare-webworker).
