// End to end on a local hardhat node (npx hardhat node --port 8545 in contracts/):
// deposit -> withdraw -> open/close by owner -> stop by keeper -> liquidation by keeper,
// with real UltraHonk proofs checked by the generated Solidity verifiers.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JsonRpcProvider, Contract, ContractFactory, Wallet, NonceManager } from "ethers";
import * as F from "../sdk/field.js";
import { mul, encrypt, decrypt, ORDER } from "../sdk/grumpkin.js";
import { Tree } from "../sdk/tree.js";
import { buildWithdraw, buildOpen, buildClose } from "../sdk/client.js";
import { loadCircuits, prove, destroy } from "../sdk/prover.js";
import { deployNocta, artifact } from "../scripts/deploy-lib.mjs";

after(() => destroy());
const RPC = process.env.RPC || "http://127.0.0.1:8545";
// hardhat's well-known dev keys (local chain only)
const KEYS = ["0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"];

test("vectors match the circuits", () => {
  const v = readFileSync(new URL("../vectors.txt", import.meta.url), "utf8").trim().split("\n");
  assert.equal(F.hex(F.h1(1)), v[0]);
  assert.equal(F.hex(F.h2(7, 100)), v[1]);
  assert.equal(F.hex(F.h3(1, 2, 3)), v[2]);
  assert.equal(F.hex(F.pubkey(42)), v[3]);
  const g = mul(5n);
  assert.equal(F.hex(g.x), v[4]); assert.equal(F.hex(g.y), v[5]);
  const { R, ct } = encrypt(9n, mul(11n), [5n, 6n]);
  assert.equal(F.hex(R.x), v[6]); assert.equal(F.hex(R.y), v[7]);
  assert.equal(`[${ct.map(F.hex).join(", ")}]`, v[8]);
  assert.deepEqual(decrypt(11n, R, ct), [5n, 6n]);
});

test("full flow on a local chain", { timeout: 1_800_000 }, async () => {
  const provider = new JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
  const admin = new NonceManager(new Wallet(KEYS[0], provider)); admin.address = await admin.getAddress();
  const bob = Wallet.createRandom().address;
  await loadCircuits(async (n) => JSON.parse(readFileSync(new URL(`../circuits/target/${n}.json`, import.meta.url), "utf8")));

  const deployPlain = async (file, name, args = []) => {
    const a = artifact(file, name);
    const c = await new ContractFactory(a.abi, a.bytecode, admin).deploy(...args);
    await c.waitForDeployment(); return c;
  };
  const usdg = await deployPlain("test/Mocks.sol", "MockUSDG");
  const feed = await deployPlain("test/Mocks.sol", "MockFeed", [100_000n * 10n ** 8n]);
  const keeperSk = F.randField() % ORDER;
  const keeper = mul(keeperSk);
  const { nocta } = await deployNocta(admin, { usdg: await usdg.getAddress(), keeper });
  const N = await nocta.getAddress();
  await (await nocta.setMarket(0, "BTC", await feed.getAddress(), 0, true)).wait();
  await (await usdg.mint(admin.address, 10_000n * 10n ** 6n)).wait();
  await (await usdg.approve(N, 2n ** 255n)).wait();
  await (await nocta.fundHouse(1_000n * 10n ** 6n)).wait();

  // client-side tree mirror from Leaf events
  const tree = new Tree();
  const sync = async () => {
    const logs = await nocta.queryFilter(nocta.filters.Leaf(), 0);
    for (const l of logs.slice(tree.size)) tree.insert(l.args.leaf);
    assert.equal(tree.root(), await nocta.currentRoot(), "mirror root equals the chain root");
  };
  const usd = (x) => BigInt(Math.round(x * 1e6));
  const price = async () => nocta.marketPrice(0);
  const timed = async (label, name, inputs) => { const t = Date.now(); const p = await prove(name, inputs); console.log(`  ${label}: proof ${Date.now() - t} ms`); return p; };

  // ---- deposit 100 ----
  const sk = F.randField();
  const pk = F.pubkey(sk);
  const dep = { amount: usd(100), salt: F.randField() };
  await (await nocta.deposit(F.noteInner(pk, dep.salt), dep.amount)).wait();
  await sync();

  // ---- withdraw 10 to bob, 0.05 to the relay ----
  const w = buildWithdraw({ sk, notes: [dep], tree, recipient: bob, amount: usd(10), relayFee: usd(0.05) });
  const wp = await timed("withdraw", "withdraw", w.inputs);
  await (await nocta.withdraw(wp.proof, ...w.args)).wait();
  assert.equal(await usdg.balanceOf(bob), usd(10));
  await assert.rejects(nocta.withdraw.staticCall(wp.proof, ...w.args), /DoubleSpend|0xa4c9b9c5/, "double spend is rejected");
  await sync();
  let wallet = w.change; // 89.95

  // ---- open 10x long BTC, close by the owner after +5% ----
  const p0 = await price();
  const o = buildOpen({ sk, notes: [wallet], tree, market: 0, side: 0, notional: usd(200), margin: usd(20), limit: p0 * 101n / 100n, keeper });
  const op = await timed("open", "open", o.inputs);
  let rc = await (await nocta.open(op.proof, o.args)).wait();
  const ev = rc.logs.map((l) => { try { return nocta.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "Opened");
  const id = ev.args.id;
  const onchain = await nocta.positions(id);
  const pos = { ...o.position, entry: onchain.entry, commit: onchain.commit };
  assert.equal(F.posCommit(F.posInner(pos.margin, pos.pk, pos.posSalt, 0n, 0n), 0n, 0n, pos.notional, pos.entry), onchain.commit);
  wallet = o.change;
  await sync();

  await (await feed.set(p0 * 105n / 100n)).wait();
  const c = buildClose({ pos, mode: 0, exit: await price(), sk });
  const cp = await timed("close", "close", c.inputs);
  rc = await (await nocta.close(cp.proof, id, ...c.args)).wait();
  assert.equal(c.payout.amount, usd(20) + usd(10) - usd(0.16), "margin + 5% of 200 - fee");
  await sync();
  assert.ok(tree.indexOf(F.note(c.payout.amount, pk, c.payout.salt)) >= 0, "payout note is in the tree");
  wallet = { amount: wallet.amount, salt: wallet.salt };
  const payout = { amount: c.payout.amount, salt: c.payout.salt };

  // ---- short with a stop, keeper closes it from the encrypted event ----
  const p1 = await price();
  const o2 = buildOpen({ sk, notes: [wallet, payout], tree, market: 0, side: 1, notional: usd(100), margin: usd(20), limit: p1 * 99n / 100n, stop: p1 * 102n / 100n, keeper });
  const op2 = await timed("open short + stop (2 notes in)", "open", o2.inputs);
  rc = await (await nocta.open(op2.proof, o2.args)).wait();
  wallet = o2.change;
  await sync();
  await (await feed.set(p1 * 103n / 100n)).wait();
  const keeperView = async (pid) => {
    const [e] = await nocta.queryFilter(nocta.filters.Opened(pid));
    const [margin, opk, posSalt, stop, tp] = decrypt(keeperSk, { x: e.args.encR[0], y: e.args.encR[1] }, e.args.ct);
    const p = await nocta.positions(pid);
    return { margin, pk: opk, posSalt, stop, tp, market: Number(p.market), side: Number(p.side), notional: p.notional, entry: p.entry, commit: p.commit };
  };
  const kpos = await keeperView(1n);
  assert.equal(kpos.margin, usd(20));
  const ks = buildClose({ pos: kpos, mode: 1, exit: await price() });
  const ksp = await timed("keeper stop", "close", ks.inputs);
  await (await nocta.close(ksp.proof, 1n, ...ks.args)).wait();
  await sync();
  const stopped = { amount: ks.payout.amount, salt: ks.payout.salt };
  assert.ok(tree.indexOf(F.note(stopped.amount, pk, stopped.salt)) >= 0, "keeper paid the owner, not itself");

  // ---- liquidation ----
  const p2 = await price();
  const o3 = buildOpen({ sk, notes: [wallet], tree, market: 0, side: 0, notional: usd(200), margin: usd(20), limit: p2 * 101n / 100n, keeper });
  const op3 = await timed("open long", "open", o3.inputs);
  await (await nocta.open(op3.proof, o3.args)).wait();
  wallet = o3.change;
  await (await feed.set(p2 * 91n / 100n)).wait();
  const lpos = await keeperView(2n);
  assert.throws(() => buildClose({ pos: lpos, mode: 0, exit: p2 * 88n / 100n, sk }), /under water/); // -12% eats the whole margin
  const lq = buildClose({ pos: lpos, mode: 2, exit: await price() });
  const lqp = await timed("liquidation", "close", lq.inputs);
  const houseBefore = await nocta.house();
  await (await nocta.close(lqp.proof, 2n, ...lq.args)).wait();
  assert.equal(await nocta.house() - houseBefore, usd(20), "house takes the margin");
  await sync();

  // ---- withdraw everything left ----
  const all = buildWithdraw({ sk, notes: [wallet, stopped], tree, recipient: bob, amount: wallet.amount + stopped.amount });
  const ap = await timed("withdraw all", "withdraw", all.inputs);
  await (await nocta.withdraw(ap.proof, ...all.args)).wait();
  assert.equal(await nocta.reserved(), 0n);
  assert.equal(await usdg.balanceOf(N), await nocta.house(), "only the house is left in the contract");
  console.log("  house", Number(await nocta.house()) / 1e6, "USDG; bob", Number(await usdg.balanceOf(bob)) / 1e6);
  await destroy();
});
