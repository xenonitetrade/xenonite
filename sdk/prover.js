// Witness + UltraHonk proof for the three circuits. Runs in Node (keeper, tests) and in the browser.
import { Noir } from "@noir-lang/noir_js";
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js";

let api;
const cache = new Map();

export async function loadCircuits(getJson) {
  for (const name of ["withdraw", "open", "close", "cross", "cross_liq", "option_buy", "option_settle", "credit", "ballot", "standing"]) {
    if (!cache.has(name)) cache.set(name, await getJson(name));
  }
}

export async function prove(name, inputs) {
  const prog = cache.get(name);
  if (!prog) throw new Error("circuit not loaded: " + name);
  api ??= await Barretenberg.new();
  const { witness } = await new Noir(prog).execute(inputs);
  const be = new UltraHonkBackend(prog.bytecode, api);
  const { proof, publicInputs } = await be.generateProof(witness, { verifierTarget: "evm" });
  return { proof: "0x" + Buffer.from(proof).toString("hex"), publicInputs };
}

export async function destroy() { if (api) { await api.destroy(); api = undefined; } }
