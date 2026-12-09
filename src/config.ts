// The sparqlflare.config.ts schema, its defaults, and how the CLI loads it.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createJiti } from "jiti";
import { DATA_DIR } from "./shared";

export interface SparqlExample {
  /** What the query does, shown in the SPARQL editor. */
  comment: string;
  query: string;
}

export interface SparqlConfig {
  /** Serve a SPARQL endpoint at /sparql. Default: true. */
  enabled?: boolean;
  /** Show a query editor to browsers that open /sparql. Default: true. */
  editor?: boolean;
  /** Example queries listed in the editor. */
  examples?: SparqlExample[];
}

export interface SearchConfig {
  /** Serve a search endpoint at /search. Default: true. */
  enabled?: boolean;
  /**
   * Add semantic (vector) search to full-text search, using Workers AI
   * embeddings. Building the index then needs CLOUDFLARE_ACCOUNT_ID and
   * CLOUDFLARE_API_TOKEN (or a `cf auth login`). Default: false.
   */
  semantic?: boolean;
  /** Workers AI embedding model. Default: "@cf/baai/bge-small-en-v1.5". */
  embeddingModel?: string;
  /** Results returned when a request gives no `limit`. Default: 10. */
  limit?: number;
  /**
   * IRIs of the predicates whose literal values are indexed. The name of an
   * entity is always indexed. Default: rdfs:label and rdfs:comment.
   */
  predicates?: string[];
}

export interface SparqlflareConfig {
  /**
   * Name of the Cloudflare Worker, which decides its workers.dev address:
   * https://<name>.<your-subdomain>.workers.dev
   */
  name: string;
  /**
   * Namespace of the graph: the IRI prefix shared by its entities, ending in
   * `/` or `#`. The entity <namespace>Thing is served at
   * <baseUrl>/entity/Thing (see `entityPath`). A persistent namespace is
   * recommended, e.g. "https://w3id.org/my-graph/" redirecting to the site
   * (see the generated .htaccess). To try things out, use `baseUrl` +
   * "/entity/".
   */
  namespace: string;
  /**
   * Path of the site the entities are served under: "/resolve" serves
   * <namespace>Thing at <baseUrl>/resolve/Thing, and "/" at <baseUrl>/Thing,
   * beside /sparql and /search. Not used when the namespace is on the site
   * itself: its IRIs are then served where they point. Default: "/entity".
   */
  entityPath?: string;
  /**
   * Public URL the site is deployed at, without trailing slash: its
   * workers.dev address or a custom domain. Defaults to `namespace` when
   * that is not a w3id.org or purl.org IRI.
   */
  baseUrl?: string;
  /** Path to the RDF file to publish (Turtle, RDF/XML .owl, N-Triples, JSON-LD...). */
  graph: string;
  /** Preferred language for labels and descriptions. Default: "en". */
  lang?: string;
  /** Site title. Defaults to the title of the owl:Ontology in the graph, if any. */
  title?: string;
  /** Site description. Defaults to the description of the owl:Ontology, if any. */
  description?: string;
  sparql?: SparqlConfig;
  search?: SearchConfig;
  ui?: UiConfig;
  /**
   * Extra Worker configuration, merged over the generated `worker` of
   * cloudflare.config.ts (plain JSON values): e.g.
   * `{ domains: ["kg.example.org"] }` to serve the site on a custom domain.
   */
  worker?: Record<string, unknown>;
}

export interface UiConfig {
  /**
   * Path to a CSS file added to every page after the default styles. The
   * defaults use CSS variables (--accent, --bg, --fg, --font...): setting
   * them in `:root` is enough to change colors and fonts.
   */
  css?: string;
  /**
   * Path to an HTML file that replaces the page layout: start from a copy
   * of `templates/layout.html` of this package. Its `{{placeholders}}` are
   * filled in for each page.
   */
  layout?: string;
  /**
   * Path to a directory of static files, copied to the root of the site:
   * `public/logo.svg` is served at `/logo.svg` and `public/report.html` at
   * `/report`. A file wins over a page of the site at the same path.
   */
  public?: string;
}

/** The config with every default filled in. */
export interface ResolvedConfig extends Required<Omit<SparqlflareConfig, "title" | "description">> {
  title?: string;
  description?: string;
  sparql: Required<SparqlConfig>;
  search: Required<SearchConfig>;
  /** Directory of the config file: relative paths start from here. */
  root: string;
  /** Path the site is mounted at: "" or "/some/path". */
  basePath: string;
  /** Absolute path the entities are served under, base path included. */
  entityPath: string;
}

/** Type helper for sparqlflare.config.ts. */
export function defineConfig(config: SparqlflareConfig): SparqlflareConfig {
  return config;
}

export const CONFIG_FILES = ["sparqlflare.config.ts", "sparqlflare.config.js", "sparqlflare.config.mjs"];

const PERSISTENT_HOSTS = ["w3id.org", "purl.org"];
// Paths of the site itself, which entities cannot be served under.
const RESERVED_PATHS = ["sparql", "search", DATA_DIR];

const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const DEFAULT_PREDICATES = [`${RDFS}label`, `${RDFS}comment`];

// Finds and loads the config file of `root`, then fills in the defaults.
export async function loadConfig(root: string): Promise<ResolvedConfig> {
  const file = CONFIG_FILES.map((name) => resolve(root, name)).find((path) => existsSync(path));
  if (!file) {
    throw new Error(`No ${CONFIG_FILES.join(" or ")} in ${root}. Create one with: sparqlflare init`);
  }
  const jiti = createJiti(import.meta.url);
  const config = await jiti.import<SparqlflareConfig>(file, { default: true });
  return resolveConfig(config, root);
}

export function resolveConfig(config: SparqlflareConfig, root: string): ResolvedConfig {
  for (const field of ["name", "namespace", "graph"] as const) {
    if (typeof config?.[field] !== "string" || !config[field]) {
      throw new Error(`Config field "${field}" is required`);
    }
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(config.name)) {
    throw new Error(`Config "name" must be a valid Worker name (lowercase letters, digits, dashes): ${config.name}`);
  }
  if (!/^https?:\/\/.+[/#]$/.test(config.namespace)) {
    throw new Error(`Config "namespace" must be an http(s) IRI ending in / or #: ${config.namespace}`);
  }

  // The site lives where the namespace points, unless a redirection service
  // sits in between.
  const namespaceUrl = new URL(config.namespace);
  let baseUrl = config.baseUrl;
  if (!baseUrl) {
    if (PERSISTENT_HOSTS.includes(namespaceUrl.hostname)) {
      throw new Error(
        `Config "baseUrl" is required with a ${namespaceUrl.hostname} namespace: ` +
          `the URL the site is deployed at, e.g. https://${config.name}.<your-subdomain>.workers.dev`,
      );
    }
    baseUrl = namespaceUrl.origin + namespaceUrl.pathname;
  }
  baseUrl = baseUrl.replace(/\/+$/, "");

  // Entities are served at the namespace's own path when the site hosts it
  // (their IRIs are those URLs), else under `entityPath` of the site.
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, "");
  const hosted = config.namespace.endsWith("/") && config.namespace.startsWith(`${baseUrl}/`);
  const segments = (config.entityPath ?? "/entity").split("/").filter(Boolean);
  if (segments.some((segment) => !/^[\w.~-]+$/.test(segment)) || RESERVED_PATHS.includes(segments[0] ?? "")) {
    throw new Error(
      `Config "entityPath" must be a path of letters, digits, "-", "_", "." or "~", ` +
        `other than ${RESERVED_PATHS.map((path) => `/${path}`).join(", ")}: ${config.entityPath}`,
    );
  }
  const entityPath = hosted ? namespaceUrl.pathname.replace(/\/+$/, "") : [basePath, ...segments].join("/");

  return {
    name: config.name,
    namespace: config.namespace,
    baseUrl,
    graph: resolve(root, config.graph),
    lang: config.lang ?? "en",
    title: config.title,
    description: config.description,
    sparql: {
      enabled: config.sparql?.enabled ?? true,
      editor: config.sparql?.editor ?? true,
      examples: config.sparql?.examples ?? [],
    },
    search: {
      enabled: config.search?.enabled ?? true,
      semantic: config.search?.semantic ?? false,
      embeddingModel: config.search?.embeddingModel ?? "@cf/baai/bge-small-en-v1.5",
      limit: config.search?.limit ?? 10,
      predicates: config.search?.predicates?.length ? config.search.predicates : DEFAULT_PREDICATES,
    },
    ui: {
      ...(config.ui?.css && { css: resolve(root, config.ui.css) }),
      ...(config.ui?.layout && { layout: resolve(root, config.ui.layout) }),
      ...(config.ui?.public && { public: resolve(root, config.ui.public) }),
    },
    worker: config.worker ?? {},
    root,
    basePath,
    entityPath,
  };
}
