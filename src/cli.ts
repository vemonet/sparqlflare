#!/usr/bin/env node
// The sparqlflare command line: init, build, dev and deploy.

import { copyFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "./build/index";
import { runCf, templatePath } from "./build/cloudflare";
import { CONFIG_FILES, loadConfig } from "./config";

const HELP = `sparqlflare: publish a knowledge graph or an ontology as a website on Cloudflare

Usage: sparqlflare <command> [--cwd <dir>] [-- <cf arguments>]

Commands:
  init      Create an sparqlflare.config.ts to fill in
  build     Build the site into .sparqlflare/
  dev       Build, then serve the site locally (cf dev)
  deploy    Build, then deploy the site to Cloudflare (cf deploy)

Options:
  --cwd <dir>   Directory of the config file (default: current directory)
  -h, --help    Show this help
`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: { cwd: { type: "string" }, help: { type: "boolean", short: "h" } },
    allowPositionals: true,
  });
  // parseArgs drops the `--` separator: what follows the command goes to cf.
  const [command, ...cfArgs] = positionals;
  const root = resolve(values.cwd ?? ".");

  if (values.help || !command) {
    console.log(HELP);
    return command || values.help ? 0 : 1;
  }

  if (command === "init") {
    if (CONFIG_FILES.some((name) => existsSync(resolve(root, name)))) {
      console.error("An sparqlflare config file already exists here.");
      return 1;
    }
    copyFileSync(templatePath("sparqlflare.config.ts"), resolve(root, "sparqlflare.config.ts"));
    console.log(
      "Created sparqlflare.config.ts: set the name, namespace, baseUrl and graph file in it,\n" +
        "then try the site with `sparqlflare dev` and publish it with `sparqlflare deploy`.\n" +
        "Add .sparqlflare/ to your .gitignore.",
    );
    return 0;
  }

  if (command !== "build" && command !== "dev" && command !== "deploy") {
    console.error(`Unknown command: ${command}\n\n${HELP}`);
    return 1;
  }
  const config = await loadConfig(root);
  const outDir = await build(config);
  if (command === "build") {
    console.log(`Built ${outDir}`);
    return 0;
  }
  const status = runCf(outDir, [command, ...cfArgs]);
  if (command === "deploy" && status === 0 && !cfArgs.includes("--dry-run")) {
    console.log(`\nDeployed. If ${config.baseUrl} is not where cf says the site is, fix baseUrl and deploy again.`);
  }
  return status;
}

main().then(
  (status) => process.exit(status),
  (error: unknown) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
