// NOCTA shared primitives. Hashes are the Poseidon2 sponge (t=4, rate 3, IV = len * 2^64),
// the same function the pool contract runs on-chain, so leaves and roots agree byte for byte.
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, fixed_base_scalar_mul, multi_scalar_mul};

pub global DEPTH: u32 = 20;
global TWO64: Field = 18446744073709551616;

// domain tags
pub global D_PK: Field = 1;
pub global D_NF: Field = 2;
pub global D_PAY: Field = 3;
pub global D_ENC: Field = 4;

// risk constants; the Perps contract uses the same numbers
pub global MAX_LEV: u64 = 10;
pub global MM_BPS: u64 = 500; // maintenance margin, 5% of notional
pub global MIN_MARGIN: u64 = 10000; // 0.01 USDG (6 decimals)

pub fn h1(a: Field) -> Field { std::hash::poseidon2_permutation([a, 0, 0, TWO64])[0] }
pub fn h2(a: Field, b: Field) -> Field { std::hash::poseidon2_permutation([a, b, 0, 2 * TWO64])[0] }
pub fn h3(a: Field, b: Field, c: Field) -> Field { std::hash::poseidon2_permutation([a, b, c, 3 * TWO64])[0] }

pub fn pubkey(sk: Field) -> Field { h2(D_PK, sk) }
// note = H(amount, H(pk, salt)); the inner half is what a depositor hands the pool
pub fn note(amount: Field, pk: Field, salt: Field) -> Field { h2(amount, h2(pk, salt)) }
pub fn nullifier(sk: Field, cm: Field) -> Field { h3(D_NF, sk, cm) }
pub fn payout_salt(pos_salt: Field) -> Field { h2(D_PAY, pos_salt) }
pub fn pos_inner(margin: Field, pk: Field, pos_salt: Field, stop: Field, tp: Field) -> Field {
    h3(h3(margin, pk, pos_salt), stop, tp)
}
pub fn pos_commit(inner: Field, market: Field, side: Field, notional: Field, entry: Field) -> Field {
    h3(inner, h3(market, side, notional), entry)
}

// ---- tags for the newer products ----
pub global D_LOAN: Field = 5;
pub global D_OPT: Field = 6;
pub global D_VOTE: Field = 7;
pub global D_CARD: Field = 8;
pub global D_ACC: Field = 9;
pub global D_CLOSED: Field = 10;

// a cross-margin account: hidden collateral owned by pk
pub fn acc_inner(collateral: Field, pk: Field, salt: Field) -> Field { h2(D_ACC, h3(collateral, pk, salt)) }
// an option or a loan: an owner tag that hides the key
pub fn owner_tag(domain: Field, pk: Field, salt: Field) -> Field { h3(domain, pk, salt) }
// a closed perp, as recorded for Edge Cards
pub fn closed_leaf(commit: Field, pnl_abs: Field, pnl_neg: Field) -> Field { h3(D_CLOSED, commit, h2(pnl_abs, pnl_neg)) }

// signed value helpers: (abs, neg) pairs with neg in {0,1}
pub fn bit(b: Field) { assert((b == 0) | (b == 1)); }
// a + s, where s is signed; asserts the result is not negative
pub fn add_signed(a: u64, abs: u64, neg: Field) -> u64 {
    if neg == 0 { a + abs } else { assert(a >= abs, "negative"); a - abs }
}
// a + s >= b, with s signed (no underflow)
pub fn ge_signed(a: u64, abs: u64, neg: Field, b: u64) -> bool {
    if neg == 0 { a + abs >= b } else { a >= b + abs }
}

pub fn u64_of(x: Field) -> u64 {
    let v = x as u64;
    assert(v as Field == x, "out of range");
    v
}

pub fn merkle_root(leaf: Field, index: Field, path: [Field; DEPTH]) -> Field {
    let bits: [bool; DEPTH] = index.to_le_bits();
    let mut node = leaf;
    for i in 0..DEPTH {
        node = if !bits[i] { h2(node, path[i]) } else { h2(path[i], node) };
    }
    node
}

// One spendable input. A zero-amount input is a filler: no membership check, but its nullifier is
// still published (unique because the filler salt is random).
pub struct Input { pub amount: Field, pub salt: Field, pub index: Field, pub path: [Field; DEPTH] }

pub fn spend(sk: Field, pk: Field, i: Input, root: Field, nf: Field) -> u64 {
    let cm = note(i.amount, pk, i.salt);
    if i.amount != 0 { assert(merkle_root(cm, i.index, i.path) == root, "note not in tree"); }
    assert(nullifier(sk, cm) == nf, "bad nullifier");
    u64_of(i.amount)
}

// ElGamal-style encryption to the keeper Grumpkin key: R = rG, S = rK, k = H(S),
// c_i = m_i + H(k, i). Proven in-circuit, so the keeper is guaranteed to be able to read it.
pub fn encrypt<let N: u32>(r: Field, kx: Field, ky: Field, msg: [Field; N]) -> (Field, Field, [Field; N]) {
    assert(r != 0);
    let rs = EmbeddedCurveScalar::from_field(r);
    let big_r = fixed_base_scalar_mul(rs);
    let s = multi_scalar_mul([EmbeddedCurvePoint::new(kx, ky)], [rs]);
    let key = h3(D_ENC, s.x, s.y);
    let mut ct = [0; N];
    for i in 0..N { ct[i] = msg[i] + h2(key, i as Field); }
    (big_r.x, big_r.y, ct)
}

#[test]
fn vectors() {
    std::println(h1(1));
    std::println(h2(7, 100));
    std::println(h3(1, 2, 3));
    std::println(pubkey(42));
    let g = fixed_base_scalar_mul(EmbeddedCurveScalar::from_field(5));
    std::println(g.x);
    std::println(g.y);
    let k = fixed_base_scalar_mul(EmbeddedCurveScalar::from_field(11));
    let (rx, ry, c) = encrypt(9, k.x, k.y, [5, 6]);
    std::println(rx);
    std::println(ry);
    std::println(c);
}
