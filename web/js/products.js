// Cross margin, options, credit, swap, Edge Cards and secret ballots for the terminal.
// Everything private is proved in this tab and sent through the relay; public steps (borrowing
// against ETH, selling a token in, staking to vote) are signed by the wallet.
import { Contract, AbiCoder, keccak256, getAddress } from "ethers";

const ERC20 = ["function approve(address,uint256) returns (bool)", "function allowance(address,address) view returns (uint256)", "function balanceOf(address) view returns (uint256)"];
const CREDIT = ["function borrow(uint256 inner, uint256 tag, uint64 debt) payable returns (uint256)", "event Borrowed(uint256 indexed id, uint256 eth, uint256 debt, uint256 noteIndex)"];
const SWAP = ["function swapIn(address token, uint256 amountIn, uint256 minOut, uint256 inner) returns (uint256)", "event SwappedIn(address indexed token, uint256 amountIn, uint256 usdgOut, uint256 noteIndex)"];
const BALLOT = ["function register(uint256 pk, uint256 amount)", "function propose(string text, uint64 end) returns (uint256)"];
const P = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
const USD = 1_000_000n;

export function init(X) {
  const { $, F, Z } = X;
  const fmtUsd = X.fmtUsd, fmtPx = X.fmtPx, esc = X.esc;
  const keeper = () => ({ x: BigInt(X.cfg().keeper.x), y: BigInt(X.cfg().keeper.y) });
  const A = () => X.cfg().addresses;
  const st = () => { const s = X.store(); s.cross ??= null; s.options ??= []; s.loans ??= []; s.votes ??= []; s.registrations ??= []; return s; };
  const px = (id) => BigInt(X.cfg().markets.find((m) => m.id === id)?.price || 0);
  const sym = (id) => X.cfg().markets.find((m) => m.id === id)?.symbol ?? id;
  const neg = (s) => ({ abs: s.abs, neg: s.abs === 0n ? false : !s.neg });
  const largest = () => X.liveNotes().sort((a, b) => (b.amount > a.amount ? 1 : -1))[0];

  // ======================= product switcher =======================
  let product = "perps";
  document.querySelectorAll(".ptabs button").forEach((b) => (b.onclick = () => {
    product = b.dataset.p;
    document.querySelectorAll(".ptabs button").forEach((x) => x.classList.toggle("on", x === b));
    document.querySelectorAll(".prod").forEach((p) => (p.hidden = p.id !== "p-" + product));
    render();
  }));

  // ======================= cross margin =======================
  async function crossState() {
    const c = st().cross; if (!c) return null;
    const a = await X.getJSON(`/api/account?id=${c.id}`).catch(() => null);
    if (!a) return null;
    if (!a.live) { st().cross = null; X.save(); return null; }
    return { ...c, legs: Object.entries(a.legs || {}).map(([i, l]) => ({ i: Number(i), ...l })).filter((l) => l.open), marks: a.marks };
  }
  async function crossUpdate({ op, leg = 0, market = 0, side = 0, notional = 0n, deposit = 0n, withdraw = 0n }) {
    await X.syncTree();
    const s = await crossState(), acc = s ? { collateral: s.collateral, salt: s.salt } : null;
    const marks = s?.marks ? { uAbs: BigInt(s.marks.uAbs), uNeg: s.marks.uNeg, notionalSum: BigInt(s.marks.notionalSum) } : { uAbs: 0n, uNeg: false, notionalSum: 0n };
    let delta = { abs: 0n, neg: false }, unreal = { abs: marks.uAbs, neg: marks.uNeg }, sum = marks.notionalSum;
    if (op === 1) { delta = { abs: F.feeOf(notional), neg: true }; sum += notional; }
    if (op === 2) {
      const l = s.legs.find((x) => x.i === leg);
      const realized = F.pnlOf(l.side, BigInt(l.notional), BigInt(l.entry), px(l.market));
      delta = F.sadd(realized, { abs: F.feeOf(BigInt(l.notional)), neg: true });
      unreal = F.sadd(unreal, neg(realized)); sum -= BigInt(l.notional);
      market = l.market; side = l.side;
    }
    const n = deposit > 0n ? largest() : null;
    if (deposit > 0n && (!n || n.amount < deposit)) throw new Error("Top-ups come from one note: merge notes or deposit first");
    const b = Z.Px.buildCross({ sk: X.sk(), tree: X.tree(), acc, oldInner: s ? BigInt((await X.getJSON(`/api/account?id=${s.id}`)).inner) : 0n, note: n, deposit, withdraw, delta, unreal, req: (sum * 1000n) / 10000n, keeper: keeper() });
    const title = op === 1 ? `Cross: ${side ? "short" : "long"} ${sym(market)}` : op === 2 ? `Cross: close ${sym(market)}` : withdraw ? "Cross: withdraw" : "Cross: top up";
    const r = await X.proveAndRelay(title, "cross", b, "cross", { args: { id: s ? BigInt(s.id) : 2n ** 256n - 1n, op, leg, market, side, notional, ...b.args } });
    const ev = r.events.find((e) => e.name === "AccountUpdated");
    if (n) X.spendNotes([n]);
    if (n) st().notes.push({ ...b.change, from: "change" });
    if (withdraw > 0n) st().notes.push({ ...b.payout, from: "cross withdraw" });
    st().cross = { id: Number(ev.args.id), ...b.account };
    X.save();
  }
  $("#xGo").onclick = X.guard(async () => {
    if (!X.ready()) return;
    const notional = X.toUnits($("#xSize").value, USD); if (!notional) throw new Error("Enter a size");
    const s = await crossState();
    const free = s ? [0, 1, 2, 3].find((i) => !s.legs.some((l) => l.i === i)) : 0;
    if (free == null) throw new Error("All four legs are in use");
    const deposit = s ? X.toUnits($("#xDep").value, USD) || 0n : X.toUnits($("#xDep").value, USD) || 0n;
    if (!s && deposit === 0n) throw new Error("A new account needs collateral");
    await crossUpdate({ op: 1, leg: free, market: X.mkt(), side: xSide, notional, deposit });
  });
  $("#xTop").onclick = X.guard(async () => { const a = await X.ask("Top up collateral", "Moves hidden USDG from one of your notes into the account. Nothing about the amount is public."); if (a) await crossUpdate({ op: 0, deposit: a.amount }); });
  $("#xOut").onclick = X.guard(async () => { const a = await X.ask("Withdraw collateral", "Takes collateral out to a new hidden note, as long as the account keeps 10% margin."); if (a) await crossUpdate({ op: 0, withdraw: a.amount }); });
  let xSide = 0;
  $("#xL").onclick = () => { xSide = 0; $("#xL").classList.add("on"); $("#xS").classList.remove("on"); };
  $("#xS").onclick = () => { xSide = 1; $("#xS").classList.add("on"); $("#xL").classList.remove("on"); };
  $("#tabCross").onclick = (e) => { const b = e.target.closest("[data-xclose]"); if (b) X.guard(() => crossUpdate({ op: 2, leg: Number(b.dataset.xclose) }))(); };

  async function renderCross() {
    const el = $("#tabCross"), info = $("#xInfo");
    if (!X.sk()) { el.innerHTML = `<p class="nil">Unlock to see your cross account.</p>`; info.textContent = "Unlock first"; return; }
    const s = await crossState();
    if (!s) { el.innerHTML = `<p class="nil">No cross account. Open one with collateral and a first leg; up to four legs then share that collateral.</p>`; info.innerHTML = "New account: collateral + first leg"; $("#xDepWrap").hidden = false; return; }
    const u = { abs: BigInt(s.marks.uAbs), neg: s.marks.uNeg }, sum = BigInt(s.marks.notionalSum);
    const eq = u.neg ? s.collateral - u.abs : s.collateral + u.abs;
    const health = sum ? Number((eq * 10000n) / sum) / 100 : null;
    info.innerHTML = `Collateral <span class="rd open">${fmtUsd(s.collateral)}</span> · equity ${fmtUsd(eq)} · ${health == null ? "no legs" : `margin ${health.toFixed(1)}% (liq &lt; 5%)`}`;
    $("#xDepWrap").hidden = false;
    el.innerHTML = s.legs.length ? `<table><thead><tr><th>Leg</th><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>PnL</th><th></th></tr></thead><tbody>${s.legs.map((l) => {
      const p = F.pnlOf(l.side, BigInt(l.notional), BigInt(l.entry), px(l.market));
      return `<tr><td>${l.i + 1}</td><td>${esc(sym(l.market))}</td><td class="side ${l.side ? "dn" : "up"}">${l.side ? "Short" : "Long"}</td><td>${fmtUsd(l.notional)}</td><td>${fmtPx(l.entry)}</td><td>${fmtPx(px(l.market))}</td><td class="${p.neg ? "dn" : "up"}">${p.neg ? "−" : "+"}${fmtUsd(p.abs)}</td><td><button class="xbtn" data-xclose="${l.i}">Close</button></td></tr>`;
    }).join("")}</tbody></table>` : `<p class="nil">Account open, no legs. Add one from the panel.</p>`;
  }

  // ======================= options =======================
  let oKind = 0, oQuote = null;
  $("#oC").onclick = () => { oKind = 0; $("#oC").classList.add("on"); $("#oP").classList.remove("on"); quoteOption(); };
  $("#oP").onclick = () => { oKind = 1; $("#oP").classList.add("on"); $("#oC").classList.remove("on"); quoteOption(); };
  const terms = () => {
    const m = X.mkt(), strike = X.toUnits($("#oK").value, 100_000_000n) || px(m);
    const expiry = BigInt(X.cfg().now + Number($("#oT").value) * 86400), notional = X.toUnits($("#oN").value, USD) || 0n;
    return { market: m, kind: oKind, strike, expiry, notional };
  };
  async function quoteOption() {
    const t = terms(); oQuote = null;
    if (!t.notional || !t.strike) { $("#oPrem").textContent = "—"; return; }
    try {
      const q = await X.getJSON(`/api/quote/option?market=${t.market}&kind=${t.kind}&strike=${t.strike}&expiry=${t.expiry}&notional=${t.notional}`);
      oQuote = { ...t, premium: BigInt(q.premium) };
      $("#oPrem").textContent = fmtUsd(q.premium, 4) + " USDG";
      $("#oMax").textContent = fmtUsd(t.notional) + " USDG";
      $("#oBe").textContent = fmtPx(t.kind === 0 ? t.strike + (t.strike * BigInt(q.premium)) / t.notional : t.strike - (t.strike * BigInt(q.premium)) / t.notional);
    } catch (e) { $("#oPrem").textContent = e.message.slice(0, 60); }
  }
  ["#oK", "#oT", "#oN"].forEach((s) => $(s).addEventListener("input", () => quoteOption()));
  $("#oGo").onclick = X.guard(async () => {
    if (!X.ready()) return;
    await quoteOption(); if (!oQuote) throw new Error("No quote");
    const q = oQuote, premium = (q.premium * 1005n) / 1000n; // 0.5% headroom in case the oracle moves while proving
    await X.syncTree();
    const notes = X.pick(premium);
    const b = Z.Px.buildOptionBuy({ sk: X.sk(), notes, tree: X.tree(), premium, terms: F.optionTerms(BigInt(q.market), BigInt(q.kind), q.strike, q.expiry, q.notional), keeper: keeper() });
    const r = await X.proveAndRelay(`${q.kind ? "Put" : "Call"} ${sym(q.market)}`, "option_buy", b, "optionBuy", { args: { ...b.args, market: q.market, kind: q.kind, strike: q.strike, expiry: q.expiry, notional: q.notional, premium } });
    const ev = r.events.find((e) => e.name === "Bought");
    X.spendNotes(notes); st().notes.push({ ...b.change, from: "change" });
    st().options.push({ id: Number(ev.args.id), optSalt: b.option.optSalt, market: q.market, kind: q.kind, strike: q.strike, expiry: q.expiry, notional: q.notional, premium, open: true });
    X.save();
  });
  async function refreshOptions() {
    for (const o of st().options.filter((x) => x.open)) {
      const q = await X.getJSON(`/api/option?id=${o.id}`).catch(() => null);
      if (q && !q.open) {
        o.open = false; o.payout = BigInt(q.payout); o.settle = BigInt(q.settle);
        const salt = F.h2(F.D_PAY, o.optSalt);
        if (!st().notes.some((n) => n.salt === salt)) st().notes.push({ amount: o.payout, salt, from: `option #${o.id}` });
      }
    }
  }
  function renderOptions() {
    const el = $("#tabOpt"); if (!X.sk()) { el.innerHTML = `<p class="nil">Unlock to see your options.</p>`; return; }
    const rows = st().options.slice().reverse();
    el.innerHTML = rows.length ? `<table><thead><tr><th>#</th><th>Market</th><th>Type</th><th>Strike</th><th>Size</th><th>Expiry</th><th>Premium</th><th>Value now</th><th>Status</th></tr></thead><tbody>${rows.map((o) => {
      const now = F.payoff(o.kind, o.strike, o.notional, px(o.market));
      return `<tr><td>${o.id}</td><td>${esc(sym(o.market))}</td><td class="side ${o.kind ? "dn" : "up"}">${o.kind ? "Put" : "Call"}</td><td>${fmtPx(o.strike)}</td><td>${fmtUsd(o.notional)}</td><td>${new Date(Number(o.expiry) * 1000).toISOString().slice(5, 16).replace("T", " ")}</td><td>${fmtUsd(o.premium)}</td><td>${o.open ? fmtUsd(now) : fmtUsd(o.payout)}</td><td>${o.open ? `<span class="chip">${Number(o.expiry) <= X.cfg().now ? "settling" : "open"}</span>` : `<span class="chip">settled</span>`}</td></tr>`;
    }).join("")}</tbody></table>` : `<p class="nil">No options yet. The keeper settles them at expiry; the payout comes back as a hidden note.</p>`;
  }

  // ======================= credit =======================
  const ethPx = () => px(X.cfg().ethMarket);
  function renderCreditPanel() {
    const eth = Number($("#cEth").value || 0), price = Number(ethPx()) / 1e8;
    $("#cMax").textContent = eth ? (eth * price * 0.5).toFixed(2) + " USDG" : "—";
    $("#cLiq").textContent = eth && $("#cDebt").value ? ((Number($("#cDebt").value) / 0.8) / eth).toFixed(2) : "—";
  }
  ["#cEth", "#cDebt"].forEach((s) => $(s).addEventListener("input", renderCreditPanel));
  $("#cGo").onclick = X.guard(async () => {
    if (!X.ready()) return;
    const debt = X.toUnits($("#cDebt").value, USD), eth = $("#cEth").value;
    if (!debt || !Number(eth)) throw new Error("Enter ETH and the amount to borrow");
    const loan = Z.Px.newLoan(X.sk());
    const c = new Contract(A().credit, CREDIT, X.signer());
    X.prog("Borrow", 2, "confirm in your wallet: the ETH lock is public, the USDG lands hidden");
    const tx = await c.borrow(loan.inner, loan.tag, debt, { value: BigInt(Math.round(Number(eth) * 1e9)) * 10n ** 9n });
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return c.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "Borrowed");
    st().loans.push({ id: Number(ev.args.id), loanSalt: loan.loanSalt, tag: loan.tag, debt, eth: ev.args.eth, open: true });
    st().notes.push({ amount: debt, salt: loan.noteSalt, from: `loan #${ev.args.id}` });
    X.save(); X.prog("Borrow", 3, "tx " + tx.hash.slice(0, 10));
  });
  async function repay(id) {
    const l = st().loans.find((x) => x.id === id);
    const a = await X.ask("Repay and release ETH", "Paid from hidden notes. The ETH goes to any address you choose.", { to: true, noAmount: true });
    if (!a) return;
    const q = await X.getJSON(`/api/loan?id=${id}`);
    const owed = BigInt(q.owed) + BigInt(q.owed) / 100000n + 10n; // a few seconds of interest while proving
    await X.syncTree();
    const notes = X.pick(owed);
    const b = Z.Px.buildRepay({ sk: X.sk(), notes, tree: X.tree(), owed, loanSalt: l.loanSalt, tag: l.tag, recipient: getAddress(a.to) });
    await X.proveAndRelay(`Repay loan #${id}`, "credit", b, "repay", { args: [id, b.args.root, b.args.nf, b.args.changeCm, owed, getAddress(a.to)] });
    X.spendNotes(notes); st().notes.push({ ...b.change, from: "change" }); l.open = false; X.save();
  }
  $("#tabLoan").onclick = (e) => { const b = e.target.closest("[data-repay]"); if (b) X.guard(repay)(Number(b.dataset.repay)); };
  async function renderLoans() {
    const el = $("#tabLoan"); if (!X.sk()) { el.innerHTML = `<p class="nil">Unlock to see your loans.</p>`; return; }
    const rows = [];
    for (const l of st().loans.slice().reverse()) {
      const q = await X.getJSON(`/api/loan?id=${l.id}`).catch(() => null);
      if (q && !q.open) l.open = false;
      rows.push(`<tr><td>${l.id}</td><td>${(Number(l.eth) / 1e18).toFixed(4)} ETH</td><td>${fmtUsd(l.debt)}</td><td>${q?.open ? fmtUsd(q.owed) : "—"}</td><td>${q?.open ? (q.healthy ? `<span class="chip">healthy</span>` : `<span class="chip dn">at risk</span>`) : `<span class="chip">closed</span>`}</td><td>${q?.open ? `<button class="xbtn" data-repay="${l.id}">Repay</button>` : ""}</td></tr>`);
    }
    el.innerHTML = rows.length ? `<table><thead><tr><th>#</th><th>Collateral</th><th>Borrowed</th><th>Owed now</th><th>Health</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table>` : `<p class="nil">No loans. Lock ETH, borrow up to 50% of it in USDG straight into your hidden stack, 8% a year.</p>`;
  }

  // ======================= swap =======================
  let sMode = "out";
  $("#sOut").onclick = () => { sMode = "out"; $("#sOut").classList.add("on"); $("#sIn").classList.remove("on"); renderSwapPanel(); };
  $("#sIn").onclick = () => { sMode = "in"; $("#sIn").classList.add("on"); $("#sOut").classList.remove("on"); renderSwapPanel(); };
  function renderSwapPanel() {
    const toks = X.cfg().swapTokens || [];
    if (!$("#sTok").options.length) $("#sTok").innerHTML = toks.map((t, i) => `<option value="${i}">${esc(t.symbol)}</option>`).join("");
    const t = toks[Number($("#sTok").value || 0)]; if (!t) return;
    const amt = Number($("#sAmt").value || 0), price = Number(px(t.market)) / 1e8;
    $("#sAmtL").textContent = sMode === "out" ? "Spend (hidden USDG)" : `Sell (${t.symbol} from wallet)`;
    $("#sToWrap").hidden = sMode !== "out";
    $("#sEst").textContent = amt ? (sMode === "out" ? `${(amt / price).toFixed(4)} ${t.symbol}` : `${(amt * price).toFixed(2)} USDG into a hidden note`) : "—";
  }
  ["#sTok", "#sAmt"].forEach((s) => $(s).addEventListener("input", renderSwapPanel));
  $("#sGo").onclick = X.guard(async () => {
    if (!X.ready()) return;
    const t = X.cfg().swapTokens[Number($("#sTok").value || 0)], price = px(t.market);
    if (sMode === "out") {
      const amount = X.toUnits($("#sAmt").value, USD); if (!amount) throw new Error("Enter an amount");
      const to = getAddress($("#sTo").value.trim() || X.account());
      const minOut = (amount * 10n ** 20n / price) * 97n / 100n; // tokens (18 dec), 3% slippage
      const intent = BigInt(keccak256(AbiCoder.defaultAbiCoder().encode(["uint256", "address", "address", "uint256", "address"], [BigInt(X.cfg().chainId), A().swap, t.address, minOut, to]))) % P;
      await X.syncTree();
      const notes = X.pick(amount);
      const b = Z.buildWithdraw({ sk: X.sk(), notes, tree: X.tree(), recipient: intent, amount });
      await X.proveAndRelay(`Buy ${t.symbol}`, "withdraw", b, "swapOut", { args: [b.args[0], b.args[1], amount, 0n, b.args[5], t.address, minOut, to] });
      X.spendNotes(notes); st().notes.push({ ...b.change, from: "change" }); X.save();
    } else {
      const amountIn = BigInt(Math.round(Number($("#sAmt").value) * 1e9)) * 10n ** 9n; if (!amountIn) throw new Error("Enter an amount");
      const minOut = (amountIn * price / 10n ** 20n) * 97n / 100n, salt = F.randField();
      const tok = new Contract(t.address, ERC20, X.signer()), sw = new Contract(A().swap, SWAP, X.signer());
      X.prog(`Sell ${t.symbol}`, 2, "approve in your wallet");
      if ((await tok.allowance(X.account(), A().swap)) < amountIn) await (await tok.approve(A().swap, amountIn)).wait();
      X.prog(`Sell ${t.symbol}`, 2, "confirm the swap in your wallet");
      const rc = await (await sw.swapIn(t.address, amountIn, minOut, F.noteInner(X.pk(), salt))).wait();
      const ev = rc.logs.map((l) => { try { return sw.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "SwappedIn");
      st().notes.push({ amount: ev.args.usdgOut, salt, from: `sold ${t.symbol}` }); X.save();
      X.prog(`Sell ${t.symbol}`, 3, `${fmtUsd(ev.args.usdgOut)} USDG hidden`);
    }
  });

  // ======================= Edge Cards / Showdown =======================
  async function renderShowdown() {
    const el = $("#tabShow");
    const board = await X.getJSON("/api/showdown").catch(() => []);
    const closed = X.sk() ? X.store().positions.filter((p) => !p.open && p.exit != null) : [];
    const card = (c, i) => `<div class="ecard${c.pnlNeg ? " neg" : ""}"><span class="rank">#${i + 1}</span><b>${c.pnlNeg ? "−" : "+"}${fmtUsd(c.pnlAbs)} USDG</b><small>${c.count} position${c.count > 1 ? "s" : ""} · season ${c.season}</small><code>${esc(c.recipient.slice(0, 8))}…${esc(c.recipient.slice(-4))}</code></div>`;
    el.innerHTML = `<div class="show">
      <div><h4>Showdown · this season</h4>${board.length ? `<div class="cards">${board.slice(0, 12).map(card).join("")}</div>` : `<p class="nil">No cards yet this season.</p>`}</div>
      <div class="mint"><h4>Mint your Edge Card</h4><p class="mut">Pick up to four closed positions. The proof shows their combined PnL; which positions, sizes and margins stay hidden. Each counts once per season.</p>
      ${X.sk() ? (closed.length ? `<div class="picks">${closed.map((p) => { const r = F.pnlOf(p.side, p.notional, p.entry, p.exit); return `<label><input type="checkbox" value="${p.id}"> #${p.id} ${esc(sym(p.market))} ${p.side ? "short" : "long"} <span class="${r.neg ? "dn" : "up"}">${r.neg ? "−" : "+"}${fmtUsd(r.abs)}</span></label>`; }).join("")}</div>
      <div class="in" style="margin-top:10px"><input id="eTo" placeholder="show under address (any)" value="${esc(X.account() || "")}"></div><button class="btn solid" id="eGo" style="margin-top:10px">Prove & mint</button>` : `<p class="nil">Close a position first.</p>`) : `<p class="nil">Unlock to mint.</p>`}</div></div>`;
    const go = $("#eGo"); if (go) go.onclick = X.guard(mintCard);
  }
  async function mintCard() {
    const ids = [...document.querySelectorAll(".picks input:checked")].map((x) => Number(x.value)).slice(0, 4);
    if (!ids.length) throw new Error("Pick at least one closed position");
    const closedTree = new Z.Tree();
    for (const l of (await X.getJSON("/api/closed")).leaves) closedTree.insert(BigInt(l));
    const positions = ids.map((id) => { const p = X.store().positions.find((x) => x.id === id); const r = F.pnlOf(p.side, p.notional, p.entry, p.exit); return { ...p, pnlAbs: r.abs, pnlNeg: r.neg }; });
    const to = getAddress($("#eTo").value.trim());
    const b = Z.Px.buildStanding({ sk: X.sk(), closedTree, positions, season: BigInt(X.cfg().season), recipient: to });
    await X.proveAndRelay("Edge Card", "standing", b, "edgeMint", { args: [b.args.root, to, b.args.totalAbs, b.args.totalNeg, b.args.count, b.args.nf] });
  }

  // ======================= secret ballot =======================
  async function renderGovern() {
    const el = $("#tabGov");
    const props = await X.getJSON("/api/proposals").catch(() => []);
    const regs = st().registrations?.filter((r) => r.season === X.cfg().ballotSeason) || [];
    const now = X.cfg().now;
    el.innerHTML = `<div class="gov">
      <div class="stake"><h4>Season ${X.cfg().ballotSeason || "—"}</h4><p class="mut">Stake $XENONITE to get a hidden vote for this season. The stake is public; how you vote is not. Stakes unlock when the season ends.</p>
        ${X.sk() ? `<div class="in"><input id="gAmt" placeholder="amount"><em>XENONITE</em></div><button class="btn" id="gReg" style="margin-top:10px">Stake & register</button><p class="mut" style="margin-top:8px">${regs.length ? `registered with ${regs.map((r) => (Number(r.weight) / 1e6).toLocaleString()).join(" + ")} votes` : "not registered this season"}</p>
        <div class="in" style="margin-top:16px"><input id="gText" placeholder="new proposal"></div><button class="btn" id="gProp" style="margin-top:10px">Propose (3 days)</button>` : `<p class="nil">Unlock to take part.</p>`}</div>
      <div class="props">${props.length ? props.map((p) => {
        const t = p.tally.map((x) => Number(x) / 1e6), tot = t[0] + t[1] + t[2] || 1, open = p.end > now, done = st().votes.includes(p.id);
        return `<div class="prop"><b>${esc(p.text)}</b><small>#${p.id} · ${open ? "closes " + new Date(p.end * 1000).toISOString().slice(5, 16).replace("T", " ") : "closed"}</small>
          <div class="bars"><i class="yes" style="width:${(t[1] / tot) * 100}%"></i><i class="no" style="width:${(t[0] / tot) * 100}%"></i></div>
          <div class="tally"><span>for ${t[1].toLocaleString()}</span><span>against ${t[0].toLocaleString()}</span><span>abstain ${t[2].toLocaleString()}</span></div>
          ${open && regs.length && !done ? `<div class="vote"><button class="xbtn" data-vote="${p.id}:1">For</button><button class="xbtn" data-vote="${p.id}:0">Against</button><button class="xbtn" data-vote="${p.id}:2">Abstain</button></div>` : done ? `<span class="chip">you voted (privately)</span>` : ""}</div>`;
      }).join("") : `<p class="nil">No proposals yet.</p>`}</div></div>`;
    const reg = $("#gReg"); if (reg) reg.onclick = X.guard(register);
    const pr = $("#gProp"); if (pr) pr.onclick = X.guard(propose);
    el.querySelectorAll("[data-vote]").forEach((b) => (b.onclick = X.guard(() => vote(...b.dataset.vote.split(":").map(Number)))));
  }
  async function register() {
    const amount = BigInt(Math.round(Number($("#gAmt").value) * 1e6)) * 10n ** 12n; if (!amount) throw new Error("Enter an amount");
    const tok = new Contract(A().token, ERC20, X.signer()), b = new Contract(A().ballot, BALLOT, X.signer());
    X.prog("Stake", 2, "approve in your wallet");
    if ((await tok.allowance(X.account(), A().ballot)) < amount) await (await tok.approve(A().ballot, amount)).wait();
    await (await b.register(X.pk(), amount)).wait();
    st().registrations.push({ season: X.cfg().ballotSeason, weight: amount / 10n ** 12n }); X.save();
    X.prog("Stake", 3, "registered");
  }
  async function propose() {
    const text = $("#gText").value.trim(); if (!text) throw new Error("Write the proposal");
    await (await new Contract(A().ballot, BALLOT, X.signer()).propose(text, X.cfg().now + 3 * 86400)).wait();
  }
  async function vote(id, choice) {
    const voters = new Z.Tree();
    for (const v of await X.getJSON(`/api/voters?season=${X.cfg().ballotSeason}`)) voters.insert(F.voterLeaf(BigInt(v.pk), BigInt(v.weight)));
    const reg = st().registrations.find((r) => r.season === X.cfg().ballotSeason);
    const b = Z.Px.buildVote({ sk: X.sk(), voters, weight: reg.weight, proposal: BigInt(id), choice });
    await X.proveAndRelay("Secret vote", "ballot", b, "vote", { args: [id, choice, reg.weight, b.nf] });
    st().votes.push(id); X.save();
  }

  // ======================= render loop =======================
  async function render() {
    if (!X.cfg()) return;
    renderCreditPanel(); renderSwapPanel();
    if (product === "options" && !oQuote) quoteOption();
    if (X.sk()) await refreshOptions().catch(() => {});
    const tab = document.querySelector(".tabs button.on")?.dataset.tab;
    if (tab === "cross" || product === "cross") await renderCross().catch((e) => console.error(e));
    if (tab === "opt") renderOptions();
    if (tab === "loan") await renderLoans();
    if (tab === "show") await renderShowdown();
    if (tab === "gov") await renderGovern();
  }
  return { render };
}
