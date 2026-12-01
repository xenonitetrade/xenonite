// Buy an option from the house: pay the public premium from hidden notes, own it under a hidden
// tag, and encrypt (pk, salt) to the keeper so it can settle at expiry. The option's terms are
// public and bound through `terms`, a hash the contract computes.
use nocta_lib::{D_OPT, DEPTH, Input, encrypt, note, owner_tag, pubkey, spend, u64_of};

fn main(
    sk: Field,
    in_amount: [Field; 2], in_salt: [Field; 2], in_index: [Field; 2], in_path: [[Field; DEPTH]; 2],
    change_salt: Field, opt_salt: Field, r: Field,
    root: pub Field,
    nf: pub [Field; 2],
    change_cm: pub Field,
    premium: pub Field,
    tag: pub Field,
    terms: pub Field,
    keeper: pub [Field; 2],
    enc_r: pub [Field; 2],
    ct: pub [Field; 2],
) {
    let pk = pubkey(sk);
    assert(nf[0] != nf[1]);
    let mut total: u64 = 0;
    for i in 0..2 {
        total += spend(sk, pk, Input { amount: in_amount[i], salt: in_salt[i], index: in_index[i], path: in_path[i] }, root, nf[i]);
    }
    let p = u64_of(premium);
    assert(total >= p, "insufficient");
    assert(note((total - p) as Field, pk, change_salt) == change_cm);
    assert(owner_tag(D_OPT, pk, opt_salt) == tag);
    let (rx, ry, e) = encrypt(r, keeper[0], keeper[1], [pk, opt_salt]);
    assert((rx == enc_r[0]) & (ry == enc_r[1]));
    assert(e == ct);
    let _ = terms;
}
