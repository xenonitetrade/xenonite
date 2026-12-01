// Open a position: spend up to two notes into hidden margin plus a public fee, keep the change,
// and encrypt the private half of the position to the keeper so it can run stops and liquidations.
use nocta_lib::{DEPTH, Input, MAX_LEV, MIN_MARGIN, encrypt, note, pos_inner, pubkey, spend, u64_of};

fn main(
    sk: Field,
    in_amount: [Field; 2], in_salt: [Field; 2], in_index: [Field; 2], in_path: [[Field; DEPTH]; 2],
    change_salt: Field,
    margin: Field, pos_salt: Field, stop: Field, tp: Field, r: Field,
    root: pub Field,
    nf: pub [Field; 2],
    change_cm: pub Field,
    market: pub Field,
    side: pub Field,
    notional: pub Field,
    limit: pub Field,
    fee: pub Field,
    inner: pub Field,
    keeper: pub [Field; 2],
    enc_r: pub [Field; 2],
    ct: pub [Field; 5],
) {
    let pk = pubkey(sk);
    assert(nf[0] != nf[1]);
    assert((side == 0) | (side == 1));
    let mut total: u64 = 0;
    for i in 0..2 {
        total += spend(sk, pk, Input { amount: in_amount[i], salt: in_salt[i], index: in_index[i], path: in_path[i] }, root, nf[i]);
    }
    let m = u64_of(margin);
    let n = u64_of(notional);
    let f = u64_of(fee);
    let _ = u64_of(stop);
    let _ = u64_of(tp);
    assert(m >= MIN_MARGIN, "margin too small");
    assert(n >= m, "leverage below 1x");
    assert(n <= m * MAX_LEV, "leverage above max");
    assert(total >= m + f, "insufficient");
    assert(note((total - m - f) as Field, pk, change_salt) == change_cm);
    assert(pos_inner(margin, pk, pos_salt, stop, tp) == inner);
    let (rx, ry, c) = encrypt(r, keeper[0], keeper[1], [margin, pk, pos_salt, stop, tp]);
    assert((rx == enc_r[0]) & (ry == enc_r[1]));
    assert(c == ct);
    let _ = (market, limit); // bound into the proof so the relay cannot change them
}
