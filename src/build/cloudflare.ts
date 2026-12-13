// Everything about the Cloudflare CLI (cf): where its binary and our
// prebuilt Worker are, the project files the build generates for it, and
// running cf commands.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { ResolvedConfig } from "../config";
import type { RuntimeConfig } from "../shared";

// Workers runtime version the Worker is written against.
const COMPATIBILITY_DATE = "2026-11-01";

// cf itself, and Wrangler, which cf hands the bundling and the dev server to.
const TOOLS = ["cf", "wrangler"];

// Root of the installed sparqlflare package, from wherever this code runs
// (src/build/ in tests, dist/ once bundled).
function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
  return dir;
}

export const templatePath = (name: string): string => join(packageRoot(), "templates", name);

// Directory of one of our own dependencies.
function dependencyRoot(name: string): string {
  return dirname(createRequire(import.meta.url).resolve(`${name}/package.json`));
}

// The cf CLI script of our own dependency.
function cfBin(): string {
  const root = dependencyRoot("cf");
  const { bin } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { bin: Record<string, string> };
  return join(root, bin.cf!);
}

// Runs a cf command in a directory, on the terminal; returns its exit code.
export function runCf(cwd: string, args: string[]): number {
  return spawnSync(process.execPath, [cfBin(), ...args], { cwd, stdio: "inherit" }).status ?? 1;
}

// Runs a cf command and returns what it prints. On failure, throws with the
// text of the error box cf draws.
export function cfOutput(cwd: string, args: string[]): string {
  const result = spawnSync(process.execPath, [cfBin(), ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const box = (result.stderr ?? "").split("\n").filter((line) => line.startsWith("\u2502 "));
    throw new Error(box.map((line) => line.slice(2).trim()).join(" ") || `cf ${args.join(" ")} failed`);
  }
  return result.stdout;
}

// Makes the output directory a project cf can build, run and deploy:
//   cloudflare.config.ts   the Worker: our prebuilt script, its bindings and config
//   wrangler.config.ts     where the static assets are, for the bundler
//   package.json           cf looks here for the tool it delegates to
//   node_modules/          links to our own cf and wrangler, which cf wants in the project
// and workerd/, the same site for a self-hosted workerd.
export function writeCloudflareProject(config: ResolvedConfig, runtime: RuntimeConfig, outDir: string): void {
  const script = join(packageRoot(), "dist", "worker.js");
  if (!existsSync(script)) {
    throw new Error(`Worker bundle not found at ${script}: build the sparqlflare package first (npm run build)`);
  }
  writeFileSync(join(outDir, "cloudflare.config.ts"), cloudflareConfig(config, runtime, relative(outDir, script)));
  writeFileSync(
    join(outDir, "wrangler.config.ts"),
    `${GENERATED}import { defineWranglerConfig } from "wrangler/experimental-config";\n\n` +
      `export default defineWranglerConfig({ assetsDirectory: "./assets" });\n`,
  );
  writeFileSync(
    join(outDir, "package.json"),
    `${JSON.stringify({ private: true, type: "module", devDependencies: Object.fromEntries(TOOLS.map((name) => [name, "*"])) }, null, 2)}\n`,
  );
  mkdirSync(join(outDir, "node_modules"), { recursive: true });
  for (const name of TOOLS) {
    const link = join(outDir, "node_modules", name);
    rmSync(link, { recursive: true, force: true });
    symlinkSync(dependencyRoot(name), link, "junction");
  }
  writeWorkerdProject(config, runtime, outDir, script);
}

// Makes workerd/ of the output directory a project that workerd serves on
// its own machine, without Cloudflare: `workerd serve --experimental <dir>`.
// With assets/ next to it, the directory is all a server needs.
//   wrangler.json          the Worker, its config and where the assets are
//   worker.js, rete.wasm   copies of our prebuilt Worker
function writeWorkerdProject(config: ResolvedConfig, runtime: RuntimeConfig, outDir: string, script: string): void {
  const dir = join(outDir, "workerd");
  mkdirSync(dir, { recursive: true });
  copyFileSync(script, join(dir, "worker.js"));
  copyFileSync(join(dirname(script), "rete.wasm"), join(dir, "rete.wasm"));
  writeFileSync(join(dir, "wrangler.json"), workerdConfig(config, runtime));
}

// The content of workerd/wrangler.json. workerd reads a subset of Wrangler's
// config: no Workers AI binding, so search is full-text only there, and none
// of the extra `worker` fields of the config, which are Cloudflare's.
export function workerdConfig(config: ResolvedConfig, runtime: RuntimeConfig): string {
  const project = {
    name: config.name,
    main: "worker.js",
    compatibility_date: COMPATIBILITY_DATE,
    // The Worker is already bundled: its .wasm import is read from its directory.
    no_bundle: true,
    assets: { directory: "../assets", binding: "ASSETS" },
    vars: { SPARQLFLARE: runtime },
  };
  return `${JSON.stringify(project, null, 2)}\n`;
}

const GENERATED = "// Generated by sparqlflare: edit sparqlflare.config.ts instead.\n";

// The content of cloudflare.config.ts: our prebuilt Worker, the static
// assets it reads, its config as a JSON var, and Workers AI when the index
// has embeddings (always the real service: it has no local simulation).
export function cloudflareConfig(config: ResolvedConfig, runtime: RuntimeConfig, entrypoint: string): string {
  const worker = {
    name: config.name,
    entrypoint,
    compatibilityDate: COMPATIBILITY_DATE,
    ...config.worker,
  };
  const env = [
    "ASSETS: bindings.assets()",
    `SPARQLFLARE: bindings.json(${JSON.stringify(runtime)})`,
    ...(runtime.search.embeddingModel ? ["AI: bindings.ai({ dev: { remote: true } })"] : []),
  ];
  return (
    `${GENERATED}import { bindings, defineConfig } from "cf/config";\n\n` +
    `export default defineConfig({\n  worker: {\n    ...${JSON.stringify(worker)},\n` +
    `    env: {\n${env.map((line) => `      ${line},\n`).join("")}    },\n  },\n});\n`
  );
}

// URL the entities are served under, without trailing slash.
export function entityUrl(config: ResolvedConfig): string {
  return new URL(config.baseUrl).origin + config.entityPath;
}

// The .htaccess that redirects the namespace to the site, from the template.
export function htaccess(config: ResolvedConfig): string {
  return readFileSync(templatePath("htaccess"), "utf8")
    .replaceAll("{{namespace}}", config.namespace)
    .replaceAll("{{baseUrl}}", config.baseUrl)
    .replaceAll("{{entityUrl}}", entityUrl(config))
    .replaceAll("{{directory}}", new URL(config.namespace).pathname.replace(/^\/|\/$/g, ""));
}
