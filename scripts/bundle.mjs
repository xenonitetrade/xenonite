// Bundles the browser prover and the two bb.js workers next to each other in web/zk/,
// so bb.js can find them with new URL("./main.worker.js", import.meta.url).
import { build } from "esbuild";
import { copyFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nm = join(root, "node_modules");
const bb = join(nm, "@aztec/bb.js/dest/browser/barretenberg_wasm");
const out = join(root, "web", "zk");
const common = { bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true, logLevel: "warning",
  define: { "process.env.NODE_ENV": '"production"' }, inject: [], alias: {} };

await build({ ...common, entryPoints: { prover: join(root, "sdk/browser-entry.js") }, outdir: out, external: [] ,
  plugins: [{ name: "node-shims", setup(b) { b.onResolve({ filter: /^(fs|path|os|url|crypto|worker_threads|child_process|module|util|stream|events)$/ }, () => ({ path: "x", namespace: "empty" })); b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "export default {}" })); } }] });
await build({ ...common, entryPoints: { "main.worker": join(bb, "barretenberg_wasm_main/factory/browser/main.worker.js"), "thread.worker": join(bb, "barretenberg_wasm_thread/factory/browser/thread.worker.js") }, outdir: out });
// noir's wasm (acvm + abi) loads from new URL(<file>, import.meta.url): put it beside the bundle
for (const [pkg, dir] of [["@noir-lang/acvm_js", "web"], ["@noir-lang/noirc_abi", "web"]]) {
  for (const f of readdirSync(join(nm, pkg, dir))) if (f.endsWith(".wasm")) { copyFileSync(join(nm, pkg, dir, f), join(out, f)); console.log("copied", f); }
}
console.log("bundled into web/zk");
