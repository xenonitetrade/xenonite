// Field helpers shared by the browser, the keeper and the tests. Must match circuits/lib.
import { poseidon2Hash } from "@zkpassport/poseidon2";

export const P = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
export const DEPTH = 20;
export const D_PK = 1n, D_NF = 2n, D_PAY = 3n, D_ENC = 4n;
export const MAX_LEV = 10n, MM_BPS = 500n, MIN_MARGIN = 10000n, FEE_BPS = 8n;

export const mod = (x) => ((x % P) + P) % P;
export const h1 = (a) => poseidon2Hash([BigInt(a)]);
export const h2 = (a, b) => poseidon2Hash([BigInt(a), BigInt(b)]);
export const h3 = (a, b, c) => poseidon2Hash([BigInt(a), BigInt(b), BigInt(c)]);

export const pubkey = (sk) => h2(D_PK, sk);
export const noteInner = (pk, salt) => h2(pk, salt);
export const note = (amount, pk, salt) => h2(amount, noteInner(pk, salt));
export const nullifier = (sk, cm) => h3(D_NF, sk, cm);
export const payoutSalt = (posSalt) => h2(D_PAY, posSalt);
export const posInner = (margin, pk, posSalt, stop, tp) => h3(h3(margin, pk, posSalt), stop, tp);
export const posCommit = (inner, market, side, notional, entry) => h3(inner, h3(market, side, notional), entry);

export const hex = (x) => "0x" + BigInt(x).toString(16).padStart(64, "0");

export function randField() {
  const b = new Uint8Array(32);
  globalThis.crypto.getRandomValues(b);
  b[0] &= 0x1f; // < 2^253 < P
  return BigInt("0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join(""));
}

// fee and PnL exactly as the Perps contract computes them
export const feeOf = (notional) => (BigInt(notional) * FEE_BPS) / 10000n;
export function pnlOf(side, notional, entry, exit) {
  const n = BigInt(notional), e = BigInt(entry), x = BigInt(exit);
  const up = x >= e;
  let abs = (n * (up ? x - e : e - x)) / e;
  if (abs > n) abs = n; // profit is capped at 100% of notional
  const neg = (side === 0) !== up && abs !== 0n;
  return { abs, neg };
}

// ---- newer products (must match circuits/lib) ----
export const D_LOAN = 5n, D_OPT = 6n, D_VOTE = 7n, D_CARD = 8n, D_ACC = 9n, D_CLOSED = 10n, IM_BPS = 1000n;
export const accInner = (collateral, pk, salt) => h2(D_ACC, h3(collateral, pk, salt));
export const ownerTag = (domain, pk, salt) => h3(domain, pk, salt);
export const closedLeaf = (commit, pnlAbs, pnlNeg) => h3(D_CLOSED, commit, h2(pnlAbs, pnlNeg ? 1n : 0n));
export const optionTerms = (market, kind, strike, expiry, notional) => h3(h3(market, kind, strike), expiry, notional);
export const voterLeaf = (pk, weight) => h3(D_VOTE, pk, weight);
export function payoff(kind, strike, notional, s) {
  strike = BigInt(strike); notional = BigInt(notional); s = BigInt(s);
  let p = 0n;
  if (Number(kind) === 0 && s > strike) p = (notional * (s - strike)) / strike;
  if (Number(kind) === 1 && s < strike) p = (notional * (strike - s)) / strike;
  return p > notional ? notional : p;
}
/// signed add on {abs, neg}
export function sadd(a, b) {
  if (a.neg === b.neg) return { abs: a.abs + b.abs, neg: a.neg && a.abs + b.abs !== 0n };
  if (a.abs >= b.abs) return { abs: a.abs - b.abs, neg: a.neg && a.abs !== b.abs };
  return { abs: b.abs - a.abs, neg: b.neg };
}
