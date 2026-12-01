// Withdraw: spend up to two notes, pay `amount` to `recipient` and `relay_fee` to the relay,
// keep the rest as a new note.
use nocta_lib::{DEPTH, Input, note, pubkey, spend, u64_of};

fn main(
    sk: Field,
    in_amount: [Field; 2], in_salt: [Field; 2], in_index: [Field; 2], in_path: [[Field; DEPTH]; 2],
    change_salt: Field,
    root: pub Field,
    nf: pub [Field; 2],
    recipient: pub Field,
    amount: pub Field,
    relay_fee: pub Field,
    change_cm: pub Field,
) {
    let pk = pubkey(sk);
    assert(nf[0] != nf[1]);
    let mut total: u64 = 0;
    for i in 0..2 {
        total += spend(sk, pk, Input { amount: in_amount[i], salt: in_salt[i], index: in_index[i], path: in_path[i] }, root, nf[i]);
    }
    let out = u64_of(amount) + u64_of(relay_fee);
    assert(total >= out, "insufficient");
    assert(note((total - out) as Field, pk, change_salt) == change_cm);
    let _ = recipient; // bound into the proof so the relay cannot redirect it
}
