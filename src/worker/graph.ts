// The ontology's triples: the rete file the build made, opened with the
// rete engine.

import { init, open } from "rete-graph";
import { fetchData, once } from "./env";
import reteWasm from "./rete.wasm";

// Opens the rete file once per isolate. The file is prebuilt and indexed,
// so opening it parses nothing: it costs a fetch from static assets.
export const getGraph = once(async (env) => {
  await init(reteWasm);
  const bytes = await (await fetchData(env, "ontology.rete")).arrayBuffer();
  return open(new Uint8Array(bytes));
});
