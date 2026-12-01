// Full system on a local hardhat node (cd contracts && npx hardhat node --port 8545):
// every product with real UltraHonk proofs, then governance (Council -> 48h Timelock -> UUPS).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JsonRpcProvider, Wallet, NonceManager, ContractFactory, keccak256, AbiCoder, getBytes, parseEther } from "ethers";
import * as F from "../sdk/field.js";
import { mul, decrypt, encrypt, ORDER } from "../sdk/grumpkin.js";
import { Tree } from "../sdk/tree.js";
import { buildWithdraw, buildOpen, buildClose } from "../sdk/client.js";
import * as Px from "../sdk/products.js";
import { loadCircuits, prove, destroy } from "../sdk/prover.js";
import { deployAll, artifact, deploy } from "../scripts/deploy-lib.mjs";

after(() => destroy());
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const DEV = ["0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"];

test("vectors match the circuits", () => {
  const v = readFileSync(new URL("../vectors.txt", import.meta.url), "utf8").trim().split("\n");
  assert.equal(F.hex(F.h1(1)), v[0]); assert.equal(F.hex(F.h2(7, 100)), v[1]); assert.equal(F.hex(F.h3(1, 2, 3)), v[2]);
  assert.equal(F.hex(F.pubkey(42)), v[3]);
  const g = mul(5n); assert.equal(F.hex(g.x), v[4]); assert.equal(F.hex(g.y), v[5]);
  const { R, ct } = encrypt(9n, mul(11n), [5n, 6n]);
  assert.equal(F.hex(R.x), v[6]); assert.equal(F.hex(R.y), v[7]); assert.equal(`[${ct.map(F.hex).join(", ")}]`, v[8]);
  assert.deepEqual(decrypt(11n, R, ct), [5n, 6n]);
});

test("every product end to end", { timeout: 3_600_000 }, async () => {
  const provider = new JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
  const admin = new NonceManager(new Wallet(DEV[0], provider)); const me = await admin.getAddress();
  const second = new NonceManager(new Wallet(DEV[1], provider)); const me2 = await second.getAddress();
  const rpc = (m, p = []) => provider.send(m, p);
  const warp = async (s) => { await rpc("evm_increaseTime", [s]); await rpc("evm_mine"); };
  await loadCircuits(async (n) => JSON.parse(readFileSync(new URL(`../circuits/target/${n}.json`, import.meta.url), "utf8")));
  const timed = async (label, name, inputs) => { const t = Date.now(); const p = await prove(name, inputs); console.log(`  ${label}: ${Date.now() - t} ms`); return p; };
  const tx = async (p) => (await p).wait();
  const ev = (c, rc, name) => rc.logs.map((l) => { try { return c.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === name);

  // ---------- deploy (kept with the admin for wiring; handed to the Timelock at the end) ----------
  const plain = async (name, args = []) => { const a = artifact("test/Mocks.sol", name); const c = await new ContractFactory(a.abi, a.bytecode, admin).deploy(...args); await c.waitForDeployment(); return c; };
  const usdg = await plain("MockUSDG");
  const nvdaTok = await plain("MockToken", ["NVDA token", "NVDA", 18]);
  const gov = await plain("MockToken", ["XENONITE", "XENONITE", 18]);
  const router = await plain("MockRouter");
  const btcFeed = await plain("MockFeed", [60_000n * 10n ** 8n]), ethFeed = await plain("MockFeed", [2_000n * 10n ** 8n]), nvdaFeed = await plain("MockFeed", [150n * 10n ** 8n]);
  const keeperSk = F.randField() % ORDER, keeper = mul(keeperSk);
  const quoter = Wallet.createRandom();
  const S = await deployAll(admin, {
    usdg: await usdg.getAddress(), keeper, quoter: quoter.address, token: await gov.getAddress(), router: await router.getAddress(), ethMarket: 1,
    markets: [{ symbol: "BTC", feed: await btcFeed.getAddress(), volBps: 6000 }, { symbol: "ETH", feed: await ethFeed.getAddress(), volBps: 7000 }, { symbol: "NVDA", feed: await nvdaFeed.getAddress(), volBps: 4500 }],
    listings: [[await nvdaTok.getAddress(), 3000]], council: [me, me2], threshold: 2, minDelay: 172800, handOver: false,
  });
  const { pool, perps, cross, options, credit, swap, ballot, edge } = S;
  const P = await pool.getAddress();
  await tx(usdg.mint(me, 100_000n * 10n ** 6n)); await tx(usdg.approve(P, 2n ** 255n));
  await tx(pool.fundHouse(20_000n * 10n ** 6n));
  // router liquidity: 1 NVDA token (1e18) = 150 USDG
  await tx(router.setRate(await usdg.getAddress(), await nvdaTok.getAddress(), (10n ** 18n * 10n ** 18n) / (150n * 10n ** 6n)));
  await tx(router.setRate(await nvdaTok.getAddress(), await usdg.getAddress(), 150n * 10n ** 6n));
  await tx(nvdaTok.mint(await router.getAddress(), 10n ** 24n)); await tx(usdg.mint(await router.getAddress(), 10n ** 12n));

  const tree = new Tree();
  const sync = async () => { for (const l of (await pool.queryFilter(pool.filters.Leaf(), 0)).slice(tree.size)) tree.insert(l.args.leaf); assert.equal(tree.root(), await pool.currentRoot()); };
  const usd = (x) => BigInt(Math.round(x * 1e6));
  const sk = F.randField(), pk = F.pubkey(sk);
  const depositNote = async (amount) => { const n = { amount, salt: F.randField() }; await tx(pool.deposit(F.noteInner(pk, n.salt), amount)); await sync(); return n; };
  const K = { x: keeper.x, y: keeper.y };

  // ---------- perps + dark RFQ ----------
  let wallet = await depositNote(usd(400));
  const btc = await S.markets.price(0);
  const o = buildOpen({ sk, notes: [wallet], tree, market: 0, side: 0, notional: usd(200), margin: usd(20), limit: btc * 101n / 100n, keeper: K });
  let rc = await tx(perps.open((await timed("perps open", "open", o.inputs)).proof, o.args));
  const p0 = ev(perps, rc, "Opened").args; wallet = o.change; await sync();
  const posA = { ...o.position, entry: p0.entry, commit: (await perps.positions(p0.id)).commit };
  await tx(btcFeed.set(btc * 105n / 100n));
  const c = buildClose({ pos: posA, mode: 0, exit: await S.markets.price(0), sk });
  await tx(perps.close((await timed("perps close", "close", c.inputs)).proof, p0.id, ...c.args));
  const closedA = { ...posA, pnlAbs: c.pnl.abs, pnlNeg: c.pnl.neg }; await sync();
  const pay1 = c.payout;

  // RFQ: the desk quotes 0.2% under the oracle for a block
  const px = await S.markets.price(0), qPrice = px * 998n / 1000n, qExp = BigInt((await provider.getBlock("latest")).timestamp + 120);
  const ro = buildOpen({ sk, notes: [wallet, pay1], tree, market: 0, side: 0, notional: usd(500), margin: usd(60), limit: qPrice, keeper: K });
  const h = keccak256(AbiCoder.defaultAbiCoder().encode(["uint256", "address", "uint256", "uint256", "uint256", "uint256", "uint256"], [31337n, await perps.getAddress(), 0n, 0n, usd(500), qPrice, qExp]));
  const sig = await quoter.signMessage(getBytes(h));
  rc = await tx(perps.openRfq((await timed("rfq open", "open", ro.inputs)).proof, ro.args, { price: qPrice, expiry: qExp, sig }));
  const rq = ev(perps, rc, "Opened").args; assert.equal(rq.entry, qPrice); assert.equal(rq.rfq, true);
  wallet = ro.change; await sync();
  const posB = { ...ro.position, entry: rq.entry, commit: (await perps.positions(rq.id)).commit };
  await tx(btcFeed.set(px * 101n / 100n));
  const c2 = buildClose({ pos: posB, mode: 0, exit: await S.markets.price(0), sk });
  await tx(perps.close((await timed("rfq close", "close", c2.inputs)).proof, rq.id, ...c2.args));
  const closedB = { ...posB, pnlAbs: c2.pnl.abs, pnlNeg: c2.pnl.neg }; await sync();

  // ---------- Edge Card ----------
  const closedTree = new Tree();
  for (const l of await edge.queryFilter(edge.filters.Recorded(), 0)) closedTree.insert(l.args.leaf);
  const season = await edge.season();
  const card = Px.buildStanding({ sk, closedTree, positions: [closedA, closedB], season, recipient: me2 });
  await tx(edge.mint((await timed("edge card", "standing", card.inputs)).proof, card.args.root, me2, card.args.totalAbs, card.args.totalNeg, 2, card.args.nf));
  const best = await edge.best(season, me2);
  assert.equal(best.pnlAbs, c.pnl.abs + c2.pnl.abs); assert.equal(best.count, 2n);
  await assert.rejects(edge.mint.staticCall((await prove("standing", card.inputs)).proof, card.args.root, me2, card.args.totalAbs, card.args.totalNeg, 2, card.args.nf), "a position backs one card a season");

  // ---------- cross margin ----------
  const fund = await depositNote(usd(300));
  let x = Px.buildCross({ sk, tree, acc: null, note: fund, deposit: usd(100), delta: { abs: F.feeOf(usd(400)), neg: true }, unreal: { abs: 0n, neg: false }, req: usd(400) * 1000n / 10000n, keeper: K });
  rc = await tx(cross.update((await timed("cross open + leg", "cross", x.inputs)).proof, { id: 2n ** 256n - 1n, op: 1, leg: 0, market: 2, side: 0, notional: usd(400), ...x.args }));
  const accId = ev(cross, rc, "AccountUpdated").args.id; let acc = x.account; await sync();
  const leftover = x.change;
  const marks1 = await cross.marks(accId);
  x = Px.buildCross({ sk, tree, acc, oldInner: (await cross.account(accId)).inner, delta: { abs: F.feeOf(usd(300)), neg: true }, unreal: { abs: marks1.uAbs, neg: marks1.uNeg }, req: (marks1.notionalSum + usd(300)) * 1000n / 10000n, keeper: K });
  await tx(cross.update((await timed("cross add leg", "cross", x.inputs)).proof, { id: accId, op: 1, leg: 1, market: 1, side: 1, notional: usd(300), ...x.args }));
  acc = x.account; await sync();
  // NVDA +6%: close leg 0 with profit and withdraw 20 to a note
  await tx(nvdaFeed.set(159n * 10n ** 8n));
  const legs = (await cross.account(accId)).legs;
  const realized = F.pnlOf(0, legs[0].notional, legs[0].entry, 159n * 10n ** 8n);
  const delta = F.sadd(realized, { abs: F.feeOf(legs[0].notional), neg: true });
  const u1 = F.pnlOf(1, legs[1].notional, legs[1].entry, await S.markets.price(1));
  x = Px.buildCross({ sk, tree, acc, oldInner: (await cross.account(accId)).inner, withdraw: usd(20), delta, unreal: u1, req: legs[1].notional * 1000n / 10000n, keeper: K });
  await tx(cross.update((await timed("cross close leg + withdraw", "cross", x.inputs)).proof, { id: accId, op: 2, leg: 0, market: 0, side: 0, notional: 0, ...x.args }));
  acc = x.account; await sync();
  assert.ok(tree.indexOf(F.note(x.payout.amount, pk, x.payout.salt)) >= 0, "withdrawn collateral is a note");
  // ETH +30% against the short -> keeper liquidates from the encrypted state
  await tx(ethFeed.set(2_600n * 10n ** 8n));
  const [upd] = (await cross.queryFilter(cross.filters.AccountUpdated(accId))).slice(-1);
  const [kc, kpk, ksalt] = decrypt(keeperSk, { x: upd.args.encR[0], y: upd.args.encR[1] }, upd.args.ct);
  assert.equal(kc, acc.collateral);
  const lm = await cross.marks(accId);
  const lq = Px.buildCrossLiq({ acc: { collateral: kc, salt: ksalt }, pk: kpk, inner: (await cross.account(accId)).inner, unreal: { abs: lm.uAbs, neg: lm.uNeg }, fees: lm.feeSum, maint: lm.notionalSum * 500n / 10000n });
  const houseBefore = await pool.house();
  await tx(cross.liquidate((await timed("cross liquidation", "cross_liq", lq.inputs)).proof, accId, lq.seized));
  assert.equal(await pool.house() - houseBefore, kc);

  // ---------- options ----------
  await tx(nvdaFeed.set(150n * 10n ** 8n));
  const now = BigInt((await provider.getBlock("latest")).timestamp);
  const strike = 150n * 10n ** 8n, expiry = now + 86_400n, oNotional = usd(300);
  const premium = await options.quote(2, 0, strike, expiry, oNotional);
  const ob = Px.buildOptionBuy({ sk, notes: [leftover], tree, premium, terms: F.optionTerms(2n, 0n, strike, expiry, oNotional), keeper: K });
  rc = await tx(options.buy((await timed("option buy", "option_buy", ob.inputs)).proof, { ...ob.args, market: 2, kind: 0, strike, expiry, notional: oNotional, premium }));
  const bought = ev(options, rc, "Bought").args; await sync();
  assert.ok(bought.premium > 0n && bought.premium < oNotional / 10n, "a 1-day ATM call costs a few percent");
  await warp(86_400 + 10); await tx(nvdaFeed.set(165n * 10n ** 8n)); // +10%
  const [opk, osalt] = decrypt(keeperSk, { x: bought.encR[0], y: bought.encR[1] }, bought.ct);
  const st = Px.buildOptionSettle({ pk: opk, optSalt: osalt, tag: (await options.options(bought.id)).tag, payout: (await options.settlement(bought.id)).pay });
  await tx(options.settle((await timed("option settle (keeper)", "option_settle", st.inputs)).proof, bought.id, st.payoutCm));
  assert.equal(st.payout.amount, oNotional / 10n); await sync();
  assert.ok(tree.indexOf(F.note(st.payout.amount, pk, st.payout.salt)) >= 0, "payout lands with the owner");

  // ---------- credit ----------
  const loan = Px.newLoan(sk);
  rc = await tx(credit.borrow(loan.inner, loan.tag, usd(500), { value: parseEther("1") })); // 1 ETH at 2600, borrow 500
  const loanId = ev(credit, rc, "Borrowed").args.id; await sync();
  const borrowed = { amount: usd(500), salt: loan.noteSalt };
  await warp(30 * 86_400);
  const owed = await credit.owed(loanId) + 10n; // headroom for the seconds spent proving
  const ethTo = Wallet.createRandom().address;
  const rp = Px.buildRepay({ sk, notes: [borrowed, st.payout], tree, owed, loanSalt: loan.loanSalt, tag: loan.tag, recipient: ethTo });
  await tx(credit.repay((await timed("credit repay", "credit", rp.inputs)).proof, loanId, rp.args.root, rp.args.nf, rp.args.changeCm, owed, ethTo));
  assert.equal(await provider.getBalance(ethTo), parseEther("1")); await sync();
  const afterRepay = rp.change;
  const l2 = Px.newLoan(sk);
  rc = await tx(credit.borrow(l2.inner, l2.tag, usd(1000), { value: parseEther("1") }));
  const l2Id = ev(credit, rc, "Borrowed").args.id;
  await tx(ethFeed.set(1_100n * 10n ** 8n));
  await tx(credit.liquidate(l2Id)); assert.equal(await credit.houseEth(), parseEther("1")); await sync();

  // ---------- swap ----------
  const nv = await nvdaTok.getAddress();
  const minOut = 10n ** 18n * 99n / 100n, to = Wallet.createRandom().address;
  const intent = await swap.intent(nv, minOut, to);
  const swapNote = await depositNote(usd(200));
  const sw = buildWithdraw({ sk, notes: [swapNote, afterRepay], tree, recipient: intent, amount: usd(150) });
  await tx(swap.swapOut((await timed("swap out", "withdraw", sw.inputs)).proof, sw.args[0], sw.args[1], usd(150), 0n, sw.args[5], nv, minOut, to));
  assert.ok(await nvdaTok.balanceOf(to) >= minOut, "the stock token reached the recipient"); await sync();
  await tx(nvdaTok.mint(me, 2n * 10n ** 18n)); await tx(nvdaTok.approve(await swap.getAddress(), 2n * 10n ** 18n));
  const inSalt = F.randField();
  rc = await tx(swap.swapIn(nv, 2n * 10n ** 18n, usd(299), F.noteInner(pk, inSalt)));
  assert.equal(ev(swap, rc, "SwappedIn").args.usdgOut, usd(300)); await sync();
  assert.ok(tree.indexOf(F.note(usd(300), pk, inSalt)) >= 0);

  // ---------- ballot ----------
  const block = await provider.getBlock("latest");
  await tx(ballot.startSeason(block.timestamp + 7 * 86_400));
  await tx(gov.mint(me, 10n ** 21n)); await tx(gov.approve(await ballot.getAddress(), 10n ** 21n));
  const voters = new Tree();
  const vsk = F.randField(), w1 = 300n * 10n ** 18n, w2 = 5n * 10n ** 18n, other = F.randField();
  await tx(ballot.register(F.pubkey(vsk), w1)); await tx(ballot.register(F.pubkey(other), w2));
  voters.insert(F.voterLeaf(F.pubkey(vsk), w1 / 10n ** 12n)); voters.insert(F.voterLeaf(F.pubkey(other), w2 / 10n ** 12n));
  const vw = w1 / 10n ** 12n;
  assert.equal(voters.root(), await ballot.voterRoot());
  rc = await tx(ballot.propose("List AAPL perps", block.timestamp + 3 * 86_400));
  const pid = ev(ballot, rc, "Proposed").args.id;
  const vt = Px.buildVote({ sk: vsk, voters, weight: vw, proposal: pid, choice: 1 });
  await tx(ballot.vote((await timed("secret vote", "ballot", vt.inputs)).proof, pid, 1, vw, vt.nf));
  assert.equal((await ballot.proposal(pid)).tally[1], vw);
  await assert.rejects(ballot.vote.staticCall((await prove("ballot", vt.inputs)).proof, pid, 1, vw, vt.nf), "one vote per key");

  // ---------- launch cap on user funds ----------
  const uf = await pool.userFunds();
  assert.ok(uf > 0n, "deposits are counted");
  await tx(pool.setTvlCap(uf + usd(5)));
  await assert.rejects(pool.deposit.staticCall(F.noteInner(pk, F.randField()), usd(6)), "over the TVL cap");
  await depositNote(usd(5));
  assert.equal(await pool.userFunds(), uf + usd(5));
  await tx(pool.setTvlCap(0));

  // ---------- governance: Council (2-of-2) -> Timelock 48h -> everything ----------
  const T = S.timelock, T_ = await T.getAddress(), Z = "0x" + "00".repeat(32);
  for (const m of [pool, S.markets, edge, perps, cross, options, credit, swap, ballot]) await tx(m.transferOwnership(T_));
  await assert.rejects(pool.setDepositCap.staticCall(1n), "the deployer is no longer in charge");
  const msig = S.council, msig2 = msig.connect(second);
  const call = pool.interface.encodeFunctionData("setDepositCap", [usd(1000)]);
  const salt = keccak256("0x01");
  await tx(msig.submit(T_, 0, T.interface.encodeFunctionData("schedule", [P, 0, call, Z, salt, 172800])));
  assert.equal(await T.isOperation(await T.hashOperation(P, 0, call, Z, salt)), false, "1 of 2 is not enough");
  await tx(msig2.approve(0));
  await tx(msig.submit(T_, 0, T.interface.encodeFunctionData("execute", [P, 0, call, Z, salt])));
  await assert.rejects(msig2.approve.staticCall(1), "cannot execute before 48h");
  await warp(172800 + 5);
  await tx(msig2.approve(1));
  assert.equal(await pool.depositCap(), usd(1000));
  const impl2 = await deploy(admin, artifact("Pool.sol", "Pool"), [], { "contracts/lib/Poseidon.sol:Poseidon": S.addr.poseidon });
  const up = pool.interface.encodeFunctionData("upgradeToAndCall", [await impl2.getAddress(), "0x"]);
  const salt2 = keccak256("0x02");
  await tx(msig.submit(T_, 0, T.interface.encodeFunctionData("schedule", [P, 0, up, Z, salt2, 172800]))); await tx(msig2.approve(2));
  await warp(172800 + 5);
  await tx(msig.submit(T_, 0, T.interface.encodeFunctionData("execute", [P, 0, up, Z, salt2]))); await tx(msig2.approve(3));
  const slot = await provider.getStorage(P, "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc");
  assert.equal("0x" + slot.slice(26).toLowerCase(), (await impl2.getAddress()).toLowerCase());
  assert.equal(await pool.currentRoot(), tree.root(), "state survives the upgrade");

  const bal = await usdg.balanceOf(P);
  console.log("  pool USDG", Number(bal) / 1e6, "house", Number(await pool.house()) / 1e6, "reserved", Number(await pool.reserved()) / 1e6);
  assert.ok(bal >= await pool.house(), "the pool always holds at least the house book");
});
