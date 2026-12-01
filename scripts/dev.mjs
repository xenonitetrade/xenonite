// Local stack: mocks + the whole modular system on a hardhat node, 18 markets seeded from today's
// Chainlink prices, a funded house, a stock token for Swap, a XENONITE token for Ballot.
// Governance is real but fast for dev: a 1-of-1 Council and a 0s Timelock own everything.
// Writes data/dev.env and data/deploy.json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JsonRpcProvider, Wallet, NonceManager, ContractFactory, Contract } from "ethers";
import { deployAll, artifact } from "./deploy-lib.mjs";
import { mul, ORDER } from "../sdk/grumpkin.js";
import { randField } from "../sdk/field.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const local = new JsonRpcProvider(process.env.RPC || "http://127.0.0.1:8545", undefined, { cacheTimeout: -1 });
const admin = new NonceManager(new Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", local));
const me = await admin.getAddress();
const RELAY_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"; // hardhat dev account #2
const QUOTER_KEY = "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"; // hardhat dev account #4
const TESTER = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"; // account #3, used by the UI tests
const markets = JSON.parse(readFileSync(join(root, "config/markets.json"), "utf8"));
const VOL = { BTC: 6000, ETH: 7000, LINK: 9000, SPY: 1800, QQQ: 2200, GLD: 1600, SLV: 3000, USO: 3500 };

const live = new JsonRpcProvider("https://robinhood-rpc.publicnode.com", 4663, { staticNetwork: true });
const feedAbi = ["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)"];
const seeds = await Promise.all(markets.map(async (m, i) => { try { return (await new Contract(m.feed, feedAbi, live).latestRoundData())[1]; } catch { return BigInt(100 + i) * 10n ** 8n; } }));

const plain = async (name, args = []) => { const a = artifact("test/Mocks.sol", name); const c = await new ContractFactory(a.abi, a.bytecode, admin).deploy(...args); await c.waitForDeployment(); return c; };
const tx = async (p) => (await p).wait();
const usdg = await plain("MockUSDG");
const gov = await plain("MockToken", ["XENONITE", "XENONITE", 18]);
const router = await plain("MockRouter");
const feeds = [];
for (let i = 0; i < markets.length; i++) feeds.push(await (await plain("MockFeed", [seeds[i]])).getAddress());
// stock tokens for Swap, priced at their feeds
const swapTokens = [];
for (const sym of ["NVDA", "TSLA", "AAPL"]) {
  const i = markets.findIndex((m) => m.symbol === sym), t = await plain("MockToken", [`${sym} stock token`, sym, 18]), ta = await t.getAddress();
  const px = BigInt(seeds[i]); // 8 decimals
  await tx(router.setRate(await usdg.getAddress(), ta, 10n ** 38n / px));
  await tx(router.setRate(ta, await usdg.getAddress(), px / 100n));
  await tx(t.mint(await router.getAddress(), 10n ** 26n));
  swapTokens.push({ symbol: sym, address: ta, market: i, decimals: 18 });
}
await tx(usdg.mint(await router.getAddress(), 10n ** 15n));

const keeperSk = randField() % ORDER;
const S = await deployAll(admin, {
  usdg: await usdg.getAddress(), keeper: mul(keeperSk), quoter: new Wallet(QUOTER_KEY).address, token: await gov.getAddress(),
  router: await router.getAddress(), ethMarket: markets.findIndex((m) => m.symbol === "ETH"),
  markets: markets.map((m, i) => ({ symbol: m.symbol, feed: feeds[i], volBps: VOL[m.symbol] ?? 4500 })),
  listings: swapTokens.map((t) => [t.address, 3000]), council: [me], threshold: 1, minDelay: 0,
  beforeHandOver: async (m) => {
    await tx(usdg.mint(me, 1_000_000n * 10n ** 6n));
    await tx(usdg.approve(await m.pool.getAddress(), 2n ** 255n));
    await tx(m.pool.fundHouse(20_000n * 10n ** 6n));
    const b = await local.getBlock("latest");
    await tx(m.ballot.startSeason(b.timestamp + 30 * 86_400));
  },
  log: (s) => console.log(s),
});
// the browser test wallet: USDG, XENONITE, stock tokens
const tester = new Wallet(TESTER);
await tx(usdg.mint(tester.address, 5_000n * 10n ** 6n));
await tx(gov.mint(tester.address, 10_000n * 10n ** 18n));
for (const t of swapTokens) await tx(new Contract(t.address, artifact("test/Mocks.sol", "MockToken").abi, admin).mint(tester.address, 5n * 10n ** 18n));

mkdirSync(join(root, "data"), { recursive: true });
const deployment = { ...S.addr, usdg: await usdg.getAddress(), token: await gov.getAddress(), router: await router.getAddress(), feeds, swapTokens, ethMarket: markets.findIndex((m) => m.symbol === "ETH") };
writeFileSync(join(root, "data", "deploy.json"), JSON.stringify(deployment, null, 2));
const env = {
  RPC_URL: process.env.RPC || "http://127.0.0.1:8545", DEPLOY_FILE: join(root, "data", "deploy.json"), FROM_BLOCK: "0",
  RELAY_KEY, KEEPER_KEY: "0x" + keeperSk.toString(16), QUOTER_KEY, DATA_DIR: join(root, "data", "dev"), PORT: "7100", TICK_MS: "2000",
};
writeFileSync(join(root, "data", "dev.env"), Object.entries(env).map(([k, v]) => `${k}=${String(v).split(String.fromCharCode(92)).join("/")}`).join("\n") + "\n");
console.log("dev stack ready, pool", deployment.pool, "tester", tester.address);
