// XENONITE node: indexer + relay + RFQ desk + keeper + static site, one process.
//   RPC_URL, DEPLOY_FILE (JSON from scripts/dev.mjs or scripts/deploy-mainnet.mjs), FROM_BLOCK
//   RELAY_KEY    wallet that sends relayed txs and pays their gas (also runs keeper txs)
//   KEEPER_KEY   Grumpkin scalar that reads positions, accounts and options
//   QUOTER_KEY   signs dark-RFQ quotes (must match Perps.quoter)
//   PORT (7100), DATA_DIR (./data), TOKEN_CA, X_URL, RFQ_SPREAD_BPS (10)
import http from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";
import { JsonRpcProvider, Wallet, Contract, NonceManager, keccak256, AbiCoder, getBytes } from "ethers";
import { decrypt, mul } from "../sdk/grumpkin.js";
import { buildClose } from "../sdk/client.js";
import * as Px from "../sdk/products.js";
import { feeOf, pnlOf, MM_BPS } from "../sdk/field.js";
import { loadCircuits, prove } from "../sdk/prover.js";
import { abiOf } from "../scripts/deploy-lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = join(ROOT, "web");
const env = process.env;
const PORT = Number(env.PORT || 7100);
const DATA = env.DATA_DIR || join(ROOT, "data");
mkdirSync(DATA, { recursive: true });
const CHUNK = Number(env.LOG_CHUNK || 5000);
const D = env.DEPLOY_FILE && existsSync(env.DEPLOY_FILE) ? JSON.parse(readFileSync(env.DEPLOY_FILE, "utf8")) : null;

const provider = env.RPC_URL ? new JsonRpcProvider(env.RPC_URL, undefined, { staticNetwork: true, cacheTimeout: -1 }) : null;
const MODS = ["pool", "markets", "perps", "cross", "options", "credit", "swap", "ballot", "edge"];
const NAMES = { pool: "Pool", markets: "Markets", perps: "Perps", cross: "Cross", options: "Options", credit: "Credit", swap: "Swap", ballot: "Ballot", edge: "EdgeCard" };
const C = {};
if (provider && D) for (const m of MODS) C[m] = new Contract(D[m], abiOf(NAMES[m]), provider);
const relayer = provider && env.RELAY_KEY ? new NonceManager(new Wallet(env.RELAY_KEY, provider)) : null;
const relayAddr = env.RELAY_KEY ? new Wallet(env.RELAY_KEY).address : null;
const keeperSk = env.KEEPER_KEY ? BigInt(env.KEEPER_KEY) : null;
const quoter = env.QUOTER_KEY ? new Wallet(env.QUOTER_KEY) : null;

// ---------------- state ----------------
const STATE = join(DATA, "state.json");
const fresh = () => ({ block: Number(env.FROM_BLOCK || 0), leaves: [], closed: [], voters: {}, spent: [], positions: {}, accounts: {}, options: {}, loans: {}, proposals: {}, cards: [], tape: [], proofs: 0, deposits: 0, withdrawals: 0, swaps: 0 });
let S = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : fresh();
if (D && S.deploy !== D.pool) S = { ...fresh(), deploy: D.pool };
const save = () => writeFileSync(STATE, JSON.stringify(S));
let chain = { chainId: null, markets: [], house: "0", reserved: "0", volume: "0", fees: "0", keeper: null, head: 0, season: null, ballotSeason: 0 };

async function refreshChain() {
  const p = C.pool;
  const [net, n, house, reserved, volume, fees, k, head, season, bs, depositCap, tvlCap, userFunds] = await Promise.all([
    provider.getNetwork(), C.markets.count(), p.house(), p.reserved(), p.volume(), p.fees(), p.keeper(), provider.getBlockNumber(), C.edge.season(), C.ballot.season(),
    p.depositCap(), p.tvlCap(), p.userFunds(),
  ]);
  const markets = [];
  for (let i = 0; i < Number(n); i++) {
    const m = await C.markets.markets(i);
    let price = null;
    try { price = (await C.markets.price(i)).toString(); } catch {}
    markets.push({ id: i, symbol: m.symbol, live: m.live, volBps: Number(m.volBps), price });
  }
  const now = (await provider.getBlock("latest")).timestamp;
  chain = { now, chainId: Number(net.chainId), markets, house: house.toString(), reserved: reserved.toString(), volume: volume.toString(), fees: fees.toString(), keeper: { x: k[0].toString(), y: k[1].toString() }, head, season: season.toString(), ballotSeason: Number(bs),
    depositCap: depositCap.toString(), tvlCap: tvlCap.toString(), userFunds: userFunds.toString() };
}

const str = (o) => JSON.parse(JSON.stringify(o, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
const tape = (e) => { S.tape.push(e); if (S.tape.length > 500) S.tape.shift(); };
const byAddr = () => Object.fromEntries(MODS.map((m) => [D[m].toLowerCase(), m]));

async function index() {
  const head = await provider.getBlockNumber(), who = byAddr(), addrs = MODS.map((m) => D[m]);
  while (S.block <= head) {
    const to = Math.min(S.block + CHUNK - 1, head);
    const logs = await provider.getLogs({ address: addrs, fromBlock: S.block, toBlock: to });
    for (const l of logs) {
      const mod = who[l.address.toLowerCase()];
      let e; try { e = C[mod].interface.parseLog(l); } catch { continue; }
      if (!e) continue;
      const a = e.args, at = { block: l.blockNumber, tx: l.transactionHash };
      switch (`${mod}.${e.name}`) {
        case "pool.Leaf": if (Number(a.index) === S.leaves.length) S.leaves.push(a.leaf.toString()); break;
        case "pool.Spent": S.spent.push(a.nullifier.toString()); break;
        case "pool.Deposited": S.deposits++; break;
        case "pool.Withdrawn": S.withdrawals++; S.proofs++; break;
        case "perps.Opened":
          S.proofs++;
          S.positions[a.id] = { id: Number(a.id), market: Number(a.market), side: Number(a.side), notional: a.notional.toString(), entry: a.entry.toString(), rfq: a.rfq, encR: a.encR.map(String), ct: a.ct.map(String), open: true, ...at };
          tape({ kind: a.rfq ? "rfq fill" : "open", id: Number(a.id), market: Number(a.market), side: Number(a.side), notional: a.notional.toString(), price: a.entry.toString(), ...at });
          break;
        case "perps.Closed": {
          S.proofs++;
          const p = S.positions[a.id];
          if (p) Object.assign(p, { open: false, mode: Number(a.mode), exit: a.exit.toString(), pnlAbs: a.pnlAbs.toString(), pnlNeg: a.pnlNeg, payoutIndex: Number(a.payoutIndex) });
          tape({ kind: ["close", "stop", "liquidation"][Number(a.mode)], id: Number(a.id), market: p?.market, side: p?.side, notional: p?.notional, price: a.exit.toString(), pnl: (a.pnlNeg ? "-" : "") + a.pnlAbs.toString(), ...at });
          break;
        }
        case "cross.AccountUpdated": S.proofs++; S.accounts[a.id] = { ...(S.accounts[a.id] || { legs: {} }), id: Number(a.id), inner: a.inner.toString(), live: true, encR: a.encR.map(String), ct: a.ct.map(String), ...at }; break;
        case "cross.LegOpened": (S.accounts[a.id] ||= { legs: {} }).legs[a.leg] = { market: Number(a.market), side: Number(a.side), notional: a.notional.toString(), entry: a.entry.toString(), open: true };
          tape({ kind: "cross leg", id: Number(a.id), market: Number(a.market), side: Number(a.side), notional: a.notional.toString(), price: a.entry.toString(), ...at }); break;
        case "cross.LegClosed": { const lg = S.accounts[a.id]?.legs?.[a.leg]; if (lg) Object.assign(lg, { open: false, exit: a.exit.toString() });
          tape({ kind: "cross close", id: Number(a.id), market: lg?.market, side: lg?.side, notional: lg?.notional, price: a.exit.toString(), pnl: (a.pnlNeg ? "-" : "") + a.pnlAbs.toString(), ...at }); break; }
        case "cross.Liquidated": S.proofs++; if (S.accounts[a.id]) { S.accounts[a.id].live = false; for (const lg of Object.values(S.accounts[a.id].legs)) lg.open = false; } tape({ kind: "cross liquidation", id: Number(a.id), ...at }); break;
        case "options.Bought": S.proofs++; S.options[a.id] = { id: Number(a.id), market: Number(a.market), kind: Number(a.kind), strike: a.strike.toString(), expiry: Number(a.expiry), notional: a.notional.toString(), premium: a.premium.toString(), encR: a.encR.map(String), ct: a.ct.map(String), open: true, ...at };
          tape({ kind: a.kind == 0n ? "call bought" : "put bought", id: Number(a.id), market: Number(a.market), notional: a.notional.toString(), price: a.strike.toString(), ...at }); break;
        case "options.Settled": S.proofs++; if (S.options[a.id]) Object.assign(S.options[a.id], { open: false, settle: a.price.toString(), payout: a.payout.toString() }); tape({ kind: "option settled", id: Number(a.id), price: a.price.toString(), pnl: a.payout.toString(), ...at }); break;
        case "credit.Borrowed": S.loans[a.id] = { id: Number(a.id), eth: a.eth.toString(), debt: a.debt.toString(), open: true, ...at }; tape({ kind: "loan", id: Number(a.id), notional: a.debt.toString(), ...at }); break;
        case "credit.Repaid": S.proofs++; if (S.loans[a.id]) S.loans[a.id].open = false; tape({ kind: "loan repaid", id: Number(a.id), notional: a.owed.toString(), ...at }); break;
        case "credit.LoanLiquidated": if (S.loans[a.id]) S.loans[a.id].open = false; tape({ kind: "loan liquidated", id: Number(a.id), ...at }); break;
        case "swap.SwappedOut": S.swaps++; tape({ kind: "swap out", notional: a.usdgIn.toString(), ...at }); break;
        case "swap.SwappedIn": S.swaps++; tape({ kind: "swap in", notional: a.usdgOut.toString(), ...at }); break;
        case "ballot.Registered": ((S.voters[a.season] ||= [])).push({ index: Number(a.index), weight: a.weight.toString() }); break;
        case "ballot.Proposed": S.proposals[a.id] = { id: Number(a.id), text: a.text, end: Number(a.end), tally: ["0", "0", "0"], ...at }; break;
        case "ballot.Voted": { S.proofs++; const p = S.proposals[a.id]; if (p) p.tally[Number(a.choice)] = (BigInt(p.tally[Number(a.choice)]) + a.weight).toString(); break; }
        case "edge.Recorded": if (Number(a.index) === S.closed.length) S.closed.push(a.leaf.toString()); break;
        case "edge.CardMinted": S.proofs++; S.cards.push({ season: a.season.toString(), recipient: a.recipient, pnlAbs: a.pnlAbs.toString(), pnlNeg: a.pnlNeg, count: Number(a.count), ...at }); break;
      }
    }
    S.block = to + 1;
  }
  save();
}

// Voter leaves: register(pk, amount) is public calldata, so the leaf list is public too; a vote
// proves membership and publishes H(7, sk, proposal), which does not point back to any leaf.
async function voterLeaves(season) {
  const ev = await C.ballot.queryFilter(C.ballot.filters.Registered(BigInt(season)), 0);
  const out = [];
  for (const e of ev) {
    const t = await provider.getTransaction(e.transactionHash);
    const [pk] = C.ballot.interface.decodeFunctionData("register", t.data);
    out[Number(e.args.index)] = { pk: pk.toString(), weight: e.args.weight.toString() };
  }
  return out;
}

// ---------------- keeper ----------------
const busy = new Set(), backoff = new Map();
const later = (k, ms) => backoff.set(k, Date.now() + ms);
const ready = (k) => !busy.has(k) && (backoff.get(k) || 0) <= Date.now();
async function run(k, fn) {
  busy.add(k);
  try { await fn(); } catch (e) { console.error(`keeper ${k}:`, e.shortMessage || e.message); later(k, 30_000); } finally { busy.delete(k); }
}
const dec = (p, n) => decrypt(keeperSk, { x: BigInt(p.encR[0]), y: BigInt(p.encR[1]) }, p.ct.map(BigInt)).slice(0, n);

async function keep() {
  if (keeperSk == null || !relayer) return;
  const price = Object.fromEntries(chain.markets.map((m) => [m.id, m.price && BigInt(m.price)]));
  // perps: stops, targets, liquidations
  for (const p of Object.values(S.positions)) {
    const k = "p" + p.id; if (!p.open || !ready(k) || !price[p.market]) continue;
    const exit = price[p.market];
    const [margin, pk, posSalt, stop, tp] = dec(p, 5);
    const long = p.side === 0, n = BigInt(p.notional);
    const hit = (stop !== 0n && (long ? exit <= stop : exit >= stop)) || (tp !== 0n && (long ? exit >= tp : exit <= tp));
    const { abs, neg } = pnlOf(p.side, n, BigInt(p.entry), exit);
    const liq = margin + (neg ? -abs : abs) - feeOf(n) < (n * MM_BPS) / 10000n;
    if (!liq && !hit) continue;
    await run(k, async () => {
      const onchain = await C.perps.positions(p.id); if (!onchain.open) { p.open = false; return; }
      const pos = { margin, pk, posSalt, stop, tp, market: p.market, side: p.side, notional: n, entry: BigInt(p.entry), commit: onchain.commit };
      const c = buildClose({ pos, mode: liq ? 2 : 1, exit });
      const pr = await prove("close", c.inputs);
      await (await C.perps.connect(relayer).close(pr.proof, p.id, ...c.args)).wait();
      console.log(`keeper: perps ${liq ? "liquidation" : "stop/tp"} #${p.id}`);
    });
  }
  // cross: liquidate under 5%
  for (const a of Object.values(S.accounts)) {
    const k = "x" + a.id; if (!a.live || !a.encR || !ready(k)) continue;
    await run(k, async () => {
      const m = await C.cross.marks(a.id); if (m.notionalSum === 0n) return;
      const [collateral, pk, salt] = dec(a, 3);
      const maint = (m.notionalSum * 500n) / 10000n;
      const healthy = m.uNeg ? collateral >= m.feeSum + maint + m.uAbs : collateral + m.uAbs >= m.feeSum + maint;
      if (healthy) { later(k, 10_000); return; }
      const lq = Px.buildCrossLiq({ acc: { collateral, salt }, pk, inner: BigInt(a.inner), unreal: { abs: m.uAbs, neg: m.uNeg }, fees: m.feeSum, maint });
      const pr = await prove("cross_liq", lq.inputs);
      await (await C.cross.connect(relayer).liquidate(pr.proof, a.id, lq.seized)).wait();
      console.log(`keeper: cross liquidation #${a.id}`);
    });
  }
  // options: settle after expiry
  const chainNow = (await provider.getBlock("latest")).timestamp;
  for (const o of Object.values(S.options)) {
    const k = "o" + o.id; if (!o.open || o.expiry > chainNow || !ready(k)) continue;
    await run(k, async () => {
      const [pk, optSalt] = dec(o, 2);
      const tag = (await C.options.options(o.id)).tag, { pay } = await C.options.settlement(o.id);
      const st = Px.buildOptionSettle({ pk, optSalt, tag, payout: pay });
      const pr = await prove("option_settle", st.inputs);
      await (await C.options.connect(relayer).settle(pr.proof, o.id, st.payoutCm)).wait();
      console.log(`keeper: option #${o.id} settled, payout ${pay}`);
    });
  }
  // credit: liquidate unhealthy loans
  for (const l of Object.values(S.loans)) {
    const k = "l" + l.id; if (!l.open || !ready(k)) continue;
    await run(k, async () => {
      if (await C.credit.healthy(l.id)) { later(k, 15_000); return; }
      await (await C.credit.connect(relayer).liquidate(l.id)).wait();
      console.log(`keeper: loan #${l.id} liquidated`);
    });
  }
}

// ---------------- relay ----------------
const RELAY = {
  withdraw: { c: "pool", fn: "withdraw", args: (b) => [b.proof, ...b.args] },
  open: { c: "perps", fn: "open", args: (b) => [b.proof, b.args] },
  openRfq: { c: "perps", fn: "openRfq", args: (b) => [b.proof, b.args, b.quote] },
  close: { c: "perps", fn: "close", args: (b) => { if (Number(b.args[1]) !== 0) throw new Error("only owner closes go through the relay"); return [b.proof, ...b.args]; } },
  cross: { c: "cross", fn: "update", args: (b) => [b.proof, b.args] },
  optionBuy: { c: "options", fn: "buy", args: (b) => [b.proof, b.args] },
  repay: { c: "credit", fn: "repay", args: (b) => [b.proof, ...b.args] },
  swapOut: { c: "swap", fn: "swapOut", args: (b) => [b.proof, ...b.args] },
  vote: { c: "ballot", fn: "vote", args: (b) => [b.proof, ...b.args] },
  edgeMint: { c: "edge", fn: "mint", args: (b) => [b.proof, ...b.args] },
};
let queue = Promise.resolve();
async function relay(body) {
  if (!relayer) throw new Error("relay is off");
  const r = RELAY[body.kind]; if (!r) throw new Error("unknown kind");
  const c = C[r.c].connect(relayer), args = r.args(body);
  await c[r.fn].staticCall(...args); // the revert reason comes back before anyone pays gas
  const run = queue.then(() => c[r.fn](...args)); queue = run.catch(() => {});
  const tx = await run, rc = await tx.wait();
  const events = [];
  for (const l of rc.logs) for (const m of MODS) {
    if (l.address.toLowerCase() !== D[m].toLowerCase()) continue;
    try { const e = C[m].interface.parseLog(l); if (e) events.push({ name: e.name, args: Object.fromEntries(e.fragment.inputs.map((x, i) => [x.name, e.args[i]])) }); } catch {}
  }
  return { hash: tx.hash, status: rc.status, events };
}

// ---------------- dark RFQ desk ----------------
async function rfq(q) {
  if (!quoter) throw new Error("the desk is closed");
  const market = Number(q.market), side = Number(q.side), notional = BigInt(q.notional);
  const o = BigInt(chain.markets[market]?.price || 0); if (!o) throw new Error("no price");
  // block quotes: tighter than a fee round trip, wider for size
  const bps = BigInt(env.RFQ_SPREAD_BPS || 10) + (notional > 5_000_000_000n ? 10n : 0n);
  const price = side === 0 ? (o * (10000n + bps)) / 10000n : (o * (10000n - bps)) / 10000n;
  const expiry = BigInt((await provider.getBlock("latest")).timestamp + 90);
  const h = keccak256(AbiCoder.defaultAbiCoder().encode(["uint256", "address", "uint256", "uint256", "uint256", "uint256", "uint256"], [BigInt(chain.chainId), D.perps, market, side, notional, price, expiry]));
  return { price: price.toString(), expiry: expiry.toString(), sig: await quoter.signMessage(getBytes(h)), oracle: o.toString() };
}

// ---------------- candles ----------------
const CANDLES = join(DATA, "candles.json");
const CD = existsSync(CANDLES) ? JSON.parse(readFileSync(CANDLES, "utf8")) : {};
function recordPrices() {
  const t = Math.floor(Date.now() / 60000) * 60;
  for (const m of chain.markets) {
    if (!m.price) continue;
    const v = Number(m.price) / 1e8, arr = (CD[m.id] ||= []), last = arr[arr.length - 1];
    if (last && last[0] === t) { last[2] = Math.max(last[2], v); last[3] = Math.min(last[3], v); last[4] = v; }
    else arr.push([t, last ? last[4] : v, Math.max(v, last ? last[4] : v), Math.min(v, last ? last[4] : v), v]);
    if (arr.length > 4320) arr.splice(0, arr.length - 4320);
  }
  writeFileSync(CANDLES, JSON.stringify(CD));
}

// ---------------- http ----------------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".woff2": "font/woff2", ".ico": "image/x-icon" };
const json = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj, (_, v) => (typeof v === "bigint" ? v.toString() : v))); };
const readBody = (req) => new Promise((ok, bad) => { let s = ""; req.on("data", (d) => { s += d; if (s.length > 4e6) req.destroy(); }); req.on("end", () => { try { ok(JSON.parse(s || "{}")); } catch (e) { bad(e); } }); });
const PAGES = { "/": "index.html", "/trade": "trade.html", "/docs": "docs.html", "/stats": "stats.html" };
const strip = (x) => x && { ...x, encR: undefined, ct: undefined };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), p = url.pathname, q = Object.fromEntries(url.searchParams);
  try {
    if (p === "/api/config") return json(res, 200, {
      now: chain.now, chainId: chain.chainId, keeper: chain.keeper, markets: chain.markets, addresses: D ? Object.fromEntries(MODS.map((m) => [m, D[m]]).concat([["usdg", D.usdg], ["token", D.token], ["council", D.council], ["timelock", D.timelock]])) : null,
      address: D?.pool || null, usdg: D?.usdg || null, relay: relayAddr, token: env.TOKEN_CA || null, x: env.X_URL || null, rfq: !!quoter,
      season: chain.season, ballotSeason: chain.ballotSeason, swapTokens: D?.swapTokens || [], ethMarket: D?.ethMarket ?? 1,
      feeBps: 8, maxLev: 10, mmBps: 500, imBps: 1000, minMargin: "10000", depositCap: chain.depositCap || "500000000", tvlCap: chain.tvlCap || "0", userFunds: chain.userFunds || "0",
    });
    if (p === "/api/sync") { const from = Math.max(0, Number(q.from || 0)); return json(res, 200, { from, leaves: S.leaves.slice(from, from + 5000), total: S.leaves.length, block: S.block - 1 }); }
    if (p === "/api/closed") return json(res, 200, { leaves: S.closed });
    if (p === "/api/voters") return json(res, 200, await voterLeaves(Number(q.season || chain.ballotSeason)));
    if (p === "/api/spent") { const set = new Set(S.spent); return json(res, 200, Object.fromEntries((q.nf || "").split(",").filter(Boolean).map((n) => [n, set.has(BigInt(n).toString())]))); }
    if (p === "/api/position") { const x = S.positions[q.id]; return x ? json(res, 200, strip(x)) : json(res, 404, { error: "no such position" }); }
    if (p === "/api/account") { const x = S.accounts[q.id]; if (!x) return json(res, 404, { error: "no such account" }); const m = await C.cross.marks(q.id); return json(res, 200, { ...strip(x), marks: str({ uAbs: m.uAbs, uNeg: m.uNeg, notionalSum: m.notionalSum, feeSum: m.feeSum }) }); }
    if (p === "/api/option") { const x = S.options[q.id]; return x ? json(res, 200, strip(x)) : json(res, 404, { error: "no such option" }); }
    if (p === "/api/loan") { const x = S.loans[q.id]; if (!x) return json(res, 404, { error: "no such loan" }); return json(res, 200, { ...x, owed: x.open ? (await C.credit.owed(q.id)).toString() : "0", healthy: x.open ? await C.credit.healthy(q.id) : true }); }
    if (p === "/api/quote/option") return json(res, 200, { premium: (await C.options.quote(q.market, q.kind, q.strike, q.expiry, q.notional)).toString() });
    if (p === "/api/rfq") return json(res, 200, await rfq(q));
    if (p === "/api/proposals") return json(res, 200, Object.values(S.proposals).reverse());
    if (p === "/api/showdown") {
      const season = q.season || chain.season, best = {};
      for (const c of S.cards.filter((c) => c.season === season)) {
        const v = (c.pnlNeg ? -1 : 1) * Number(c.pnlAbs), cur = best[c.recipient];
        if (!cur || v > cur.value) best[c.recipient] = { ...c, value: v };
      }
      return json(res, 200, Object.values(best).sort((a, b) => b.value - a.value));
    }
    if (p === "/api/candles") return json(res, 200, CD[q.market || "0"] || []);
    if (p === "/api/tape") return json(res, 200, S.tape.slice(-100).reverse());
    if (p === "/api/stats") {
      const open = Object.values(S.positions).filter((x) => x.open);
      return json(res, 200, {
        house: chain.house, reserved: chain.reserved, volume: chain.volume, fees: chain.fees, notes: S.leaves.length, nullifiers: S.spent.length,
        positions: Object.keys(S.positions).length, open: open.length, openInterest: open.reduce((s, x) => s + BigInt(x.notional), 0n).toString(),
        accounts: Object.values(S.accounts).filter((a) => a.live).length, options: Object.values(S.options).filter((o) => o.open).length,
        loans: Object.values(S.loans).filter((l) => l.open).length, swaps: S.swaps, cards: S.cards.length, proposals: Object.keys(S.proposals).length,
        proofs: S.proofs, deposits: S.deposits, withdrawals: S.withdrawals,
      });
    }
    if (p === "/api/health") return json(res, 200, { ok: true, indexed: S.block - 1, head: chain.head, lag: chain.head - (S.block - 1), relay: !!relayer, keeper: keeperSk != null, rfq: !!quoter });
    if (p === "/api/relay" && req.method === "POST") {
      try { return json(res, 200, await relay(await readBody(req))); }
      catch (e) { return json(res, 400, { error: e.shortMessage || e.reason || e.message }); }
    }
    if (p.startsWith("/api/")) return json(res, 404, { error: "not found" });

    let file = PAGES[p] || p.slice(1);
    file = normalize(file).replace(/^(\.\.[\\/])+/, "");
    const full = join(WEB, file);
    if (!full.startsWith(WEB) || !existsSync(full) || statSync(full).isDirectory()) { res.writeHead(404); return res.end("not found"); }
    const ext = extname(full);
    res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream", "cache-control": ext === ".html" ? "no-cache" : "public, max-age=300",
      "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "credentialless" });
    createReadStream(full).pipe(res);
  } catch (e) { json(res, 500, { error: e.shortMessage || e.message }); }
}).listen(PORT, env.HOST || "127.0.0.1", () => console.log(`xenonite node on :${PORT}${D ? "" : " (no deployment configured)"}`));

// ---------------- loops ----------------
if (provider && D) {
  if (keeperSk != null) {
    await loadCircuits(async (n) => JSON.parse(readFileSync(join(WEB, "zk", n + ".json"), "utf8")));
    console.log("keeper key loaded, public", mul(keeperSk).x.toString(16).slice(0, 12) + "…");
  }
  const tick = async () => {
    try { await refreshChain(); recordPrices(); await index(); await keep(); } catch (e) { console.error("tick:", e.shortMessage || e.message); }
    setTimeout(tick, Number(env.TICK_MS || 5000));
  };
  tick();
}
