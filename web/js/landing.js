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

// parallax for renders, line for the steps
const pars = $$("[data-par]"), steps = $("#steps");
function onScroll() {
  navState();
  const vh = innerHeight;
  const r = stmt.getBoundingClientRect();
  const p = Math.min(1, Math.max(0, (vh * 0.85 - r.top) / (r.height + vh * 0.35)));
  const n = Math.round(p * words.length);
  words.forEach((w, i) => w.classList.toggle("lit", i < n));
  for (const el of pars) { const b = el.getBoundingClientRect(); el.style.setProperty("--py", (((b.top + b.height / 2) - vh / 2) * -0.08).toFixed(1)); }
  const s = steps.getBoundingClientRect();
  steps.style.setProperty("--sp", Math.min(1, Math.max(0, (vh * 0.8 - s.top) / (vh * 0.5))).toFixed(3));
}
addEventListener("scroll", onScroll, { passive: true }); onScroll();

// live numbers count up when the ledger appears
async function stats() {
  try {
    const [c, s] = await Promise.all([fetch("/api/config").then((r) => r.json()), fetch("/api/stats").then((r) => r.json())]);
    const v = { notes: s.notes, proofs: s.proofs, volume: Number(s.volume) / 1e6, free: Number(BigInt(s.house) - BigInt(s.reserved)) / 1e6 };
    const led = $(".ledger");
    const run = () => $$("[data-count]").forEach((el) => {
      const target = v[el.dataset.count] || 0, t0 = performance.now();
      const step = (now) => { const k = Math.min(1, (now - t0) / 1400), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(target * e).toLocaleString("en-US"); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
    new IntersectionObserver((es, o) => { if (es[0].isIntersecting) { run(); o.disconnect(); } }, { threshold: 0.4 }).observe(led);
    if (c.token) { $("#ca").hidden = false; $("#caAddr").textContent = c.token.slice(0, 8) + "…" + c.token.slice(-6); $("#caCopy").onclick = () => navigator.clipboard.writeText(c.token).then(() => ($("#caCopy").textContent = "Copied")); }
    if (c.x) { $("#xlink").href = c.x; $("#footx").href = c.x; $("#footx").hidden = false; }
  } catch {}
}
stats();
