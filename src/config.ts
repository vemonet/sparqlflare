// The ontopub.config.ts schema, its defaults, and how the CLI loads it.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createJiti } from "jiti";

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
}

export interface OntopubConfig {
  /**
   * Name of the Cloudflare Worker, which decides its workers.dev address:
   * https://<name>.<your-subdomain>.workers.dev
   */
  name: string;
  /**
   * Namespace of the ontology: the IRI prefix shared by its terms, ending in
   * `/` or `#`. A persistent one is recommended, e.g.
   * "https://w3id.org/my-ontology/" redirecting to `baseUrl` (see the
   * generated .htaccess). To try things out, use `baseUrl` + "/".
   */
  namespace: string;
  /**
   * Public URL the site is deployed at, without trailing slash: its
   * workers.dev address or a custom domain. Defaults to `namespace` when
   * that is not a w3id.org or purl.org IRI.
   */
  baseUrl?: string;
  /** Path to the ontology file (RDF/XML .owl, Turtle, N-Triples, JSON-LD...). */
  ontology: string;
  /** Preferred language for labels and descriptions. Default: "en". */
  lang?: string;
  /** Site title. Defaults to the ontology's own title. */
  title?: string;
  /** Site description. Defaults to the ontology's own description. */
  description?: string;
  sparql?: SparqlConfig;
  search?: SearchConfig;
  ui?: UiConfig;
  /**
   * Extra Worker configuration, merged over the generated `worker` of
   * cloudflare.config.ts (plain JSON values): e.g.
   * `{ domains: ["onto.example.org"] }` to serve the site on a custom domain.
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
}

/** The config with every default filled in. */
export interface ResolvedConfig extends Required<Omit<OntopubConfig, "title" | "description">> {
  title?: string;
  description?: string;
  sparql: Required<SparqlConfig>;
  search: Required<SearchConfig>;
  /** Directory of the config file: relative paths start from here. */
  root: string;
}

/** Type helper for ontopub.config.ts. */
export function defineConfig(config: OntopubConfig): OntopubConfig {
  return config;
}

export const CONFIG_FILES = ["ontopub.config.ts", "ontopub.config.js", "ontopub.config.mjs"];

const PERSISTENT_HOSTS = ["w3id.org", "purl.org"];

// Finds and loads the config file of `root`, then fills in the defaults.
export async function loadConfig(root: string): Promise<ResolvedConfig> {
  const file = CONFIG_FILES.map((name) => resolve(root, name)).find((path) => existsSync(path));
  if (!file) {
    throw new Error(`No ${CONFIG_FILES.join(" or ")} in ${root}. Create one with: ontopub init`);
  }
  const jiti = createJiti(import.meta.url);
  const config = await jiti.import<OntopubConfig>(file, { default: true });
  return resolveConfig(config, root);
}

export function resolveConfig(config: OntopubConfig, root: string): ResolvedConfig {
  for (const field of ["name", "namespace", "ontology"] as const) {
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

  return {
    name: config.name,
    namespace: config.namespace,
    baseUrl,
    ontology: resolve(root, config.ontology),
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
    },
    ui: {
      ...(config.ui?.css && { css: resolve(root, config.ui.css) }),
      ...(config.ui?.layout && { layout: resolve(root, config.ui.layout) }),
    },
    worker: config.worker ?? {},
    root,
  };
}
