// Deploys the verifiers (with their linked libraries) and the Nocta contract with ethers.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ContractFactory } from "ethers";

const ART = join(dirname(fileURLToPath(import.meta.url)), "..", "contracts", "artifacts", "contracts");
export const artifact = (file, name) => JSON.parse(readFileSync(join(ART, file, name + ".json"), "utf8"));

function link(art, libs) {
  let bc = art.bytecode;
  for (const [file, names] of Object.entries(art.linkReferences || {})) {
    for (const [name, refs] of Object.entries(names)) {
      const addr = libs[`${file}:${name}`];
      if (!addr) throw new Error("missing library " + file + ":" + name);
      for (const { start, length } of refs) {
        const s = 2 + start * 2;
        bc = bc.slice(0, s) + addr.toLowerCase().replace(/^0x/, "") + bc.slice(s + length * 2);
      }
    }
  }
  return bc;
}

async function deploy(signer, art, args = [], libs = {}, log = () => {}) {
  const f = new ContractFactory(art.abi, link(art, libs), signer);
  const c = await f.deploy(...args);
  await c.waitForDeployment();
  const a = await c.getAddress();
  log(`${art.contractName} ${a}`);
  return c;
}

export async function deployVerifier(signer, name, log) {
  const file = `verifiers/${name}Verifier.sol`;
  const libs = {};
  for (const lib of ["ZKTranscriptLib", "RelationsLib"]) {
    const c = await deploy(signer, artifact(file, lib), [], {}, (m) => log?.(`  ${name}.${m}`));
    libs[`contracts/${file}:${lib}`] = await c.getAddress();
  }
  return deploy(signer, artifact(file, `${name}Verifier`), [], libs, log);
}

export async function deployNocta(signer, { usdg, keeper, log }) {
  const w = await deployVerifier(signer, "Withdraw", log);
  const o = await deployVerifier(signer, "Open", log);
  const c = await deployVerifier(signer, "Close", log);
  const nocta = await deploy(signer, artifact("Nocta.sol", "Nocta"),
    [usdg, await w.getAddress(), await o.getAddress(), await c.getAddress(), keeper.x, keeper.y], {}, log);
  return { nocta, verifiers: { withdraw: await w.getAddress(), open: await o.getAddress(), close: await c.getAddress() } };
}
