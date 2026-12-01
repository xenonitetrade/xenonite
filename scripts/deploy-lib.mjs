// Deploys the whole XENONITE system with ethers: Poseidon, ten verifiers, every module behind an
// ERC1967 proxy, the Council multisig and a 48h Timelock that ends up owning everything.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ContractFactory, Contract, Interface } from "ethers";

const ART = join(dirname(fileURLToPath(import.meta.url)), "..", "contracts", "artifacts", "contracts");
export const artifact = (file, name) => JSON.parse(readFileSync(join(ART, file, name + ".json"), "utf8"));
export const abiOf = (name) => artifact(`${name}.sol`, name).abi;
const OZ = (file, name) => JSON.parse(readFileSync(join(ART, "..", "@openzeppelin", "contracts", file, name + ".json"), "utf8"));

export const CIRCUITS = ["withdraw", "open", "close", "cross", "cross_liq", "option_buy", "option_settle", "credit", "ballot", "standing"];
const Cap = (n) => n.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join("");

function link(art, libs) {
  let bc = art.bytecode;
  for (const [file, names] of Object.entries(art.linkReferences || {})) {
    for (const [name, refs] of Object.entries(names)) {
      const addr = libs[`${file}:${name}`] || libs[name];
      if (!addr) throw new Error("missing library " + file + ":" + name);
      for (const { start, length } of refs) {
        const s = 2 + start * 2;
        bc = bc.slice(0, s) + addr.toLowerCase().replace(/^0x/, "") + bc.slice(s + length * 2);
      }
    }
  }
  return bc;
}

export async function deploy(signer, art, args = [], libs = {}, log = () => {}) {
  const c = await new ContractFactory(art.abi, link(art, libs), signer).deploy(...args);
  await c.waitForDeployment();
  const a = await c.getAddress();
  log(`${art.contractName} ${a}`);
  return c;
}

async function deployVerifier(signer, circuit, log) {
  const Name = Cap(circuit), file = `verifiers/${Name}Verifier.sol`, libs = {};
  for (const lib of ["ZKTranscriptLib", "RelationsLib"]) {
    const c = await deploy(signer, artifact(file, lib), [], {});
    libs[`contracts/${file}:${lib}`] = await c.getAddress();
  }
  const v = await deploy(signer, artifact(file, `${Name}Verifier`), [], libs, log);
  return v.getAddress();
}

/// impl + ERC1967Proxy(initialize(...)), returned as the module ABI at the proxy address
async function proxied(signer, name, initArgs, libs, log) {
  const art = artifact(`${name}.sol`, name);
  const impl = await deploy(signer, art, [], libs);
  const data = new Interface(art.abi).encodeFunctionData("initialize", initArgs);
  const proxy = await deploy(signer, OZ("proxy/ERC1967/ERC1967Proxy.sol", "ERC1967Proxy"), [await impl.getAddress(), data]);
  const addr = await proxy.getAddress();
  log?.(`${name} ${addr} (impl ${await impl.getAddress()})`);
  return new Contract(addr, art.abi, signer);
}

/**
 * opts: { usdg, keeper:{x,y}, quoter, token, router, ethMarket, markets:[{symbol, feed, maxAge, volBps}],
 *         council:[addr...], threshold, minDelay, handOver (default true), log }
 */
export async function deployAll(signer, opts) {
  const log = opts.log || (() => {});
  const me = await signer.getAddress();
  const poseidon = await deploy(signer, artifact("lib/Poseidon.sol", "Poseidon"), [], {}, log);
  const libs = { "contracts/lib/Poseidon.sol:Poseidon": await poseidon.getAddress() };
  const V = {};
  for (const c of CIRCUITS) V[c] = await deployVerifier(signer, c, log);

  const pool = await proxied(signer, "Pool", [me, opts.usdg, V.withdraw, opts.keeper.x, opts.keeper.y], libs, log);
  const markets = await proxied(signer, "Markets", [me], libs, log);
  const edge = await proxied(signer, "EdgeCard", [me, V.standing], libs, log);
  const P = await pool.getAddress(), M = await markets.getAddress();
  const perps = await proxied(signer, "Perps", [me, P, M, V.open, V.close, await edge.getAddress(), opts.quoter], libs, log);
  const cross = await proxied(signer, "Cross", [me, P, M, V.cross, V.cross_liq], libs, log);
  const options = await proxied(signer, "Options", [me, P, M, V.option_buy, V.option_settle], libs, log);
  const credit = await proxied(signer, "Credit", [me, P, M, V.credit, opts.ethMarket ?? 1], libs, log);
  const swap = await proxied(signer, "Swap", [me, P, opts.usdg, opts.router], libs, log);
  const ballot = await proxied(signer, "Ballot", [me, opts.token, V.ballot, opts.minStake ?? 10n ** 18n], libs, log);

  const tx = async (p) => (await p).wait();
  for (const m of [perps, cross, options, credit, swap]) await tx(pool.setModule(await m.getAddress(), true));
  await tx(edge.setRecorder(await perps.getAddress(), true));
  for (const [i, m] of (opts.markets || []).entries()) await tx(markets.setMarket(i, m.symbol, m.feed, m.maxAge ?? 0, true, m.volBps ?? 5000));
  for (const [token, fee] of opts.listings || []) await tx(swap.list(token, fee));

  // governance: Council multisig proposes and executes through a Timelock that owns everything
  const council = await deploy(signer, artifact("Multisig.sol", "Multisig"), [opts.council || [me], opts.threshold || 1], {}, log);
  const C = await council.getAddress();
  const timelock = await deploy(signer, OZ("governance/TimelockController.sol", "TimelockController"), [opts.minDelay ?? 172800, [C], [C], "0x0000000000000000000000000000000000000000"], {}, log);
  const mods = { pool, markets, edge, perps, cross, options, credit, swap, ballot };
  if (opts.handOver !== false) {
    if (opts.beforeHandOver) await opts.beforeHandOver(mods);
    const T = await timelock.getAddress();
    for (const m of Object.values(mods)) await tx(m.transferOwnership(T));
  }
  const addr = { poseidon: libs["contracts/lib/Poseidon.sol:Poseidon"], council: C, timelock: await timelock.getAddress(), verifiers: V };
  for (const [k, m] of Object.entries(mods)) addr[k] = await m.getAddress();
  return { ...mods, council, timelock, addr };
}
