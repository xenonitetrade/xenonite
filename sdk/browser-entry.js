// Browser bundle: everything the trade page needs to build and prove locally.
export * as F from "./field.js";
export { mul as gmul } from "./grumpkin.js";
export { Tree } from "./tree.js";
export { buildWithdraw, buildOpen, buildClose } from "./client.js";
export * as Px from "./products.js";
import { Noir } from "@noir-lang/noir_js";
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js";

let api;
const progs = {};
const toHex = (u8) => "0x" + [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function warm() {
  api ??= await Barretenberg.new({ threads: Math.min(navigator.hardwareConcurrency || 4, 8) });
}

export async function prove(name, inputs, onStep = () => {}) {
  progs[name] ??= await (await fetch(`/zk/${name}.json`)).json();
  onStep("witness");
  const { witness } = await new Noir(progs[name]).execute(inputs);
  onStep("proving");
  await warm();
  const be = new UltraHonkBackend(progs[name].bytecode, api);
  const { proof, publicInputs } = await be.generateProof(witness, { verifierTarget: "evm" });
  return { proof: toHex(proof), publicInputs };
}
