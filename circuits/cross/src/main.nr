// Cross-margin account update. One account holds hidden collateral shared by up to four public
// legs. Every change (open the account, add or close a leg, top up, withdraw) is one proof:
//   new = old + deposit + delta - withdraw, and new + unrealized >= requirement.
// The contract computes delta (realized PnL minus fees), unrealized PnL of the remaining legs and
// the initial-margin requirement from public data, so the circuit only has to keep collateral hidden.
use nocta_lib::{
    DEPTH, Input, acc_inner, add_signed, bit, encrypt, ge_signed, note, pubkey, spend, u64_of,
};

fn main(
    sk: Field,
    old_collateral: Field, old_salt: Field,
    in_amount: Field, in_salt: Field, in_index: Field, in_path: [Field; DEPTH],
    change_salt: Field, new_salt: Field, payout_salt: Field, r: Field,
    root: pub Field,
    nf: pub Field,
    old_inner: pub Field,
    new_inner: pub Field,
    deposit: pub Field,
    change_cm: pub Field,
    withdraw: pub Field,
    payout_cm: pub Field,
    delta_abs: pub Field,
    delta_neg: pub Field,
    unreal_abs: pub Field,
    unreal_neg: pub Field,
    req: pub Field,
    keeper: pub [Field; 2],
    enc_r: pub [Field; 2],
    ct: pub [Field; 3],
) {
    bit(delta_neg);
    bit(unreal_neg);
    let pk = pubkey(sk);
    // the account being updated (or none)
    if old_inner == 0 {
        assert(old_collateral == 0);
    } else {
        assert(acc_inner(old_collateral, pk, old_salt) == old_inner, "not your account");
    }
    // top-up from a note (a zero note is a filler)
    let have = spend(sk, pk, Input { amount: in_amount, salt: in_salt, index: in_index, path: in_path }, root, nf);
    let dep = u64_of(deposit);
    assert(have >= dep, "note too small");
    assert(note((have - dep) as Field, pk, change_salt) == change_cm);

    let c0 = u64_of(old_collateral) + dep;
    let c1 = add_signed(c0, u64_of(delta_abs), delta_neg);
    let w = u64_of(withdraw);
    assert(c1 >= w, "withdraw too large");
    let c = c1 - w;
    assert(ge_signed(c, u64_of(unreal_abs), unreal_neg, u64_of(req)), "below margin requirement");

    assert(acc_inner(c as Field, pk, new_salt) == new_inner);
    assert(note(withdraw, pk, payout_salt) == payout_cm);
    let (rx, ry, e) = encrypt(r, keeper[0], keeper[1], [c as Field, pk, new_salt]);
    assert((rx == enc_r[0]) & (ry == enc_r[1]));
    assert(e == ct);
}
