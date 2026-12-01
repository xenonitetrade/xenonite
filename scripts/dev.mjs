// Local stack: deploys mocks + verifiers + Nocta to a hardhat node, adds the 18 markets with
// mock feeds seeded from today's Chainlink prices, funds the house and writes data/dev.env.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JsonRpcProvider, Wallet, NonceManager, ContractFactory, Contract } from "ethers";
import { deployNocta, artifact } from "./deploy-lib.mjs";
import { mul, ORDER } from "../sdk/grumpkin.js";
import { randField } from "../sdk/field.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const local = new JsonRpcProvider(process.env.RPC || "http://127.0.0.1:8545", undefined, { cacheTimeout: -1 });
const admin = new NonceManager(new Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", local));
const RELAY_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"; // hardhat dev account #2
const markets = JSON.parse(readFileSync(join(root, "config/markets.json"), "utf8"));

// seed prices from the real feeds when reachable
const live = new JsonRpcProvider("https://robinhood-rpc.publicnode.com", 4663, { staticNetwork: true });
const feedAbi = ["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)"];
const seeds = await Promise.all(markets.map(async (m, i) => {
  try { return (await new Contract(m.feed, feedAbi, live).latestRoundData())[1]; } catch { return BigInt(100 + i) * 10n ** 8n; }
}));

const plain = async (file, name, args = []) => { const a = artifact(file, name); const c = await new ContractFactory(a.abi, a.bytecode, admin).deploy(...args); await c.waitForDeployment(); return c; };
const usdg = await plain("test/Mocks.sol", "MockUSDG");
const keeperSk = randField() % ORDER;
const { nocta } = await deployNocta(admin, { usdg: await usdg.getAddress(), keeper: mul(keeperSk), log: (m) => console.log(m) });
const feeds = [];
for (let i = 0; i < markets.length; i++) {
  const f = await plain("test/Mocks.sol", "MockFeed", [seeds[i]]);
  feeds.push(await f.getAddress());
  await (await nocta.setMarket(i, markets[i].symbol, feeds[i], 0, true)).wait();
}
const me = await admin.getAddress();
await (await usdg.mint(me, 1_000_000n * 10n ** 6n)).wait();
await (await usdg.approve(await nocta.getAddress(), 2n ** 255n)).wait();
await (await nocta.fundHouse(5_000n * 10n ** 6n)).wait();
// test wallet for the browser: hardhat account #3 gets USDG + ETH
const tester = new Wallet("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
await (await usdg.mint(tester.address, 1_000n * 10n ** 6n)).wait();

mkdirSync(join(root, "data"), { recursive: true });
const env = {
  RPC_URL: process.env.RPC || "http://127.0.0.1:8545", NOCTA_ADDRESS: await nocta.getAddress(), USDG_ADDRESS: await usdg.getAddress(),
  FROM_BLOCK: "0", RELAY_KEY, KEEPER_KEY: "0x" + keeperSk.toString(16), DATA_DIR: join(root, "data", "dev"), PORT: "7100", TICK_MS: "2000",
};
writeFileSync(join(root, "data", "dev.env"), Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
writeFileSync(join(root, "data", "dev-feeds.json"), JSON.stringify(feeds));
console.log("dev stack ready:", env.NOCTA_ADDRESS, "tester", tester.address);
