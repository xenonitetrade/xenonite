// Against the dev stack (scripts/dev.mjs + server): open a long with a stop through the relay,
// drop the mock price under the stop, and wait for the server's keeper to close it.
import { readFileSync } from "node:fs";
import { JsonRpcProvider, Wallet, NonceManager, Contract } from "ethers";
import * as F from "../sdk/field.js";
import { Tree } from "../sdk/tree.js";
import { buildOpen } from "../sdk/client.js";
import { loadCircuits, prove, destroy } from "../sdk/prover.js";
import { artifact } from "../scripts/deploy-lib.mjs";

const env = Object.fromEntries(readFileSync(new URL("../data/dev.env", import.meta.url), "utf8").trim().split("\n").map((l) => l.split("=")));
const API = "http://127.0.0.1:" + env.PORT;
const rpc = new JsonRpcProvider(env.RPC_URL, undefined, { cacheTimeout: -1 });
const admin = new NonceManager(new Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", rpc));
const nocta = new Contract(env.NOCTA_ADDRESS, artifact("Nocta.sol", "Nocta").abi, admin);
const usdg = new Contract(env.USDG_ADDRESS, artifact("test/Mocks.sol", "MockUSDG").abi, admin);
const feeds = JSON.parse(readFileSync(new URL("../data/dev-feeds.json", import.meta.url), "utf8"));
const feed = new Contract(feeds[1], artifact("test/Mocks.sol", "MockFeed").abi, admin); // ETH
const get = (p) => fetch(API + p).then((r) => r.json());
await loadCircuits(async (n) => JSON.parse(readFileSync(new URL(`../web/zk/${n}.json`, import.meta.url), "utf8")));

const sk = F.randField(), pk = F.pubkey(sk), dep = { amount: 30_000_000n, salt: F.randField() };
await (await usdg.approve(env.NOCTA_ADDRESS, dep.amount)).wait();
await (await nocta.deposit(F.noteInner(pk, dep.salt), dep.amount)).wait();
await new Promise((r) => setTimeout(r, 3000));
const tree = new Tree(); for (const l of (await get("/api/sync?from=0")).leaves) tree.insert(BigInt(l));
const cfg = await get("/api/config");
const price = BigInt(cfg.markets[1].price);
const o = buildOpen({ sk, notes: [dep], tree, market: 1, side: 0, notional: 50_000_000n, margin: 10_000_000n, limit: price * 1005n / 1000n, stop: price * 98n / 100n, keeper: { x: BigInt(cfg.keeper.x), y: BigInt(cfg.keeper.y) } });
const p = await prove("open", o.inputs);
const body = JSON.stringify({ kind: "open", proof: p.proof, args: o.args }, (_, v) => (typeof v === "bigint" ? v.toString() : v));
const r = await fetch(API + "/api/relay", { method: "POST", headers: { "content-type": "application/json" }, body }).then((x) => x.json());
const id = r.events.find((e) => e.name === "Opened").args.id;
console.log("opened #" + id, "via relay", r.hash, "stop at", Number(price * 98n / 100n) / 1e8);
await (await feed.set(price * 97n / 100n)).wait();
console.log("ETH moved to", Number(price * 97n / 100n) / 1e8, "- waiting for the keeper");
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 1500));
  const q = await get("/api/position?id=" + id);
  if (!q.open) { console.log("keeper closed #" + id, "mode", q.mode, "exit", Number(q.exit) / 1e8, "pnl", (q.pnlNeg ? "-" : "+") + Number(q.pnlAbs) / 1e6); break; }
  if (i === 39) console.log("keeper did NOT close it");
}
await (await feed.set(price)).wait();
await destroy(); process.exit(0);
