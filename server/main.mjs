// NOCTA node: indexer + relay + keeper + static site, one process.
//   RPC_URL, NOCTA_ADDRESS, FROM_BLOCK   chain + contract
//   RELAY_KEY                            wallet that sends relayed txs and pays their gas
//   KEEPER_KEY                           Grumpkin scalar that reads positions (stops, liquidations)
//   PORT (7100), DATA_DIR (./data)
import http from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";
import { JsonRpcProvider, Wallet, Contract } from "ethers";
import { decrypt, mul } from "../sdk/grumpkin.js";
import { buildClose } from "../sdk/client.js";
import { feeOf, pnlOf, MM_BPS } from "../sdk/field.js";
import { loadCircuits, prove } from "../sdk/prover.js";
import { artifact } from "../scripts/deploy-lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = join(ROOT, "web");
const env = process.env;
const PORT = Number(env.PORT || 7100);
const DATA = env.DATA_DIR || join(ROOT, "data");
mkdirSync(DATA, { recursive: true });
const CHUNK = Number(env.LOG_CHUNK || 5000);

const provider = env.RPC_URL ? new JsonRpcProvider(env.RPC_URL, undefined, { staticNetwork: true }) : null;
const abi = artifact("Nocta.sol", "Nocta").abi;
const nocta = provider && env.NOCTA_ADDRESS ? new Contract(env.NOCTA_ADDRESS, abi, provider) : null;
const relayer = provider && env.RELAY_KEY ? new Wallet(env.RELAY_KEY, provider) : null;
const keeperSk = env.KEEPER_KEY ? BigInt(env.KEEPER_KEY) : null;

// ---------------- state ----------------
const STATE = join(DATA, "state.json");
const S = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {
  block: Number(env.FROM_BLOCK || 0), leaves: [], spent: [], positions: {}, tape: [], proofs: 0, deposits: 0, withdrawals: 0,
};
const save = () => writeFileSync(STATE, JSON.stringify(S));
let chain = { chainId: null, markets: [], house: "0", reserved: "0", volume: "0", fees: "0", keeper: null, head: 0 };

async function refreshChain() {
  const [net, n, house, reserved, volume, fees, kx, ky, head] = await Promise.all([
    provider.getNetwork(), nocta.marketCount(), nocta.house(), nocta.reserved(), nocta.volume(), nocta.fees(), nocta.keeperX(), nocta.keeperY(), provider.getBlockNumber(),
  ]);
  const markets = [];
  for (let i = 0; i < Number(n); i++) {
    const m = await nocta.markets(i);
    let price = null;
    try { price = (await nocta.marketPrice(i)).toString(); } catch {}
    markets.push({ id: i, symbol: m.symbol, live: m.live, price });
  }
  chain = { chainId: Number(net.chainId), markets, house: house.toString(), reserved: reserved.toString(), volume: volume.toString(), fees: fees.toString(), keeper: { x: kx.toString(), y: ky.toString() }, head };
}

async function index() {
  const head = await provider.getBlockNumber();
  while (S.block <= head) {
    const to = Math.min(S.block + CHUNK - 1, head);
    const logs = await provider.getLogs({ address: env.NOCTA_ADDRESS, fromBlock: S.block, toBlock: to });
    for (const l of logs) {
      const e = nocta.interface.parseLog(l);
      if (!e) continue;
      const a = e.args, at = { block: l.blockNumber, tx: l.transactionHash };
      if (e.name === "Leaf") {
        const i = Number(a.index);
        if (i === S.leaves.length) S.leaves.push(a.leaf.toString());
      } else if (e.name === "Spent") S.spent.push(a.nullifier.toString());
      else if (e.name === "Deposited") S.deposits++;
      else if (e.name === "Withdrawn") { S.withdrawals++; S.proofs++; }
      else if (e.name === "Opened") {
        S.proofs++;
        S.positions[a.id] = { id: Number(a.id), market: Number(a.market), side: Number(a.side), notional: a.notional.toString(), entry: a.entry.toString(), fee: a.fee.toString(),
          encR: a.encR.map(String), ct: a.ct.map(String), open: true, ...at };
        S.tape.push({ kind: "open", id: Number(a.id), market: Number(a.market), side: Number(a.side), notional: a.notional.toString(), price: a.entry.toString(), ...at });
      } else if (e.name === "Closed") {
        S.proofs++;
        const p = S.positions[a.id];
        if (p) Object.assign(p, { open: false, mode: Number(a.mode), exit: a.exit.toString(), pnlAbs: a.pnlAbs.toString(), pnlNeg: a.pnlNeg, payoutIndex: Number(a.payoutIndex) });
        S.tape.push({ kind: ["close", "stop", "liquidation"][Number(a.mode)], id: Number(a.id), market: p?.market, side: p?.side, notional: p?.notional, price: a.exit.toString(),
          pnl: (a.pnlNeg ? "-" : "") + a.pnlAbs.toString(), ...at });
      }
    }
    S.block = to + 1;
  }
  if (S.tape.length > 500) S.tape = S.tape.slice(-500);
  save();
}

// ---------------- keeper ----------------
const keeperBusy = new Set();
const failed = new Map();
async function keep() {
  if (keeperSk == null || !relayer) return;
  const prices = Object.fromEntries(chain.markets.map((m) => [m.id, m.price && BigInt(m.price)]));
  for (const p of Object.values(S.positions)) {
    if (!p.open || keeperBusy.has(p.id) || (failed.get(p.id) || 0) > Date.now()) continue;
    const exit = prices[p.market];
    if (!exit) continue;
    let pos;
    try {
      const [margin, pk, posSalt, stop, tp] = decrypt(keeperSk, { x: BigInt(p.encR[0]), y: BigInt(p.encR[1]) }, p.ct.map(BigInt));
      const onchain = await nocta.positions(p.id);
      if (!onchain.open) { p.open = false; continue; }
      pos = { margin, pk, posSalt, stop, tp, market: p.market, side: p.side, notional: BigInt(p.notional), entry: BigInt(p.entry), commit: onchain.commit };
    } catch (e) { console.error("keeper: cannot read position", p.id, e.message); failed.set(p.id, Date.now() + 600_000); continue; }
    const long = pos.side === 0;
    const hitStop = pos.stop !== 0n && (long ? exit <= pos.stop : exit >= pos.stop);
    const hitTp = pos.tp !== 0n && (long ? exit >= pos.tp : exit <= pos.tp);
    const { abs, neg } = pnlOf(pos.side, pos.notional, pos.entry, exit);
    const fee = feeOf(pos.notional);
    const equity = pos.margin + (neg ? -abs : abs) - fee;
    const liq = equity < (pos.notional * MM_BPS) / 10000n;
    const mode = liq ? 2 : hitStop || hitTp ? 1 : -1;
    if (mode < 0) continue;
    keeperBusy.add(p.id);
    try {
      const c = buildClose({ pos, mode, exit });
      const pr = await prove("close", c.inputs);
      const tx = await nocta.connect(relayer).close(pr.proof, p.id, ...c.args);
      await tx.wait();
      console.log(`keeper: ${["", "stop/tp", "liquidation"][mode]} #${p.id} at ${exit} tx ${tx.hash}`);
    } catch (e) {
      console.error("keeper: close failed", p.id, e.shortMessage || e.message);
      failed.set(p.id, Date.now() + 30_000);
    } finally { keeperBusy.delete(p.id); }
  }
}

// ---------------- relay ----------------
const RELAY = {
  withdraw: (b) => [b.proof, ...b.args],
  open: (b) => [b.proof, b.args],
  close: (b) => [b.proof, ...b.args],
};
let relayQueue = Promise.resolve();
async function relay(body) {
  if (!relayer) throw new Error("relay is off");
  const build = RELAY[body.kind];
  if (!build) throw new Error("unknown kind");
  const args = build(body);
  const c = nocta.connect(relayer);
  if (body.kind === "close" && Number(body.args[1]) !== 0) throw new Error("only owner closes go through the relay");
  await c[body.kind].staticCall(...args); // revert reason comes back before we pay gas
  const run = relayQueue.then(async () => { const tx = await c[body.kind](...args); return tx; });
  relayQueue = run.catch(() => {});
  const tx = await run;
  const rc = await tx.wait();
  const events = [];
  for (const l of rc.logs) {
    try { const e = nocta.interface.parseLog(l); if (e) events.push({ name: e.name, args: Object.fromEntries(e.fragment.inputs.map((x, i) => [x.name, e.args[i]])) }); } catch {}
  }
  return { hash: tx.hash, status: rc.status, events };
}

// ---------------- candles (1 minute, from the oracle) ----------------
const CANDLES = join(DATA, "candles.json");
const C = existsSync(CANDLES) ? JSON.parse(readFileSync(CANDLES, "utf8")) : {};
function recordPrices() {
  const t = Math.floor(Date.now() / 60000) * 60;
  for (const m of chain.markets) {
    if (!m.price) continue;
    const v = Number(m.price) / 1e8, arr = (C[m.id] ||= []), last = arr[arr.length - 1];
    if (last && last[0] === t) { last[2] = Math.max(last[2], v); last[3] = Math.min(last[3], v); last[4] = v; }
    else arr.push([t, last ? last[4] : v, Math.max(v, last ? last[4] : v), Math.min(v, last ? last[4] : v), v]);
    if (arr.length > 1440 * 3) arr.splice(0, arr.length - 1440 * 3);
  }
  writeFileSync(CANDLES, JSON.stringify(C));
}

// ---------------- http ----------------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".wasm": "application/wasm", ".woff2": "font/woff2", ".ico": "image/x-icon", ".gz": "application/gzip" };
const json = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj, (_, v) => (typeof v === "bigint" ? v.toString() : v))); };
const readBody = (req) => new Promise((ok, bad) => { let s = ""; req.on("data", (d) => { s += d; if (s.length > 2e6) req.destroy(); }); req.on("end", () => { try { ok(JSON.parse(s || "{}")); } catch (e) { bad(e); } }); });

const PAGES = { "/": "index.html", "/trade": "trade.html", "/docs": "docs.html", "/stats": "stats.html" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/api/config") return json(res, 200, {
      address: env.NOCTA_ADDRESS || null, chainId: chain.chainId, keeper: chain.keeper, markets: chain.markets,
      usdg: env.USDG_ADDRESS || null, relay: relayer ? relayer.address : null, token: env.TOKEN_CA || null, x: env.X_URL || null,
      feeBps: 8, maxLev: 10, mmBps: 500, minMargin: "10000", depositCap: "500000000",
    });
    if (p === "/api/sync") { const from = Math.max(0, Number(url.searchParams.get("from") || 0)); return json(res, 200, { from, leaves: S.leaves.slice(from, from + 5000), total: S.leaves.length, block: S.block - 1 }); }
    if (p === "/api/spent") { const set = new Set(S.spent); return json(res, 200, Object.fromEntries((url.searchParams.get("nf") || "").split(",").filter(Boolean).map((n) => [n, set.has(BigInt(n).toString())]))); }
    if (p === "/api/position") { const x = S.positions[url.searchParams.get("id")]; return x ? json(res, 200, { ...x, encR: undefined, ct: undefined }) : json(res, 404, { error: "no such position" }); }
    if (p === "/api/candles") return json(res, 200, C[url.searchParams.get("market") || "0"] || []);
    if (p === "/api/tape") return json(res, 200, S.tape.slice(-100).reverse());
    if (p === "/api/stats") {
      const open = Object.values(S.positions).filter((x) => x.open);
      return json(res, 200, { house: chain.house, reserved: chain.reserved, volume: chain.volume, fees: chain.fees, notes: S.leaves.length, nullifiers: S.spent.length,
        positions: Object.keys(S.positions).length, open: open.length, openInterest: open.reduce((s, x) => s + BigInt(x.notional), 0n).toString(), proofs: S.proofs, deposits: S.deposits, withdrawals: S.withdrawals });
    }
    if (p === "/api/health") return json(res, 200, { ok: true, indexed: S.block - 1, head: chain.head, lag: chain.head - (S.block - 1), relay: !!relayer, keeper: keeperSk != null });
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
  } catch (e) { json(res, 500, { error: e.message }); }
}).listen(PORT, () => console.log(`nocta node on :${PORT}${nocta ? "" : " (no chain configured)"}`));

// ---------------- loops ----------------
if (nocta) {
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
