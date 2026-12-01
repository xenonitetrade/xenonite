// Against the dev stack with the server running: push time past option expiry and move ETH up 30%,
// then wait for the server's keeper to settle options and liquidate cross accounts on its own.
import { readFileSync } from "node:fs";
import { JsonRpcProvider, Wallet, NonceManager, Contract } from "ethers";
import { artifact } from "../scripts/deploy-lib.mjs";

const D = JSON.parse(readFileSync(new URL("../data/deploy.json", import.meta.url), "utf8"));
const API = "http://127.0.0.1:7100";
const rpc = new JsonRpcProvider("http://127.0.0.1:8545", undefined, { cacheTimeout: -1 });
const admin = new NonceManager(new Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", rpc));
const get = (p) => fetch(API + p).then((r) => r.json());
const feedAbi = artifact("test/Mocks.sol", "MockFeed").abi;

const before = await get("/api/stats");
console.log("open options", before.options, "live cross accounts", before.accounts);
await rpc.send("evm_increaseTime", [8 * 86_400]); await rpc.send("evm_mine", []);
const eth = new Contract(D.feeds[D.ethMarket], feedAbi, admin);
await (await eth.set((await eth.answer()) * 130n / 100n)).wait();
console.log("time +8 days, ETH +30%; waiting for the keeper");
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const s = await get("/api/stats");
  if (s.options === 0 && s.accounts === 0) { console.log("keeper settled every option and liquidated every unhealthy cross account"); break; }
  if (i === 59) console.log("still open:", s.options, "options,", s.accounts, "accounts");
}
for (const t of (await get("/api/tape")).slice(0, 4)) console.log("  tape:", t.kind, t.id ?? "", t.pnl ?? "");
process.exit(0);
