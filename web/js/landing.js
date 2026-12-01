// Scroll behaviour for the sections under the hero.
const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];

// nav turns solid once the hero is gone
const nav = $("#nav");
const navState = () => nav.classList.toggle("solid", scrollY > innerHeight * 0.85);

// reveal on enter
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.18, rootMargin: "0px 0px -6% 0px" });
$$(".rv").forEach((el) => io.observe(el));

// statement: split into words, light them up with scroll progress
const stmt = $("#stmt");
const words = [];
for (const node of [...stmt.childNodes]) {
  if (node.nodeType === 3) {
    const frag = document.createDocumentFragment();
    node.textContent.split(/(\s+)/).forEach((t) => { if (!t.trim()) frag.append(t); else { const s = document.createElement("span"); s.className = "wd"; s.textContent = t; frag.append(s); words.push(s); } });
    node.replaceWith(frag);
  } else { node.classList.add("wd"); words.push(node); }
}

// parallax for renders, wire for the order path
const pars = $$("[data-par]"), flow = $("#flowEl"), hops = $$(".hop");
function onScroll() {
  navState();
  const vh = innerHeight;
  const r = stmt.getBoundingClientRect();
  const p = Math.min(1, Math.max(0, (vh * 0.85 - r.top) / (r.height + vh * 0.35)));
  const n = Math.round(p * words.length);
  words.forEach((w, i) => w.classList.toggle("lit", i < n));
  for (const el of pars) { const b = el.getBoundingClientRect(); el.style.setProperty("--py", (((b.top + b.height / 2) - vh / 2) * -0.08).toFixed(1)); }
  const f = flow.getBoundingClientRect();
  const fp = Math.min(1, Math.max(0, (vh * 0.8 - f.top) / (vh * 0.55)));
  flow.style.setProperty("--fp", fp.toFixed(3));
  hops.forEach((h, i) => h.classList.toggle("on", fp >= i / hops.length + 0.02));
}
addEventListener("scroll", onScroll, { passive: true }); onScroll();

// live numbers count up when the ledger appears
async function stats() {
  try {
    const [c, s] = await Promise.all([fetch("/api/config").then((r) => r.json()), fetch("/api/stats").then((r) => r.json())]);
    const v = { notes: s.notes, nullifiers: s.nullifiers, proofs: s.proofs, open: s.open, volume: Number(s.volume) / 1e6, free: Number(BigInt(s.house) - BigInt(s.reserved)) / 1e6 };
    const countUp = (el) => {
      const target = v[el.dataset.count] || 0, t0 = performance.now();
      const step = (now) => { const k = Math.min(1, (now - t0) / 1400), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(target * e).toLocaleString("en-US"); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    };
    const co = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { countUp(e.target); co.unobserve(e.target); } }), { threshold: 0.5 });
    $$("[data-count]").forEach((el) => co.observe(el));
    // live oracle ticker, doubled so the loop is seamless
    const fmt = (p) => { const n = Number(p) / 1e8; return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 10 ? 4 : 2 }); };
    const LOGO = { BTC: "bitcoin", ETH: "ethereum", LINK: "chainlink", NVDA: "nvidia", TSLA: "tesla", AAPL: "apple", AMZN: "amazon", GOOGL: "google", META: "meta", AMD: "amd", COIN: "coinbase", SPY: "index", QQQ: "index", GLD: "bar", SLV: "bar", USO: "drop" };
    const TINT = { GLD: "#e8c15a", SLV: "#c9ccd4" };
    const icon = (s) => LOGO[s] ? `<i class="lg" style="--u:url(/img/logos/${LOGO[s]}.svg)${TINT[s] ? `;--c:${TINT[s]}` : ""}"></i>` : `<i class="lg mono">${s[0]}</i>`;
    const items = c.markets.filter((m) => m.price).map((m) => `<span>${icon(m.symbol)}<b>${m.symbol}</b>${fmt(m.price)}</span>`).join("");
    $("#ticker").innerHTML = items + items;
    { const b = $("#caCopy"); if (b && b.dataset.ca) b.onclick = () => navigator.clipboard.writeText(b.dataset.ca).then(() => (b.textContent = "Copied")); }
    if (c.token) { $("#ca").hidden = false; $("#caAddr").textContent = c.token.slice(0, 8) + "…" + c.token.slice(-6); $("#caCopy").onclick = () => navigator.clipboard.writeText(c.token).then(() => ($("#caCopy").textContent = "Copied")); }
    if (c.x) { $("#xlink").href = c.x; $("#footx").href = c.x; $("#footx").hidden = false; }
  } catch {}
}
stats();

// live demo: a real close proof in this tab (same circuit and prover as the terminal)
const out = $("#demoOut"), btn = $("#demo");
const line = (s, cls = "") => { out.innerHTML += `\n${cls ? `<span class="${cls}">` : ""}${s}${cls ? "</span>" : ""}`; };
btn.addEventListener("click", async () => {
  btn.disabled = true; btn.textContent = "Proving…";
  out.innerHTML = `<span class="mut">$</span> xenonite prove close --demo`;
  try {
    const t0 = performance.now();
    line("loading prover (bb.js + noir) …", "mut");
    const Z = await import("/zk/prover.js");
    const F = Z.F, sk = F.randField(), pk = F.pubkey(sk), posSalt = F.randField();
    const margin = 20_000_000n, notional = 200_000_000n, entry = 10_000_000_000_000n;
    const commit = F.posCommit(F.posInner(margin, pk, posSalt, 0n, 0n), 0n, 0n, notional, entry);
    line(`position  long 200 USDG · margin <span class="ok">hidden</span> · exit +5%`);
    const c = Z.buildClose({ pos: { margin, pk, posSalt, stop: 0n, tp: 0n, market: 0, side: 0, notional, entry, commit }, mode: 0, exit: (entry * 105n) / 100n, sk });
    const t1 = performance.now();
    const p = await Z.prove("close", c.inputs, (st) => line(st === "witness" ? "witness   solving constraints …" : `prover    ultrahonk · ${navigator.hardwareConcurrency || "?"} threads …`, "mut"));
    const ms = Math.round(performance.now() - t1), bytes = (p.proof.length - 2) / 2;
    line(`<span class="ok">✓ proof</span>   ${bytes.toLocaleString("en-US")} bytes in ${(ms / 1000).toFixed(1)} s (total ${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    line(`public    ${p.publicInputs.length} inputs · payout note ${p.publicInputs[10].slice(0, 14)}…`);
    line(`proof     …${p.proof.slice(2 + 64 * 24, 2 + 64 * 25)}…`, "mut");
    line(`the margin, the owner key and the salt never left this tab.`, "ok");
    btn.textContent = "Prove again";
  } catch (e) { line("✗ " + (e.message || e), "bad"); btn.textContent = "Try again"; }
  btn.disabled = false;
});

// ---------- ciphertext: hidden fields render as live, scrambling hex ----------
const HEX = "0123456789abcdef";
const rnd = (n) => Array.from({ length: n }, () => HEX[(Math.random() * 16) | 0]).join("");
$$(".enc").forEach((el) => { el.textContent = "0x" + rnd(+el.dataset.n); });
setInterval(() => $$(".enc").forEach((el) => {
  const t = el.textContent.split(""); for (let k = 0; k < 3; k++) t[2 + ((Math.random() * (t.length - 2)) | 0)] = HEX[(Math.random() * 16) | 0];
  el.textContent = t.join("");
}), 90);
// in the statement, "your margin" scrambles into ciphertext once it lights up
$$("#stmt .hid").forEach((el) => {
  const plain = el.textContent, dot = plain.endsWith("."); let timer = 0;
  new MutationObserver(() => {
    if (el.classList.contains("lit") && !timer) { el.classList.add("cipher"); timer = setInterval(() => { el.textContent = rnd(plain.length - (dot ? 1 : 0)) + (dot ? "." : ""); }, 110); }
    if (!el.classList.contains("lit") && timer) { clearInterval(timer); timer = 0; el.classList.remove("cipher"); el.textContent = plain; }
  }).observe(el, { attributes: true, attributeFilter: ["class"] });
});

// ---------- the pool: an animated Merkle tree that explains itself ----------
(() => {
  const svg = $("#mkSvg"); if (!svg) return;
  const NS = "http://www.w3.org/2000/svg", L = 5, LEAF = 5, W = 1000;
  const el = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.appendChild(e); return e; };
  const pos = (lvl, i) => { const n = 2 ** (L - 1 - lvl); return [((i + 0.5) / n) * (W - 80) + 40, 420 - lvl * 92]; };
  const edges = [], nodes = {};
  const gE = el("g", {}), gN = el("g", {}), gT = el("g", {});
  for (let lvl = 1; lvl < L; lvl++) for (let i = 0; i < 2 ** (L - 1 - lvl); i++) for (const c of [2 * i, 2 * i + 1]) {
    const [x1, y1] = pos(lvl - 1, c), [x2, y2] = pos(lvl, i);
    edges.push({ from: [lvl - 1, c], to: [lvl, i], e: el("line", { x1, y1: y1 - 14, x2, y2: y2 + 14, class: "mke" }, gE) });
  }
  for (let lvl = 0; lvl < L; lvl++) for (let i = 0; i < 2 ** (L - 1 - lvl); i++) {
    const [x, y] = pos(lvl, i), s = lvl === L - 1 ? 34 : 26;
    nodes[lvl + ":" + i] = el("rect", { x: x - s / 2, y: y - s / 2, width: s, height: s, rx: 7, class: "mkn" + (lvl === L - 1 ? " root" : "") }, gN);
  }
  const [rx, ry] = pos(L - 1, 0), [lx, ly] = pos(0, LEAF);
  const rootLbl = el("text", { x: rx + 30, y: ry + 5, class: "mkt" }, gT); rootLbl.textContent = "root 0x" + rnd(8);
  const leafLbl = el("text", { x: lx, y: ly + 40, class: "mkt c", opacity: 0 }, gT); leafLbl.textContent = "your note";
  const coin = el("rect", { x: lx - 13, y: 0, width: 26, height: 26, rx: 7, class: "mkcoin", opacity: 0 }, gT);
  const nf = el("g", { opacity: 0 }, gT);
  el("rect", { x: 690, y: 50, width: 270, height: 58, rx: 10, class: "mknf" }, nf);
  const nfT = el("text", { x: 708, y: 74, class: "mkt" }, nf); nfT.textContent = "nullifier 0x" + rnd(10);
  const nfS = el("text", { x: 708, y: 96, class: "mkt dim" }, nf); nfS.textContent = "spent · which leaf: unknown";
  const pulse = el("circle", { r: 6, class: "mkp", opacity: 0 }, gT);

  const path = []; for (let lvl = 0; lvl < L; lvl++) path.push(lvl + ":" + (LEAF >> lvl));
  const sibs = []; for (let lvl = 0; lvl < L - 1; lvl++) sibs.push(lvl + ":" + ((LEAF >> lvl) ^ 1));
  const pathEdges = edges.filter((x) => path.includes(x.from.join(":")) && path.includes(x.to.join(":")));
  const clear = () => { Object.values(nodes).forEach((n) => n.classList.remove("on", "sib", "spent", "hot")); edges.forEach((x) => x.e.classList.remove("on")); };
  const anim = (dur, fn) => new Promise((res) => { const t0 = performance.now(); const f = (now) => { const k = Math.min(1, (now - t0) / dur); fn(k); k < 1 ? requestAnimationFrame(f) : res(); }; requestAnimationFrame(f); });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let running = false, visible = false, jump = null;
  const setStep = (n) => $$("#mkSteps li").forEach((li) => li.classList.toggle("on", +li.dataset.s === n));

  async function play(n) {
    setStep(n);
    if (n === 0) {
      clear(); nf.setAttribute("opacity", 0); leafLbl.setAttribute("opacity", 0); nodes["0:" + LEAF].classList.add("hide");
      coin.setAttribute("opacity", 1);
      await anim(900, (k) => coin.setAttribute("y", -30 + (ly - 13 + 30) * (1 - Math.pow(1 - k, 3))));
      coin.setAttribute("opacity", 0); nodes["0:" + LEAF].classList.remove("hide"); nodes["0:" + LEAF].classList.add("on", "hot");
      leafLbl.setAttribute("opacity", 1); await wait(1600);
    } else if (n === 1) {
      for (let lvl = 0; lvl < L - 1; lvl++) {
        const [x1, y1] = pos(lvl, LEAF >> lvl), [x2, y2] = pos(lvl + 1, LEAF >> (lvl + 1));
        pulse.setAttribute("opacity", 1);
        await anim(420, (k) => { pulse.setAttribute("cx", x1 + (x2 - x1) * k); pulse.setAttribute("cy", y1 + (y2 - y1) * k); });
        pathEdges.find((x) => x.from[0] === lvl).e.classList.add("on");
        nodes[(lvl + 1) + ":" + (LEAF >> (lvl + 1))].classList.add("on");
      }
      pulse.setAttribute("opacity", 0); rootLbl.textContent = "new root 0x" + rnd(8); await wait(1700);
    } else if (n === 2) {
      sibs.forEach((s2) => nodes[s2].classList.add("sib")); await wait(3000);
    } else if (n === 3) {
      nodes["0:" + LEAF].classList.remove("hot"); nodes["0:" + LEAF].classList.add("spent");
      nfT.textContent = "nullifier 0x" + rnd(10); nf.setAttribute("opacity", 1);
      await anim(500, (k) => nf.setAttribute("transform", `translate(${(1 - k) * 30} 0)`));
      await wait(3000);
    }
  }
  async function loop() {
    if (running) return; running = true;
    let n = 0;
    while (visible) { if (jump != null) { n = jump; jump = null; } await play(n); n = (n + 1) % 4; }
    running = false;
  }
  new IntersectionObserver((es) => { visible = es[0].isIntersecting; if (visible) loop(); }, { threshold: 0.35 }).observe(svg);
  $$("#mkSteps li").forEach((li) => li.addEventListener("click", () => { jump = +li.dataset.s; }));
})();
