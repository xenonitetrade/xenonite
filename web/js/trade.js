import { BrowserProvider, Contract, keccak256, getAddress } from "ethers";
import * as Z from "/zk/prover.js";
import { init as initProducts } from "/js/products.js?v=1";
const { F } = Z;

const $ = (s) => document.querySelector(s);
const USD = 1_000_000n, PX = 100_000_000n;
const fmtUsd = (v, d = 2) => (Number(v) / 1e6).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtPx = (v) => { const n = Number(v) / 1e8; return n.toLocaleString("en-US", { minimumFractionDigits: n < 10 ? 4 : 2, maximumFractionDigits: n < 10 ? 4 : 2 }); };
const toUnits = (s, unit) => { s = String(s || "").trim(); if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null; const [a, b = ""] = s.split("."); const dec = unit === USD ? 6 : 8; return BigInt(a || 0) * unit + BigInt((b + "0".repeat(dec)).slice(0, dec)); };
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const POOL_ABI = ["function deposit(uint256 inner, uint256 amount)", "function depositCap() view returns (uint256)"];
const ERC20_ABI = ["function approve(address,uint256) returns (bool)", "function allowance(address,address) view returns (uint256)", "function balanceOf(address) view returns (uint256)"];

let cfg = null, stats = null, mkt = 0, side = 0;
let provider = null, signer = null, account = null;
let sk = null, pk = null, store = null;
const tree = new Z.Tree();

// ---------------- local vault (notes + positions), per wallet + key ----------------
const KEY = () => `xenonite:v1:${cfg.chainId}:${cfg.address}:${account}`;
const ser = (o) => JSON.stringify(o, (_, v) => (typeof v === "bigint" ? "n:" + v.toString() : v));
const de = (s) => JSON.parse(s, (_, v) => (typeof v === "string" && v.startsWith("n:") ? BigInt(v.slice(2)) : v));
function loadStore() { try { store = de(localStorage.getItem(KEY()) || "null"); } catch { store = null; } store ||= { notes: [], positions: [] }; store.positions ??= []; }
function saveStore() { try { localStorage.setItem(KEY(), ser(store)); } catch {} }
// ---------------- backup: the whole vault, encrypted with a key only this wallet's signature can rebuild ----------------
async function backupKey() {
  const raw = new TextEncoder().encode(`xenonite-backup:${cfg.chainId}:${cfg.address}:${sk.toString(16)}`);
  return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function exportBackup() {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await backupKey(), new TextEncoder().encode(ser(store))));
  const file = { xenonite: "backup", v: 1, chainId: cfg.chainId, pool: cfg.address, account, made: new Date().toISOString(), iv: b64(iv), data: b64(data) };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: "application/json" }));
  a.download = `xenonite-backup-${account.slice(2, 8).toLowerCase()}-${new Date().toISOString().slice(0, 10)}.json`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  store.backedUp = store.notes.length + store.positions.length; saveStore(); renderStack();
}
function mergeStore(into, from) {
  const byKey = (arr, k) => new Map(arr.map((x) => [k(x), x]));
  const notes = byKey(into.notes, (n) => n.salt.toString());
  for (const n of from.notes || []) { const o = notes.get(n.salt.toString()); if (!o) into.notes.push(n); else if (n.spent) o.spent = true; }
  const pos = byKey(into.positions, (p) => String(p.id));
  for (const p of from.positions || []) { const o = pos.get(String(p.id)); if (!o) into.positions.push(p); else if (!p.open && o.open) Object.assign(o, p); }
  for (const k of ["options", "loans", "votes", "registrations"]) {
    into[k] ??= []; const seen = new Set(into[k].map((x) => ser(x)));
    for (const x of from[k] || []) if (!seen.has(ser(x))) into[k].push(x);
  }
  if (!into.cross && from.cross) into.cross = from.cross;
}
async function importBackup(fileObj) {
  const f = JSON.parse(await fileObj.text());
  if (f.xenonite !== "backup") throw new Error("That file is not a XENONITE backup");
  if (f.chainId !== cfg.chainId || f.pool.toLowerCase() !== cfg.address.toLowerCase()) throw new Error("This backup belongs to another network or pool");
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(f.iv) }, await backupKey(), unb64(f.data)); }
  catch { throw new Error(`This backup was made by another wallet (${short(f.account)}). Connect that wallet and unlock first.`); }
  const before = store.notes.length + store.positions.length;
  mergeStore(store, de(new TextDecoder().decode(plain)));
  await syncTree(); await refreshSpent(); await refreshPositions(); saveStore(); renderAll(); P?.render();
  const added = store.notes.length + store.positions.length - before;
  alert(added ? `Restored ${added} note${added === 1 ? "" : "s"} and positions from the backup.` : "Nothing new in this backup: everything is already here.");
}
const liveNotes = () => store.notes.filter((n) => !n.spent && n.amount > 0n && tree.indexOf(F.note(n.amount, pk, n.salt)) >= 0);
const balance = () => liveNotes().reduce((s, n) => s + n.amount, 0n);

// ---------------- chain data ----------------
async function getJSON(u, o) { const r = await fetch(u, o); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText); return j; }
async function syncTree() {
  for (;;) {
    const j = await getJSON(`/api/sync?from=${tree.size}`);
    for (const l of j.leaves) tree.insert(BigInt(l));
    if (tree.size >= j.total || !j.leaves.length) break;
  }
}
async function refreshSpent() {
  const mine = store.notes.filter((n) => !n.spent);
  if (!mine.length) return;
  const nfs = mine.map((n) => F.nullifier(sk, F.note(n.amount, pk, n.salt)).toString());
  const r = await getJSON(`/api/spent?nf=${nfs.join(",")}`);
  mine.forEach((n, i) => { if (r[nfs[i]]) n.spent = true; });
}
async function refreshPositions() {
  for (const p of store.positions.filter((x) => x.open)) {
    try {
      const q = await getJSON(`/api/position?id=${p.id}`);
      if (!q.open) {
        p.open = false; p.mode = q.mode; p.exit = BigInt(q.exit);
        // the payout note is derived from the position salt, so a keeper close still lands with us
        const c = Z.buildClose({ pos: p, mode: q.mode === 2 ? 2 : 1, exit: BigInt(q.exit) === 0n ? 1n : BigInt(q.exit) });
        if (!store.notes.some((n) => n.salt === c.payout.salt)) store.notes.push({ amount: c.payout.amount, salt: c.payout.salt, from: "close #" + p.id });
      }
    } catch {}
  }
}

// ---------------- render ----------------
function renderMarkets() {
  $("#mcount").textContent = cfg.markets.length;
  $("#markets").innerHTML = cfg.markets.map((m) => `<button class="mk${m.id === mkt ? " on" : ""}" data-m="${m.id}"><b>${esc(m.symbol)}</b><span>${m.price ? fmtPx(m.price) : "—"}</span><small>${m.live ? "perp · 10x" : "paused"}</small></button>`).join("");
}
function market() { return cfg.markets.find((m) => m.id === mkt) || cfg.markets[0]; }
function renderQuote() {
  const m = market(); if (!m) return;
  $("#sym").firstChild.textContent = m.symbol;
  $("#symsub").textContent = "-PERP";
  $("#px").textContent = m.price ? fmtPx(m.price) : "—";
  if (stats) { $("#oi").textContent = fmtUsd(stats.openInterest, 0) + " USDG"; $("#house").textContent = fmtUsd(BigInt(stats.house) - BigInt(stats.reserved), 0) + " free"; }
  renderOrder();
}
function orderNumbers() {
  const m = market(), margin = toUnits($("#margin").value, USD), lev = BigInt($("#lev").value);
  if (!m?.price || margin == null) return null;
  const notional = margin * lev, price = BigInt(m.price), fee = F.feeOf(notional);
  const maint = (notional * 500n) / 10000n;
  // equity = margin - |move| * notional / entry - fee = maint  ->  move = (margin - fee - maint) * entry / notional
  const move = margin > fee + maint ? ((margin - fee - maint) * price) / notional : 0n;
  const liq = side === 0 ? price - move : price + move;
  return { m, margin, lev, notional, price, fee, liq };
}
function renderOrder() {
  $("#levv").textContent = $("#lev").value + "x";
  const o = orderNumbers();
  $("#size").textContent = o ? fmtUsd(o.notional) + " USDG" : "—";
  $("#entry").textContent = o ? fmtPx(o.price) : "—";
  $("#liq").textContent = o ? fmtPx(o.liq) : "—";
  $("#fee").textContent = o ? fmtUsd(o.fee, 4) + " USDG" : "—";
  const go = $("#go");
  go.className = "go" + (side ? " s" : "");
  if (!account) { go.textContent = "Connect to trade"; go.disabled = false; return; }
  if (!sk) { go.textContent = "Unlock hidden stack"; go.disabled = false; return; }
  if (!o) { go.textContent = "Enter margin"; go.disabled = true; return; }
  if (o.margin < 10_000n) { go.textContent = "Minimum margin 0.01"; go.disabled = true; return; }
  if (balance() < o.margin + o.fee) { go.textContent = "Deposit USDG first"; go.disabled = false; return; }
  go.textContent = `Prove & ${side ? "short" : "long"} ${o.m.symbol}`; go.disabled = false;
}
function renderStack() {
  const on = !!sk;
  ["#dep", "#wd", "#mg", "#bk", "#rs"].forEach((s) => ($(s).disabled = !on));
  const unsaved = on && store.notes.length + store.positions.length > (store.backedUp || 0) && liveNotes().length > 0;
  $("#bkwarn").hidden = !unsaved;
  const bal = $("#bal");
  if (!on) { bal.className = "rd locked"; bal.textContent = "000.00"; $("#balsub").textContent = account ? "Sign once to derive your spend key" : "Connect a wallet"; $("#notes").innerHTML = ""; return; }
  const notes = liveNotes();
  bal.className = "rd open"; bal.textContent = fmtUsd(balance());
  $("#balsub").textContent = `${notes.length} note${notes.length === 1 ? "" : "s"} · only you can see this`;
  $("#mg").disabled = notes.length < 2;
  $("#notes").innerHTML = notes.slice(0, 6).map((n) => `<div><span>note #${tree.indexOf(F.note(n.amount, pk, n.salt))}${n.from ? " · " + esc(n.from) : ""}</span><span>${fmtUsd(n.amount)}</span></div>`).join("");
}
function renderPositions() {
  const el = $("#tabPos");
  if (!sk) { el.innerHTML = `<p class="nil">Unlock to see your positions. They exist on chain only as commitments.</p>`; return; }
  const rows = store.positions.slice().reverse();
  if (!rows.length) { el.innerHTML = `<p class="nil">No positions yet.</p>`; return; }
  el.innerHTML = `<table><thead><tr><th>#</th><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>Margin</th><th>PnL</th><th>Stop / TP</th><th></th></tr></thead><tbody>${rows.map((p) => {
    const m = cfg.markets.find((x) => x.id === p.market);
    const mark = p.open ? (m?.price ? BigInt(m.price) : p.entry) : p.exit;
    const { abs, neg } = F.pnlOf(p.side, p.notional, p.entry, mark);
    const status = p.open ? `<button class="xbtn" data-close="${p.id}">Close</button>` : `<span class="chip">${["closed", "stop / tp", "liquidated"][p.mode] || "closed"}</span>`;
    return `<tr><td>${p.id}</td><td>${esc(m?.symbol || p.market)}</td><td class="side ${p.side ? "dn" : "up"}">${p.side ? "Short" : "Long"}</td><td>${fmtUsd(p.notional)}</td><td>${fmtPx(p.entry)}</td><td>${fmtPx(mark)}</td><td><span class="rd open">${fmtUsd(p.margin)}</span></td><td class="${neg ? "dn" : "up"}">${neg ? "−" : "+"}${fmtUsd(abs)}</td><td>${p.stop ? fmtPx(p.stop) : "—"} / ${p.tp ? fmtPx(p.tp) : "—"}</td><td>${status}</td></tr>`;
  }).join("")}</tbody></table>`;
}
async function renderTape() {
  const t = await getJSON("/api/tape").catch(() => []);
  $("#tabTape").innerHTML = t.length ? `<table><thead><tr><th>Event</th><th>#</th><th>Market</th><th>Side</th><th>Size</th><th>Price</th><th>Margin</th><th>Tx</th></tr></thead><tbody>${t.map((e) => {
    const m = cfg.markets.find((x) => x.id === e.market);
    return `<tr><td>${e.kind}</td><td>${e.id}</td><td>${esc(m?.symbol ?? "")}</td><td class="side ${e.side ? "dn" : "up"}">${e.side == null ? "" : e.side ? "Short" : "Long"}</td><td>${e.notional ? fmtUsd(e.notional) : ""}</td><td>${fmtPx(e.price)}</td><td><span class="rd">00.00</span></td><td class="mut">${short(e.tx)}</td></tr>`;
  }).join("")}</tbody></table>` : `<p class="nil">Nothing on the tape yet.</p>`;
}
function renderAll() { renderMarkets(); renderQuote(); renderStack(); renderPositions(); }

// ---------------- chart ----------------
async function drawChart() {
  const c = $("#chart"), d = await getJSON(`/api/candles?market=${mkt}`).catch(() => []);
  const r = c.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  c.width = r.width * dpr; c.height = r.height * dpr;
  const g = c.getContext("2d"); g.scale(dpr, dpr); g.clearRect(0, 0, r.width, r.height);
  $("#chartEmpty").hidden = d.length > 1;
  if (d.length < 2) return;
  const data = d.slice(-Math.floor((r.width - 70) / 7));
  const hi = Math.max(...data.map((x) => x[2])), lo = Math.min(...data.map((x) => x[3])), pad = (hi - lo) * 0.12 || hi * 0.002;
  const y = (v) => 16 + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (r.height - 40), w = (r.width - 70) / data.length;
  g.font = "11px Geist Mono, monospace"; g.fillStyle = "#6c6c68"; g.strokeStyle = "rgba(255,255,255,.05)";
  for (let i = 0; i <= 4; i++) { const v = lo - pad + ((hi - lo + 2 * pad) * i) / 4, yy = y(v); g.beginPath(); g.moveTo(0, yy); g.lineTo(r.width - 64, yy); g.stroke(); g.fillText(v.toFixed(v < 10 ? 4 : 2), r.width - 60, yy + 4); }
  data.forEach((k, i) => {
    const x = i * w + w / 2, up = k[4] >= k[1];
    g.strokeStyle = g.fillStyle = up ? "#6fd3a8" : "#f07f6e";
    g.beginPath(); g.moveTo(x, y(k[2])); g.lineTo(x, y(k[3])); g.stroke();
    const t = y(Math.max(k[1], k[4])), b = y(Math.min(k[1], k[4]));
    g.fillRect(x - Math.max(1, w * 0.32), t, Math.max(2, w * 0.64), Math.max(1, b - t));
  });
}

// ---------------- proof progress ----------------
const STEPS = ["Build witness", "Prove in this browser", "Relay to chain", "Confirmed"];
function prog(title, at, msg = "", bad = false) {
  $("#prog").classList.add("on"); $("#progT").textContent = title;
  $("#progL").innerHTML = STEPS.map((s, i) => `<li class="${i < at ? "ok" : i === at ? (bad ? "bad" : at === STEPS.length - 1 ? "ok" : "now") : ""}">${s}</li>`).join("");
  $("#progP").textContent = msg;
  if (at === STEPS.length - 1 || bad) setTimeout(() => $("#prog").classList.remove("on"), bad ? 9000 : 4000);
}
async function proveAndRelay(title, circuit, built, kind, body) {
  const t = performance.now();
  try {
    prog(title, 0);
    const p = await Z.prove(circuit, built.inputs, (s) => s === "proving" && prog(title, 1, "UltraHonk, your keys never leave this tab"));
    prog(title, 2, `proof ${((performance.now() - t) / 1000).toFixed(1)}s · ${(p.proof.length - 2) / 2} bytes`);
    const r = await getJSON("/api/relay", { method: "POST", headers: { "content-type": "application/json" }, body: ser({ kind, proof: p.proof, ...body }).replace(/"n:(\d+)"/g, '"$1"') });
    prog(title, 3, "tx " + short(r.hash));
    return r;
  } catch (e) { prog(title, 2, e.message.slice(0, 200), true); throw e; }
}

// ---------------- note selection ----------------
function pick(amount) {
  const ns = liveNotes().sort((a, b) => (b.amount > a.amount ? 1 : -1));
  for (const n of ns) if (n.amount >= amount) return [ns.filter((x) => x.amount >= amount).pop()];
  if (ns.length >= 2 && ns[0].amount + ns[1].amount >= amount) return [ns[0], ns[1]];
  throw new Error(ns.length > 2 ? "Merge your notes first: one trade can use two notes" : "Not enough shielded USDG");
}
const spendNotes = (notes) => notes.forEach((n) => { const s = store.notes.find((x) => x.salt === n.salt); if (s) s.spent = true; });

// ---------------- actions ----------------
async function connect() {
  if (!window.ethereum) { alert("No wallet found. Install a browser wallet to trade."); return; }
  provider = new BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  const net = await provider.getNetwork();
  if (cfg.chainId && Number(net.chainId) !== cfg.chainId) {
    try { await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + cfg.chainId.toString(16) }] }); provider = new BrowserProvider(window.ethereum); }
    catch { alert(`Switch your wallet to chain ${cfg.chainId}`); return; }
  }
  signer = await provider.getSigner(); account = getAddress(await signer.getAddress());
  $("#connect").textContent = short(account); $("#unlock").hidden = !!sk;
  loadStore(); renderAll();
}
async function unlock() {
  if (!signer) return connect();
  const msg = `XENONITE spend key\n\nSigning this derives the private key for your XENONITE hidden stack on chain ${cfg.chainId}.\nIt sends no transaction and costs nothing. Only sign it on the XENONITE site.`;
  const sig = await signer.signMessage(msg);
  sk = F.mod(BigInt(keccak256(sig))); pk = F.pubkey(sk);
  $("#unlock").hidden = true;
  loadStore();
  await syncTree(); await refreshSpent(); await refreshPositions(); saveStore();
  renderAll(); Z.warm();
}
async function deposit(amount) {
  const room = depositRoom();
  if (amount > room.max) throw new Error(`Too much for one deposit: ${room.line}`);
  const usdg = new Contract(cfg.usdg, ERC20_ABI, signer), n = new Contract(cfg.address, POOL_ABI, signer);
  prog("Deposit", 2, "approve USDG in your wallet");
  if ((await usdg.allowance(account, cfg.address)) < amount) await (await usdg.approve(cfg.address, amount)).wait();
  const salt = F.randField();
  store.notes.push({ amount, salt, from: "deposit" }); saveStore();
  prog("Deposit", 2, "confirm the deposit in your wallet");
  const tx = await n.deposit(F.noteInner(pk, salt), amount);
  await tx.wait();
  prog("Deposit", 3, "tx " + short(tx.hash));
}
async function withdraw(amount, to) {
  await syncTree();
  const notes = pick(amount);
  const b = Z.buildWithdraw({ sk, notes, tree, recipient: to, amount });
  await proveAndRelay("Withdraw", "withdraw", b, "withdraw", { args: b.args });
  spendNotes(notes); store.notes.push({ ...b.change, from: "change" }); saveStore();
}
async function merge() {
  await syncTree();
  const ns = liveNotes().sort((a, b) => (b.amount > a.amount ? 1 : -1)).slice(0, 2);
  const b = Z.buildWithdraw({ sk, notes: ns, tree, recipient: account, amount: 0n });
  await proveAndRelay("Merge notes", "withdraw", b, "withdraw", { args: b.args });
  spendNotes(ns); store.notes.push({ ...b.change, from: "merge" }); saveStore();
}
async function openPosition() {
  const o = orderNumbers(); if (!o) return;
  await syncTree();
  const notes = pick(o.margin + o.fee);
  const limit = side === 0 ? (o.price * 1005n) / 1000n : (o.price * 995n) / 1000n;
  const stop = toUnits($("#stop").value, PX) || 0n, tp = toUnits($("#tp").value, PX) || 0n;
  const b = Z.buildOpen({ sk, notes, tree, market: o.m.id, side, notional: o.notional, margin: o.margin, limit, stop, tp, keeper: { x: BigInt(cfg.keeper.x), y: BigInt(cfg.keeper.y) } });
  let r;
  if ($("#rfq").checked) {
    const q = await getJSON(`/api/rfq?market=${o.m.id}&side=${side}&notional=${o.notional}`);
    const b2 = Z.buildOpen({ sk, notes, tree, market: o.m.id, side, notional: o.notional, margin: o.margin, limit: BigInt(q.price), stop, tp, keeper: { x: BigInt(cfg.keeper.x), y: BigInt(cfg.keeper.y) } });
    Object.assign(b, b2);
    r = await proveAndRelay(`Dark RFQ ${side ? "sell" : "buy"} ${o.m.symbol} @ ${fmtPx(q.price)}`, "open", b, "openRfq", { args: b.args, quote: { price: q.price, expiry: q.expiry, sig: q.sig } });
  } else r = await proveAndRelay(`${side ? "Short" : "Long"} ${o.m.symbol}`, "open", b, "open", { args: b.args });
  const ev = r.events.find((e) => e.name === "Opened");
  spendNotes(notes); store.notes.push({ ...b.change, from: "change" });
  if (ev) {
    const entry = BigInt(ev.args.entry);
    const commit = F.posCommit(F.posInner(b.position.margin, pk, b.position.posSalt, b.position.stop, b.position.tp), BigInt(o.m.id), BigInt(side), o.notional, entry);
    store.positions.push({ ...b.position, id: Number(ev.args.id), entry, commit, open: true });
  }
  saveStore();
}
async function closePosition(id) {
  const p = store.positions.find((x) => x.id === id);
  const m = cfg.markets.find((x) => x.id === p.market);
  const exit = BigInt((await getJSON("/api/config")).markets.find((x) => x.id === p.market).price);
  const c = Z.buildClose({ pos: p, mode: 0, exit, sk });
  await proveAndRelay(`Close ${m.symbol} #${id}`, "close", c, "close", { args: [id, ...c.args].map((x) => (typeof x === "boolean" ? x : x.toString())) });
  p.open = false; p.mode = 0; p.exit = exit;
  store.notes.push({ amount: c.payout.amount, salt: c.payout.salt, from: "close #" + id }); saveStore();
}

// ---------------- modal ----------------
function ask(title, text, { to = false, max, noAmount = false } = {}) {
  return new Promise((ok) => {
    $("#mT").textContent = title; $("#mP").textContent = text; $("#mIn").value = max ? (Number(max) / 1e6).toString() : "";
    $("#mToWrap").hidden = !to; $("#mTo").value = account || ""; $("#mAmtWrap").hidden = noAmount;
    $("#modal").classList.add("on"); $("#mIn").focus();
    const done = (v) => { $("#modal").classList.remove("on"); $("#mOk").onclick = $("#mNo").onclick = null; ok(v); };
    $("#mNo").onclick = () => done(null);
    $("#mOk").onclick = () => { const a = noAmount ? 0n : toUnits($("#mIn").value, USD); if (!noAmount && !a) return; done({ amount: a, to: $("#mTo").value.trim() }); };
  });
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { console.error(e); if (!$("#prog").classList.contains("on")) alert(e.shortMessage || e.message); } finally { if (sk) { await syncTree().catch(() => {}); await refreshSpent().catch(() => {}); saveStore(); } renderAll(); P?.render(); } };

// ---------------- wire up ----------------
$("#connect").onclick = guard(connect);
$("#unlock").onclick = guard(unlock);
$("#markets").onclick = (e) => { const b = e.target.closest("[data-m]"); if (!b) return; mkt = Number(b.dataset.m); renderMarkets(); renderQuote(); drawChart(); };
$("#sLong").onclick = () => { side = 0; $("#sLong").classList.add("on"); $("#sShort").classList.remove("on"); renderOrder(); };
$("#sShort").onclick = () => { side = 1; $("#sShort").classList.add("on"); $("#sLong").classList.remove("on"); renderOrder(); };
["#margin", "#lev", "#stop", "#tp"].forEach((s) => $(s).addEventListener("input", renderOrder));
$("#go").onclick = guard(async () => {
  if (!account) return connect();
  if (!sk) return unlock();
  const o = orderNumbers();
  if (o && balance() < o.margin + o.fee) { const a = await ask("Deposit USDG", "Deposits are public. Everything after the deposit is a proof.", { max: o.margin + o.fee + USD }); if (a) await deposit(a.amount); return; }
  await openPosition();
});
function depositRoom() {
  const per = BigInt(cfg.depositCap), tvl = BigInt(cfg.tvlCap || 0);
  if (!tvl) return { max: per, line: `Up to ${fmtUsd(per, 0)} USDG per deposit.` };
  const left = tvl > BigInt(cfg.userFunds || 0) ? tvl - BigInt(cfg.userFunds || 0) : 0n;
  return { max: left < per ? left : per, line: `Up to ${fmtUsd(per, 0)} USDG per deposit; ${fmtUsd(left, 0)} of the ${fmtUsd(tvl, 0)} USDG launch cap is left.` };
}
$("#dep").onclick = guard(async () => {
  const r = depositRoom();
  if (r.max === 0n) throw new Error("The pool is at its launch cap. The Council raises it as the protocol proves itself.");
  const a = await ask("Deposit USDG", `${r.line} The amount is public; what you do with it next is not.`); if (a) await deposit(a.amount);
});
$("#wd").onclick = guard(async () => { const a = await ask("Withdraw", "Proved in your browser and sent by the relay, so the withdrawal does not link to your deposit wallet. Any address works.", { to: true, max: balance() }); if (a) await withdraw(a.amount, getAddress(a.to)); });
$("#mg").onclick = guard(merge);
$("#bk").onclick = guard(exportBackup);
$("#rs").onclick = () => $("#rsfile").click();
$("#rsfile").onchange = guard(async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) await importBackup(f); });
$("#tabPos").onclick = (e) => { const b = e.target.closest("[data-close]"); if (b) guard(closePosition)(Number(b.dataset.close)); };
const TABS = { pos: "#tabPos", cross: "#tabCross", opt: "#tabOpt", loan: "#tabLoan", show: "#tabShow", gov: "#tabGov", tape: "#tabTape" };
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  for (const [k, sel] of Object.entries(TABS)) $(sel).hidden = b.dataset.tab !== k;
  if (b.dataset.tab === "tape") renderTape(); else P?.render();
}));

// ---------------- the other products ----------------
const P = initProducts({
  $, F, Z, fmtUsd, fmtPx, esc, toUnits, getJSON, syncTree, proveAndRelay, prog, pick, spendNotes, liveNotes, ask, guard,
  cfg: () => cfg, store: () => store, save: saveStore, sk: () => sk, pk: () => pk, tree: () => tree, mkt: () => mkt,
  account: () => account, signer: () => signer,
  ready: () => { if (!account) { connect(); return false; } if (!sk) { unlock(); return false; } return true; },
});

async function tick() {
  try {
    [cfg, stats] = await Promise.all([getJSON("/api/config"), getJSON("/api/stats")]);
    const h = await getJSON("/api/health");
    $("#net").className = "net" + (h.lag < 30 ? " ok" : ""); $("#net span").textContent = cfg.chainId === 4663 ? "Robinhood Chain" : `chain ${cfg.chainId}`;
    if (sk) { await syncTree(); await refreshSpent(); await refreshPositions(); saveStore(); }
    renderAll(); P.render();
  } catch (e) { console.error(e); $("#net span").textContent = "node offline"; }
}
await tick();
drawChart();
setInterval(tick, 8000);
setInterval(drawChart, 30000);
addEventListener("resize", drawChart);
