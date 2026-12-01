// Robinhood Chain mainnet deployment. Prints the plan and stops unless CONFIRM=1.
//   DEPLOYER_KEY   pays for deployment (needs ETH on chain 4663)
//   COUNCIL        comma-separated owner addresses of the Council multisig (2-of-2 by default)
//   THRESHOLD      default 2
//   KEEPER_PUB     "x,y" of the keeper's Grumpkin key (print it with: node scripts/keeper-key.mjs)
//   QUOTER_ADDR    address whose key signs dark-RFQ quotes on the server
//   TOKEN_CA       the $XENONITE token (stake for votes)
//   RPC_URL        default https://rpc.mainnet.chain.robinhood.com
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JsonRpcProvider, Wallet, NonceManager, Contract, getAddress, formatEther } from "ethers";
import { deployAll } from "./deploy-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const ROUTER = "0x8876789976dEcBfCbBbe364623C63652db8C0904";   // Uniswap Universal Router
const V3_FACTORY = "0x1f7d7550b1b028f7571e69a784071f0205fd2efa";   // UniswapV3Factory (developers.uniswap.org, Robinhood Chain)
const VOL = { BTC: 6000, ETH: 7000, LINK: 9000, SPY: 1800, QQQ: 2200, GLD: 1600, SLV: 3000, USO: 3500 };
// candidate stock tokens and their v3 fee tiers against USDG (checked against the factory below)
const SWAP = { NVDA: ["0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", 500], TSLA: ["0x322F0929c4625eD5bAd873c95208D54E1c003b2d", 3000], AMZN: ["0x12f190a9F9d7D37a250758b26824B97CE941bF54", 3000],
  AMD: ["0x86923f96303D656E4aa86D9d42D1e57ad2023fdC", 3000], MSFT: ["0xe93237C50D904957Cf27E7B1133b510C669c2e74", 3000], GOOGL: ["0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3", 500],
  META: ["0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35", 3000], COIN: ["0x6330D8C3178a418788dF01a47479c0ce7CCF450b", 500], MSTR: ["0xec262a75e413fAfD0dF80480274532C79D42da09", 10000],
  QQQ: ["0xD5f3879160bc7c32ebb4dC785F8a4F505888de68", 500], GLD: ["0xC9a981FEE1F9DEc688bb123ccDeCc63D0deBFC4e", 3000], USO: ["0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344", 3000] };

const need = (k) => { if (!env[k]) { console.error(`missing ${k}`); process.exit(1); } return env[k]; };
const provider = new JsonRpcProvider(env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com", 4663, { staticNetwork: true });
const signer = new NonceManager(new Wallet(need("DEPLOYER_KEY"), provider));
const council = need("COUNCIL").split(",").map((a) => getAddress(a.trim()));
const threshold = Number(env.THRESHOLD || 2);
const [kx, ky] = need("KEEPER_PUB").split(",").map((v) => BigInt(v.trim()));
const markets = JSON.parse(readFileSync(join(root, "config/markets.json"), "utf8"));

const factory = new Contract(V3_FACTORY, ["function getPool(address,address,uint24) view returns (address)"], provider);
const listings = [];
for (const [sym, [token, fee]] of Object.entries(SWAP)) {
  const pool = await factory.getPool(USDG, token, fee).catch(() => "0x0000000000000000000000000000000000000000");
  if (BigInt(pool) !== 0n) listings.push([token, fee, sym]); else console.log(`skip ${sym}: no USDG pool at fee ${fee}`);
}

console.log(`deployer ${await signer.getAddress()} balance ${formatEther(await provider.getBalance(await signer.getAddress()))} ETH`);
console.log(`council ${council.join(", ")} (${threshold} of ${council.length}), timelock 48h`);
console.log(`markets ${markets.map((m) => m.symbol).join(" ")}`);
console.log(`swap listings ${listings.map((l) => l[2]).join(" ") || "none"}`);
if (env.CONFIRM !== "1") { console.log("dry run: set CONFIRM=1 to deploy"); process.exit(0); }

const S = await deployAll(signer, {
  usdg: USDG, keeper: { x: kx, y: ky }, quoter: getAddress(need("QUOTER_ADDR")), token: getAddress(need("TOKEN_CA")), router: ROUTER,
  ethMarket: markets.findIndex((m) => m.symbol === "ETH"),
  markets: markets.map((m) => ({ symbol: m.symbol, feed: m.feed, maxAge: 4 * 86400, volBps: VOL[m.symbol] ?? 4500 })),
  listings: listings.map(([t, f]) => [t, f]), council, threshold, minDelay: 172800, minStake: 10n ** 18n,
  log: (s) => console.log(s),
});
const out = { ...S.addr, usdg: USDG, token: env.TOKEN_CA, router: ROUTER, ethMarket: markets.findIndex((m) => m.symbol === "ETH"),
  swapTokens: listings.map(([address, fee, symbol]) => ({ symbol, address, fee, market: markets.findIndex((m) => m.symbol === symbol), decimals: 18 })) };
writeFileSync(join(root, "data", "deploy-mainnet.json"), JSON.stringify(out, null, 2));
console.log("deployed; addresses in data/deploy-mainnet.json. Next: the Council starts a Ballot season and the house is funded with fundHouse().");
