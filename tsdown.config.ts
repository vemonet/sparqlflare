import { copyFileSync } from "node:fs";
import { defineConfig } from "tsdown";

const NODE_STUB = new URL("./src/worker/empty.ts", import.meta.url).pathname;

export default defineConfig([
  // The package API (defineConfig) and the CLI, for Node. Dependencies stay
  // external.
  {
    entry: ["src/index.ts", "src/cli.ts"],
    format: "esm",
    platform: "node",
    dts: true,
    clean: true,
  },
  // The Worker, prebuilt with its dependencies into one file that Wrangler
  // deploys as it is. The rete engine's .wasm sits next to it: Wrangler
  // turns that import into a compiled module.
  {
    entry: { worker: "src/worker/index.ts" },
    format: "esm",
    platform: "browser",
    dts: false,
    clean: false,
    deps: { alwaysBundle: [/.*/], neverBundle: ["./rete.wasm"] },
    // rete-graph imports these for its Node code paths, never taken here.
    alias: Object.fromEntries(
      ["node:worker_threads", "node:crypto", "node:fs/promises"].map((name) => [name, NODE_STUB]),
    ),
    onSuccess() {
      copyFileSync("node_modules/rete-graph/dist/rete_wasm_bg.wasm", "dist/rete.wasm");
    },
  },
]);
