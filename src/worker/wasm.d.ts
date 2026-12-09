// Wrangler bundles a .wasm import as a compiled WebAssembly module.
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
