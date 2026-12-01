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
    const items = c.markets.filter((m) => m.price).map((m) => `<span><b>${m.symbol}</b>${fmt(m.price)}</span>`).join("");
    $("#ticker").innerHTML = items + items;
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
  out.innerHTML = `<span class="mut">$</span> nocta prove close --demo`;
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
