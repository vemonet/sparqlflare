// The Worker's bindings, and loading its data files from static assets.

import { DATA_DIR, type EntitySummary, type RuntimeConfig, type SiteData } from "../shared";

export interface Env {
  /** Static assets: the files the build wrote under assets/. */
  ASSETS: { fetch(input: Request | URL | string): Promise<Response> };
  /** The site's config, from the generated cloudflare.config.ts. */
  SPARQLFLARE: RuntimeConfig;
  /** Workers AI, bound only when the search index holds embeddings. */
  AI?: { run(model: string, input: { text: string[] }): Promise<{ data: number[][] }> };
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
};

// Fetches one of the build's data files. The host is a placeholder: the
// assets binding only looks at the path.
export async function fetchData(env: Env, name: string): Promise<Response> {
  const response = await env.ASSETS.fetch(`https://assets.local${env.SPARQLFLARE.basePath}/${DATA_DIR}/${name}`);
  if (!response.ok) {
    throw new Error(`Could not load ${name} from static assets: ${response.status}`);
  }
  return response;
}

// Caches a loader's result for the life of the isolate. A failed load is
// not kept, so the next request tries again.
export function once<T>(load: (env: Env) => Promise<T>): (env: Env) => Promise<T> {
  let cached: Promise<T> | undefined;
  return (env) => {
    cached ??= load(env).catch((error: unknown) => {
      cached = undefined;
      throw error;
    });
    return cached;
  };
}

// Metadata of the graph for the HTML pages.
export const getSite = once(async (env) => (await fetchData(env, "site.json")).json() as Promise<SiteData>);

// The entities listed on the home page.
export const getHomeEntities = once(
  async (env) => (await fetchData(env, "entities.json")).json() as Promise<EntitySummary[]>,
);

export function text(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "text/plain; charset=utf-8", ...headers },
  });
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
