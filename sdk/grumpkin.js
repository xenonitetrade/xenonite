// Grumpkin (y^2 = x^3 - 17 over the BN254 scalar field), enough for ElGamal to the keeper key.
import { P, mod, h2, h3, D_ENC } from "./field.js";

export const G = { x: 1n, y: 17631683881184975370165255887551781615748388533673675138860n };
export const ORDER = 0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n; // grumpkin group order

function inv(a) {
  let [t, nt, r, nr] = [0n, 1n, P, mod(a)];
  while (nr) { const q = r / nr; [t, nt] = [nt, t - q * nt]; [r, nr] = [nr, r - q * nr]; }
  return mod(t);
}
function add(p, q) {
  if (!p) return q; if (!q) return p;
  if (p.x === q.x) {
    if (mod(p.y + q.y) === 0n) return null;
    const l = mod(3n * p.x * p.x * inv(2n * p.y));
    const x = mod(l * l - 2n * p.x);
    return { x, y: mod(l * (p.x - x) - p.y) };
  }
  const l = mod((q.y - p.y) * inv(q.x - p.x));
  const x = mod(l * l - p.x - q.x);
  return { x, y: mod(l * (p.x - x) - p.y) };
}
export function mul(k, p = G) {
  let r = null, a = p, n = BigInt(k);
  while (n > 0n) { if (n & 1n) r = add(r, a); a = add(a, a); n >>= 1n; }
  return r;
}
export const onCurve = (p) => mod(p.y * p.y - (p.x * p.x * p.x - 17n)) === 0n;

// what the open circuit computes: R = rG, c_i = m_i + H(H(D_ENC, S.x, S.y), i), S = rK
export function encrypt(r, K, msg) {
  const R = mul(r), S = mul(r, K), key = h3(D_ENC, S.x, S.y);
  return { R, ct: msg.map((m, i) => mod(BigInt(m) + h2(key, BigInt(i)))) };
}
export function decrypt(sk, R, ct) {
  const S = mul(sk, R), key = h3(D_ENC, S.x, S.y);
  return ct.map((c, i) => mod(BigInt(c) - h2(key, BigInt(i))));
}
