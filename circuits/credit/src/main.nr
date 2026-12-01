// Repay a loan from hidden notes and release its ETH collateral to any address.
// The loan was opened under tag = H(5, pk, loan_salt); only the key behind it can repay.
use nocta_lib::{D_LOAN, DEPTH, Input, note, owner_tag, pubkey, spend, u64_of};

fn main(
    sk: Field,
    in_amount: [Field; 2], in_salt: [Field; 2], in_index: [Field; 2], in_path: [[Field; DEPTH]; 2],
    change_salt: Field, loan_salt: Field,
    root: pub Field,
    nf: pub [Field; 2],
    change_cm: pub Field,
    owed: pub Field,
    tag: pub Field,
    recipient: pub Field,
) {
    let pk = pubkey(sk);
    assert(nf[0] != nf[1]);
    assert(owner_tag(D_LOAN, pk, loan_salt) == tag, "not your loan");
    let mut total: u64 = 0;
    for i in 0..2 {
        total += spend(sk, pk, Input { amount: in_amount[i], salt: in_salt[i], index: in_index[i], path: in_path[i] }, root, nf[i]);
    }
    let o = u64_of(owed);
    assert(total >= o, "insufficient");
    assert(note((total - o) as Field, pk, change_salt) == change_cm);
    let _ = recipient;
}
