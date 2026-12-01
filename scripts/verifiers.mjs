// Compile the circuits (docker nargo) and write one Solidity UltraHonk verifier per circuit.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const circ = join(root, "circuits");
if (!process.argv.includes("--no-compile")) {
  execFileSync("docker", ["run", "--rm", "-v", `${circ}:/w`, "xenonite-nargo", "compile"], { stdio: "inherit" });
}
const out = join(root, "contracts", "contracts", "verifiers");
const pub = join(root, "web", "zk");
mkdirSync(out, { recursive: true });
mkdirSync(pub, { recursive: true });
const api = await Barretenberg.new();
for (const name of ["withdraw", "open", "close", "cross", "cross_liq", "option_buy", "option_settle", "credit", "ballot", "standing"]) {
  const prog = JSON.parse(readFileSync(join(circ, "target", name + ".json"), "utf8"));
  const be = new UltraHonkBackend(prog.bytecode, api);
  const vk = await be.getVerificationKey({ verifierTarget: "evm" });
  let sol = await be.getSolidityVerifier(vk, { verifierTarget: "evm" });
  const Name = name.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  sol = sol.replace(/contract HonkVerifier is/, `contract ${Name}Verifier is`);
  writeFileSync(join(out, `${Name}Verifier.sol`), sol);
  copyFileSync(join(circ, "target", name + ".json"), join(pub, name + ".json"));
  console.log(name, "verifier", sol.length, "chars");
}
await api.destroy();
